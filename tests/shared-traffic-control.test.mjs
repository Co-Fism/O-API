import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { HttpException, HttpStatus } from '@nestjs/common';
import { TrafficControlUnavailableError } from '../src/Shared/TrafficControl/TrafficControl.types.ts';
import { TrafficControlEngine } from '../src/Shared/TrafficControl/TrafficControlEngine.service.ts';
import { TrafficControlPolicyRegistry } from '../src/Shared/TrafficControl/TrafficControlPolicyRegistry.service.ts';
import { TrafficControlRedisCounterStore } from '../src/Shared/TrafficControl/TrafficControlRedisCounterStore.service.ts';
import { TrafficControlTelemetry } from '../src/Shared/TrafficControl/TrafficControlTelemetry.service.ts';
import { formatTrafficControlStartupCode } from '../src/Shared/TrafficControl/TrafficControlResourceDiscovery.service.ts';
import { createTrafficControlAdmissionMiddleware } from '../src/Shared/TrafficControl/TrafficControlAdmission.middleware.ts';
import { buildRedisConnectionConfig } from '../src/Shared/Redis/RedisConnection.factory.ts';

function fakeRedis() {
  const values = new Map();
  const expiries = new Map();
  const redis = new EventEmitter();
  Object.assign(redis, {
    status: 'ready',
    disconnect() {},
    async eval(_script, keyCount, ...args) {
      const keys = args.slice(0, keyCount);
      const params = args.slice(keyCount);
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        const limit = Number(params[index * 2]);
        const current = values.get(key) ?? 0;
        if (current >= limit) return [0, expiries.get(key) ?? Number(params[index * 2 + 1]), index];
      }
      let retry = 0;
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        values.set(key, (values.get(key) ?? 0) + 1);
        expiries.set(key, Number(params[index * 2 + 1]));
        retry = Math.max(retry, expiries.get(key));
      }
      return [1, retry];
    },
  });
  return redis;
}

function createEngine(redis = fakeRedis(), registry = new TrafficControlPolicyRegistry()) {
  const store = new TrafficControlRedisCounterStore(redis);
  return { engine: new TrafficControlEngine(store, registry), registry, redis, store };
}

test('global policy applies across all module routes and rejects the request after its budget', async () => {
  const { engine } = createEngine();
  for (let index = 0; index < 10; index += 1) {
    await engine.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.10' });
  }
  await assert.rejects(
    () => engine.assertAllowed({ module: 'order', operation: 'read', ip: '192.0.2.10' }),
    error => error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
  );
});

