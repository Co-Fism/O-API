import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createTcpServer, createConnection as createTcpConnection } from 'node:net';
import { mkdtemp, readdir, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import sharp from 'sharp';
import { HttpAdapterHost, ModulesContainer, NestFactory } from '@nestjs/core';
import { Module, ValidationPipe } from '@nestjs/common';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { json, urlencoded } from 'express';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const redisUrl = process.env.REDIS_URL;
const enabled = Boolean(mongoUri && redisUrl);
const testDatabase = enabled ? new URL(mongoUri).pathname.replace(/^\/+/, '') : '';
const jwtSecret = 'seller-application-e2e-jwt-secret-2026-32-characters';
const otpSecret = 'seller-application-e2e-otp-secret-2026-32-characters';
const auditSecret = 'seller-application-e2e-audit-secret-2026-32-characters';
const privateKey = randomBytes(32).toString('hex');

let app;
let trafficControlPolicyRegistry;
let productionCatchAllPolicies = [];
let e2eTrafficControlPolicies = [];
let baseUrl;
let userModel;
let addressModel;
let droppedAddressResponses = 0;
let droppedAddressResponseStatus;
let droppedAddressResponseCode;
let mongoConnection;
let applicationModel;
let sellerApplicationService;
let auditModel;
let lifecycleAuditService;
let redis;
let clamavServer;
let clamavMode = 'clean';
let smtpServer;
let smtpMode = 'accept';
const smtpAcceptedMessages = [];
let mongoProxyServer;
let mongoProxyAvailable = true;
const mongoProxySockets = new Set();
let redisProxyServer;
let redisProxyAvailable = true;
const redisProxySockets = new Set();
let privateRoot;
let fixtureIds = [];
const sessionClaimsByUserId = new Map();
let applicantToken;
let otherApplicantToken;
let sellerToken;
let applicantId;
let otherApplicantId;
let sellerId;
let adminId;
let adminToken;
let standardAdminToken;
let RedisCapacityLimiterClass;
let UploadAdmissionGuardClass;
let globalUploadAdmissionGuard;
let globalCapacityLimiter;
let DomainEventInboxModuleClass;
let MongoDomainEventInboxServiceClass;
let PCCUsersServiceClass;
let AccountControlStatusEnum;
let TokenRevocationServiceClass;
let capturedOtpCodes = [];
let notificationProvider;
let wrappedSendEmail;
let contactOtpRequestId;
let contactOtpCode;
let identityFrontId;
let identityBackId;
let applicationId;
let testStartedAt;

function signToken(sub, role, ttlSeconds = 3600) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const sessionClaims = sessionClaimsByUserId.get(sub);
  if (!sessionClaims) throw new Error('E2E user has no PCC/session fixture claims.');
  const payload = encode({ sub, role, ...sessionClaims, jti: randomUUID(), iat: now, exp: now + ttlSeconds });
  const unsigned = header + '.' + payload;
  const signature = createHmac('sha256', jwtSecret).update(unsigned).digest('base64url');
  return unsigned + '.' + signature;
}

function otpHash(purpose, application, user, target, code) {
  return createHmac('sha256', otpSecret)
    .update([purpose, application, user, target, code].join(':'))
    .digest('hex');
}

async function resolveMongoPrimaryUri(replicaSetUri) {
  const discoveryConnection = await mongoose.createConnection(replicaSetUri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 2,
  }).asPromise();
  try {
    const hello = await discoveryConnection.db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary !== true || typeof hello.me !== 'string') {
      throw new Error('MongoDB replica-set discovery did not return a writable primary.');
    }
    const primaryAddress = new URL('mongodb://' + hello.me);
    const target = new URL(replicaSetUri);
    target.hostname = primaryAddress.hostname;
    target.port = primaryAddress.port;
    return target.toString();
  } finally {
    await discoveryConnection.close();
  }
}

async function startMongoProxy(targetUri) {
  const target = new URL(targetUri);
  if (!['mongodb:', 'mongodb+srv:'].includes(target.protocol) || target.protocol === 'mongodb+srv:') {
    throw new Error('E2E Mongo proxy requires a standard mongodb:// URI.');
  }
  const targetHost = target.hostname;
  const targetPort = Number(target.port || 27017);

  mongoProxyServer = createTcpServer(client => {
    mongoProxySockets.add(client);
    client.once('close', () => mongoProxySockets.delete(client));
    if (!mongoProxyAvailable) {
      client.destroy();
      return;
    }

    const upstream = createTcpConnection({ host: targetHost, port: targetPort });
    mongoProxySockets.add(upstream);
    upstream.once('close', () => mongoProxySockets.delete(upstream));
    const closePair = () => {
      client.destroy();
      upstream.destroy();
    };
    client.once('error', closePair);
    upstream.once('error', closePair);
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });

  await new Promise((resolve, reject) => {
    mongoProxyServer.once('error', reject);
    mongoProxyServer.listen(0, '127.0.0.1', resolve);
  });
  const address = mongoProxyServer.address();
  if (!address || typeof address === 'string') throw new Error('Mongo proxy failed to bind.');
  const proxyUri = new URL(targetUri);
  proxyUri.hostname = '127.0.0.1';
  proxyUri.port = String(address.port);
  // Keep the test driver pinned to the fault-injection proxy instead of
  // following the replica-set member address advertised by MongoDB.
  proxyUri.searchParams.delete('replicaSet');
  proxyUri.searchParams.set('directConnection', 'true');
  return proxyUri.toString();
}

function setMongoProxyAvailable(available) {
  mongoProxyAvailable = available;
  if (!available) {
    for (const socket of mongoProxySockets) socket.destroy();
  }
}


async function pauseMongoDependentCronJobs() {
  const { SchedulerRegistry } = await import('@nestjs/schedule');
  const schedulerRegistry = app.get(SchedulerRegistry, { strict: false });
  const runningJobs = [...schedulerRegistry.getCronJobs().values()].filter(job => job.running);
  runningJobs.forEach(job => job.stop());
  return () => runningJobs.forEach(job => job.start());
}

async function startRedisProxy(targetUrl) {
  const target = new URL(targetUrl);
  if (!['redis:', 'rediss:'].includes(target.protocol) || target.protocol === 'rediss:') {
    throw new Error('E2E Redis proxy currently requires a standard redis:// URI.');
  }
  const targetHost = target.hostname;
  const targetPort = Number(target.port || 6379);

  redisProxyServer = createTcpServer(client => {
    redisProxySockets.add(client);
    client.once('close', () => redisProxySockets.delete(client));
    if (!redisProxyAvailable) {
      client.destroy();
      return;
    }

    const upstream = createTcpConnection({ host: targetHost, port: targetPort });
    redisProxySockets.add(upstream);
    upstream.once('close', () => redisProxySockets.delete(upstream));
    const closePair = () => {
      client.destroy();
      upstream.destroy();
    };
    client.once('error', closePair);
    upstream.once('error', closePair);
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });

  await new Promise((resolve, reject) => {
    redisProxyServer.once('error', reject);
    redisProxyServer.listen(0, '127.0.0.1', resolve);
  });
  const address = redisProxyServer.address();
  if (!address || typeof address === 'string') throw new Error('Redis proxy failed to bind.');
  const proxyUrl = new URL(targetUrl);
  proxyUrl.hostname = '127.0.0.1';
  proxyUrl.port = String(address.port);
  return proxyUrl.toString();
}

function setRedisProxyAvailable(available) {
  redisProxyAvailable = available;
  if (!available) {
    for (const socket of redisProxySockets) socket.destroy();
  }
}

async function closeTcpServer(server, sockets = []) {
  if (!server?.listening) return;
  for (const socket of sockets) socket.destroy();
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

async function withTimeout(operation, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' timed out after ' + timeoutMs + 'ms')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitForMongoRecovery(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      await mongoConnection.db.admin().ping();
      return;
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw lastError ?? new Error('MongoDB did not recover through the E2E proxy.');
}

async function waitForRedisRecovery(client, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await client.ping() === 'PONG') return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw lastError ?? new Error('Redis did not recover through the E2E proxy.');
}

