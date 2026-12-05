import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import test from 'node:test';
import {
  AuditCheckpointDeliveryWorker,
  AwsKmsAuditCryptoProvider,
  MongoAppendOnlyAuditStore,
  MongoAuditCheckpointOutbox,
  StaticAuditKeyring,
  createAuditRecord,
  createAuditStreamId,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const signingKey = Buffer.from('shared-audit-checkpoint-test-key-32-bytes');

test('audit append and external checkpoint outbox are atomic; delivery is retry-safe and lease-fenced', {
  timeout: 30_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; no silent skip');
  const databaseName = new URL(mongoUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a non-test database');
  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 20,
  }).asPromise();

  const suffix = randomUUID();
  const tenantId = 'checkpoint-test-' + suffix;
  const outbox = new MongoAuditCheckpointOutbox(connection, { leaseMs: 1000, maxAttempts: 3 });
  const store = new MongoAppendOnlyAuditStore(
    connection,
    new StaticAuditKeyring('checkpoint-test-key', { 'checkpoint-test-key': signingKey }),
    undefined,
    outbox,
  );
  const records = connection.collection('shared_audit_records');
  const heads = connection.collection('shared_audit_stream_heads');
  const outboxRows = connection.collection('shared_audit_checkpoint_outbox');
  const capacity = connection.collection('shared_audit_checkpoint_capacity');

  const makeRecord = (action, revision) => createAuditRecord({
    operationId: randomUUID(),
    correlationId: 'checkpoint-correlation-' + suffix,
    tenantId,
    module: 'AuditCheckpointTest',
    action,
    evidenceType: 'PRE_COMMIT_INTENT',
    outcome: 'ATTEMPTED',
    details: { revision },
  });
  const append = async record => {
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await store.append(record, createAuditStreamId(record), session);
      });
    } finally {
      await session.endSession();
    }
  };

  try {
    await store.ensureIndexes();
    const firstRecord = makeRecord('checkpoint.append_first', 1);
    const streamId = createAuditStreamId(firstRecord);

    const aborted = await connection.startSession();
    try {
      await assert.rejects(() => aborted.withTransaction(async () => {
        await store.append(firstRecord, streamId, aborted);
        throw new Error('CHECKPOINT_ATOMICITY_ABORT');
      }), /CHECKPOINT_ATOMICITY_ABORT/);
    } finally {
      await aborted.endSession();
    }
    assert.equal(await records.countDocuments({ streamId }), 0);
    assert.equal(await heads.countDocuments({ streamId }), 0);
    assert.equal(await outboxRows.countDocuments({ streamId }), 0,
      'checkpoint intent must roll back with the Audit record and stream head');

    await append(firstRecord);
    assert.equal(await records.countDocuments({ streamId }), 1);
    assert.equal(await outboxRows.countDocuments({ streamId, status: 'PENDING' }), 1,
      'committed Audit append must have exactly one durable checkpoint intent');

    const publishedObjects = new Map();
    let publishCalls = 0;
    const publisher = {
      async publish(checkpoint) {
        const id = checkpoint.streamId + ':' + checkpoint.sequence;
        publishCalls += 1;
        const existing = publishedObjects.get(id);
        if (existing) return { ...existing, alreadyPublished: true };
        const result = {
          objectKey: 'audit-checkpoints/v1/' + id,
          checkpointHash: 'c'.repeat(64),
          versionId: 's3-version-' + checkpoint.sequence,
          retainedUntil: new Date(Date.now() + 3650 * 86_400_000),
          alreadyPublished: false,
        };
        publishedObjects.set(id, result);
        // Simulate S3 accepting PutObject while the worker loses its response.
        throw Object.assign(new Error('response lost after S3 accepted the object'), {
          code: 'AWS_S3_RESPONSE_LOST',
        });
      },
    };
    const worker = new AuditCheckpointDeliveryWorker(outbox, publisher, {
      workerId: 'checkpoint-worker-' + suffix,
      batchSize: 1,
      baseRetryMs: 25,
      maxRetryMs: 25,
      random: () => 0.5,
    });
    const firstPoll = await worker.pollOnce();
    assert.deepEqual(firstPoll, { claimed: 1, published: 0, retried: 1, dead: 0, stale: 0 });
    await new Promise(resolve => setTimeout(resolve, 60));
    const retryPoll = await worker.pollOnce();
    assert.deepEqual(retryPoll, { claimed: 1, published: 1, retried: 0, dead: 0, stale: 0 });
    assert.equal(publishCalls, 2, 'retry must reuse the same deterministic checkpoint identity');
    assert.equal((await outbox.countByStatus()).PUBLISHED, 1);

    const secondRecord = makeRecord('checkpoint.append_second', 2);
    await append(secondRecord);
    const future = new Date(Date.now() + 10_000);
    const firstClaim = await outbox.claimNext('checkpoint-worker-a-' + suffix, future);
    assert.ok(firstClaim);
    const reclaimed = await outbox.claimNext('checkpoint-worker-b-' + suffix, new Date(future.getTime() + 2000));
    assert.ok(reclaimed);
    assert.ok(reclaimed.fence > firstClaim.fence, 'reclaim must advance the fencing token');
    const completion = {
      objectKey: 'audit-checkpoints/v1/fenced',
      checkpointHash: 'd'.repeat(64),
      versionId: 's3-version-fenced',
      retainedUntil: new Date(Date.now() + 3650 * 86_400_000),
      alreadyPublished: false,
    };
    assert.equal(await outbox.markPublished(firstClaim, completion), false,
      'a stale worker must not complete a reclaimed checkpoint');
    assert.equal(await outbox.markPublished(reclaimed, completion), true);
    assert.equal((await outbox.countByStatus()).PUBLISHED, 2);
    assert.equal((await capacity.findOne({ _id: 'global' })).activeCount, 0,
      'published checkpoints must release bounded active capacity');
  } finally {
    await records.deleteMany({ 'record.tenantId': tenantId }).catch(() => undefined);
    await heads.deleteMany({ streamId: { $regex: suffix } }).catch(() => undefined);
    await outboxRows.deleteMany({ streamId: { $regex: suffix } }).catch(() => undefined);
    await capacity.deleteMany({ _id: 'global' }).catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
});

