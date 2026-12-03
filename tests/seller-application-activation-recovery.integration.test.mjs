import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';
import { SellerApplicationStatus } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationStatus.enum.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const redisUrl = process.env.REDIS_URL;
const enabled = Boolean(mongoUri && redisUrl);

test('Seller activation saga recovers safely after a process crash using MongoDB and Redis', {
  skip: !enabled,
  timeout: 30000,
}, async (t) => {
  const databaseName = new URL(mongoUri).pathname.replace(/^\/+/, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run outside a clearly named test database');

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 10 });
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 5000 });
  const modelName = 'SellerActivationRecovery_' + Date.now();
  const schema = new mongoose.Schema({
    applicantUserId: String,
    status: String,
    activationExpiresAt: Date,
    activatedAt: Date,
    audit: { type: [mongoose.Schema.Types.Mixed], default: [] },
  }, { timestamps: false, strict: false, versionKey: '__v' });
  const Model = mongoose.model(modelName, schema);
  const stale = new Date(Date.now() - 20 * 60 * 1000);
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const past = new Date(Date.now() - 60 * 1000);
  let activeLockKey;
  const ids = {
    seller: new mongoose.Types.ObjectId().toString(),
    active: new mongoose.Types.ObjectId().toString(),
    retry: new mongoose.Types.ObjectId().toString(),
    expired: new mongoose.Types.ObjectId().toString(),
  };
  const roles = new Map([
    [ids.seller, 'SELLER'],
    [ids.active, 'CUSTOMER'],
    [ids.retry, 'CUSTOMER'],
    [ids.expired, 'CUSTOMER'],
  ]);
  const service = Object.create(SellerApplicationService.prototype);
  service.model = Model;
  service.redis = redis;
  service.lifecycleAudit = {
    record: async () => undefined,
  };
  service.users = {
    findById: async (id) => {
      const role = roles.get(id?.getValue ? id.getValue().toString() : String(id));
      return role ? { getRole: () => ({ getValue: () => role }) } : null;
    },
  };

  try {
    await redis.ping();
    await Model.create([
      { applicantUserId: ids.seller, status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS, activationExpiresAt: future, updatedAt: stale },
      { applicantUserId: ids.active, status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS, activationExpiresAt: future, updatedAt: stale },
      { applicantUserId: ids.retry, status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS, activationExpiresAt: future, updatedAt: stale },
      { applicantUserId: ids.expired, status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS, activationExpiresAt: past, updatedAt: stale },
    ]);

    const activeRecord = await Model.findOne({ applicantUserId: ids.active });
    assert.ok(activeRecord, 'active-lock fixture must exist before acquiring its lease');
    activeLockKey = 'seller-activation:lock:' + activeRecord.id;
    const lockResult = await redis.set(activeLockKey, 'live-owner', 'EX', 120, 'NX');
    assert.equal(lockResult, 'OK', 'test must hold a real Redis lease for the active-activation fixture');

    await t.test('promoted account is reconciled to COMPLETED after crash', async () => {
      await service.reconcileStaleActivations();
      const record = await Model.findOne({ applicantUserId: ids.seller });
      assert.equal(record.status, SellerApplicationStatus.COMPLETED);
      assert.ok(record.activatedAt instanceof Date);
      const audit = record.audit ?? [];
      assert.ok(audit.some((entry) => entry.action === 'ACTIVATION_RECOVERED'));
    });

    await t.test('an active Redis lease prevents another replica from changing the application', async () => {
      const record = await Model.findOne({ applicantUserId: ids.active });
      assert.equal(record.status, SellerApplicationStatus.ACTIVATION_IN_PROGRESS);
    });

    await t.test('unpromoted account with a valid activation window returns to retryable pending state', async () => {
      const record = await Model.findOne({ applicantUserId: ids.retry });
      assert.equal(record.status, SellerApplicationStatus.APPROVED_ACTIVATION_PENDING);
      assert.ok((record.audit ?? []).some((entry) => entry.action === 'ACTIVATION_RECOVERABLE_RETRY'));
    });

    await t.test('unpromoted account whose activation window elapsed becomes EXPIRED', async () => {
      const record = await Model.findOne({ applicantUserId: ids.expired });
      assert.equal(record.status, SellerApplicationStatus.EXPIRED);
      assert.ok((record.audit ?? []).some((entry) => entry.action === 'ACTIVATION_EXPIRED'));
    });

    await t.test('recovery is idempotent and does not rewrite terminal states', async () => {
      const before = await Model.findOne({ applicantUserId: ids.seller });
      const version = before.__v;
      await service.reconcileStaleActivations();
      const after = await Model.findOne({ applicantUserId: ids.seller });
      assert.equal(after.status, SellerApplicationStatus.COMPLETED);
      assert.equal(after.__v, version);
    });
  } finally {
    if (activeLockKey) await redis.del(activeLockKey).catch(() => undefined);
    await Model.deleteMany({ applicantUserId: { $in: Object.values(ids) } });
    await Model.collection.drop().catch(() => undefined);
    await mongoose.deleteModel(modelName);
    await redis.quit();
    await mongoose.disconnect();
  }
});