async function startSmtpStub() {
  smtpServer = createTcpServer(socket => {
    let buffer = '';
    let dataMode = false;
    let authStep = '';
    let message = '';
    socket.write('220 e2e-smtp.local ESMTP ready\r\n');
    socket.on('error', () => undefined);

    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (dataMode) {
          const terminator = buffer.indexOf('\r\n.\r\n');
          if (terminator < 0) {
            if (buffer.length > 4) {
              message += buffer.slice(0, -4);
              buffer = buffer.slice(-4);
            }
            return;
          }
          message += buffer.slice(0, terminator);
          buffer = buffer.slice(terminator + 5);
          dataMode = false;
          if (smtpMode === 'reject') {
            socket.write('451 4.3.0 injected temporary SMTP outage\r\n');
          } else {
            smtpAcceptedMessages.push(message);
            socket.write('250 2.0.0 message accepted\r\n');
          }
          message = '';
          continue;
        }

        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd < 0) return;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);

        if (line.startsWith('EHLO') || line.startsWith('HELO')) {
          socket.write('250-e2e-smtp.local\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 10485760\r\n');
        } else if (line.startsWith('AUTH PLAIN')) {
          socket.write('235 2.7.0 authenticated\r\n');
        } else if (line === 'AUTH LOGIN') {
          authStep = 'username';
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (authStep === 'username') {
          authStep = 'password';
          socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (authStep === 'password') {
          authStep = '';
          socket.write('235 2.7.0 authenticated\r\n');
        } else if (line.startsWith('MAIL FROM:') || line.startsWith('RCPT TO:')) {
          socket.write('250 2.1.0 accepted\r\n');
        } else if (line === 'DATA') {
          dataMode = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (line === 'RSET' || line === 'NOOP') {
          socket.write('250 2.0.0 ok\r\n');
        } else if (line === 'QUIT') {
          socket.write('221 2.0.0 bye\r\n');
          socket.end();
        } else {
          socket.write('250 2.0.0 ok\r\n');
        }
      }
    });
  });

  await new Promise((resolve, reject) => {
    smtpServer.once('error', reject);
    smtpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = smtpServer.address();
  if (!address || typeof address === 'string') throw new Error('SMTP stub failed to bind.');
  return address.port;
}

async function startClamAvStub() {
  clamavServer = createTcpServer(socket => {
    let buffered = Buffer.alloc(0);
    let commandRead = false;
    let completed = false;
    socket.on('data', chunk => {
      if (completed) return;
      buffered = Buffer.concat([buffered, chunk]);
      if (clamavMode === 'drop') {
        completed = true;
        socket.destroy();
        return;
      }
      if (!commandRead) {
        if (buffered.length < 10) return;
        if (buffered.subarray(0, 10).toString('binary') !== 'zINSTREAM\0') {
          completed = true;
          socket.destroy();
          return;
        }
        buffered = buffered.subarray(10);
        commandRead = true;
      }
      while (buffered.length >= 4) {
        const size = buffered.readUInt32BE(0);
        if (size === 0) {
          completed = true;
          const response = clamavMode === 'infected'
            ? 'stream: Eicar-Test-Signature FOUND\0'
            : 'stream: OK\0';
          socket.end(Buffer.from(response, 'binary'));
          return;
        }
        if (buffered.length < size + 4) return;
        buffered = buffered.subarray(size + 4);
      }
    });
  });
  await new Promise((resolve, reject) => {
    clamavServer.once('error', reject);
    clamavServer.listen(0, '127.0.0.1', resolve);
  });
  return clamavServer.address().port;
}

async function createUser(role, label, adminLevel, phoneNumber) {
  const id = new mongoose.Types.ObjectId();
  const user = await userModel.create({
    _id: id,
    fullName: 'Test ' + label,
    email: id.toString() + '@example.test',
    role,
    status: 'ACTIVE',
    ...(phoneNumber ? { phoneNumber } : {}),
    ...(role === 'ADMIN' ? { adminLevel: adminLevel ?? 'OWNER' } : {}),
    ...(role === 'SELLER' ? { sellerLevel: 'NEW' } : {}),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const userId = id.toString();
  fixtureIds.push(userId);
  const pccUsers = app.get(PCCUsersServiceClass, { strict: false });
  await pccUsers.registerUser(userId, AccountControlStatusEnum.ACTIVE);
  const control = await pccUsers.getAccountControlProfile(userId);
  if (!control || control.status !== AccountControlStatusEnum.ACTIVE) {
    throw new Error('E2E fixture PCC account-control profile was not provisioned.');
  }
  const tokenRevocation = app.get(TokenRevocationServiceClass, { strict: false });
  const ver = await tokenRevocation.getCurrentVersion(userId);
  sessionClaimsByUserId.set(userId, { pccVer: control.version, ver });
  return userId;
}

async function expectStatus(response, expected) {
  if (response.status !== expected) {
    const body = await response.text().catch(() => '');
    assert.equal(response.status, expected, body);
  }
}

async function request(route, options = {}) {
  return fetch(baseUrl + route, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(15_000),
    headers: {
      ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
      ...(options.headers ?? {}),
    },
  });
}

async function uploadPdf(token, application, kind, filename = 'identity.pdf', documentTitle) {
  const form = new FormData();
  form.set('documentKind', kind);
  if (documentTitle !== undefined) form.set('documentTitle', documentTitle);
  form.set('file', new Blob([Buffer.from('%PDF-1.7\nE2E seller application document\n%%EOF')], {
    type: 'application/pdf',
  }), filename);
  return request('/users/me/seller-applications/' + application + '/documents', {
    method: 'POST',
    token,
    body: form,
  });
}

async function uploadImage(token, application, kind, filename, imageBuffer) {
  const form = new FormData();
  form.set('documentKind', kind);
  form.set('file', new Blob([imageBuffer], { type: 'image/jpeg' }), filename);
  return request('/users/me/seller-applications/' + application + '/documents', {
    method: 'POST',
    token,
    body: form,
  });
}

async function setup() {
  if (!enabled) return;
  assert.match(testDatabase, /(^|_)test($|_)/i, 'E2E suite refuses to run outside a clearly named test database');
  testStartedAt = new Date();

  process.env.NODE_ENV = 'test';
  const currentPrimaryUri = await resolveMongoPrimaryUri(mongoUri);
  process.env.MONGO_URI = await startMongoProxy(currentPrimaryUri);
  process.env.JWT_SECRET = jwtSecret;
  process.env.SHARED_AUDIT_HMAC_KEY = 'a'.repeat(64);
  process.env.OTP_HASH_SECRET = otpSecret;
  process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY = auditSecret;
  process.env.PRIVATE_SELLER_DOCUMENT_KEY = privateKey;
  privateRoot = await mkdtemp(path.join(tmpdir(), 'seller-application-e2e-'));
  process.env.PRIVATE_SELLER_DOCUMENT_DIR = privateRoot;
  const smtpPort = await startSmtpStub();
  process.env.NOTIFICATION_PROVIDER = 'smtp';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpPort);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_REQUIRE_TLS = 'false';
  process.env.SMTP_USER = 'e2e-user';
  process.env.SMTP_PASS = 'e2e-password';
  process.env.SMTP_FROM_EMAIL = 'no-reply@example.test';
  process.env.SMTP_FROM_NAME = 'Seller Application E2E';
  const redisAddress = new URL(redisUrl);
  process.env.REDIS_HOST = redisAddress.hostname;
  process.env.REDIS_PORT = redisAddress.port || '6379';
  process.env.REDIS_URL = redisUrl;
  process.env.SENTRY_DSN = '';
  process.env.INFRA_METRICS_TO_SENTRY = 'false';
  console.error('[SELLER_E2E] environment ready');
  const clamavPort = await startClamAvStub();
  console.error('[SELLER_E2E] ClamAV stub ready');
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(clamavPort);

  const [{ AppModule }, { RedisModule }, { UserModule }, { SellerApplicationModule }, { SELLER_APPLICATION_USER_GATEWAY }, { ProductModule }, { ReviewModule }, { TrafficControlEngine }, { TrafficControlTelemetry }, { TrafficControlPolicyRegistry }, { createTrafficControlAdmissionMiddleware }, { UserSchema, UserSchemaFactory }, { AddressAggregatePersistenceSchema }, { SellerApplicationSchema }, { SellerApplicationService }, { SellerApplicationLifecycleAuditSchema }, { NotificationService }, { SellerApplicationLifecycleAuditService }, { RedisCapacityLimiter }, { UploadAdmissionGuard }, { SentryExceptionFilter }, { DomainExceptionFilter }, { StructuredLogService }, { DomainEventInboxModule }, { MongoDomainEventInboxService }, { PCCUsersService }, { NPCCStandardCatalogSeeder }, { AccountControlStatus }, { ActorContext, AuthorityCeiling, UserId, AccessScope, PermissionGrant }, { NPCC_STANDARD_ROLES, NPCC_STANDARD_LEVELS }, { TokenRevocationService }] = await Promise.all([
    import('../dist/app.module.js'),
    import('../dist/Shared/Redis/Redis.module.js'),
    import('../dist/Modules/User/User.module.js'),
    import('../dist/Modules/SellerApplication/SellerApplication.module.js'),
    import('../dist/Modules/SellerApplication/Application/Ports/SellerApplicationUserGateway.port.js'),
    import('../dist/Modules/Product/Product.module.js'),
    import('../dist/Modules/Reviews/Review.module.js'),
    import('../dist/Shared/TrafficControl/TrafficControlEngine.service.js'),
    import('../dist/Shared/TrafficControl/TrafficControlTelemetry.service.js'),
    import('../dist/Shared/TrafficControl/TrafficControlPolicyRegistry.service.js'),
    import('../dist/Shared/TrafficControl/TrafficControlAdmission.middleware.js'),
    import('../dist/Modules/User/Infrastructure/Schemas/User.schema.js'),
    import('../dist/Modules/Address/Infrastructure/Schemas/AddressAggregatePersistence.schema.js'),
    import('../dist/Modules/SellerApplication/Infrastructure/Schemas/SellerApplication.schema.js'),
    import('../dist/Modules/SellerApplication/Application/Services/SellerApplication.service.js'),
    import('../dist/Modules/SellerApplication/Infrastructure/Schemas/SellerApplicationLifecycleAudit.schema.js'),
    import('../dist/Modules/Notification/Application/Services/Notification.service.js'),
    import('../dist/Modules/SellerApplication/Infrastructure/Audit/SellerApplicationLifecycleAudit.service.js'),
    import('../dist/Shared/Redis/RedisCapacityLimiter.service.js'),
    import('../dist/Shared/Guards/UploadAdmission.guard.js'),
    import('../dist/Shared/Filters/SentryException.filter.js'),
    import('../dist/Shared/Filters/DomainException.filter.js'),
    import('../dist/Shared/Monitoring/StructuredLog.service.js'),
    import('../dist/Shared/Events/DomainEventInbox.module.js'),
    import('../dist/Shared/Events/MongoDomainEventInbox.service.js'),
    import('../dist/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js'),
    import('../dist/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/NPCCStandardCatalogSeeder.js'),
    import('../dist/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js'),
    import('../dist/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.js'),
    import('../dist/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Catalog/NPCCStandardAccessCatalog.js'),
    import('../dist/Shared/Security/TokenRevocation.service.js'),
  ]);
  RedisCapacityLimiterClass = RedisCapacityLimiter;
  UploadAdmissionGuardClass = UploadAdmissionGuard;
  DomainEventInboxModuleClass = DomainEventInboxModule;
  MongoDomainEventInboxServiceClass = MongoDomainEventInboxService;
  PCCUsersServiceClass = PCCUsersService;
  AccountControlStatusEnum = AccountControlStatus;
  TokenRevocationServiceClass = TokenRevocationService;

  console.error('[SELLER_E2E] full application module graph imported');

  const mapUser = (user) => user ? ({
    userId: String(user._id),
    role: user.role,
    adminLevel: user.adminLevel ?? null,
    fullName: user.fullName ?? null,
    username: user.username ?? null,
    email: user.email ?? null,
    phoneNumber: user.phoneNumber ?? null,
  }) : null;
  const gatewayProvider = {
    provide: SELLER_APPLICATION_USER_GATEWAY,
    useFactory: (gatewayUserModel, pccUsers) => ({
      getUser: async (userId) => mapUser(await gatewayUserModel.findById(userId).select({ role: 1, adminLevel: 1, fullName: 1, username: 1, email: 1, phoneNumber: 1 }).lean()),
      searchUserIds: async (term) => {
        const escaped = term.split('').map((character) => '.*+?^${}()|[]\\'.includes(character) ? '\\' + character : character).join('');
        const matcher = new RegExp(escaped, 'i');
        const ids = await gatewayUserModel.distinct('_id', { $or: [{ username: matcher }, { fullName: matcher }, { phoneNumber: matcher }, { email: matcher }] });
        return ids.map((id) => id.toString());
      },
      getUsersByIds: async (ids) => (await gatewayUserModel.find({ _id: { $in: ids } }).select({ role: 1, adminLevel: 1, fullName: 1, username: 1, email: 1, phoneNumber: 1 }).lean()).map(mapUser),
      listReviewerCandidates: async () => (await gatewayUserModel.find({ $or: [{ role: 'DEVELOPER' }, { role: 'ADMIN', adminLevel: { $in: ['HIGH_ACCESS', 'OWNER'] } }] }).select({ role: 1, adminLevel: 1, fullName: 1, username: 1, email: 1, phoneNumber: 1 }).sort({ fullName: 1 }).lean()).map(mapUser),
      getGovernanceSnapshot: async (userId) => {
        const [registry, hasAccessProfile, control] = await Promise.all([
          pccUsers.findByUserId(userId),
          pccUsers.hasAccessProfile(userId),
          pccUsers.getAccountControlProfile(userId),
        ]);
        return { registered: Boolean(registry), hasAccessProfile, accountControlStatus: control?.status ?? 'DISABLED', version: control?.version ?? 0 };
      },
      getEffectiveAccessSnapshot: async (userId) => pccUsers.getEffectiveAccessProfile(userId),
    }),
    inject: [getModelToken(UserSchema.name), PCCUsersService],
  };
  const SellerApplicationE2eModule = class SellerApplicationE2eModule {};
  Module({
    imports: [
      AppModule,
      SellerApplicationModule.registerUserGateway(gatewayProvider, [
        UserModule,
        MongooseModule.forFeature([{ name: UserSchema.name, schema: UserSchemaFactory }]),
      ]),
    ],
  })(SellerApplicationE2eModule);

  try {
    app = await NestFactory.create(SellerApplicationE2eModule, { bodyParser: false, logger: ['error', 'warn'] });
  } catch (error) {
    console.error('[SELLER_E2E] NestFactory.create failed', error);
    throw error;
  }
  console.error('[SELLER_E2E] Nest container created');
  // Keep all E2E business flows behind active Redis-backed admission policies,
  // but isolate their counters and budgets from production-rate burst coverage.
  // The dedicated burst test temporarily installs the exact production catch-all
  // policies, then restores this bounded test policy set.
  trafficControlPolicyRegistry = app.get(TrafficControlPolicyRegistry);
  const productionPolicySnapshot = trafficControlPolicyRegistry.getOperationalSnapshot();
  const productionCatchAllIds = new Set(['default-http-per-ip', 'default-http-total-server']);
  productionCatchAllPolicies = productionPolicySnapshot.policies
    .filter(policy => productionCatchAllIds.has(policy.id));
  e2eTrafficControlPolicies = productionPolicySnapshot.policies.map((policy, index) => ({
    ...policy,
    // Keep readable IDs when they fit the registry's 96-character contract.
    // Long route-derived IDs use a deterministic compact test-only identifier.
    id: 'e2e-' + (policy.id.length <= 92 ? policy.id : 'p-' + index),
    windows: policy.windows.map(window => ({
      ...window,
      limit: window.windowMs === 1000 ? 1000 : window.windowMs === 60_000 ? 30_000 : 100_000,
    })),
  }));
  trafficControlPolicyRegistry.replacePolicies(
    e2eTrafficControlPolicies,
    trafficControlPolicyRegistry.getVersion(),
  );

  // Mirror production bootstrap: central admission must run before body parsing.
  app.use(createTrafficControlAdmissionMiddleware(
    app.get(TrafficControlEngine),
    app.get(TrafficControlTelemetry),
  ));
  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ extended: true, limit: '10mb' }));
  // Use the same exception filters as the production bootstrap.
  const structuredLogs = app.get(StructuredLogService);
  app.useGlobalFilters(
    new SentryExceptionFilter(app.get(HttpAdapterHost), structuredLogs),
    new DomainExceptionFilter(structuredLogs),
  );
  // Mirror the production bootstrap's request validation and public static root.
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));
  // Fault-injection only: drop one Address create HTTP response after the
  // controller has returned, which means its Mongo transaction has committed.
  app.use((request, response, next) => {
    if (request.method === 'POST' &&
        request.path === '/addresses/v2' &&
        request.headers['x-e2e-drop-response'] === '1') {
      response.end = chunk => {
        droppedAddressResponses += 1;
        droppedAddressResponseStatus = response.statusCode;
        try {
          const body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
          droppedAddressResponseCode = JSON.parse(body)?.code;
        } catch {
          droppedAddressResponseCode = undefined;
        }
        response.socket?.destroy();
        return response;
      };
    }
    next();
  });
  app.useStaticAssets(path.join(process.cwd(), 'public'), { prefix: '/' });
  try {
    await app.init();
  } catch (error) {
    console.error('[SELLER_E2E] app.init failed', error);
    throw error;
  }
  console.error('[SELLER_E2E] Nest application initialized');
  // Explicit test-only bootstrap: production never seeds the canonical catalog
  // automatically or invents a platform Owner.
  const catalogSeeder = app.get(NPCCStandardCatalogSeeder, { strict: false });
  const catalogRoleScopes = NPCC_STANDARD_ROLES.map(role => AccessScope.create('RESOURCE', 'roles', role.id));
  const catalogLevelScopes = NPCC_STANDARD_LEVELS.map(level => AccessScope.create('RESOURCE', 'levels', level.id));
  const catalogPermissionGrants = [
    ...catalogRoleScopes.map(scope => PermissionGrant.create({
      permissionCode: 'pcc.users.role-definitions.manage', scope, source: 'DIRECT',
    })),
    ...catalogLevelScopes.map(scope => PermissionGrant.create({
      permissionCode: 'pcc.users.level-definitions.manage', scope, source: 'DIRECT',
    })),
  ];
  const catalogActor = new ActorContext(
    UserId.create('system:seller-e2e-catalog-bootstrap'),
    AuthorityCeiling.create({
      maxRoleRank: 1000,
      maxLevelRank: 1000,
      mayManageRoleDefinitions: true,
      mayManageLevelDefinitions: true,
      permissionGrants: catalogPermissionGrants,
      scopes: [...catalogRoleScopes, ...catalogLevelScopes],
    }),
    new Date(),
  );
  await catalogSeeder.execute(catalogActor);
  // Inspect Nest's actual module graph. ModuleRef.get({ strict: false }) searches
  // application-wide and does not prove which imported module owns a provider.
  const modulesContainer = app.get(ModulesContainer);
  const moduleInstances = [...modulesContainer.values()];
  const redisModuleInstances = moduleInstances.filter(moduleRef => moduleRef.metatype === RedisModule);
  assert.equal(redisModuleInstances.length, 1,
    'the application must contain exactly one RedisModule instance');
  const redisModuleInstance = redisModuleInstances[0];
  assert.ok(redisModuleInstance, 'the shared RedisModule must be present in the application graph');

  const guardProvider = redisModuleInstance.providers.get(UploadAdmissionGuardClass);
  const limiterProvider = redisModuleInstance.providers.get(RedisCapacityLimiterClass);
  assert.ok(guardProvider?.instance, 'RedisModule must own the upload admission guard provider');
  assert.ok(limiterProvider?.instance, 'RedisModule must own the Redis capacity limiter provider');
  globalUploadAdmissionGuard = guardProvider.instance;
  globalCapacityLimiter = limiterProvider.instance;

  // Every upload-owning module must directly import that exact shared module
  // instance; checking a non-strict lookup would only find some app-wide token.
  for (const moduleType of [UserModule, ProductModule, ReviewModule]) {
    const moduleInstance = moduleInstances.find(moduleRef => moduleRef.metatype === moduleType);
    assert.ok(moduleInstance, `${moduleType.name} must exist in the application module graph`);
    assert.ok(moduleInstance.imports.has(redisModuleInstance),
      `${moduleType.name} must import the single shared RedisModule instance`);
  }
  await app.listen(0, '127.0.0.1');
  console.error('[SELLER_E2E] HTTP listener ready');
  const address = app.getHttpServer().address();
  baseUrl = 'http://127.0.0.1:' + address.port;

  userModel = app.get(getModelToken(UserSchema.name));
  addressModel = app.get(getModelToken(AddressAggregatePersistenceSchema.name));
  applicationModel = app.get(getModelToken(SellerApplicationSchema.name));
  sellerApplicationService = app.get(SellerApplicationService, { strict: false });
  auditModel = app.get(getModelToken(SellerApplicationLifecycleAuditSchema.name));
  lifecycleAuditService = app.get(SellerApplicationLifecycleAuditService);
  redis = app.get('REDIS_CLIENT');
  const { getConnectionToken } = await import('@nestjs/mongoose');
  mongoConnection = app.get(getConnectionToken());
  await redis.ping();
  await mongoConnection.db.admin().ping();

  console.error('[SELLER_E2E] dependencies connected');
  applicantId = await createUser('USER', 'Applicant');
  otherApplicantId = await createUser('USER', 'OtherApplicant');
  sellerId = await createUser('SELLER', 'Seller');
  adminId = await createUser('ADMIN', 'Reviewer', 'OWNER');
  const standardAdminId = await createUser('ADMIN', 'StandardAdmin', 'STANDARD');
  const notificationService = app.get(NotificationService, { strict: false });
  notificationProvider = notificationService.provider;
  const originalSendEmail = notificationProvider.sendEmail.bind(notificationProvider);
  wrappedSendEmail = async (to, subject, body) => {
    const match = typeof body === 'string' ? body.match(/code is: (\d{6})/i) : null;
    if (match) capturedOtpCodes.push(match[1]);
    return originalSendEmail(to, subject, body);
  };
  notificationProvider.sendEmail = wrappedSendEmail;
  applicantToken = signToken(applicantId, 'USER');
  otherApplicantToken = signToken(otherApplicantId, 'USER');
  sellerToken = signToken(sellerId, 'SELLER');
  adminToken = signToken(adminId, 'ADMIN');
  standardAdminToken = signToken(standardAdminId, 'ADMIN');
}