test('AWS KMS signing outage aborts the MongoDB audit transaction without leaving a stream head', {
  timeout: 20_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; no silent skip');
  const databaseName = new URL(mongoUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a non-test database');
  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000, maxPoolSize: 10,
  }).asPromise();
  const suffix = randomUUID();
  const tenantId = 'kms-outage-' + suffix;
  const record = createAuditRecord({
    operationId: randomUUID(), correlationId: 'kms-outage-correlation-' + suffix,
    tenantId, module: 'AuditKmsOutageTest', action: 'audit.append_kms_outage',
    evidenceType: 'PRE_COMMIT_INTENT', outcome: 'ATTEMPTED', details: { attempt: 1 },
  });
  const streamId = createAuditStreamId(record);
  const keyArn = 'arn:aws:kms:eu-central-1:123456789012:key/11111111-2222-4333-8444-555555555555';
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const crypto = new AwsKmsAuditCryptoProvider(keyArn, {
    [keyArn]: { keyMaterial: publicKey, keySpec: 'ECC_NIST_P256',
      keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] },
  }, async () => { throw Object.assign(new Error('KMS unavailable'), { code: 'KMS_UNAVAILABLE' }); });
  const store = new MongoAppendOnlyAuditStore(connection, crypto);
  const records = connection.collection('shared_audit_records');
  const heads = connection.collection('shared_audit_stream_heads');
  const session = await connection.startSession();
  try {
    await store.ensureIndexes();
    await assert.rejects(() => session.withTransaction(async () => {
      await store.append(record, streamId, session);
    }), /KMS unavailable/);
    assert.equal(await records.countDocuments({ streamId }), 0,
      'a failed KMS signature must not leave an unsigned Audit record');
    assert.equal(await heads.countDocuments({ streamId }), 0,
      'the sequence/head reservation must roll back with the failed signature');
  } finally {
    await session.endSession();
    await records.deleteMany({ streamId }).catch(() => undefined);
    await heads.deleteMany({ streamId }).catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
});