test('server-scoped budgets are isolated by server identity', async () => {
  const redis = fakeRedis();
  const original = process.env.TRAFFIC_CONTROL_SERVER_ID;
  try {
    process.env.TRAFFIC_CONTROL_SERVER_ID = 'server-a';
    const serverA = createEngine(redis).engine;
    process.env.TRAFFIC_CONTROL_SERVER_ID = 'server-b';
    const serverB = createEngine(redis).engine;
    for (let index = 0; index < 10; index += 1) {
      await serverA.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.11' });
    }
    await assert.rejects(() => serverA.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.11' }), error => error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS);
    await serverB.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.11' });
  } finally {
    if (original === undefined) delete process.env.TRAFFIC_CONTROL_SERVER_ID;
    else process.env.TRAFFIC_CONTROL_SERVER_ID = original;
  }
});

test('storage outage fails closed and never falls back to process-local counters', async () => {
  const redis = fakeRedis();
  redis.status = 'reconnecting';
  const { engine } = createEngine(redis);
  await assert.rejects(
    () => engine.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.12' }),
    error => error instanceof TrafficControlUnavailableError && error.reason === 'redis_not_ready',
  );
});

test('Redis command failures and malformed decisions have separate failure classifications', async () => {
  const commandFailure = fakeRedis();
  commandFailure.eval = async () => { throw new Error('private Redis detail'); };
  const commandStore = createEngine(commandFailure).store;
  await assert.rejects(
    () => commandStore.consume([{ key: 'counter', limit: 1, windowMs: 1000 }]),
    error => error instanceof TrafficControlUnavailableError && error.reason === 'redis_command_failed',
  );

  const malformedResponse = fakeRedis();
  malformedResponse.eval = async () => ['not-a-decision', 'not-a-ttl'];
  const malformedStore = createEngine(malformedResponse).store;
  await assert.rejects(
    () => malformedStore.consume([{ key: 'counter', limit: 1, windowMs: 1000 }]),
    error => error instanceof TrafficControlUnavailableError && error.reason === 'redis_invalid_response',
  );
});

test('missing policies and missing actor identity are classified independently', async () => {
  const noPolicies = {
    getVersion: () => 1,
    resolve: () => [],
  };
  const noPolicyEngine = createEngine(fakeRedis(), noPolicies).engine;
  await assert.rejects(
    () => noPolicyEngine.consume({ module: 'address', operation: 'create' }),
    error => error instanceof TrafficControlUnavailableError && error.reason === 'policy_missing',
  );

  const actorPolicyRegistry = {
    getVersion: () => 1,
    resolve: () => [{
      id: 'actor-policy', module: '*', operation: '*', enabled: true,
      scope: 'server', subject: 'actor', windows: [{ limit: 5, windowMs: 1000 }],
    }],
  };
  const actorEngine = createEngine(fakeRedis(), actorPolicyRegistry).engine;
  await assert.rejects(
    () => actorEngine.consume({ module: 'address', operation: 'create' }),
    error => error instanceof TrafficControlUnavailableError && error.reason === 'actor_identity_missing',
  );
});

test('policy replacement preserves both server-scoped catch-all guardrails and optimistic versioning', () => {
  const registry = new TrafficControlPolicyRegistry();
  const defaults = createDefaultTrafficControlPolicies(registry.getResourceProfile());
  const version = registry.replacePolicies([...defaults, {
    id: 'address-create-extension-v1',
    module: 'address',
    operation: 'create',
    enabled: true,
    scope: 'server',
    subject: 'ip',
    windows: [{ limit: 3, windowMs: 60_000 }],
  }], 1);
  assert.equal(version, 2);
  const resolved = registry.resolve('address', 'create');
  assert.ok(resolved.some(policy => policy.id === 'default-http-per-ip'));
  assert.ok(resolved.some(policy => policy.id === 'default-http-total-server'));
  assert.ok(resolved.some(policy => policy.id === 'address-create-extension-v1'));
  assert.throws(() => registry.replacePolicies([], 1), /version conflict/i);
  assert.throws(() => registry.replacePolicies(
    defaults.filter(policy => policy.id !== 'default-http-total-server'), 2,
  ), /catch-all/i);
  assert.throws(() => registry.replacePolicies(
    defaults.filter(policy => policy.id !== 'default-http-per-ip'), 2,
  ), /catch-all/i);
});

test('invalid policy scope and subject values are rejected without weakening catch-all requirements', () => {
  const registry = new TrafficControlPolicyRegistry();
  const defaults = createDefaultTrafficControlPolicies(registry.getResourceProfile());
  const invalidScope = defaults.map(policy => policy.id === 'default-http-per-ip'
    ? { ...policy, scope: 'local' } : policy);
  const invalidSubject = defaults.map(policy => policy.id === 'default-http-per-ip'
    ? { ...policy, subject: 'tenant' } : policy);
  assert.throws(() => registry.replacePolicies(invalidScope, 1), /incomplete/i);
  assert.throws(() => registry.replacePolicies(invalidSubject, 1), /incomplete/i);
});

test('central middleware returns 429 without invoking the downstream pipeline', async () => {
  const telemetry = new TrafficControlTelemetry();
  let aggregatedRejections = 0;
  const middleware = createTrafficControlAdmissionMiddleware({
    async consume() { return { allowed: false, retryAfterMs: 2500, policyIds: ['global'], rejectedPolicyId: 'global' }; },
  }, telemetry, () => { aggregatedRejections += 1; });
  let nextCalled = false;
  const response = {
    headersSent: false,
    headers: {},
    statusCode: 0,
    body: undefined,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
  };
  middleware({ path: '/addresses', method: 'POST', ip: '192.0.2.20', socket: { remoteAddress: '192.0.2.20' } }, response, () => { nextCalled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(response.statusCode, 429);
  assert.equal(response.headers['Retry-After'], '3');
  assert.equal(nextCalled, false);
  assert.equal(telemetry.snapshot().address.rejected, 1);
  assert.deepEqual(telemetry.policyRejectionSnapshot(), { global: 1 });
  assert.equal(aggregatedRejections, 1, '429 must be sent to the aggregate logger exactly once');
});

test('central middleware fails closed with 503 when admission storage is unavailable', async () => {
  const telemetry = new TrafficControlTelemetry();
  const middleware = createTrafficControlAdmissionMiddleware({
    async consume() { throw new TrafficControlUnavailableError('redis_command_failed'); },
  }, telemetry);
  const response = {
    headersSent: false,
    statusCode: 0,
    body: undefined,
    setHeader() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
  };
  middleware({ path: '/orders', method: 'GET', ip: '192.0.2.21', socket: { remoteAddress: '192.0.2.21' } }, response, () => assert.fail('must not pass when admission is unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.code, 'TRAFFIC_CONTROL_REDIS_COMMAND_FAILED');
  assert.equal(telemetry.failureSnapshot().redis_command_failed, 1);
  assert.equal(telemetry.snapshot().other.unavailable, 1);
});

test('CORS and Helmet run before admission while body parsing stays behind it', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /bodyParser:\s*false/);
  assert.ok(main.indexOf('app.use(helmet(') < main.indexOf('app.use(createTrafficControlAdmissionMiddleware('));
  assert.ok(main.indexOf('app.enableCors(') < main.indexOf('app.use(createTrafficControlAdmissionMiddleware('));
  assert.ok(main.indexOf('app.use(createTrafficControlAdmissionMiddleware(') < main.indexOf('app.use(json('));
  assert.ok(main.indexOf('app.use(json(') < main.indexOf('app.use(urlencoded('));
});

test('central route classifier assigns dedicated identities to Address, Auth, Status, User and Seller routes', async () => {
  const contexts = [];
  const telemetry = new TrafficControlTelemetry();
  const middleware = createTrafficControlAdmissionMiddleware({
    async consume(context) {
      contexts.push(context);
      return { allowed: true, retryAfterMs: 0, policyIds: ['global'] };
    },
  }, telemetry);
  const makeResponse = () => ({
    headersSent: false,
    setHeader() { return this; },
    status() { return this; },
    json() { return this; },
  });
  const invoke = async (path, method = 'GET') => {
    let nextCalled = false;
    middleware({ path, method, ip: '192.0.2.30', socket: { remoteAddress: '192.0.2.30' } }, makeResponse(), () => { nextCalled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nextCalled, true);
  };
  await invoke('/master-products');
  await invoke('/master-product-tags');
  await invoke('/sellers/seller-123/products');
  await invoke('/users/me/seller-applications');
  await invoke('/users/me');
  await invoke('/users/admin/user-123/status-history');
  await invoke('/addresses/v2');
  await invoke('/Addresses/V2/507F1F77BCF86CD799439011/Default', 'POST');
  await invoke('/addresses/v2', 'HEAD');
  await invoke('/addresses/v2', 'OPTIONS');
  await invoke('/auth/otp/request', 'POST');
  await invoke('/status', 'GET');
  assert.deepEqual(contexts.map(context => context.module), ['other', 'other', 'seller', 'seller', 'user', 'user', 'address', 'address', 'address', 'address', 'auth', 'status']);
  assert.equal(contexts[5].module, 'user');
  assert.equal(contexts[5].operation, 'read');
  assert.equal(contexts[5].route, '/users/admin/user-123/status-history');
  assert.equal(contexts[6].module, 'address');
  assert.equal(contexts[6].operation, 'read');
  assert.equal(contexts[7].operation, 'update');
  assert.equal(contexts[7].route, '/addresses/v2/507f1f77bcf86cd799439011/default');
  assert.equal(contexts[8].method, 'GET', 'HEAD must share the GET route budget used by Express');
  assert.equal(contexts[8].operation, 'read');
  assert.equal(contexts[9].method, 'OPTIONS', 'non-preflight OPTIONS reaching admission must not bypass rate limits');
  assert.equal(contexts[9].operation, 'read');
  assert.equal(contexts[10].module, 'auth');
  assert.equal(contexts[11].module, 'status');
  assert.equal(telemetry.snapshot().seller.allowed, 2);
});

test('PCC governance contracts are explicit and do not duplicate user roles or permissions', () => {
  const source = readFileSync(new URL('../src/Shared/TrafficControl/TrafficControl.types.ts', import.meta.url), 'utf8');
  assert.match(source, /interface TrafficControlPolicyManagementPort/);
  assert.match(source, /interface TrafficControlPolicyAuthorizationPort/);
  assert.match(source, /interface TrafficControlGovernanceContext/);
  assert.match(source, /readSnapshot\(context: TrafficControlGovernanceContext\)/);
  assert.match(source, /TrafficControlGovernanceAction/);
  assert.doesNotMatch(source, /enum (?:UserRole|AdminLevel)|interface (?:Role|Permission)/);
});

test('Traffic Control is isolated from MongoDB and the shared business Redis module', () => {
  const moduleSource = readFileSync(new URL('../src/Shared/TrafficControl/TrafficControl.module.ts', import.meta.url), 'utf8');
  const redisModule = readFileSync(new URL('../src/Shared/Redis/Redis.module.ts', import.meta.url), 'utf8');
  const registrySource = readFileSync(new URL('../src/Shared/TrafficControl/TrafficControlPolicyRegistry.service.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(moduleSource, /MongooseModule|MongoRepository|RedisModule/);
  assert.match(moduleSource, /TrafficControlRedisCounterStore/);
  assert.match(moduleSource, /TRAFFIC_CONTROL_POLICY_SOURCE/);
  assert.doesNotMatch(moduleSource, /APP_GUARD|TrafficControlHttpGuard/);
  assert.doesNotMatch(redisModule, /TRAFFIC_CONTROL_REDIS_CLIENT/);
  assert.doesNotMatch(moduleSource, /exports:\s*\[[^\]]*TrafficControlPolicyRegistry/);
  assert.match(registrySource, /@Inject\(TrafficControlResourceDiscovery\)/);
});

test('internal module operations use the same central engine', async () => {
  let invoked = false;
  const { engine } = createEngine();
  const result = await engine.execute(
    { module: 'order', operation: 'create', actorId: 'user-1', ip: '192.0.2.13' },
    async () => { invoked = true; return 'created'; },
  );
  assert.equal(result, 'created');
  assert.equal(invoked, true);
});


test('Redis Lua script is sent with real line breaks, not escaped newline text', async () => {
  let receivedScript;
  const redis = fakeRedis();
  redis.eval = async script => {
    receivedScript = script;
    return [1, 1000];
  };
  const store = createEngine(redis).store;
  await store.consume([{ key: 'counter', limit: 2, windowMs: 1000 }]);
  assert.match(receivedScript, /\n/);
  assert.doesNotMatch(receivedScript, /\\n/);
});

import { createDefaultTrafficControlPolicies, routePatternMatches, normalizeTrafficControlPath } from '../src/Shared/TrafficControl/TrafficControl.route-policies.ts';
import { TrafficControlResourceDiscovery, parseCpuSet } from '../src/Shared/TrafficControl/TrafficControlResourceDiscovery.service.ts';
import { analyzeTrafficControlCapacity } from '../src/Shared/TrafficControl/TrafficControlCapacityCalibration.ts';

test('route policy catalog distinguishes methods, parameterized paths, and aggregate budgets', () => {
  const profile = new TrafficControlResourceDiscovery().discover();
  const policies = createDefaultTrafficControlPolicies(profile);
  const registry = new TrafficControlPolicyRegistry();
  const catchAllPerIp = policies.find(policy => policy.id === 'default-http-per-ip');
  const catchAllServer = policies.find(policy => policy.id === 'default-http-total-server');
  assert.deepEqual(catchAllPerIp.windows, [
    { limit: 10, windowMs: 1_000 },
    { limit: 100, windowMs: 60_000 },
    { limit: 1_000, windowMs: 3_600_000 },
  ], 'the production per-IP catch-all must retain its exact budgets');
  assert.deepEqual(catchAllServer.windows, [
    { limit: 100 * profile.capacityFactor, windowMs: 1_000 },
    { limit: 3_000 * profile.capacityFactor, windowMs: 60_000 },
  ], 'the production server catch-all must retain its resource-scaled budgets');
  const addressCreateIp = policies.find(policy => policy.method === 'POST' && policy.route === '/addresses/v2' && policy.subject === 'ip');
  const addressCreateServer = policies.find(policy => policy.method === 'POST' && policy.route === '/addresses/v2' && policy.subject === 'server');
  const statusHistoryIp = policies.find(policy =>
    policy.method === 'GET' && policy.route === '/users/admin/:id/status-history' && policy.subject === 'ip');
  assert.ok(statusHistoryIp, 'PCC account status history must have a dedicated per-IP admission policy');
  assert.ok(statusHistoryIp.windows.some(window => window.windowMs === 60_000 && window.limit === 10),
    'status history must retain the previous 10-per-minute per-IP budget');

  assert.deepEqual(addressCreateIp.windows, [
    { limit: 1, windowMs: 1_000 },
    { limit: 8, windowMs: 60_000 },
  ]);
  assert.deepEqual(addressCreateServer.windows, [
    { limit: 5, windowMs: 1_000 },
    { limit: 150, windowMs: 60_000 },
  ]);
  assert.equal(routePatternMatches('/addresses/v2/:id', '/addresses/v2/507f1f77bcf86cd799439011'), true);
  assert.equal(routePatternMatches('/addresses/v2/:id', '/addresses/v2/507f1f77bcf86cd799439011/default'), false);
  assert.equal(routePatternMatches('/addresses/v2/default', '/Addresses/V2/Default'), true);
  assert.equal(normalizeTrafficControlPath('/api/v1/ADDRESSES/V2/ABC'), '/addresses/v2/abc');
  const addressDefaultPolicies = registry.resolve(
    'address', 'update', 'POST', '/addresses/v2/507f1f77bcf86cd799439011/default',
  );
  assert.ok(addressDefaultPolicies.some(policy => policy.id === 'route-post--addresses-v2-id-default-ip'));
  assert.ok(addressDefaultPolicies.some(policy => policy.id === 'route-post--addresses-v2-id-default-aggregate'));
  const addressCreate = policies.filter(policy => policy.method === 'POST' && policy.route === '/addresses/v2');
  assert.equal(addressCreate.length, 2);
  assert.deepEqual(addressCreate.map(policy => policy.subject).sort(), ['ip', 'server']);
  const userRead = policies.filter(policy => policy.method === 'GET' && policy.route === '/users/me');
  assert.equal(userRead.length, 2);
  assert.ok(addressCreate.find(policy => policy.subject === 'server').windows[0].limit <
    userRead.find(policy => policy.subject === 'server').windows[0].limit);
  const routeModules = new Set(policies.filter(policy => policy.route !== '*').map(policy => policy.module));
  assert.deepEqual([...routeModules].sort(), ['address', 'auth', 'seller', 'status', 'user']);
  const sellerApplication = registry.resolve('seller', 'create', 'POST', '/users/me/seller-applications');
  assert.ok(sellerApplication.some(policy => policy.id.includes('seller-applications')));
  const unsupported = registry.resolve('other', 'read', 'GET', '/master-products');
  assert.deepEqual(unsupported.map(policy => policy.id).sort(), ['default-http-per-ip', 'default-http-total-server']);
  const small = createDefaultTrafficControlPolicies({ ...profile, capacityFactor: 1 });
  const large = createDefaultTrafficControlPolicies({ ...profile, capacityFactor: 8 });
  const globalBudget = list => list.find(policy => policy.method === 'POST' && policy.route === '/addresses/v2' && policy.subject === 'server').windows[0].limit;
  assert.equal(globalBudget(small), globalBudget(large));
  assert.ok(large.find(policy => policy.id === 'default-http-total-server').windows[0].limit >
    small.find(policy => policy.id === 'default-http-total-server').windows[0].limit);
  assert.ok(registry.getResourceProfile().capacityFactor >= 1);
});


test('every implemented Address v2 endpoint has both dedicated IP and aggregate policies', () => {
  const policies = createDefaultTrafficControlPolicies(new TrafficControlResourceDiscovery().discover());
  const expectedRoutes = [
    ['POST', '/addresses/v2', 'create'],
    ['GET', '/addresses/v2', 'read'],
    ['GET', '/addresses/v2/default', 'read'],
    ['GET', '/addresses/v2/:id', 'read'],
    ['PATCH', '/addresses/v2/:id', 'update'],
    ['POST', '/addresses/v2/:id/default', 'update'],
    ['DELETE', '/addresses/v2/:id', 'delete'],
  ];
  for (const [method, route, operation] of expectedRoutes) {
    const matches = policies.filter(policy =>
      policy.module === 'address' && policy.method === method &&
      policy.route === route && policy.operation === operation,
    );
    assert.equal(matches.length, 2, method + ' ' + route + ' must have exactly two dedicated policies');
    assert.deepEqual(matches.map(policy => policy.subject).sort(), ['ip', 'server']);
  }
});

test('central policies preserve all former Auth, User, Seller and Monitoring throttle budgets', () => {
  const policies = createDefaultTrafficControlPolicies(new TrafficControlResourceDiscovery().discover());
  const expected = [
    ['auth', 'POST', '/auth/otp/request', 'create', 3],
    ['auth', 'POST', '/auth/otp/verify', 'create', 5],
    ['user', 'GET', '/users/me', 'read', 20],
    ['user', 'POST', '/users/register-customer', 'create', 5],
    ['user', 'POST', '/users/login/email-password', 'create', 5],
    ['user', 'POST', '/users/login/phone-password', 'create', 5],
    ['user', 'POST', '/users/login/username-password', 'create', 5],
    ['user', 'POST', '/users/login/check-identifier', 'create', 5],
    ['user', 'PATCH', '/users/admin/:id/promote', 'update', 5],
    ['user', 'PATCH', '/users/me', 'update', 10],
    ['user', 'PATCH', '/users/me/full-name', 'update', 5],
    ['user', 'POST', '/users/me/email/verification/otp', 'create', 3],
    ['user', 'PATCH', '/users/me/email', 'update', 5],
    ['user', 'POST', '/users/me/password/otp', 'create', 3],
    ['user', 'PUT', '/users/me/password', 'update', 5],
    ['user', 'DELETE', '/users/admin/:id/password', 'delete', 5],
    ['user', 'PATCH', '/users/me/password', 'update', 5],
    ['user', 'PATCH', '/users/:id/status', 'update', 10],
    ['user', 'PATCH', '/users/admin/:id/block', 'update', 10],
    ['user', 'PATCH', '/users/admin/:id/level', 'update', 5],
    ['user', 'PATCH', '/users/admin/:id/unblock', 'update', 10],
    ['user', 'PATCH', '/users/admin/:id/role', 'update', 10],
    ['seller', 'POST', '/users/me/seller-applications', 'create', 5],
    ['seller', 'DELETE', '/users/me/seller-applications/:applicationId', 'delete', 2],
    ['seller', 'POST', '/users/me/seller-applications/:applicationId/contact-otp', 'create', 3],
    ['seller', 'POST', '/users/me/seller-applications/:applicationId/submit', 'create', 3],
    ['seller', 'POST', '/users/me/seller-activation/request-otp', 'create', 3],
    ['seller', 'POST', '/users/me/seller-activation/complete', 'create', 3],
    ['seller', 'GET', '/users/admin/seller-applications/reviewers', 'read', 20],
    ['seller', 'GET', '/users/admin/seller-applications/queue', 'read', 30],
    ['seller', 'GET', '/users/admin/seller-applications/reviewer-performance', 'read', 10],
    ['seller', 'GET', '/users/admin/seller-applications/alerts', 'read', 20],
    ['seller', 'POST', '/users/admin/seller-applications/:applicationId/assign', 'create', 10],
    ['seller', 'POST', '/users/admin/seller-applications/:applicationId/events/:eventId/replay', 'create', 3],
    ['seller', 'GET', '/users/admin/seller-applications/:applicationId/history', 'read', 20],
    ['seller', 'POST', '/users/me/seller-applications/:applicationId/documents', 'create', 5],
    ['seller', 'PATCH', '/users/me/seller-applications/:applicationId/documents/:documentId/preview', 'update', 3],
    ['status', 'GET', '/status', 'read', 3, 10],
    ['status', 'GET', '/status/metrics/history', 'read', 2, 3, 10],
    ['status', 'GET', '/status/metrics/load-test-sample', 'read', 90, 900, 3000],
    ['status', 'GET', '/status/metrics', 'read', 5, 10],
  ];
  for (const [moduleName, method, route, operation, perMinute, perHour, perDay] of expected) {
    const perIp = policies.find(policy =>
      policy.module === moduleName && policy.method === method && policy.route === route &&
      policy.operation === operation && policy.subject === 'ip',
    );
    assert.ok(perIp, method + ' ' + route + ' is missing its per-IP policy');
    assert.equal(perIp.windows.find(window => window.windowMs === 60_000)?.limit, perMinute,
      method + ' ' + route + ' must preserve its former per-minute limit');
    if (perHour !== undefined) {
      assert.equal(perIp.windows.find(window => window.windowMs === 3_600_000)?.limit, perHour,
        method + ' ' + route + ' must preserve its former hourly limit');
    }
    if (perDay !== undefined) {
      assert.equal(perIp.windows.find(window => window.windowMs === 86_400_000)?.limit, perDay,
        method + ' ' + route + ' must preserve its former daily limit');
    }
    assert.ok(policies.some(policy =>
      policy.module === moduleName && policy.method === method && policy.route === route &&
      policy.operation === operation && policy.subject === 'server',
    ), method + ' ' + route + ' is missing its aggregate policy');
  }
});

test('CPU set discovery parses sparse ranges and rejects malformed or unsafe values', () => {
  assert.equal(parseCpuSet('0-3,6,8-9'), 7);
  assert.equal(parseCpuSet('2,2,3'), 2);
  assert.equal(parseCpuSet(''), 0);
  assert.equal(parseCpuSet('0-4,not-a-cpu'), 0);
  assert.equal(parseCpuSet('4-2'), 0);
  assert.equal(parseCpuSet('0-99999'), 0);
});

test('resource profile is bounded and exposes only host/container capacity measurements', () => {
  const profile = new TrafficControlResourceDiscovery().discover();
  assert.ok(profile.cpuCores > 0);
  assert.ok(profile.memoryLimitBytes > 0);
  assert.ok(profile.memoryAvailableBytes >= 0);
  assert.ok(profile.diskAvailableBytes >= 0);
  assert.ok(profile.capacityFactor >= 1 && profile.capacityFactor <= 8);
  assert.ok(['container-cgroup', 'host-fallback'].includes(profile.source));
});

test('operational snapshot exposes resource profile and active policy budgets without identifiers', () => {
  const registry = new TrafficControlPolicyRegistry();
  const snapshot = registry.getOperationalSnapshot();
  assert.equal(snapshot.version, registry.getVersion());
  assert.equal(snapshot.policyCount, snapshot.policies.length);
  assert.ok(snapshot.resourceProfile.cpuCores > 0);
  assert.ok(snapshot.policies.some(policy => policy.id === 'default-http-total-server'));
  assert.ok(snapshot.policies.every(policy => Array.isArray(policy.windows) && policy.windows.length > 0));
  assert.doesNotMatch(JSON.stringify(snapshot), /192\\.0\\.2\\.|actorId|userId|token/i);
});


test('real Redis enforces atomic shared quotas across independent engines and expires counters', async () => {
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  const redisA = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const redisB = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const originalServerId = process.env.TRAFFIC_CONTROL_SERVER_ID;
  try {
    await Promise.all([redisA.connect(), redisB.connect()]);
    const sharedPolicyId = `integration-shared-${randomUUID().replaceAll('-', '')}`;
    const sharedPolicy = {
      id: sharedPolicyId, module: 'integration', operation: 'read', method: 'GET',
      route: '/traffic-control-integration', enabled: true, scope: 'global', subject: 'ip',
      windows: [{ limit: 7, windowMs: 400 }],
    };
    const source = { resolve: () => [sharedPolicy] };
    const engineA = new TrafficControlEngine(new TrafficControlRedisCounterStore(redisA), source);
    const engineB = new TrafficControlEngine(new TrafficControlRedisCounterStore(redisB), source);
    const context = {
      module: 'integration', operation: 'read', method: 'GET',
      route: '/traffic-control-integration', ip: '198.51.100.77',
    };
    const decisions = await Promise.all(Array.from({ length: 40 }, (_, index) =>
      (index % 2 === 0 ? engineA : engineB).consume(context)));
    assert.equal(decisions.filter(decision => decision.allowed).length, 7,
      'concurrent requests across two Redis clients must share one atomic quota');
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal((await engineB.consume(context)).allowed, true,
      'the Redis counter must become available again after its actual TTL expires');

    const staleCounterKey = `oapi:traffic:v1:stale-no-ttl-${randomUUID()}:1000`;
    await redisA.set(staleCounterKey, '1');
    const repaired = await new TrafficControlRedisCounterStore(redisA).consume([
      { key: staleCounterKey, limit: 1, windowMs: 1_000 },
    ]);
    assert.equal(repaired.allowed, false);
    assert.ok(await redisA.pttl(staleCounterKey) > 0,
      'a counter without expiry must be repaired rather than permanently blocking its quota');
    await redisA.del(staleCounterKey);

    const serverPolicy = {
      ...sharedPolicy,
      id: `integration-server-${randomUUID().replaceAll('-', '')}`,
      scope: 'server',
      subject: 'server',
      windows: [{ limit: 1, windowMs: 1_000 }],
    };
    const serverSource = { resolve: () => [serverPolicy] };
    process.env.TRAFFIC_CONTROL_SERVER_ID = 'integration-server-a';
    const serverA = new TrafficControlEngine(new TrafficControlRedisCounterStore(redisA), serverSource);
    process.env.TRAFFIC_CONTROL_SERVER_ID = 'integration-server-b';
    const serverB = new TrafficControlEngine(new TrafficControlRedisCounterStore(redisB), serverSource);
    assert.equal((await serverA.consume(context)).allowed, true);
    assert.equal((await serverA.consume(context)).allowed, false);
    assert.equal((await serverB.consume(context)).allowed, true,
      'server-scoped quotas must remain independent across server identities');
  } finally {
    if (originalServerId === undefined) delete process.env.TRAFFIC_CONTROL_SERVER_ID;
    else process.env.TRAFFIC_CONTROL_SERVER_ID = originalServerId;
    await Promise.allSettled([redisA.quit(), redisB.quit()]);
  }
});


test('offline capacity calibration finds the first saturation knee and keeps headroom', () => {
  const baseline = {
    errorRate: 0,
    throttledRate: 0,
    cpuUtilizationPercent: 45,
    memoryUtilizationPercent: 50,
    eventLoopLagP95Ms: 8,
    mongoP95LatencyMs: 20,
    redisP95LatencyMs: 4,
  };
  const result = analyzeTrafficControlCapacity([
    { ...baseline, concurrency: 10, throughputRps: 100, p95LatencyMs: 60 },
    { ...baseline, concurrency: 20, throughputRps: 190, p95LatencyMs: 90 },
    { ...baseline, concurrency: 30, throughputRps: 230, p95LatencyMs: 620 },
    { ...baseline, concurrency: 40, throughputRps: 235, p95LatencyMs: 900 },
  ]);
  assert.equal(result.status, 'saturation-observed');
  assert.equal(result.saturationConcurrency, 30);
  assert.equal(result.sustainableThroughputRps, 190);
  assert.equal(result.recommendedThroughputRps, 123);
  assert.deepEqual(result.limitingSignals, ['maxP95LatencyMs']);
});

test('offline capacity calibration never invents a recommendation without an observed saturation knee', () => {
  const baseline = {
    errorRate: 0,
    throttledRate: 0,
    cpuUtilizationPercent: 40,
    memoryUtilizationPercent: 45,
    eventLoopLagP95Ms: 5,
    mongoP95LatencyMs: 15,
    redisP95LatencyMs: 3,
  };
  const result = analyzeTrafficControlCapacity([
    { ...baseline, concurrency: 5, throughputRps: 50, p95LatencyMs: 40 },
    { ...baseline, concurrency: 10, throughputRps: 95, p95LatencyMs: 55 },
    { ...baseline, concurrency: 20, throughputRps: 180, p95LatencyMs: 70 },
  ]);
  assert.equal(result.status, 'no-saturation-observed');
  assert.equal(result.recommendedThroughputRps, null);
  assert.equal(result.saturationConcurrency, null);
});

test('offline capacity calibration rejects unordered samples and unsafe headroom', () => {
  const baseline = {
    errorRate: 0,
    throttledRate: 0,
    cpuUtilizationPercent: 40,
    memoryUtilizationPercent: 45,
    eventLoopLagP95Ms: 5,
    mongoP95LatencyMs: 15,
    redisP95LatencyMs: 3,
    p95LatencyMs: 40,
    throughputRps: 50,
  };
  assert.throws(() => analyzeTrafficControlCapacity([
    { ...baseline, concurrency: 10 },
    { ...baseline, concurrency: 10 },
    { ...baseline, concurrency: 20 },
  ]), /ordered by increasing concurrency/i);
  assert.throws(() => analyzeTrafficControlCapacity([
    { ...baseline, concurrency: 10 },
    { ...baseline, concurrency: 20 },
    { ...baseline, concurrency: 30 },
  ], { headroomFactor: 1 }), /headroom/i);
});


test('startup signature reports detected resources and only marks healthy after Redis and policies pass', () => {
  const profile = {
    cpuCores: 16,
    memoryLimitBytes: 8 * 1024 ** 3,
    memoryAvailableBytes: 6 * 1024 ** 3,
    diskAvailableBytes: 30 * 1024 ** 3,
    capacityFactor: 3,
    detectedAt: '2026-12-19T00:00:00.000Z',
    source: 'container-cgroup',
  };
  assert.equal(formatTrafficControlStartupCode(profile, true, 13), '16C8GBM30GBD-NETNA-R1-P13-OK');
  assert.equal(formatTrafficControlStartupCode(profile, false, 13), '16C8GBM30GBD-NETNA-R0-P13-DEGRADED');
  assert.equal(formatTrafficControlStartupCode(profile, true, 0), '16C8GBM30GBD-NETNA-R1-P0-DEGRADED');
});


test('capacity calibration treats Traffic Control 429 responses as policy saturation, not server throughput', () => {
  const baseline = {
    errorRate: 0,
    throttledRate: 0,
    cpuUtilizationPercent: 40,
    memoryUtilizationPercent: 45,
    eventLoopLagP95Ms: 5,
    mongoP95LatencyMs: 15,
    redisP95LatencyMs: 3,
  };
  const result = analyzeTrafficControlCapacity([
    { ...baseline, concurrency: 5, throughputRps: 45, p95LatencyMs: 40 },
    { ...baseline, throttledRate: 0.12, concurrency: 10, throughputRps: 90, p95LatencyMs: 55 },
    { ...baseline, throttledRate: 0.2, concurrency: 20, throughputRps: 150, p95LatencyMs: 70 },
  ]);
  assert.equal(result.status, 'saturation-observed');
  assert.equal(result.saturationConcurrency, 10);
  assert.equal(result.sustainableThroughputRps, 45);
  assert.deepEqual(result.limitingSignals, ['maxThrottledRate']);
});

test('legacy Nest throttler bypass flag cannot bypass central Traffic Control admission', async () => {
  const previousFlag = process.env.THROTTLE_DISABLE_FOR_LOADTEST;
  const previousEnvironment = process.env.NODE_ENV;
  process.env.THROTTLE_DISABLE_FOR_LOADTEST = 'true';
  process.env.NODE_ENV = 'development';
  try {
    let consumed = false;
    const telemetry = new TrafficControlTelemetry();
    const middleware = createTrafficControlAdmissionMiddleware({
      async consume() {
        consumed = true;
        return { allowed: false, retryAfterMs: 1000, policyIds: ['catch-all'] };
      },
    }, telemetry);
    const response = {
      headersSent: false,
      statusCode: 0,
      setHeader() { return this; },
      status(code) { this.statusCode = code; return this; },
      json() { this.headersSent = true; return this; },
    };
    middleware({ path: '/addresses/v2', method: 'GET', ip: '192.0.2.31', socket: { remoteAddress: '192.0.2.31' } }, response, () => {
      assert.fail('central admission must not be bypassed by the Nest throttler test flag');
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(consumed, true);
    assert.equal(response.statusCode, 429);
  } finally {
    if (previousFlag === undefined) delete process.env.THROTTLE_DISABLE_FOR_LOADTEST;
    else process.env.THROTTLE_DISABLE_FOR_LOADTEST = previousFlag;
    if (previousEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnvironment;
  }
});


test('Redis rejection returns the zero-based index of the first exhausted counter', async () => {
  const redis = fakeRedis();
  redis.eval = async () => [0, 1500, 1];
  const decision = await createEngine(redis).store.consume([
    { key: 'first-policy', limit: 1, windowMs: 1000 },
    { key: 'second-policy', limit: 2, windowMs: 60000 },
  ]);
  assert.equal(decision.allowed, false);
  assert.equal(decision.retryAfterMs, 1500);
  assert.equal(decision.rejectedCounterIndex, 1);
});

test('engine maps a rejected counter index to its policy ID', async () => {
  const source = {
    getVersion: () => 1,
    resolve: () => [
      { id: 'catchall-ip', module: '*', operation: '*', method: '*', route: '*', enabled: true, scope: 'server', subject: 'ip', windows: [{ limit: 1, windowMs: 1000 }] },
      { id: 'route-read-ip', module: 'address', operation: 'read', method: 'GET', route: '/addresses/v2', enabled: true, scope: 'global', subject: 'ip', windows: [{ limit: 1, windowMs: 1000 }] },
    ],
  };
  const engine = new TrafficControlEngine({
    async consume() { return { allowed: false, retryAfterMs: 1000, rejectedCounterIndex: 1 }; },
  }, source);
  const decision = await engine.consume({ module: 'address', operation: 'read', method: 'GET', route: '/addresses/v2', ip: '192.0.2.77' });
  assert.equal(decision.rejectedPolicyId, 'route-read-ip');
});

test('policy rejection telemetry validates IDs and caps its cardinality', () => {
  const telemetry = new TrafficControlTelemetry();
  telemetry.recordPolicyRejection('route-get-addresses-v2-ip');
  telemetry.recordPolicyRejection('route-get-addresses-v2-ip');
  telemetry.recordPolicyRejection('../attacker-controlled');
  assert.deepEqual(telemetry.policyRejectionSnapshot(), { 'route-get-addresses-v2-ip': 2 });
});


test('shared Redis connection config supports TLS URLs and ACL credentials for production critical clients', () => {
  const config = buildRedisConnectionConfig({
    NODE_ENV: 'production',
    REDIS_URL: 'rediss://traffic-user:encoded%3Asecret@redis.example.net:6380/0',
  }, { profile: 'critical' });
  assert.equal(config.endpoint, '***redis.example.net:6380/0');
  assert.ok(!config.endpoint?.includes('traffic-user'));
  assert.ok(!config.endpoint?.includes('encoded%3Asecret'));
  assert.equal(config.options.username, 'traffic-user');
  assert.equal(config.options.password, 'encoded:secret');
  assert.equal(config.options.enableOfflineQueue, false);
  assert.equal(config.options.autoResendUnfulfilledCommands, false);
  assert.equal(config.options.maxRetriesPerRequest, 1);
  assert.equal(config.options.connectTimeout, 5000);
  assert.equal(config.options.commandTimeout, 3000);
  assert.equal(config.options.retryStrategy(2), 500);
});

test('shared Redis connection config preserves local host/port compatibility outside production', () => {
  const config = buildRedisConnectionConfig({
    NODE_ENV: 'development',
    REDIS_HOST: 'redis-local',
    REDIS_PORT: '6381',
  }, { profile: 'critical' });
  assert.equal(config.endpoint, undefined);
  assert.equal(config.options.host, 'redis-local');
  assert.equal(config.options.port, 6381);
});

test('shared Redis connection config rejects plaintext and unauthenticated production endpoints', () => {
  assert.throws(() => buildRedisConnectionConfig({
    NODE_ENV: 'production',
    REDIS_URL: 'redis://user:secret@redis.example.net:6379/0',
  }), /rediss:\/\//i);
  assert.throws(() => buildRedisConnectionConfig({
    NODE_ENV: 'production',
    REDIS_URL: 'rediss://redis.example.net:6380/0',
  }), /authentication credentials/i);
  assert.throws(() => buildRedisConnectionConfig({
    NODE_ENV: 'production',
    REDIS_HOST: 'redis.example.net',
    REDIS_PORT: '6379',
  }), /REDIS_URL/i);
});

test('shared Redis connection config rejects invalid endpoints and CA misuse', () => {
  assert.throws(() => buildRedisConnectionConfig({
    NODE_ENV: 'development',
    REDIS_URL: 'http://redis.example.net',
  }), /redis:\/\/ or rediss:\/\//i);
  assert.throws(() => buildRedisConnectionConfig({
    NODE_ENV: 'development',
    REDIS_TLS_CA_FILE: '/run/secrets/redis-ca.pem',
  }), /requires REDIS_URL/i);
  assert.throws(() => buildRedisConnectionConfig({
    NODE_ENV: 'development',
    REDIS_URL: 'rediss://redis.example.net:6380',
    REDIS_TLS_CA_FILE: 'relative/redis-ca.pem',
  }), /absolute path/i);
});