// Bound the shared bootstrap itself: per-test timeouts alone cannot release
// later tests when they all await one unresolved setup promise.
const setupPromise = withTimeout(() => setup(), 90_000, 'Seller Application E2E setup');

async function cleanup() {
  const failures = [];
  const attempt = async (label, operation) => {
    try {
      await withTimeout(operation, 10_000, 'cleanup ' + label);
    } catch (error) {
      failures.push(new Error(`E2E cleanup failed at ${label}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    }
  };

  // Remove test data while dependencies are still available. Cleanup failures
  // are reported, but never prevent the remaining resources from being closed.
  if (redis && fixtureIds.length) {
    await attempt('Redis fixture keys', () => redis.del(...fixtureIds.flatMap(id => [
      'auth:token-version:' + id,
      'seller-application:contact_verification:otp:rate:' + id,
    ])));
  }
  if (applicationModel && fixtureIds.length) {
    let appIds = [];
    await attempt('application fixture lookup', async () => {
      const apps = await applicationModel.find({ applicantUserId: { $in: fixtureIds } }).select({ _id: 1 }).lean();
      appIds = apps.map(item => String(item._id));
    });
    await attempt('application fixture deletion', () => applicationModel.deleteMany({ applicantUserId: { $in: fixtureIds } }));
    if (auditModel) {
      await attempt('audit fixture deletion', () => auditModel.deleteMany({
        $or: [
          ...(appIds.length ? [{ applicationId: { $in: appIds } }] : []),
          { actorId: { $in: fixtureIds } },
        ],
      }));
    }
  }
  if (addressModel && fixtureIds.length) {
    await attempt('Address aggregate fixture deletion', () => addressModel.deleteMany({ ownerUserId: { $in: fixtureIds } }));
  }
  if (userModel && fixtureIds.length) {
    await attempt('user fixture deletion', () => userModel.deleteMany({ _id: { $in: fixtureIds } }));
  }
  if (mongoConnection && fixtureIds.length) {
    await attempt('PCC registry fixture deletion', () =>
      mongoConnection.collection('pcc_user_registry').deleteMany({ userId: { $in: fixtureIds } }));
    await attempt('PCC access profile fixture deletion', () =>
      mongoConnection.collection('pcc_user_access_profiles').deleteMany({ userId: { $in: fixtureIds } }));
    await attempt('PCC event fixture deletion', () =>
      mongoConnection.collection('pcc_user_events').deleteMany({ aggregateId: { $in: fixtureIds } }));
    await attempt('PCC idempotency fixture deletion', () =>
      mongoConnection.collection('pcc_user_command_idempotency').deleteMany({
        idempotencyKey: { $in: fixtureIds.map(id => 'register-user:' + id) },
      }));
  }

  // Stop Nest-managed cron jobs before disconnecting raw infrastructure clients.
  // Otherwise a final scheduled tick can race teardown and report artificial outages.
  const authSessionRedis = app?.get('AUTH_SESSION_REDIS_CLIENT', { strict: false });
  if (app) await attempt('Nest application close', () => app.close());

  const capacityRedis = globalCapacityLimiter?.redis;
  if (redis) await attempt('general Redis client disconnect', () => redis.disconnect());
  if (authSessionRedis && authSessionRedis !== redis) {
    await attempt('auth session Redis client disconnect', () => authSessionRedis.disconnect());
  }
  if (capacityRedis && capacityRedis !== redis && capacityRedis !== authSessionRedis) {
    await attempt('upload capacity Redis client disconnect', () => capacityRedis.disconnect());
  }
  if (clamavServer) await attempt('ClamAV stub close', () => closeTcpServer(clamavServer));
  if (smtpServer) await attempt('SMTP stub close', () => closeTcpServer(smtpServer));
  setMongoProxyAvailable(false);
  if (mongoProxyServer) await attempt('Mongo proxy close', () => closeTcpServer(mongoProxyServer, mongoProxySockets));
  setRedisProxyAvailable(false);
  if (redisProxyServer) await attempt('Redis proxy close', () => closeTcpServer(redisProxyServer, redisProxySockets));
  if (privateRoot) await attempt('private test storage removal', () => rm(privateRoot, { recursive: true, force: true }));

  if (failures.length) throw new AggregateError(failures, 'Seller Application E2E teardown was incomplete.');
}

test('E2E success: authenticated applicant creates and reads a private seller application draft', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  const create = await request('/users/me/seller-applications', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profile: {
        businessType: 'SOLE_PROPRIETOR',
        legalName: 'E2E Applicant Legal Name',
        storefrontName: 'E2E Store',
        province: 'Tehran',
        nationalId: '0123456789',
        licenseNumber: 'E2E-LICENSE-001',
      },
    }),
  });
  await expectStatus(create, 201);
  const created = await create.json();
  applicationId = created._id ?? created.id;
  assert.ok(applicationId);

  const read = await request('/users/me/seller-applications/' + applicationId, { token: applicantToken });
  assert.equal(read.status, 200);
  const body = await read.json();
  assert.equal(body.status, 'DRAFT');
  assert.equal(body.audit, undefined, 'embedded internal audit must not be exposed in the public response');
  assert.equal(body.documentRefs?.some(item => 'storageKey' in item), false, 'private storage keys must never be exposed');

  // Keep a document that is valid for the original business type to verify that
  // changing type makes it explicitly removable instead of silently submit-able.
  const staleBusinessLicense = await uploadPdf(applicantToken, applicationId, 'BUSINESS_LICENSE', 'old-business-license.pdf');
  await expectStatus(staleBusinessLicense, 201);
  const staleBusinessLicenseId = (await staleBusinessLicense.json()).id;

  // A preview-stage business type change must clear stale fields from the old type.
  const typeSwitch = await request('/users/me/seller-applications/' + applicationId, {
    method: 'PATCH',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: { businessType: 'INDIVIDUAL', licenseNumber: 'E2E-LICENSE-001' } }),
  });
  await expectStatus(typeSwitch, 200);
  const switched = await typeSwitch.json();
  assert.equal(switched.profile.businessType, 'INDIVIDUAL');
  assert.equal('licenseNumber' in switched.profile, false, 'fields incompatible with the new business type must be removed');
  assert.equal(switched.profile.storefrontName, 'E2E Store', 'common profile fields must be preserved');

  const verificationAfterTypeSwitch = await request('/users/me/seller-applications/' + applicationId + '/verification', { token: applicantToken });
  await expectStatus(verificationAfterTypeSwitch, 200);
  const verificationBody = await verificationAfterTypeSwitch.json();
  assert.ok(verificationBody.incompatibleDocumentIds.includes(staleBusinessLicenseId),
    'documents incompatible with the new business type must be exposed for removal');
  assert.equal(verificationBody.readyForSubmission, false);
  const removeStaleBusinessLicense = await request('/users/me/seller-applications/' + applicationId + '/documents/' + staleBusinessLicenseId, {
    method: 'DELETE', token: applicantToken,
  });
  await expectStatus(removeStaleBusinessLicense, 200);

  const list = await request('/users/me/seller-applications', { token: applicantToken });
  assert.equal(list.status, 200);
  const items = await list.json();
  assert.ok(items.some(item => String(item._id ?? item.id) === applicationId));
});

test('E2E suspended account stays denied with an old JWT after reactivation', { skip: !enabled, timeout: 30000 }, async () => {
  await setupPromise;
  const profiles = mongoConnection.collection('pcc_user_access_profiles');
  const originalClaims = sessionClaimsByUserId.get(applicantId);
  assert.ok(originalClaims, 'applicant must have an active PCC/session fixture');

  const suspended = await profiles.updateOne(
    { userId: applicantId, version: originalClaims.pccVer },
    { $set: { status: 'SUSPENDED', version: originalClaims.pccVer + 1 } },
  );
  assert.equal(suspended.modifiedCount, 1, 'fixture must transition to SUSPENDED');
  const whileSuspended = await request('/users/me/seller-applications', { token: applicantToken });
  assert.equal(whileSuspended.status, 401, 'a previously issued JWT must not authenticate a suspended account');

  const reactivatedVersion = originalClaims.pccVer + 2;
  const reactivated = await profiles.updateOne(
    { userId: applicantId, version: originalClaims.pccVer + 1 },
    { $set: { status: 'ACTIVE', version: reactivatedVersion } },
  );
  assert.equal(reactivated.modifiedCount, 1, 'fixture must transition back to ACTIVE');
  const oldTokenAfterReactivation = await request('/users/me/seller-applications', { token: applicantToken });
  assert.equal(oldTokenAfterReactivation.status, 401, 'the pre-suspension JWT must remain invalid after reactivation');

  sessionClaimsByUserId.set(applicantId, { ...originalClaims, pccVer: reactivatedVersion });
  applicantToken = signToken(applicantId, 'USER');
  const freshToken = await request('/users/me/seller-applications', { token: applicantToken });
  assert.equal(freshToken.status, 200, 'a newly issued JWT with the current PCC version must work');
});

test('E2E auth Redis outage rejects an otherwise valid JWT within the bounded session timeout', { skip: !enabled, timeout: 30000 }, async () => {
  await setupPromise;
  const tokenRevocation = app.get(TokenRevocationServiceClass, { strict: false });
  const originalAuthRedis = tokenRevocation.redis;
  const proxyUrl = await startRedisProxy(redisUrl);
  const isolatedAuthRedis = new Redis(proxyUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    autoResendUnfulfilledCommands: false,
    connectTimeout: 3000,
    commandTimeout: 2000,
    retryStrategy: times => Math.min(times * 250, 1000),
  });
  try {
    await isolatedAuthRedis.connect();
    assert.equal(await isolatedAuthRedis.ping(), 'PONG');
    tokenRevocation.redis = isolatedAuthRedis;
    const disconnected = new Promise(resolve => isolatedAuthRedis.once('reconnecting', resolve));
    setRedisProxyAvailable(false);
    await Promise.race([
      disconnected,
      new Promise((_, reject) => setTimeout(() => reject(new Error('auth Redis client did not observe the injected TCP outage')), 5000)),
    ]);

    const startedAt = Date.now();
    const response = await request('/users/me/seller-applications', {
      token: applicantToken,
      signal: AbortSignal.timeout(6000),
    });
    assert.equal(response.status, 503, 'a valid JWT must not authenticate when Redis session state cannot be checked');
    assert.ok(Date.now() - startedAt < 5000, 'Redis session failure must remain bounded by the configured timeout');
  } finally {
    setRedisProxyAvailable(true);
    tokenRevocation.redis = originalAuthRedis;
    await waitForRedisRecovery(isolatedAuthRedis);
    isolatedAuthRedis.disconnect();
    await closeTcpServer(redisProxyServer, redisProxySockets);
    redisProxyServer = undefined;
  }
});

test('E2E negative matrix: authentication, role, ownership, route authorization and hostile inputs', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  assert.ok(applicationId, 'success scenario must create the application first');

  const unauthenticatedCases = [
    ['GET', '/users/me/seller-applications'],
    ['POST', '/users/me/seller-applications'],
    ['POST', '/users/me/seller-applications/' + applicationId + '/documents'],
    ['PATCH', '/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID() + '/preview'],
    ['GET', '/users/admin/seller-applications/queue'],
    ['GET', '/users/operations/seller-applications'],
  ];
  for (const [method, route] of unauthenticatedCases) {
    const response = await request(route, { method });
    assert.equal(response.status, 401, 'unauthenticated route must reject: ' + method + ' ' + route);
  }

  const malformedJwt = await request('/users/me/seller-applications', {
    headers: { Authorization: 'Bearer not.a.valid.jwt' },
  });
  assert.equal(malformedJwt.status, 401, 'malformed JWT must be rejected');
  const expiredJwt = await request('/users/me/seller-applications', {
    token: signToken(applicantId, 'USER', -1),
  });
  assert.equal(expiredJwt.status, 401, 'expired JWT must be rejected');

  const lowAccessAdmin = await request('/users/admin/seller-applications/queue', {
    token: standardAdminToken,
  });
  assert.equal(lowAccessAdmin.status, 403, 'STANDARD admin must not gain high-access reviewer privileges');

  const sellerForbiddenCases = [
    ['PATCH', '/users/me/seller-applications/' + applicationId],
    ['DELETE', '/users/me/seller-applications/' + applicationId],
    ['POST', '/users/me/seller-applications/' + applicationId + '/contact-otp'],
    ['POST', '/users/me/seller-applications/' + applicationId + '/submit'],
    ['POST', '/users/me/seller-activation/request-otp'],
    ['POST', '/users/me/seller-activation/complete'],
    ['POST', '/users/me/seller-activation/decline'],
    ['POST', '/users/me/seller-applications/' + applicationId + '/documents'],
    ['DELETE', '/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID()],
    ['PATCH', '/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID() + '/preview'],
  ];
  for (const [method, route] of sellerForbiddenCases) {
    const response = await request(route, { method, token: sellerToken });
    assert.equal(response.status, 403, 'SELLER role must not use applicant route: ' + method + ' ' + route);
  }

  const adminOnlyCases = [
    ['GET', '/users/admin/seller-applications'],
    ['GET', '/users/admin/seller-applications/queue'],
    ['GET', '/users/admin/seller-applications/reviewers'],
    ['GET', '/users/admin/seller-applications/reviewer-performance'],
    ['GET', '/users/admin/seller-applications/alerts'],
    ['GET', '/users/admin/seller-applications/' + applicationId],
    ['GET', '/users/admin/seller-applications/' + applicationId + '/history'],
    ['POST', '/users/admin/seller-applications/' + applicationId + '/review'],
    ['POST', '/users/admin/seller-applications/' + applicationId + '/assign'],
    ['POST', '/users/admin/seller-applications/' + applicationId + '/request-changes'],
    ['POST', '/users/admin/seller-applications/' + applicationId + '/approve'],
    ['POST', '/users/admin/seller-applications/' + applicationId + '/reject'],
    ['DELETE', '/users/admin/seller-applications/' + applicationId],
    ['POST', '/users/admin/seller-applications/' + applicationId + '/documents/' + randomUUID() + '/review'],
    ['GET', '/users/admin/seller-applications/' + applicationId + '/documents/' + randomUUID()],
    ['GET', '/users/operations/seller-applications'],
  ];
  for (const [method, route] of adminOnlyCases) {
    const response = await request(route, { method, token: applicantToken });
    assert.equal(response.status, 403, 'applicant must not use administrative route: ' + method + ' ' + route);
  }

  const wrongOwnerCases = [
    ['GET', '/users/me/seller-applications/' + applicationId],
    ['GET', '/users/me/seller-applications/' + applicationId + '/verification'],
    ['POST', '/users/me/seller-applications/' + applicationId + '/contact-otp'],
    ['POST', '/users/me/seller-applications/' + applicationId + '/submit'],
    ['DELETE', '/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID()],
    ['PATCH', '/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID() + '/preview'],
  ];
  for (const [method, route] of wrongOwnerCases) {
    const body = route.endsWith('/contact-otp')
      ? JSON.stringify({ channel: 'EMAIL' })
      : route.endsWith('/submit')
        ? JSON.stringify({ requestId: randomUUID(), code: '000000' })
        : undefined;
    const response = await request(route, {
      method,
      token: otherApplicantToken,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body } : {}),
    });
    assert.equal(response.status, 404, 'cross-applicant access must be hidden as not found: ' + method + ' ' + route);
  }
  const crossOwnerUpload = await uploadPdf(otherApplicantToken, applicationId, 'IDENTITY_FRONT', 'cross-owner.pdf');
  assert.equal(crossOwnerUpload.status, 404, 'a valid multipart body must reach ownership enforcement before storage/scanning');

  const malformedId = await request('/users/me/seller-applications/not-an-object-id', { token: applicantToken });
  assert.equal(malformedId.status, 404);

  const invalidDto = await request('/users/me/seller-applications', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: 'not-an-object' }),
  });
  assert.equal(invalidDto.status, 400);

  const spoofedPdfForm = new FormData();
  spoofedPdfForm.set('documentKind', 'IDENTITY_FRONT');
  spoofedPdfForm.set('file', new Blob(['this is not a PDF'], { type: 'application/pdf' }), 'spoofed.pdf');
  const spoofedPdf = await request('/users/me/seller-applications/' + applicationId + '/documents', {
    method: 'POST',
    token: applicantToken,
    body: spoofedPdfForm,
  });
  assert.equal(spoofedPdf.status, 400, 'a forged PDF MIME type must not bypass magic-byte validation');

  const invalidMimeForm = new FormData();
  invalidMimeForm.set('documentKind', 'IDENTITY_FRONT');
  invalidMimeForm.set('file', new Blob(['not a PDF'], { type: 'text/plain' }), 'payload.txt');
  const invalidMime = await request('/users/me/seller-applications/' + applicationId + '/documents', {
    method: 'POST',
    token: applicantToken,
    body: invalidMimeForm,
  });
  assert.equal(invalidMime.status, 400, 'unsupported MIME must be rejected before document persistence');

  const missingFileForm = new FormData();
  missingFileForm.set('documentKind', 'IDENTITY_FRONT');
  const missingFile = await request('/users/me/seller-applications/' + applicationId + '/documents', {
    method: 'POST',
    token: applicantToken,
    body: missingFileForm,
  });
  assert.equal(missingFile.status, 400, 'multipart request without a file must be rejected');

  await new Promise(resolve => setTimeout(resolve, 300));
  const rejectedHttpEvents = await auditModel.find({
    applicationId,
    outcome: 'REJECTED',
    operation: /^seller_application\.http\./,
  }).lean();
  assert.ok(
    rejectedHttpEvents.some(event => event.route.includes('seller-applications/:applicationId')),
    'rejected HTTP authorization attempts must be captured with a normalized route in the dedicated audit collection',
  );

  const mutationLease = await globalCapacityLimiter.acquire('seller-application-mutation:' + applicationId, 1, 120_000);
  assert.ok(mutationLease, 'test must acquire the exact shared application mutation lease');
  try {
    const blockedProfileEdit = await request('/users/me/seller-applications/' + applicationId, {
      method: 'PATCH', token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { storefrontName: 'Must Wait For Mutation Lease' } }),
    });
    assert.equal(blockedProfileEdit.status, 409, 'profile edits must use the same application mutation lease');
    const blockedUpload = await uploadPdf(applicantToken, applicationId, 'IDENTITY_FRONT', 'blocked-by-mutation-lease.pdf');
    assert.equal(blockedUpload.status, 409, 'document upload must share the application mutation lease');
    const blockedSubmit = await request('/users/me/seller-applications/' + applicationId + '/submit', {
      method: 'POST', token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), code: '000000' }),
    });
    assert.equal(blockedSubmit.status, 409, 'submission must share the application mutation lease');
    const blockedOtp = await request('/users/me/seller-applications/' + applicationId + '/contact-otp', {
      method: 'POST', token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'EMAIL' }),
    });
    assert.equal(blockedOtp.status, 409, 'contact verification must share the application mutation lease');
    const blockedDelete = await request('/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID(), {
      method: 'DELETE', token: applicantToken,
    });
    assert.equal(blockedDelete.status, 409, 'document deletion must share the application mutation lease');
    const blockedPreview = await request('/users/me/seller-applications/' + applicationId + '/documents/' + randomUUID() + '/preview', {
      method: 'PATCH', token: applicantToken,
    });
    assert.equal(blockedPreview.status, 409, 'document preview restoration must share the application mutation lease');
  } finally {
    await mutationLease.release();
  }

  const stillDraft = await applicationModel.findById(applicationId).lean();
  assert.equal(stillDraft.status, 'DRAFT', 'negative route probes must not mutate application state');
  assert.equal(stillDraft.documentRefs.length, 0, 'rejected multipart probes must not persist document references');
});

test('E2E audit outage: lifecycle mutation fails closed and leaves Mongo state unchanged', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  assert.ok(applicationId);
  const before = await applicationModel.findById(applicationId).lean();
  const originalRecord = lifecycleAuditService.record.bind(lifecycleAuditService);
  lifecycleAuditService.record = async event => {
    if (event.operation.startsWith('seller_application.lifecycle.')) {
      throw Object.assign(new Error('injected dedicated audit sink outage'), {
        name: 'MongoServerSelectionError',
      });
    }
    return originalRecord(event);
  };
  try {
    const response = await request('/users/me/seller-applications/' + applicationId, {
      method: 'PATCH',
      token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { storefrontName: 'Must Not Persist During Audit Outage' } }),
    });
    assert.equal(response.status, 503, 'business mutation must fail closed when lifecycle evidence cannot be persisted');
  } finally {
    lifecycleAuditService.record = originalRecord;
  }
  const after = await applicationModel.findById(applicationId).lean();
  assert.equal(after.revision, before.revision, 'audit outage must prevent application revision from committing');
  assert.notEqual(after.profile.storefrontName, 'Must Not Persist During Audit Outage');
});

test('E2E rate limit: central admission rejects an over-budget burst with HTTP 429, not HTTP 500', { skip: !enabled, timeout: 30000 }, async () => {
  await setupPromise;
  const productionCatchAllIds = new Set(['default-http-per-ip', 'default-http-total-server']);
  const businessPolicies = e2eTrafficControlPolicies
    .filter(policy => !productionCatchAllIds.has(policy.id.slice('e2e-'.length)));
  trafficControlPolicyRegistry.replacePolicies(
    [...businessPolicies, ...productionCatchAllPolicies],
    trafficControlPolicyRegistry.getVersion(),
  );
  try {
    const activeCatchAllPolicies = trafficControlPolicyRegistry.getOperationalSnapshot().policies
      .filter(policy => productionCatchAllIds.has(policy.id));
    assert.deepEqual(activeCatchAllPolicies, productionCatchAllPolicies,
      'the burst scenario must use the exact production catch-all policies');
    // These production counters have not been used by the business-flow tests.
    const responses = await Promise.all(Array.from({ length: 11 }, () =>
      request('/users/me/seller-applications/rate-limit-probe/unmatched', { token: applicantToken }),
    ));
    const statuses = responses.map(response => response.status);
    assert.equal(statuses.filter(status => status === 404).length, 10,
      'the ten admitted requests should reach normal Nest routing');
    assert.equal(statuses.filter(status => status === 429).length, 1,
      'the eleventh request must be rejected by the production per-IP catch-all budget');
    assert.equal(statuses.some(status => status >= 500), false,
      'throttling must not become an internal server error');
  } finally {
    trafficControlPolicyRegistry.replacePolicies(
      e2eTrafficControlPolicies,
      trafficControlPolicyRegistry.getVersion(),
    );
  }
});

test('E2E uncertain behavior: concurrent first-draft submissions preserve one current record without server errors', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  const concurrentUserId = await createUser('USER', 'ConcurrentApplicant');
  const token = signToken(concurrentUserId, 'USER');
  const requests = await Promise.all(Array.from({ length: 3 }, () => request('/users/me/seller-applications', {
    method: 'POST',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: { legalName: 'Concurrent Store', storefrontName: 'Concurrent Store', province: 'Tehran', businessType: 'INDIVIDUAL', nationalId: '0123456789' } }),
  })));
  const statuses = requests.map(response => response.status);
  assert.equal(statuses.some(status => status >= 500), false, 'concurrent first-write race must not leak as an HTTP 5xx');
  assert.ok(statuses.every(status => status === 201 || status === 409 || status === 429), 'unexpected concurrent response: ' + statuses.join(','));
  const currentCount = await applicationModel.countDocuments({ applicantUserId: concurrentUserId, isCurrent: true });
  assert.equal(currentCount, 1);
});

test('E2E upload admission provider scope: all upload controllers share the global RedisModule admission providers', { skip: !enabled, timeout: 30000 }, async () => {
  await setupPromise;
  const appResolvedGuard = app.get(UploadAdmissionGuardClass);
  const appResolvedLimiter = app.get(RedisCapacityLimiterClass);
  const guardProviderOwners = [...app.get(ModulesContainer).values()]
    .filter(moduleRef => moduleRef.providers.has(UploadAdmissionGuardClass))
    .map(moduleRef => moduleRef.metatype?.name ?? '<anonymous module>');
  const limiterProviderOwners = [...app.get(ModulesContainer).values()]
    .filter(moduleRef => moduleRef.providers.has(RedisCapacityLimiterClass))
    .map(moduleRef => moduleRef.metatype?.name ?? '<anonymous module>');
  assert.deepEqual(guardProviderOwners, ['RedisModule'],
    'UploadAdmissionGuard must be registered only once, in RedisModule; actual owners: ' + guardProviderOwners.join(', '));
  assert.deepEqual(limiterProviderOwners, ['RedisModule'],
    'RedisCapacityLimiter must be registered only once, in RedisModule; actual owners: ' + limiterProviderOwners.join(', '));
  assert.equal(globalUploadAdmissionGuard.capacity, globalCapacityLimiter, 'global upload guard must inject the global capacity limiter');
  // Nest may materialize a guard enhancer wrapper separately from app.get(),
  // but every resolved guard must still consume the one shared capacity provider.
  assert.equal(appResolvedGuard.capacity, globalCapacityLimiter,
    'app.get(UploadAdmissionGuard) must use the RedisModule capacity provider; provider owners: ' + guardProviderOwners.join(', '));
  assert.equal(appResolvedLimiter, globalCapacityLimiter,
    'app.get(RedisCapacityLimiter) must resolve RedisModule provider instance; provider owners: ' + limiterProviderOwners.join(', '));
});

test('E2E service connectivity: MongoDB, Redis, ClamAV, private storage, notification adapter and audit collection', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  assert.ok(applicationId);
  assert.equal((await redis.ping()), 'PONG');
  assert.equal((await mongoConnection.db.admin().ping()).ok, 1);

  // Cut the real TCP path used by the application's MongoDB driver.
  // This exercises server selection, in-flight socket loss, HTTP mapping and reconnection.
  const beforeMongoFailure = await applicationModel.findById(applicationId).lean();
  const resumeMongoCronJobs1 = await pauseMongoDependentCronJobs();
  setMongoProxyAvailable(false);
  try {
    const mongoFailure = await request('/users/me/seller-applications/' + applicationId, {
      method: 'PATCH',
      token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { storefrontName: 'Must Not Persist During Mongo Failure' } }),
    });
    assert.equal(mongoFailure.status, 503, 'MongoDB network outage must surface as Service Unavailable');
  } finally {
    setMongoProxyAvailable(true);
    resumeMongoCronJobs1();
  }
  await waitForMongoRecovery();
  const afterMongoFailure = await applicationModel.findById(applicationId).lean();
  assert.equal(afterMongoFailure.revision, beforeMongoFailure.revision, 'MongoDB network failure must not partially commit the draft');
  assert.notEqual(afterMongoFailure.profile.storefrontName, 'Must Not Persist During Mongo Failure');

  // Route only the upload-admission client through a dedicated TCP proxy.
  // Dropping that proxy's sockets simulates a real network outage without
  // disconnecting the shared authentication Redis client.
  // Mutate the one global instance injected into every upload controller.
  const capacityLimiter = globalCapacityLimiter;
  assert.equal(globalUploadAdmissionGuard.capacity, capacityLimiter, 'upload guard must use the global capacity limiter');
  const originalCapacityRedis = capacityLimiter.redis;
  const redisProxyPort = await startRedisProxy(redisUrl);
  const isolatedCapacityRedis = new Redis(redisProxyPort, '127.0.0.1', {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    connectTimeout: 5000,
    commandTimeout: 3000,
    // Keep the client in the disconnected window long enough for the HTTP
    // assertion; production uses a short bounded retry interval.
    retryStrategy: () => 5000,
  });
  isolatedCapacityRedis.on('error', () => undefined);
  try {
    // With offline queuing disabled, issuing PING before the TCP handshake
    // completes is an immediate client-side error, not a Redis health result.
    await isolatedCapacityRedis.connect();
    assert.equal(await isolatedCapacityRedis.ping(), 'PONG', 'isolated upload-admission Redis path must be healthy before fault injection');
    capacityLimiter.redis = isolatedCapacityRedis;
    const disconnected = new Promise(resolve => isolatedCapacityRedis.once('reconnecting', resolve));
    setRedisProxyAvailable(false);
    await Promise.race([
      disconnected,
      new Promise((_, reject) => setTimeout(() => reject(new Error('isolated capacity Redis did not observe the injected TCP outage')), 5000)),
    ]);
    assert.notEqual(isolatedCapacityRedis.status, 'ready', 'outage request must start only after the Redis client has observed disconnection');
    const documentsBeforeOutage = await applicationModel.findById(applicationId).select('documentRefs').lean();
    const filesBeforeOutage = await readdir(privateRoot);
    const profileBeforeMutationOutage = await applicationModel.findById(applicationId).select('profile revision').lean();
    const redisOutageProfileEdit = await request('/users/me/seller-applications/' + applicationId, {
      method: 'PATCH', token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { storefrontName: 'Must Not Persist During Mutation Redis Outage' } }),
    });
    assert.equal(redisOutageProfileEdit.status, 503, 'profile mutation must fail closed when the shared Redis lease is unavailable');
    const redisOutageSubmit = await request('/users/me/seller-applications/' + applicationId + '/submit', {
      method: 'POST', token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), code: '000000' }),
    });
    assert.equal(redisOutageSubmit.status, 503, 'submission must fail closed when the shared Redis lease is unavailable');
    const redisOutageUpload = await uploadPdf(applicantToken, applicationId, 'IDENTITY_FRONT', 'redis-outage.pdf');
    assert.equal(redisOutageUpload.status, 503, 'upload admission Redis network outage must reject before Multer buffers the file');
    const profileAfterMutationOutage = await applicationModel.findById(applicationId).select('profile revision').lean();
    assert.equal(profileAfterMutationOutage.revision, profileBeforeMutationOutage.revision);
    assert.equal(profileAfterMutationOutage.profile.storefrontName, profileBeforeMutationOutage.profile.storefrontName);
    const documentsAfterOutage = await applicationModel.findById(applicationId).select('documentRefs').lean();
    const filesAfterOutage = await readdir(privateRoot);
    assert.deepEqual(documentsAfterOutage?.documentRefs ?? [], documentsBeforeOutage?.documentRefs ?? [], 'a rejected admission must not reach document persistence');
    assert.deepEqual(filesAfterOutage.sort(), filesBeforeOutage.sort(), 'a rejected admission must not create private-storage files');
  } finally {
    capacityLimiter.redis = originalCapacityRedis;
    setRedisProxyAvailable(true);
    isolatedCapacityRedis.disconnect();
    await closeTcpServer(redisProxyServer);
    redisProxyServer = undefined;
  }
  assert.equal(await redis.ping(), 'PONG', 'authentication Redis must remain available during the isolated upload-admission outage');

  clamavMode = 'clean';
  const cleanUpload = await uploadPdf(applicantToken, applicationId, 'IDENTITY_FRONT');
  await expectStatus(cleanUpload, 201);
  const uploaded = await cleanUpload.json();
  identityFrontId = uploaded.document?.id ?? uploaded.id ?? uploaded.documentId;
  assert.ok(identityFrontId, 'upload response must return a document identifier');

  const storedFiles = await readdir(privateRoot);
  assert.ok(storedFiles.some(name => name.endsWith('.enc')), 'document must be stored encrypted outside public assets');
  const storedApplication = await applicationModel.findById(applicationId).lean();
  const storedDocumentRef = storedApplication.documentRefs.find(document => document.id === identityFrontId);
  assert.ok(storedDocumentRef?.storageKey, 'the uploaded document must have a private storage reference');
  const encryptedFile = storedDocumentRef.storageKey + '.enc';
  assert.ok(storedFiles.includes(encryptedFile), 'the encrypted blob selected for tampering must belong to the uploaded document');
  const [privateRootStat, encryptedFileStat] = await Promise.all([
    stat(privateRoot),
    stat(path.join(privateRoot, encryptedFile)),
  ]);
  assert.equal(privateRootStat.mode & 0o777, 0o700, 'private storage directory must have owner-only permissions');
  assert.equal(encryptedFileStat.mode & 0o777, 0o600, 'encrypted document must have owner-only permissions');
  const publicProbe = await request('/' + encodeURIComponent(storedFiles[0]));
  assert.equal(publicProbe.status, 404, 'private encrypted blobs must not be exposed through the public static root');

  const encryptedPath = path.join(privateRoot, encryptedFile);
  const originalCiphertext = await readFile(encryptedPath);
  const tamperedCiphertext = Buffer.from(originalCiphertext);
  tamperedCiphertext[tamperedCiphertext.length - 1] ^= 0x01;
  await writeFile(encryptedPath, tamperedCiphertext);
  try {
    const tamperedDownload = await request('/users/me/seller-applications/' + applicationId + '/documents/' + identityFrontId, { token: applicantToken });
    assert.equal(tamperedDownload.status, 500, 'AES-GCM authentication failure must prevent corrupted document delivery');
  } finally {
    await writeFile(encryptedPath, originalCiphertext);
  }

  const download = await request('/users/me/seller-applications/' + applicationId + '/documents/' + identityFrontId, { token: applicantToken });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('cache-control'), 'private, no-store');
  assert.equal((await download.arrayBuffer()).byteLength > 0, true);

  const crossOwnerDownload = await request('/users/me/seller-applications/' + applicationId + '/documents/' + identityFrontId, { token: otherApplicantToken });
  assert.equal(crossOwnerDownload.status, 404, 'another applicant must not download a private document');
  const crossOwnerDelete = await request('/users/me/seller-applications/' + applicationId + '/documents/' + identityFrontId, {
    method: 'DELETE',
    token: otherApplicantToken,
  });
  assert.equal(crossOwnerDelete.status, 404, 'another applicant must not delete a private document');


  clamavMode = 'infected';
  const infectedUpload = await uploadPdf(applicantToken, applicationId, 'IDENTITY_BACK', 'infected.pdf');
  assert.equal(infectedUpload.status, 400, 'ClamAV malware verdict must reject the document');

  clamavMode = 'drop';
  const interruptedScan = await uploadPdf(applicantToken, applicationId, 'IDENTITY_BACK', 'interrupted.pdf');
  assert.equal(interruptedScan.status, 503, 'scanner connection loss must fail closed');

  clamavMode = 'clean';
  const otpKeysBeforeFailure = (await redis.keys('seller-application:otp:*')).sort();
  smtpMode = 'reject';
  try {
    const failedNotification = await request('/users/me/seller-applications/' + applicationId + '/contact-otp', {
      method: 'POST',
      token: applicantToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'EMAIL' }),
    });
    assert.equal(failedNotification.status, 503, 'real SMTP adapter failure must be surfaced as dependency unavailability, not reported as sent');
  } finally {
    smtpMode = 'accept';
  }
  const otpKeysAfterFailure = (await redis.keys('seller-application:otp:*')).sort();
  assert.deepEqual(otpKeysAfterFailure, otpKeysBeforeFailure, 'failed notification must invalidate its Redis OTP challenge');

  const otpRequest = await request('/users/me/seller-applications/' + applicationId + '/contact-otp', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'EMAIL' }),
  });
  assert.equal(otpRequest.status, 201, 'notification adapter and Redis OTP challenge should be reachable');
  const otpResult = await otpRequest.json();
  contactOtpRequestId = otpResult.requestId;
  contactOtpCode = capturedOtpCodes.at(-1);
  assert.match(contactOtpCode ?? '', /^\d{6}$/, 'test SMTP adapter must capture the generated OTP');
  assert.ok(smtpAcceptedMessages.some(message => message.includes(contactOtpCode)), 'successful OTP must be accepted by the SMTP server');
  const challenge = await redis.hgetall('seller-application:otp:' + otpResult.requestId);
  assert.equal(challenge.userId, applicantId);
  assert.equal(challenge.applicationId, applicationId);
  assert.equal(challenge.purpose, 'CONTACT_VERIFICATION');
  assert.ok(challenge.hash);

  await new Promise(resolve => setTimeout(resolve, 300));
  const auditCount = await auditModel.countDocuments({ applicationId });
  assert.ok(auditCount >= 5, 'HTTP and lifecycle audit events should be written to the dedicated collection');
});

test('E2E complete lifecycle: document review, approval, activation OTP and SELLER promotion', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  assert.ok(applicationId && contactOtpRequestId && contactOtpCode);

  // Replace the failed PDF scan with a clean PDF of the same document kind.
  clamavMode = 'clean';
  const cleanBack = await uploadPdf(applicantToken, applicationId, 'IDENTITY_BACK', 'identity-back.pdf');
  await expectStatus(cleanBack, 201);
  const backResult = await cleanBack.json();
  identityBackId = backResult.id;
  assert.ok(identityBackId);

  // Exercise the real Sharp normalization and content-hash duplicate replacement path.
  const jpeg = await sharp({
    create: { width: 96, height: 96, channels: 3, background: { r: 80, g: 120, b: 160 } },
  }).jpeg({ quality: 90 }).toBuffer();
  const firstImageUpload = await uploadImage(
    applicantToken, applicationId, 'IDENTITY_FRONT', 'identity-front.jpg', jpeg,
  );
  await expectStatus(firstImageUpload, 201);
  const firstImage = await firstImageUpload.json();
  assert.equal(firstImage.imageCount, 1);

  const duplicateImageUpload = await uploadImage(
    applicantToken, applicationId, 'IDENTITY_FRONT', 'renamed-duplicate.jpg', jpeg,
  );
  await expectStatus(duplicateImageUpload, 201);
  const duplicateImage = await duplicateImageUpload.json();
  assert.equal(duplicateImage.replacedDuplicate, true, 'same normalized image content must replace rather than duplicate');
  assert.equal(duplicateImage.id, firstImage.id, 'duplicate replacement must preserve the document identity');
  assert.equal(duplicateImage.imageCount, 1, 'duplicate image must not consume another image slot');
  const identityImageId = duplicateImage.id;
  assert.ok(identityImageId);

  const applicantImageDownload = await request(
    '/users/me/seller-applications/' + applicationId + '/documents/' + identityImageId,
    { token: applicantToken },
  );
  assert.equal(applicantImageDownload.status, 200);
  assert.match(applicantImageDownload.headers.get('content-type') ?? '', /image\/jpeg/i);
  assert.equal(applicantImageDownload.headers.get('x-content-type-options'), 'nosniff');
  assert.match(applicantImageDownload.headers.get('cache-control') ?? '', /no-store/i);

  const submit = await request('/users/me/seller-applications/' + applicationId + '/submit', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: contactOtpRequestId, code: contactOtpCode }),
  });
  await expectStatus(submit, 201);
  assert.equal((await submit.json()).status, 'PENDING_REVIEW');
  const contactOtpAfterSubmission = await request('/users/me/seller-applications/' + applicationId + '/contact-otp', {
    method: 'POST', token: applicantToken, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'EMAIL' }),
  });
  assert.equal(contactOtpAfterSubmission.status, 409, 'contact-verification OTP must not be issued after submission');

  const forbiddenTypeSwitch = await request('/users/me/seller-applications/' + applicationId, {
    method: 'PATCH',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: { businessType: 'SOLE_PROPRIETOR', licenseNumber: 'MUST-NOT-BE-APPLIED' } }),
  });
  assert.equal(forbiddenTypeSwitch.status, 409, 'business type must be immutable after submission');

  // Assign the first submission, then prove applicant re-editing revokes the active reviewer assignment.
  const initialAssign = await request('/users/admin/seller-applications/' + applicationId + '/review', {
    method: 'POST',
    token: adminToken,
  });
  await expectStatus(initialAssign, 201);

  const returnToPreview = await request('/users/me/seller-applications/' + applicationId + '/documents/' + identityFrontId + '/preview', {
    method: 'PATCH',
    token: applicantToken,
  });
  await expectStatus(returnToPreview, 200);
  const previewBody = await returnToPreview.json();
  assert.equal(previewBody.documentStatus, 'PREVIEW');
  assert.equal(previewBody.applicationStatus, 'CHANGES_REQUESTED');
  assert.equal(previewBody.reviewerAssignmentCleared, true, 'returning a document while IN_REVIEW must release the reviewer');

  const deleteSubmitted = await request('/users/me/seller-applications/' + applicationId + '/documents/' + identityImageId, {
    method: 'DELETE',
    token: applicantToken,
  });
  await expectStatus(deleteSubmitted, 200);
  const deletedSubmittedBody = await deleteSubmitted.json();
  assert.equal(deletedSubmittedBody.deleted, true);
  assert.equal(deletedSubmittedBody.applicationStatus, 'CHANGES_REQUESTED');

  clamavMode = 'infected';
  const infectedPreviewReplacement = await uploadPdf(applicantToken, applicationId, 'IDENTITY_FRONT', 'infected-preview-replacement.pdf');
  assert.equal(infectedPreviewReplacement.status, 400, 'malware-positive replacement must be rejected');
  clamavMode = 'clean';
  const afterInfectedReplacement = await applicationModel.findById(applicationId).lean();
  const preservedPreview = afterInfectedReplacement.documentRefs.find(document => document.id === identityFrontId);
  assert.equal(preservedPreview.reviewStatus, 'PREVIEW', 'a failed replacement must preserve the previously clean preview');
  assert.equal(typeof preservedPreview.storageKey, 'string', 'the previous encrypted preview blob must remain referenced');
  assert.ok(afterInfectedReplacement.documentRefs.some(document => document.reviewStatus === 'SCAN_FAILED'),
    'the rejected replacement attempt must remain represented as scan-failure metadata');

  const rejectedReplacement = afterInfectedReplacement.documentRefs.find(document => document.reviewStatus === 'SCAN_FAILED');
  const removeRejectedReplacement = await request('/users/me/seller-applications/' + applicationId + '/documents/' + rejectedReplacement.id, {
    method: 'DELETE',
    token: applicantToken,
  });
  await expectStatus(removeRejectedReplacement, 200);

  const resubmissionOtp = await request('/users/me/seller-applications/' + applicationId + '/contact-otp', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'EMAIL' }),
  });
  await expectStatus(resubmissionOtp, 201);
  const resubmissionChallenge = await resubmissionOtp.json();
  const resubmissionCode = capturedOtpCodes.at(-1);
  assert.match(resubmissionCode ?? '', /^\d{6}$/);

  const rateLimitedContactOtp = await request('/users/me/seller-applications/' + applicationId + '/contact-otp', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'EMAIL' }),
  });
  assert.equal(rateLimitedContactOtp.status, 429, 'the fourth contact verification dispatch in the window must be rate-limited');
  assert.equal(await redis.exists('seller-application:otp:' + resubmissionChallenge.requestId), 1,
    'rate-limited dispatch must not invalidate or replace the existing OTP challenge');

  const blockedPreviewSubmit = await request('/users/me/seller-applications/' + applicationId + '/submit', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: resubmissionChallenge.requestId, code: resubmissionCode }),
  });
  assert.equal(blockedPreviewSubmit.status, 400, 'a PREVIEW document must block submission');
  assert.equal(await redis.exists('seller-application:otp:' + resubmissionChallenge.requestId), 1,
    'submission validation must not consume the OTP while a preview document remains');

  const replacementFront = await uploadPdf(applicantToken, applicationId, 'IDENTITY_FRONT', 'identity-front-replacement.pdf');
  await expectStatus(replacementFront, 201);
  const replacementFrontBody = await replacementFront.json();
  assert.equal(replacementFrontBody.id, identityFrontId, 'replacing a preview must preserve the document identity');
  assert.equal(replacementFrontBody.reviewStatus, 'PENDING_REVIEW');

  const resubmit = await request('/users/me/seller-applications/' + applicationId + '/submit', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: resubmissionChallenge.requestId, code: resubmissionCode }),
  });
  await expectStatus(resubmit, 201);
  assert.equal((await resubmit.json()).status, 'PENDING_REVIEW');

  const assign = await request('/users/admin/seller-applications/' + applicationId + '/review', {
    method: 'POST',
    token: adminToken,
  });
  await expectStatus(assign, 201);

  const reviewerMutationLease = await globalCapacityLimiter.acquire('seller-application-mutation:' + applicationId, 1, 120_000);
  assert.ok(reviewerMutationLease);
  try {
    const blockedReviewerDecision = await request('/users/admin/seller-applications/' + applicationId + '/documents/' + identityFrontId + '/review', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    assert.equal(blockedReviewerDecision.status, 409, 'reviewer decisions must share the same application mutation lease');
  } finally {
    await reviewerMutationLease.release();
  }

  const adminDownload = await request('/users/admin/seller-applications/' + applicationId + '/documents/' + identityFrontId, { token: adminToken });
  assert.equal(adminDownload.status, 200, 'assigned privileged reviewer must be able to access a submitted private document');

  for (const documentId of [identityFrontId, identityBackId]) {
    const review = await request('/users/admin/seller-applications/' + applicationId + '/documents/' + documentId + '/review', {
      method: 'POST',
      token: adminToken,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    await expectStatus(review, 201);
    assert.equal((await review.json()).reviewStatus, 'APPROVED');
  }

  const approve = await request('/users/admin/seller-applications/' + applicationId + '/approve', {
    method: 'POST',
    token: adminToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'E2E approval' }),
  });
  await expectStatus(approve, 201);
  assert.equal((await approve.json()).status, 'APPROVED_ACTIVATION_PENDING');

  // Contact-verification dispatch limits were exercised earlier in this test. Reset only
  // the test user's short-lived counter so activation OTP is tested as a separate flow.
  await redis.del('seller-application:contact_verification:otp:rate:' + applicantId);
  const activationOtp = await request('/users/me/seller-activation/request-otp', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'EMAIL' }),
  });
  await expectStatus(activationOtp, 201);
  const activationChallenge = await activationOtp.json();
  const activationChallengeData = await redis.hgetall('seller-application:otp:' + activationChallenge.requestId);
  assert.equal(activationChallengeData.purpose, 'SELLER_ACTIVATION');
  const activationCode = capturedOtpCodes.at(-1);
  assert.match(activationCode ?? '', /^\d{6}$/);

  const complete = await request('/users/me/seller-activation/complete', {
    method: 'POST',
    token: applicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestId: activationChallenge.requestId,
      code: activationCode,
      username: 'e2e_seller_' + applicantId.slice(-6),
      password: 'Seller#Strong2026Password!',
      acceptedTerms: true,
    }),
  });
  await expectStatus(complete, 503);
  const activationFailure = await complete.json();
  assert.match(activationFailure.message ?? '', /User Gateway/i);

  const storedUser = await userModel.findById(applicantId).lean();
  assert.notEqual(storedUser.role, 'SELLER', 'Seller Role must not be assigned while the official User Gateway is unavailable');

  const historyResponse = await request('/users/admin/seller-applications/' + applicationId + '/history', {
    token: adminToken,
  });
  await expectStatus(historyResponse, 200);
  const history = await historyResponse.json();
  assert.ok(history.lifecycleAuditTotal >= 1);
  assert.ok(history.lifecycleAudit.some(event =>
    event.operation.startsWith('seller_application.lifecycle.') && event.integrityValid === true,
  ), 'authorized admin history must expose verified lifecycle audit events');
  assert.equal('integrityHmac' in history.lifecycleAudit[0], false, 'audit HMAC must not be exposed through the API');

  const pendingStatus = await request('/users/me/seller-activation', { token: applicantToken });
  assert.equal(pendingStatus.status, 200, 'the applicant session remains valid because no User mutation occurred');
  assert.equal((await pendingStatus.json()).status, 'APPROVED_ACTIVATION_PENDING');
});



test('E2E OTHER document title can be mapped by an assigned reviewer to one missing required kind', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  const created = await request('/users/me/seller-applications', {
    method: 'POST', token: otherApplicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: {
      businessType: 'OTHER_LEGAL_ENTITY',
      legalName: 'E2E Other Legal Entity',
      storefrontName: 'E2E Other Entity Store',
      province: 'Tehran',
      registrationNumber: 'OTHER-REG-2026-01',
      representativeName: 'نماینده حقوقی',
      representativeNationalId: '0123456789',
    } }),
  });
  await expectStatus(created, 201);
  const createdBody = await created.json();
  const otherApplicationId = createdBody._id ?? createdBody.id;
  assert.ok(otherApplicationId);

  const supplemental = await uploadPdf(otherApplicantToken, otherApplicationId, 'OTHER', 'legal-establishment.pdf', 'گواهی تأسیس شخصیت حقوقی');
  await expectStatus(supplemental, 201);
  const supplementalBody = await supplemental.json();
  const authority = await uploadPdf(otherApplicantToken, otherApplicationId, 'REPRESENTATIVE_AUTHORITY', 'representative-authority.pdf');
  await expectStatus(authority, 201);
  const authorityBody = await authority.json();

  const beforeSubmit = await request('/users/me/seller-applications/' + otherApplicationId + '/verification', { token: otherApplicantToken });
  await expectStatus(beforeSubmit, 200);
  const beforeSubmitBody = await beforeSubmit.json();
  assert.ok(beforeSubmitBody.missingDocuments.includes('LEGAL_ESTABLISHMENT'));
  assert.ok(beforeSubmitBody.pendingMappingDocumentIds.includes(supplementalBody.id));
  assert.equal(beforeSubmitBody.readyForSubmission, true,
    'a clean titled OTHER document is only a reviewer-mapping candidate, not an automatically satisfied required document');

  const otp = await request('/users/me/seller-applications/' + otherApplicationId + '/contact-otp', {
    method: 'POST', token: otherApplicantToken,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'EMAIL' }),
  });
  await expectStatus(otp, 201);
  const otpBody = await otp.json();
  const otpCode = capturedOtpCodes.at(-1);
  assert.match(otpCode ?? '', /^\d{6}$/);
  const submit = await request('/users/me/seller-applications/' + otherApplicationId + '/submit', {
    method: 'POST', token: otherApplicantToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: otpBody.requestId, code: otpCode }),
  });
  await expectStatus(submit, 201);

  const assignment = await request('/users/admin/seller-applications/' + otherApplicationId + '/review', {
    method: 'POST', token: adminToken,
  });
  await expectStatus(assignment, 201);
  const mapSupplemental = await request('/users/admin/seller-applications/' + otherApplicationId + '/documents/' + supplementalBody.id + '/review', {
    method: 'POST', token: adminToken,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'APPROVED', acceptedAsKind: 'LEGAL_ESTABLISHMENT' }),
  });
  await expectStatus(mapSupplemental, 201);
  const mappedBody = await mapSupplemental.json();
  assert.equal(mappedBody.documentKind, 'OTHER');
  assert.equal(mappedBody.documentTitle, 'گواهی تأسیس شخصیت حقوقی');
  assert.equal(mappedBody.mappedDocumentKind, 'LEGAL_ESTABLISHMENT');

  const reviewAuthority = await request('/users/admin/seller-applications/' + otherApplicationId + '/documents/' + authorityBody.id + '/review', {
    method: 'POST', token: adminToken,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'APPROVED' }),
  });
  await expectStatus(reviewAuthority, 201);
  const ready = await request('/users/me/seller-applications/' + otherApplicationId + '/verification', { token: otherApplicantToken });
  await expectStatus(ready, 200);
  assert.equal((await ready.json()).readyForApplicationApproval, true);

  const approval = await request('/users/admin/seller-applications/' + otherApplicationId + '/approve', {
    method: 'POST', token: adminToken,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
  });
  await expectStatus(approval, 201);
  assert.equal((await approval.json()).status, 'APPROVED_ACTIVATION_PENDING');

  const historyResponse = await request('/users/admin/seller-applications/' + otherApplicationId + '/history', { token: adminToken });
  await expectStatus(historyResponse, 200);
  const history = await historyResponse.json();
  const domainEventNames = (history.systemJobs?.domainEvents ?? []).map(event => event.eventName);
  assert.ok(domainEventNames.includes('SellerApplicationCreatedEvent'));
  assert.ok(domainEventNames.includes('SellerApplicationSubmittedEvent'));
  assert.ok(domainEventNames.includes('SellerApplicationDecisionRecordedEvent'),
    'domain events must be durably recorded with the corresponding lifecycle transitions');
});



test('E2E durable Domain Event outbox uses real Mongo CAS for competing workers and stale lease recovery', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  const { SchedulerRegistry } = await import('@nestjs/schedule');
  const schedulerRegistry = app.get(SchedulerRegistry, { strict: false });
  const pausedCronJobs = [...schedulerRegistry.getCronJobs().values()];
  pausedCronJobs.forEach(job => job.stop());
  const createdIds = [];
  const emitted = [];
  const originalEmitAsync = sellerApplicationService.eventEmitter.emitAsync.bind(sellerApplicationService.eventEmitter);
  const originalDispatch = sellerApplicationService.dispatchDomainEventOutbox;
  const runDispatcher = originalDispatch.bind(sellerApplicationService);
  const originalServiceModelFindOne = sellerApplicationService.model.findOne;
  const originalFindOne = applicationModel.findOne;
  // Prevent the scheduled cron callback from racing the explicit worker calls in this test.
  sellerApplicationService.dispatchDomainEventOutbox = async () => undefined;
  sellerApplicationService.eventEmitter.emitAsync = async (eventName, payload) => {
    emitted.push({ eventName, eventId: payload.eventId });
    return originalEmitAsync(eventName, payload);
  };

  const createOutboxRecord = async ({ status = 'PENDING', lockedAt = null, claimKind = status === 'PROCESSING' ? 'AUTOMATIC' : null } = {}) => {
    const id = new mongoose.Types.ObjectId();
    const eventId = randomUUID();
    const now = new Date();
    const [record] = await applicationModel.create([{
      _id: id,
      applicantUserId: 'outbox-e2e-' + randomUUID(),
      isCurrent: false,
      status: 'DRAFT',
      profile: {},
      documentRefs: [],
      audit: [],
      domainEventOutbox: [{
        eventId,
        eventName: 'SellerApplicationCreatedEvent',
        schemaVersion: 1,
        correlationId: randomUUID(),
        payload: { applicationId: id.toString(), occurredAt: now },
        status,
        attempts: 0,
        nextAttemptAt: new Date(now.getTime() - 1000),
        lockedAt,
        lockToken: status === 'PROCESSING' ? 'dead-worker-token' : null,
        claimKind,
        publishedAt: null,
        lastError: null,
        createdAt: now,
      }],
    }]);
    createdIds.push(record._id);
    return { record, eventId };
  };

  // Keep the test's workers scoped to its own fixtures while preserving real
  // Mongo query, positional update and atomic compare-and-set behavior.
  applicationModel.findOne = function (filter, ...args) {
    // Keep the caller's exact selector (notably findById's _id) and intersect
    // it with this test's fixture boundary. Overwriting _id here makes
    // findById read an arbitrary fixture and can produce false persistence bugs.
    return originalFindOne.call(this, {
      $and: [filter ?? {}, { _id: { $in: createdIds } }],
    }, ...args);
  };
  sellerApplicationService.model.findOne = function (filter, ...args) {
    return originalServiceModelFindOne.call(this, {
      $and: [filter ?? {}, { _id: { $in: createdIds } }],
    }, ...args);
  };

  try {
    // Two independently scheduled invocations race against the same Mongo row.
    // The database's atomic $elemMatch + positional update must grant one claim.
    const competing = await createOutboxRecord();
    await Promise.all([
      runDispatcher(),
      runDispatcher(),
    ]);
    const afterCompetition = await applicationModel.findById(competing.record._id).lean();
    assert.equal(afterCompetition.domainEventOutbox[0].status, 'PUBLISHED');
    assert.equal(emitted.filter(item => item.eventId === competing.eventId).length, 1,
      'only one worker may publish a concurrently claimed event');

    // A crashed worker leaves PROCESSING. Once its lease is stale, a new worker
    // must reclaim it, replace the fencing token and finish publication.
    const stale = await createOutboxRecord({
      status: 'PROCESSING',
      lockedAt: new Date(Date.now() - 5 * 60 * 1000),
    });
    // Observe the atomic claim at the database boundary, before publication can
    // mutate the same outbox item. This distinguishes a failed claim write from
    // a later history overwrite without mocking MongoDB or changing dispatcher behavior.
    const originalFindOneAndUpdate = sellerApplicationService.model.findOneAndUpdate;
    let staleClaimObservation;
    let staleAcknowledgementObservation;
    const originalOutboxUpdateOne = sellerApplicationService.model.updateOne;
    sellerApplicationService.model.updateOne = async function (filter, update, ...args) {
      const result = await originalOutboxUpdateOne.call(this, filter, update, ...args);
      if (String(filter?._id) === String(stale.record._id)) {
        const raw = await applicationModel.collection.findOne({ _id: stale.record._id });
        staleAcknowledgementObservation = {
          updateHistory: update?.$set?.['domainEventOutbox.$.attemptHistory'] ?? null,
          storedHistory: raw?.domainEventOutbox?.find(item => item.eventId === stale.eventId)?.attemptHistory ?? [],
          matchedCount: result?.matchedCount,
        };
      }
      return result;
    };
    sellerApplicationService.model.findOneAndUpdate = async function (filter, ...args) {
      const claimed = await originalFindOneAndUpdate.call(this, filter, ...args);
      if (String(filter?._id) === String(stale.record._id)) {
        const raw = await applicationModel.collection.findOne({ _id: stale.record._id });
        const claimedEvent = claimed?.domainEventOutbox?.find(item => item.eventId === stale.eventId);
        const storedEvent = raw?.domainEventOutbox?.find(item => item.eventId === stale.eventId);
        staleClaimObservation = {
          claimedHistory: claimedEvent?.attemptHistory ?? [],
          storedHistory: storedEvent?.attemptHistory ?? [],
        };
      }
      return claimed;
    };
    try {
      await runDispatcher();
    } finally {
      sellerApplicationService.model.findOneAndUpdate = originalFindOneAndUpdate;
      sellerApplicationService.model.updateOne = originalOutboxUpdateOne;
    }
    assert.ok(
      staleClaimObservation?.storedHistory?.some(entry => entry.errorCode === 'LEASE_EXPIRED_RECOVERED'),
      'MongoDB must persist lease-recovery history in the atomic claim before event publication; observed: ' +
        JSON.stringify(staleClaimObservation),
    );
    assert.ok(
      staleClaimObservation?.claimedHistory?.some(entry => entry.errorCode === 'LEASE_EXPIRED_RECOVERED'),
      'Mongoose claim result must expose the persisted recovery history to the publisher; observed: ' +
        JSON.stringify(staleClaimObservation),
    );
    const afterStaleRecovery = await applicationModel.findById(stale.record._id).lean();
    const afterStaleRecoveryRaw = await applicationModel.collection.findOne({ _id: stale.record._id });
    assert.equal(String(afterStaleRecovery._id), String(stale.record._id),
      'scoped Mongoose readback must preserve the requested fixture _id');
    assert.equal(afterStaleRecovery.domainEventOutbox[0].status, 'PUBLISHED');
    assert.ok(afterStaleRecoveryRaw.domainEventOutbox[0].attemptHistory.some((entry) => entry.errorCode === 'LEASE_EXPIRED_RECOVERED'),
      'raw MongoDB document must retain lease-recovery history after successful publication; mongoose=' +
        JSON.stringify(afterStaleRecovery.domainEventOutbox[0].attemptHistory) +
        '; raw=' + JSON.stringify(afterStaleRecoveryRaw.domainEventOutbox[0].attemptHistory) +
        '; claim=' + JSON.stringify(staleClaimObservation) +
        '; acknowledgement=' + JSON.stringify(staleAcknowledgementObservation));
    assert.ok(afterStaleRecovery.domainEventOutbox[0].attemptHistory?.some((entry) => entry.errorCode === 'LEASE_EXPIRED_RECOVERED'),
      'Mongoose lean reads must expose persisted lease-recovery history; history=' +
        JSON.stringify(afterStaleRecovery.domainEventOutbox[0].attemptHistory) +
        '; raw=' + JSON.stringify(afterStaleRecoveryRaw.domainEventOutbox[0].attemptHistory));
    assert.equal(emitted.filter(item => item.eventId === stale.eventId).length, 1);

    // Legacy PROCESSING rows without a lease timestamp are also recoverable.
    const legacy = await createOutboxRecord({ status: 'PROCESSING', lockedAt: null });
    await runDispatcher();
    const afterLegacyRecovery = await applicationModel.findById(legacy.record._id).lean();
    assert.equal(afterLegacyRecovery.domainEventOutbox[0].status, 'PUBLISHED');
    assert.equal(emitted.filter(item => item.eventId === legacy.eventId).length, 1);

    // A live/manual replay has a longer lease than an automatic worker. The
    // regular two-minute recovery pass must not steal a still-active replay.
    const manualLease = await createOutboxRecord({
      status: 'PROCESSING', claimKind: 'MANUAL_REPLAY',
      lockedAt: new Date(Date.now() - 3 * 60 * 1000),
    });
    await runDispatcher();
    let manualLeaseState = await applicationModel.findById(manualLease.record._id).lean();
    assert.equal(manualLeaseState.domainEventOutbox[0].status, 'PROCESSING',
      'automatic workers must not reclaim a manual replay before its ten-minute lease expires');
    await applicationModel.updateOne(
      { _id: manualLease.record._id, 'domainEventOutbox.eventId': manualLease.eventId },
      { $set: { 'domainEventOutbox.$.lockedAt': new Date(Date.now() - 11 * 60 * 1000) } },
    );
    await runDispatcher();
    manualLeaseState = await applicationModel.findById(manualLease.record._id).lean();
    assert.equal(manualLeaseState.domainEventOutbox[0].status, 'PUBLISHED',
      'a crashed manual replay becomes recoverable after its ten-minute lease');
    assert.ok(manualLeaseState.domainEventOutbox[0].attemptHistory.some((entry) => entry.errorCode === 'MANUAL_REPLAY_LEASE_EXPIRED'),
      'expired manual replay lease recovery must remain in the bounded attempt history after publication');

    // A real Mongo TCP outage must not acknowledge or drop a pending event.
    const mongoRecovery = await createOutboxRecord();
    const resumeMongoCronJobs2 = await pauseMongoDependentCronJobs();
    setMongoProxyAvailable(false);
    try {
      await assert.rejects(() => runDispatcher(), /MongoServerSelectionError|MongoNetworkError|MongoNotConnectedError/);
      // The scheduler boundary must contain transient Mongo connectivity errors,
      // while the direct dispatcher remains observable to callers and tests.
      await sellerApplicationService.dispatchDomainEventOutboxScheduled();
    } finally {
      setMongoProxyAvailable(true);
      resumeMongoCronJobs2();
    }
    await waitForMongoRecovery();
    await runDispatcher();
    const afterMongoRecovery = await applicationModel.findById(mongoRecovery.record._id).lean();
    assert.equal(afterMongoRecovery.domainEventOutbox[0].status, 'PUBLISHED');
    assert.equal(emitted.filter(item => item.eventId === mongoRecovery.eventId).length, 1);

    // A terminal FAILED event is visible to operations with a bounded history
    // and can be replayed exactly once using its original eventId.
    const failed = await createOutboxRecord({ status: 'FAILED' });
    await applicationModel.updateOne(
      { _id: failed.record._id, 'domainEventOutbox.eventId': failed.eventId },
      { $set: {
        'domainEventOutbox.$.attempts': 12,
        'domainEventOutbox.$.lastError': 'PUBLISH_FAILED',
        'domainEventOutbox.$.attemptHistory': [{
          attempt: 12, kind: 'AUTOMATIC', outcome: 'FAILED',
          errorCode: 'PUBLISH_FAILED', at: new Date(),
        }],
      } },
    );
    const alertsResponse = await request('/users/admin/seller-applications/alerts?limit=200', { token: adminToken });
    await expectStatus(alertsResponse, 200);
    const alerts = await alertsResponse.json();
    const failedAlert = alerts.deliveryFailures.items.find(item => item.jobId === failed.eventId);
    assert.ok(failedAlert, 'FAILED domain event must appear in operational alerts');
    assert.equal(failedAlert.lastError, 'PUBLISH_FAILED');
    assert.equal(failedAlert.attemptHistory.at(-1).errorCode, 'PUBLISH_FAILED');
    assert.equal('payload' in failedAlert, false, 'operational alert must not expose event payload/PII');

    const replayResponse = await request('/users/admin/seller-applications/' + failed.record._id + '/events/' + failed.eventId + '/replay', {
      method: 'POST', token: adminToken,
    });
    await expectStatus(replayResponse, 200);
    const replayResult = await replayResponse.json();
    assert.equal(replayResult.status, 'PUBLISHED');
    assert.equal(replayResult.eventId, failed.eventId);
    const afterReplay = await applicationModel.findById(failed.record._id).lean();
    assert.equal(afterReplay.domainEventOutbox[0].eventId, failed.eventId);
    assert.equal(afterReplay.domainEventOutbox[0].status, 'PUBLISHED');
    assert.equal(afterReplay.domainEventOutbox[0].replayCount, 1);
    assert.equal(afterReplay.domainEventOutbox[0].attemptHistory.at(-1).kind, 'MANUAL_REPLAY');

    assert.equal(afterReplay.domainEventOutbox[0].attemptHistory.at(-1).actorId, adminId);

    // Competing real MongoDB replay requests must have exactly one winner.
    const failedRace = await createOutboxRecord({ status: 'FAILED' });
    await applicationModel.updateOne(
      { _id: failedRace.record._id, 'domainEventOutbox.eventId': failedRace.eventId },
      { $set: { 'domainEventOutbox.$.attempts': 12, 'domainEventOutbox.$.lastError': 'PUBLISH_FAILED' } },
    );
    const replayRoute = '/users/admin/seller-applications/' + failedRace.record._id + '/events/' + failedRace.eventId + '/replay';
    const replayRace = await Promise.all([
      request(replayRoute, { method: 'POST', token: adminToken }),
      request(replayRoute, { method: 'POST', token: adminToken }),
    ]);
    assert.deepEqual(replayRace.map(response => response.status).sort(), [200, 409],
      'MongoDB CAS must allow exactly one concurrent HTTP replay request');
    const afterReplayRace = await applicationModel.findById(failedRace.record._id).lean();
    assert.equal(afterReplayRace.domainEventOutbox[0].replayCount, 1);
    assert.equal(afterReplayRace.domainEventOutbox[0].status, 'PUBLISHED');
    assert.equal(afterReplayRace.domainEventOutbox[0].eventId, failedRace.eventId);

    // The Domain Event dispatcher is Mongo-owned and must remain operable
    // during a Redis outage without taking a Redis lock.
    const redisRecovery = await createOutboxRecord();
    const proxyUrl = await startRedisProxy(redisUrl);
    const isolatedRedis = new Redis(proxyUrl, { maxRetriesPerRequest: 1, retryStrategy: () => 100 });
    const originalServiceRedis = sellerApplicationService.redis;
    try {
      await isolatedRedis.ping();
      sellerApplicationService.redis = isolatedRedis;
      setRedisProxyAvailable(false);
      await new Promise((resolve, reject) => {
        if (isolatedRedis.status !== 'ready') return resolve();
        isolatedRedis.once('reconnecting', resolve);
        setTimeout(() => reject(new Error('Redis client did not observe injected outage')), 5000);
      });
      assert.notEqual(isolatedRedis.status, 'ready');
      await runDispatcher();
      const afterRedisOutage = await applicationModel.findById(redisRecovery.record._id).lean();
      assert.equal(afterRedisOutage.domainEventOutbox[0].status, 'PUBLISHED',
        'durable Domain Event dispatch must not depend on Redis availability');
    } finally {
      setRedisProxyAvailable(true);
      sellerApplicationService.redis = originalServiceRedis;
      await waitForRedisRecovery(isolatedRedis);
      isolatedRedis.disconnect();
      await closeTcpServer(redisProxyServer, redisProxySockets);
      redisProxyServer = undefined;
    }
  } finally {
    applicationModel.findOne = originalFindOne;
    sellerApplicationService.model.findOne = originalServiceModelFindOne;
    sellerApplicationService.eventEmitter.emitAsync = originalEmitAsync;
    sellerApplicationService.dispatchDomainEventOutbox = originalDispatch;
    pausedCronJobs.forEach(job => job.start());
    await applicationModel.deleteMany({ _id: { $in: createdIds } });
  }
});

test('E2E durable consumer inbox deduplicates eventId atomically with MongoDB side effects', { skip: !enabled, timeout: 60000 }, async () => {
  await setupPromise;
  const inbox = app.select(DomainEventInboxModuleClass).get(MongoDomainEventInboxServiceClass);
  const effects = mongoConnection.collection('domain_event_inbox_test_effects');
  const consumerName = 'seller-application-inbox-e2e';
  const event = {
    eventId: randomUUID(),
    eventName: 'SellerApplicationLifecycleEvent',
    schemaVersion: 1,
    correlationId: randomUUID(),
  };
  const effectId = 'success:' + event.eventId;
  const eventIds = [event.eventId];
  const effectIds = [effectId, 'independent:' + event.eventId];

  try {
    let applied = 0;
    const first = await inbox.consume(consumerName, event, async session => {
      applied += 1;
      await effects.insertOne({ _id: effectId, eventId: event.eventId, appliedAt: new Date() }, { session });
    });
    assert.equal(first, 'PROCESSED');
    assert.equal(applied, 1);

    const duplicate = await inbox.consume(consumerName, event, async session => {
      applied += 1;
      await effects.insertOne({ _id: effectId, eventId: event.eventId, appliedAt: new Date() }, { session });
    });
    assert.equal(duplicate, 'DUPLICATE');
    await assert.rejects(() => inbox.consume(consumerName, {
      ...event, eventName: 'DifferentEventUsingSameId',
    }, async () => undefined), /DOMAIN_EVENT_IDENTITY_CONFLICT/,
    'reusing eventId for a different event envelope must be rejected');
    assert.equal(applied, 1, 'a redelivered event must not re-run the consumer callback');
    assert.equal(await effects.countDocuments({ _id: effectId }), 1);
    await assert.rejects(() => inbox.consume(consumerName + ':unrelated-duplicate', event, async session => {
      // This duplicate belongs to the consumer's business collection, not the
      // inbox unique key; it must remain a visible handler failure.
      await effects.insertOne({ _id: effectId, eventId: event.eventId }, { session });
    }), error => error?.code === 11000,
    'an unrelated business unique-key violation must not be mistaken for an inbox duplicate');

    // A failure after a local write must roll back both the write and inbox
    // receipt, allowing a later delivery to apply the effect exactly once.
    const retryEvent = { ...event, eventId: randomUUID() };
    eventIds.push(retryEvent.eventId);
    const retryEffectId = 'retry:' + retryEvent.eventId;
    effectIds.push(retryEffectId);
    await assert.rejects(() => inbox.consume(consumerName, retryEvent, async session => {
      await effects.insertOne({ _id: retryEffectId, eventId: retryEvent.eventId }, { session });
      throw new Error('injected consumer failure');
    }), /injected consumer failure/);
    assert.equal(await effects.countDocuments({ _id: retryEffectId }), 0,
      'failed consumer transaction must roll back its local side effect');
    const retried = await inbox.consume(consumerName, retryEvent, async session => {
      await effects.insertOne({ _id: retryEffectId, eventId: retryEvent.eventId }, { session });
    });
    assert.equal(retried, 'PROCESSED');
    assert.equal(await effects.countDocuments({ _id: retryEffectId }), 1);

    // Concurrent duplicate deliveries must contend on the unique
    // (consumerName,eventId) key and commit one local effect only.
    const raceEvent = { ...event, eventId: randomUUID() };
    eventIds.push(raceEvent.eventId);
    const raceEffectId = 'race:' + raceEvent.eventId;
    effectIds.push(raceEffectId);
    const raceResults = await Promise.all([
      inbox.consume(consumerName, raceEvent, async session => {
        await effects.insertOne({ _id: raceEffectId, eventId: raceEvent.eventId }, { session });
      }),
      inbox.consume(consumerName, raceEvent, async session => {
        await effects.insertOne({ _id: raceEffectId, eventId: raceEvent.eventId }, { session });
      }),
    ]);
    assert.deepEqual([...raceResults].sort(), ['DUPLICATE', 'PROCESSED']);
    assert.equal(await effects.countDocuments({ _id: raceEffectId }), 1,
      'concurrent redelivery must persist exactly one local effect');

    // The same event may be handled by distinct logical consumers, while each
    // consumer still receives a single durable application of that event.
    const secondConsumer = await inbox.consume(consumerName + ':independent', event, async session => {
      await effects.insertOne({ _id: 'independent:' + event.eventId, eventId: event.eventId }, { session });
    });
    assert.equal(secondConsumer, 'PROCESSED');
    assert.equal(await effects.countDocuments({ _id: 'independent:' + event.eventId }), 1);
  } finally {
    await effects.deleteMany({ eventId: { $in: eventIds } });
    await effects.deleteMany({ _id: { $in: effectIds } });
    await mongoConnection.collection('domain_event_inbox').deleteMany({
      consumerName: { $in: [consumerName, consumerName + ':independent'] },
      eventId: { $in: eventIds },
    });
  }
});

test('E2E Address create: lost HTTP response after Mongo commit is reconciled by the same Idempotency-Key', { timeout: 60000 }, async () => {
  assert.equal(enabled, true, 'mandatory Address response-loss E2E prerequisites must be configured; do not skip this test');
  await setupPromise;
  const ownerUserId = await createUser('USER', 'AddressResponseLoss', undefined, '+4915112345678');
  const token = signToken(ownerUserId, 'USER');
  const idempotencyKey = randomUUID();
  const payload = {
    label: 'E2E Home',
    location: {
      countryCode: 'DE',
      province: { name: 'Hamburg' },
      city: { name: 'Hamburg' },
    },
    details: { addressLine: 'Example Street 10' },
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  };
  const beforeCount = await addressModel.countDocuments({ ownerUserId }).exec();
  const beforeDrops = droppedAddressResponses;

  await assert.rejects(request('/addresses/v2', {
    method: 'POST',
    token,
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
      'X-E2E-Drop-Response': '1',
    },
    body: JSON.stringify(payload),
  }));

  assert.equal(droppedAddressResponses, beforeDrops + 1, 'the E2E transport fault must actually drop the response');
  assert.equal(droppedAddressResponseStatus, 201, `Address create must commit before the response is dropped; code=${droppedAddressResponseCode ?? 'none'}`);
  const committedReceipt = await addressModel.findOne({ ownerUserId, creationRequestId: idempotencyKey }).lean().exec();
  assert.ok(committedReceipt, 'the Address aggregate and idempotency receipt must have committed before the response was dropped');
  assert.equal(await addressModel.countDocuments({ ownerUserId }).exec(), beforeCount + 1);

  const retry = await request('/addresses/v2', {
    method: 'POST',
    token,
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  await expectStatus(retry, 201);
  const retryBody = await retry.json();
  assert.equal(retryBody.id, String(committedReceipt.aggregateId));
  assert.equal(retryBody.accessToken, undefined, 'the durable receipt must never cache an access token');
  assert.equal(await addressModel.countDocuments({ ownerUserId }).exec(), beforeCount + 1);
});

test('E2E Address bounded concurrent create and retry load preserves idempotency and latency budget', { timeout: 60000 }, async () => {
  assert.equal(enabled, true, 'mandatory Address load E2E prerequisites must be configured; do not skip this test');
  await setupPromise;
  const ownerUserId = await createUser('USER', 'AddressBoundedLoad', undefined, '+4915112345679');
  const token = signToken(ownerUserId, 'USER');
  const concurrency = 8;
  const operations = Array.from({ length: concurrency }, (_, index) => ({
    idempotencyKey: randomUUID(),
    payload: {
      label: `Load Home ${index + 1}`,
      location: {
        countryCode: 'DE',
        province: { name: 'Hamburg' },
        city: { name: 'Hamburg' },
      },
      details: { addressLine: `Load Test Street ${index + 1}` },
      postalCode: '20095',
      recipient: { sameAsBuyer: true },
    },
  }));
  const beforeCount = await addressModel.countDocuments({ ownerUserId }).exec();
  const startedAt = performance.now();

  const firstResults = await Promise.all(operations.map(async operation => {
    const requestStartedAt = performance.now();
    const response = await request('/addresses/v2', {
      method: 'POST',
      token,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': operation.idempotencyKey,
      },
      body: JSON.stringify(operation.payload),
    });
    await expectStatus(response, 201);
    const body = await response.json();
    return { id: body.id, durationMs: performance.now() - requestStartedAt };
  }));

  const sortedDurations = firstResults.map(result => result.durationMs).sort((left, right) => left - right);
  const p95Ms = sortedDurations[Math.ceil(sortedDurations.length * 0.95) - 1];
  const maxMs = sortedDurations[sortedDurations.length - 1];
  const totalElapsedMs = performance.now() - startedAt;
  assert.ok(p95Ms < 5000, `Address create p95 exceeded 5s under concurrency=${concurrency}: ${p95Ms}ms`);
  assert.ok(maxMs < 10000, `Address create max exceeded 10s under concurrency=${concurrency}: ${maxMs}ms`);
  assert.equal(new Set(firstResults.map(result => result.id)).size, concurrency);
  assert.equal(await addressModel.countDocuments({ ownerUserId }).exec(), beforeCount + concurrency);

  const retries = await Promise.all(operations.map(async (operation, index) => {
    const response = await request('/addresses/v2', {
      method: 'POST',
      token,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': operation.idempotencyKey,
      },
      body: JSON.stringify(operation.payload),
    });
    await expectStatus(response, 201);
    const body = await response.json();
    assert.equal(body.id, firstResults[index].id);
    return body.id;
  }));

  assert.equal(new Set(retries).size, concurrency);
  assert.equal(await addressModel.countDocuments({ ownerUserId }).exec(), beforeCount + concurrency);
  console.log('ADDRESS_E2E_BOUNDED_LOAD ' + JSON.stringify({
    concurrency,
    createCount: firstResults.length,
    retryCount: retries.length,
    p95Ms: Math.round(p95Ms),
    maxMs: Math.round(maxMs),
    totalElapsedMs: Math.round(totalElapsedMs),
    duplicateAggregates: 0,
  }));
});

test('E2E Address MongoDB outage returns a recoverable outcome and same-key retry converges exactly once', { timeout: 120000 }, async () => {
  assert.equal(enabled, true, 'mandatory Address MongoDB chaos prerequisites must be configured; do not skip this test');
  await setupPromise;
  const ownerUserId = await createUser('USER', 'AddressMongoChaos', undefined, '+4915112345680');
  const token = signToken(ownerUserId, 'USER');
  const idempotencyKey = randomUUID();
  const payload = {
    label: 'Mongo Recovery Home',
    location: {
      countryCode: 'DE',
      province: { name: 'Hamburg' },
      city: { name: 'Hamburg' },
    },
    details: { addressLine: 'Mongo Recovery Street 8' },
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  };
  const beforeCount = await addressModel.countDocuments({ ownerUserId }).exec();

  const resumeMongoCronJobs3 = await pauseMongoDependentCronJobs();
  setMongoProxyAvailable(false);
  try {
    const unavailable = await request('/addresses/v2', {
      method: 'POST',
      token,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    await expectStatus(unavailable, 503);
    const failure = await unavailable.json();
    // PCC's JWT guard is an earlier security boundary than Address. If the
    // shared Mongo proxy is unavailable, PCC may deny the request before the
    // Address application service is reached; that fail-closed 503 is valid.
    const addressUnavailable = [
      'ADDRESS_CREATE_OUTCOME_INDETERMINATE',
      'ADDRESS_PERSISTENCE_UNAVAILABLE',
      'SERVICE_UNAVAILABLE',
    ].includes(failure.code);
    const pccUnavailable = failure.statusCode === 503
      && typeof failure.message === 'string'
      && failure.message === 'PCC account-control service is unavailable';
    assert.ok(
      addressUnavailable || pccUnavailable,
      'MongoDB outage must fail closed at PCC or return a sanitized retryable Address outcome',
    );
    assert.equal(Object.hasOwn(failure, 'stack'), false, 'outage response must not expose a stack');
    assert.equal(Object.hasOwn(failure, 'cause'), false, 'outage response must not expose an internal cause');
  } finally {
    setMongoProxyAvailable(true);
    resumeMongoCronJobs3();
  }

  await waitForMongoRecovery(30000);
  const receiptAfterOutage = await addressModel.findOne({
    ownerUserId,
    creationRequestId: idempotencyKey,
  }).lean().exec();

  const recovered = await request('/addresses/v2', {
    method: 'POST',
    token,
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  await expectStatus(recovered, 201);
  const recoveredBody = await recovered.json();
  assert.ok(recoveredBody.id, 'same-key retry must return a durable Address identity');

  const durableReceipt = await addressModel.findOne({
    ownerUserId,
    creationRequestId: idempotencyKey,
  }).lean().exec();
  assert.ok(durableReceipt, 'successful recovery must leave the durable idempotency receipt');
  assert.equal(String(durableReceipt.aggregateId), recoveredBody.id);
  if (receiptAfterOutage) {
    assert.equal(String(receiptAfterOutage.aggregateId), recoveredBody.id,
      'a commit that preceded the dependency failure must be returned, not duplicated');
  }
  assert.equal(
    await addressModel.countDocuments({ ownerUserId }).exec(),
    beforeCount + 1,
    'outage plus recovery must converge to exactly one aggregate',
  );

  const secondRetry = await request('/addresses/v2', {
    method: 'POST',
    token,
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  await expectStatus(secondRetry, 201);
  assert.equal((await secondRetry.json()).id, recoveredBody.id);
  assert.equal(await addressModel.countDocuments({ ownerUserId }).exec(), beforeCount + 1);

  // Every aggregate route must fail closed while MongoDB is unreachable.
  // Run them concurrently so the fault window is shared and bounded.
  const resumeMongoCronJobs4 = await pauseMongoDependentCronJobs();
  setMongoProxyAvailable(false);
  let unavailableResponses;
  try {
    unavailableResponses = await Promise.all([
      request('/addresses/v2', { token }),
      request('/addresses/v2/' + recoveredBody.id, { token }),
      request('/addresses/v2/' + recoveredBody.id, {
        method: 'PATCH', token,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, label: 'Must Not Persist During Mongo Outage' }),
      }),
      request('/addresses/v2/' + recoveredBody.id + '/default', {
        method: 'POST', token,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1 }),
      }),
      request('/addresses/v2/' + recoveredBody.id + '?expectedVersion=1', {
        method: 'DELETE', token,
      }),
    ]);
    for (const response of unavailableResponses) {
      await expectStatus(response, 503);
      const failure = await response.json();
      const pccUnavailable = failure.statusCode === 503
        && failure.message === 'PCC account-control service is unavailable';
      if (pccUnavailable) {
        // The PCC JWT guard may reject before the Address controller runs.
        assert.equal(Object.hasOwn(failure, 'stack'), false);
        assert.equal(Object.hasOwn(failure, 'cause'), false);
      } else {
        assert.equal(failure.code, 'ADDRESS_PERSISTENCE_UNAVAILABLE');
        assert.equal(failure.retryCode, 'ADDRESS_CREATE_RETRY_SAME_KEY');
        assert.match(failure.message, /temporarily unavailable/i);
      }
    }
  } finally {
    setMongoProxyAvailable(true);
    resumeMongoCronJobs4();
  }

  await waitForMongoRecovery(30000);
  const afterReadAndMutationOutage = await addressModel.findOne({
    aggregateId: recoveredBody.id,
    ownerUserId,
  }).lean().exec();
  assert.ok(afterReadAndMutationOutage, 'Mongo outage must not remove the committed Address');
  assert.equal(String(afterReadAndMutationOutage.aggregateId), recoveredBody.id);
  assert.equal(afterReadAndMutationOutage.version, 1, 'failed update/default/delete requests must not mutate the aggregate');
  assert.equal(afterReadAndMutationOutage.label, 'Mongo Recovery Home');
  assert.equal(afterReadAndMutationOutage.deletedAt ?? null, null, 'failed delete must not mark the aggregate deleted');
  assert.equal(await addressModel.countDocuments({ ownerUserId }).exec(), beforeCount + 1);
});

test('E2E Address idempotency isolates owners and rejects same-owner payload mutation', { timeout: 60000 }, async () => {
  assert.equal(enabled, true, 'mandatory Address idempotency isolation prerequisites must be configured; do not skip this test');
  await setupPromise;
  const firstOwnerId = await createUser('USER', 'AddressIdempotencyOwnerA', undefined, '+4915112345681');
  const secondOwnerId = await createUser('USER', 'AddressIdempotencyOwnerB', undefined, '+4915112345682');
  const firstToken = signToken(firstOwnerId, 'USER');
  const secondToken = signToken(secondOwnerId, 'USER');
  const sharedKey = randomUUID();
  const makePayload = label => ({
    label,
    location: {
      countryCode: 'DE',
      province: { name: 'Hamburg' },
      city: { name: 'Hamburg' },
    },
    details: { addressLine: 'Idempotency Isolation Street 1' },
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  });

  const firstCreate = await request('/addresses/v2', {
    method: 'POST', token: firstToken,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sharedKey },
    body: JSON.stringify(makePayload('Owner A Home')),
  });
  await expectStatus(firstCreate, 201);
  const firstId = (await firstCreate.json()).id;

  const secondCreate = await request('/addresses/v2', {
    method: 'POST', token: secondToken,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sharedKey },
    body: JSON.stringify(makePayload('Owner B Home')),
  });
  await expectStatus(secondCreate, 201);
  const secondId = (await secondCreate.json()).id;
  assert.notEqual(firstId, secondId, 'identical keys owned by different users must not collide');

  const beforeMutationCount = await addressModel.countDocuments({ ownerUserId: firstOwnerId }).exec();
  const mutatedPayload = makePayload('Owner A Mutated Home');
  const conflict = await request('/addresses/v2', {
    method: 'POST', token: firstToken,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sharedKey },
    body: JSON.stringify(mutatedPayload),
  });
  await expectStatus(conflict, 409);
  const conflictBody = await conflict.json();
  assert.equal(conflictBody.code, 'ADDRESS_IDEMPOTENCY_KEY_REUSED');
  assert.equal(await addressModel.countDocuments({ ownerUserId: firstOwnerId }).exec(), beforeMutationCount);
  const originalRetry = await request('/addresses/v2', {
    method: 'POST', token: firstToken,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sharedKey },
    body: JSON.stringify(makePayload('Owner A Home')),
  });
  await expectStatus(originalRetry, 201);
  assert.equal((await originalRetry.json()).id, firstId);
});

test('E2E Address sustained concurrent soak preserves receipts and bounded latency', { timeout: 180000 }, async () => {
  assert.equal(enabled, true, 'mandatory Address soak prerequisites must be configured; do not skip this test');
  await setupPromise;
  const ownerUserId = await createUser('USER', 'AddressSoak', undefined, '+4915112345683');
  const token = signToken(ownerUserId, 'USER');
  const soakDurationMs = 60_000;
  const concurrency = 8;
  const beforeCount = await addressModel.countDocuments({ ownerUserId }).exec();
  const durations = [];
  const aggregateIds = new Set();
  const startedAt = performance.now();
  let round = 0;
  let totalCreates = 0;

  while (performance.now() - startedAt < soakDurationMs) {
    const batch = Array.from({ length: concurrency }, (_, index) => {
      const sequence = totalCreates + index + 1;
      return {
        idempotencyKey: randomUUID(),
        payload: {
          label: 'Soak Home ' + sequence,
          location: {
            countryCode: 'DE',
            province: { name: 'Hamburg' },
            city: { name: 'Hamburg' },
          },
          details: { addressLine: 'Soak Test Street ' + sequence },
          postalCode: '20095',
          recipient: { sameAsBuyer: true },
        },
      };
    });

    const results = await Promise.all(batch.map(async operation => {
      const requestStartedAt = performance.now();
      const response = await request('/addresses/v2', {
        method: 'POST',
        token,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': operation.idempotencyKey,
        },
        body: JSON.stringify(operation.payload),
      });
      await expectStatus(response, 201);
      const body = await response.json();
      durations.push(performance.now() - requestStartedAt);
      assert.ok(body.id, 'every accepted create must return an aggregate identity');
      return body.id;
    }));

    assert.equal(new Set(results).size, concurrency, 'each soak batch must create unique aggregate identities');
    for (const id of results) {
      assert.equal(aggregateIds.has(id), false, 'distinct create requests must never converge on one aggregate');
      aggregateIds.add(id);
    }

    const retries = await Promise.all(batch.map(async operation => {
      const response = await request('/addresses/v2', {
        method: 'POST',
        token,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': operation.idempotencyKey,
        },
        body: JSON.stringify(operation.payload),
      });
      await expectStatus(response, 201);
      return (await response.json()).id;
    }));
    assert.deepEqual(retries, results, 'same-key retries must converge to the original aggregate identities');

    totalCreates += concurrency;
    round += 1;
    if (round % 5 === 0) {
      assert.equal(
        await addressModel.countDocuments({ ownerUserId }).exec(),
        beforeCount + totalCreates,
        'durable aggregate count must match every completed soak batch',
      );
    }
  }

  const totalElapsedMs = performance.now() - startedAt;
  assert.ok(totalElapsedMs >= soakDurationMs, 'the sustained soak must run for the full configured duration');
  const finalCount = await addressModel.countDocuments({ ownerUserId }).exec();
  assert.equal(finalCount, beforeCount + totalCreates, 'every successful logical create must have exactly one durable aggregate');
  assert.equal(aggregateIds.size, totalCreates, 'all logical creates must retain distinct aggregate identities');

  const sorted = durations.sort((left, right) => left - right);
  const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1];
  const maxMs = sorted[sorted.length - 1];
  assert.ok(p95Ms < 5000, 'Address soak p95 exceeded 5s: ' + p95Ms + 'ms');
  assert.ok(maxMs < 10000, 'Address soak max exceeded 10s: ' + maxMs + 'ms');
  console.log('ADDRESS_E2E_SOAK ' + JSON.stringify({
    durationMs: Math.round(totalElapsedMs),
    rounds: round, concurrency, creates: totalCreates, retries: totalCreates,
    p95Ms: Math.round(p95Ms), maxMs: Math.round(maxMs),
    durableAggregates: finalCount - beforeCount,
    duplicateAggregates: 0,
  }));
});

test('E2E teardown closes app, Redis, ClamAV and private test storage', { skip: !enabled, timeout: 30_000 }, async () => {
  await setupPromise.catch(error => {
    console.error('[SELLER_E2E] setup did not complete successfully:', error);
  });
  await cleanup();
});
