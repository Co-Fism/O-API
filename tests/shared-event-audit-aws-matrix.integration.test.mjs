import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  CreateKeyCommand, DisableKeyCommand, EnableKeyCommand, ScheduleKeyDeletionCommand,
} from '@aws-sdk/client-kms';
import { CreateBucketCommand, PutBucketVersioningCommand } from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import test from 'node:test';
import {
  AuditCheckpointDeliveryWorker,
  MongoAppendOnlyAuditStore,
  MongoAuditCheckpointOutbox,
  StaticAuditKeyring,
  AwsS3AuditCheckpointVerifier,
  createAuditRecord,
  createAuditStreamId,
} from '../src/Shared/EventAudit/index.ts';
import { AwsServiceError } from '../src/Shared/Aws/AwsServiceError.ts';
import { AwsKmsService } from '../src/Shared/Aws/AwsKmsService.ts';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';
import { createAwsClients, destroyAwsClients } from '../src/Shared/Aws/AwsClientFactory.ts';
import { SharedAuditAwsCompositionModule } from '../src/Shared/Composition/SharedAuditAwsComposition.module.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const endpoint = process.env.AWS_LOCALSTACK_ENDPOINT;
const region = process.env.AWS_REGION ?? 'us-east-1';

function isolatedMongoUri(baseUri, suffix) {
  const url = new URL(baseUri);
  const database = url.pathname.replace(/^\/+|\/+$/g, '');
  url.pathname = '/' + database + '_' + suffix;
  return url.toString();
}

async function waitFor(assertion, description, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await assertion();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for ' + description, { cause: lastError });
}

async function createImmutableBucket(client, bucket) {
  await client.send(new CreateBucketCommand({ Bucket: bucket, ObjectLockEnabledForBucket: true }));
  await client.send(new PutBucketVersioningCommand({
    Bucket: bucket, VersioningConfiguration: { Status: 'Enabled' },
  }));
}

function makeAuditRecord(tenantId, suffix, action, index) {
  return createAuditRecord({
    operationId: randomUUID(),
    correlationId: 'aws-event-audit-matrix-' + suffix,
    tenantId,
    module: 'AwsEventAuditMatrix',
    action,
    evidenceType: 'PRE_COMMIT_INTENT',
    outcome: 'ATTEMPTED',
    details: { index, scenario: 'independent-acceptance-matrix' },
  });
}

async function appendInTransaction(connection, store, record) {
  const session = await connection.startSession();
  try {
    let saved;
    await session.withTransaction(async () => {
      saved = await store.append(record, createAuditStreamId(record), session);
    });
    return saved;
  } finally {
    await session.endSession();
  }
}

test('AWS control plane independently enforces KMS signing and S3 immutable-storage boundaries', {
  timeout: 120_000,
}, async t => {
  assert.ok(endpoint, 'AWS_LOCALSTACK_ENDPOINT is mandatory; this test must not silently skip');
  assert.notEqual(process.env.NODE_ENV, 'production', 'LocalStack acceptance must never run in production');

  const suffix = randomUUID().replaceAll('-', '');
  const bucket = 'oapi-aws-matrix-' + suffix.slice(0, 18);
  const clients = createAwsClients({ mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 });
  const kms = new AwsKmsService(clients.kms, 10_000);
  const s3 = new AwsS3Service(clients.s3, 10_000);
  let keyArn;

  try {
    const created = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'ECC_NIST_P256',
      KeyUsage: 'SIGN_VERIFY',
      Description: 'Ephemeral O-API AWS/EventAudit acceptance matrix key',
    }));
    keyArn = created.KeyMetadata?.Arn;
    assert.ok(keyArn, 'KMS must return the created asymmetric key ARN');

    const metadata = await kms.describeKey(keyArn);
    assert.equal(metadata.enabled, true);
    assert.equal(metadata.keyUsage, 'SIGN_VERIFY');
    assert.equal(metadata.keySpec, 'ECC_NIST_P256');
    const publicKey = await kms.getPublicKey(keyArn);
    assert.equal(publicKey.keyId, keyArn);
    assert.ok(publicKey.signingAlgorithms.includes('ECDSA_SHA_256'));

    const digest = createHash('sha256').update('aws-independent-signing-acceptance').digest();
    const signed = await kms.sign({ keyId: keyArn, digest, signingAlgorithm: 'ECDSA_SHA_256' });
    assert.equal(signed.keyId, keyArn);
    assert.equal(await kms.verify({
      keyId: keyArn, digest, signature: signed.signature, signingAlgorithm: 'ECDSA_SHA_256',
    }), true);
    assert.equal(await kms.verify({
      keyId: keyArn,
      digest: createHash('sha256').update('tampered').digest(),
      signature: signed.signature,
      signingAlgorithm: 'ECDSA_SHA_256',
    }), false, 'a valid KMS signature must not validate a different digest');

    await createImmutableBucket(clients.s3, bucket);
    const readiness = await s3.getBucketReadiness(bucket);
    assert.deepEqual(readiness, { versioningEnabled: true, objectLockEnabled: true });

    const objectKey = 'acceptance/' + suffix + '/immutable.json';
    const body = Buffer.from(JSON.stringify({ scenario: 'aws-only', revision: 1 }));
    const retainedUntil = new Date(Math.ceil((Date.now() + 365 * 86_400_000) / 1000) * 1000);
    const written = await s3.putObject({
      bucket, key: objectKey, body, contentType: 'application/json',
      checksumSha256: createHash('sha256').update(body).digest('base64'),
      objectLockMode: 'COMPLIANCE', retainUntil: retainedUntil,
    });
    assert.ok(written.versionId && written.versionId !== 'null');
    const read = await s3.getObject({ bucket, key: objectKey, versionId: written.versionId });
    assert.deepEqual(Buffer.from(read.body), body);
    assert.equal(read.checksumVerified, true);
    const retention = await s3.getRetention({ bucket, key: objectKey, versionId: written.versionId });
    assert.equal(retention.mode, 'COMPLIANCE');
    assert.ok(retention.retainUntil.getTime() >= retainedUntil.getTime());

    await assert.rejects(
      () => s3.deleteObject({ bucket, key: objectKey, versionId: written.versionId }),
      error => error instanceof AwsServiceError && error.code === 'AWS_S3_DELETE_DISABLED',
      'destructive S3 operations must remain disabled by default',
    );
    await assert.rejects(() => s3.putObject({
      bucket, key: 'acceptance/' + suffix + '/bad-checksum.json', body,
      contentType: 'application/json', checksumSha256: 'A'.repeat(43) + '=',
    }), /AWS_S3_CHECKSUM_INPUT_MISMATCH/);
    await assert.rejects(() => s3.getObject({ bucket, key: '../outside-tenant/object' }),
      /AWS_S3_OBJECT_KEY_INVALID/);

    t.diagnostic(JSON.stringify({
      scenario: 'AWS_CONTROL_PLANE',
      result: 'PASS',
      assertions: ['KMS identity', 'KMS signature validity', 'tampered digest rejection',
        'S3 versioning', 'Object Lock COMPLIANCE', 'checksum verification',
        'destructive-operation deny-by-default', 'invalid checksum and key rejection'],
    }));
  } finally {
    if (keyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({
        KeyId: keyArn, PendingWindowInDays: 7,
      })).catch(() => undefined);
    }
    destroyAwsClients(clients);
  }
});

test('EventAudit plane independently exercises transactional integrity and observes AWS failure policy without deciding it', {
  timeout: 120_000,
}, async t => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is mandatory; no silent skip');
  const suffix = randomUUID().replaceAll('-', '');
  const tenantId = 'event-audit-matrix-' + suffix;
  const databaseUri = isolatedMongoUri(mongoUri, 'event_audit_matrix_' + suffix.slice(0, 10));
  const databaseName = new URL(databaseUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a non-test database');

  const connection = await mongoose.createConnection(databaseUri, {
    serverSelectionTimeoutMS: 5_000, maxPoolSize: 20,
  }).asPromise();
  const outbox = new MongoAuditCheckpointOutbox(connection, {
    leaseMs: 1_000, maxAttempts: 2, maxActive: 32,
  });
  const store = new MongoAppendOnlyAuditStore(
    connection,
    new StaticAuditKeyring('event-audit-matrix-key', {
      'event-audit-matrix-key': Buffer.from('event-audit-matrix-signing-key-32b'),
    }),
    undefined,
    outbox,
  );
  const records = connection.collection('shared_audit_records');
  const heads = connection.collection('shared_audit_stream_heads');
  const outboxRows = connection.collection('shared_audit_checkpoint_outbox');
  const failureEvents = [];
  const streamId = createAuditStreamId(makeAuditRecord(tenantId, suffix, 'audit.matrix.seed', 0));

  try {
    await store.ensureIndexes();

    const seed = makeAuditRecord(tenantId, suffix, 'audit.matrix.access_denied_observation', 0);
    const savedSeed = await appendInTransaction(connection, store, seed);
    assert.equal(savedSeed.sequence, 1);

    // Observation-only policy probe: ACCESS_DENIED is injected at the publisher
    // boundary. The test records retry/dead-letter behavior but does not prescribe
    // whether this class should be retried or dead-lettered on the first attempt.
    const worker = new AuditCheckpointDeliveryWorker(outbox, {
      async publish() {
        throw new AwsServiceError('AccessDeniedException', 'ACCESS_DENIED', 403);
      },
    }, {
      workerId: 'audit-matrix-access-denied',
      batchSize: 1,
      baseRetryMs: 25,
      maxRetryMs: 25,
      random: () => 0.5,
      onFailure: event => failureEvents.push(event),
    });

    await worker.pollOnce();
    const afterFirstAttempt = await outboxRows.findOne({ streamId, sequence: 1 });
    assert.ok(afterFirstAttempt);
    const firstObservedStatus = afterFirstAttempt.status;
    if (afterFirstAttempt.status !== 'DEAD') {
      await new Promise(resolve => setTimeout(resolve, 60));
      await worker.pollOnce();
    }
    const terminal = await outboxRows.findOne({ streamId, sequence: 1 });
    assert.equal(terminal.status, 'DEAD',
      'the configured two-attempt observation probe must reach a bounded terminal state');
    assert.equal(terminal.lastErrorCode, 'ACCESSDENIEDEXCEPTION');
    assert.ok(terminal.attempts >= 1 && terminal.attempts <= 2);
    assert.equal(failureEvents.length, terminal.attempts);
    assert.ok(failureEvents.every(event =>
      event.errorCode === 'ACCESSDENIEDEXCEPTION' &&
      /^[a-f0-9]{64}$/.test(event.checkpointId) &&
      !JSON.stringify(event).includes(tenantId)),
    'failure diagnostics must contain a stable opaque checkpoint ID, not tenant data');

    const observedPolicy = {
      failureClass: 'ACCESS_DENIED',
      firstObservedStatus: firstObservedStatus,
      terminalStatus: terminal.status,
      attempts: terminal.attempts,
      emittedFailureEvents: failureEvents.length,
      lastErrorCode: terminal.lastErrorCode,
    };
    t.diagnostic(JSON.stringify({ scenario: 'ACCESS_DENIED_POLICY_OBSERVATION', ...observedPolicy }));

    const operational = await outbox.getOperationalStatus();
    assert.equal(operational.counts.DEAD, 1);
    assert.equal(operational.activeCount, operational.actualActive);
    assert.equal(operational.capacityConsistent, true);

    for (let index = 1; index <= 12; index += 1) {
      const record = makeAuditRecord(tenantId, suffix, 'audit.matrix.append', index);
      const saved = await appendInTransaction(connection, store, record);
      assert.equal(saved.sequence, index + 1);
    }

    const duplicate = await appendInTransaction(connection, store, seed);
    assert.equal(duplicate.sequence, 1, 'same immutable audit identity must be idempotent');
    assert.equal(await records.countDocuments({ streamId }), 13);
    assert.equal(await outboxRows.countDocuments({ streamId }), 13,
      'idempotent append must not create a second checkpoint intent');

    const conflictingIdentity = createAuditRecord({
      auditId: seed.auditId,
      operationId: seed.operationId,
      correlationId: seed.correlationId,
      tenantId,
      module: seed.module,
      action: seed.action,
      evidenceType: seed.evidenceType,
      outcome: seed.outcome,
      details: { index: 999 },
    });
    const conflictSession = await connection.startSession();
    try {
      await assert.rejects(() => conflictSession.withTransaction(async () => {
        await store.append(conflictingIdentity, streamId, conflictSession);
      }), /SHARED_AUDIT_IDENTITY_CONFLICT/);
    } finally {
      await conflictSession.endSession();
    }

    const rollbackRecord = makeAuditRecord(tenantId, suffix, 'audit.matrix.rollback', 99);
    const rollbackSession = await connection.startSession();
    try {
      await assert.rejects(() => rollbackSession.withTransaction(async () => {
        await store.append(rollbackRecord, streamId, rollbackSession);
        throw new Error('MATRIX_TRANSACTION_ABORT');
      }), /MATRIX_TRANSACTION_ABORT/);
    } finally {
      await rollbackSession.endSession();
    }
    assert.equal(await records.countDocuments({ streamId }), 13);
    assert.equal(await outboxRows.countDocuments({ streamId }), 13);
    const head = await heads.findOne({ streamId });
    assert.equal(head.sequence, 13);

    const healthy = await store.verifyStream(streamId);
    assert.deepEqual(
      { valid: healthy.valid, complete: healthy.complete, reason: healthy.reason },
      { valid: true, complete: true, reason: 'OK' },
    );

    const original = await records.findOne({ streamId, sequence: 3 });
    await records.updateOne({ streamId, sequence: 3 }, { $set: { 'record.details.index': 777 } });
    const tampered = await store.verifyStream(streamId);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.reason, 'RECORD_HASH_MISMATCH');
    await records.updateOne({ streamId, sequence: 3 }, {
      $set: { 'record.details.index': original.record.details.index },
    });
    const restored = await store.verifyStream(streamId);
    assert.equal(restored.valid, true);
    assert.equal(restored.complete, true);

    const finalStatus = await outbox.getOperationalStatus();
    assert.equal(finalStatus.capacityConsistent, true);
    assert.equal(finalStatus.activeCount, finalStatus.actualActive);
    assert.equal(finalStatus.counts.DEAD, 1);
    t.diagnostic(JSON.stringify({
      scenario: 'EVENT_AUDIT_CONTROL_PLANE',
      result: 'PASS',
      appendedRecords: 13,
      duplicateAppend: 'IDEMPOTENT',
      conflictingIdentity: 'REJECTED',
      transactionRollback: 'ATOMIC',
      hashChainTampering: 'DETECTED_AND_RESTORED',
      checkpointCapacityConsistent: finalStatus.capacityConsistent,
    }));
  } finally {
    await connection.dropDatabase().catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
});

test('AWS × EventAudit composition runs success, KMS fail-closed, S3 outage recovery and independent verification', {
  timeout: 180_000,
}, async t => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is mandatory; no silent skip');
  assert.ok(endpoint, 'AWS_LOCALSTACK_ENDPOINT is mandatory; no silent skip');
  assert.notEqual(process.env.NODE_ENV, 'production', 'LocalStack integration must never run in production');

  const suffix = randomUUID().replaceAll('-', '');
  const mainTenantA = 'matrix-tenant-a-' + suffix;
  const mainTenantB = 'matrix-tenant-b-' + suffix;
  const bucket = 'oapi-audit-matrix-' + suffix.slice(0, 18);
  const faultBucket = 'oapi-audit-fault-matrix-' + suffix.slice(0, 16);
  const mainMongoUri = isolatedMongoUri(mongoUri, 'aws_event_audit_matrix_' + suffix.slice(0, 10));
  const faultMongoUri = isolatedMongoUri(mongoUri, 'aws_event_audit_fault_' + suffix.slice(0, 10));
  const clients = createAwsClients({ mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 });
  let keyArn;
  let app;
  let faultApp;
  let mainConnection;
  let faultConnection;

  try {
    const key = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'ECC_NIST_P256', KeyUsage: 'SIGN_VERIFY',
      Description: 'Ephemeral O-API cross-plane fault matrix key',
    }));
    keyArn = key.KeyMetadata?.Arn;
    assert.ok(keyArn);
    await createImmutableBucket(clients.s3, bucket);

    class MatrixRootModule {}
    Module({
      imports: [
        MongooseModule.forRoot(mainMongoUri, { serverSelectionTimeoutMS: 5_000, maxPoolSize: 20 }),
        SharedAuditAwsCompositionModule.register({
          aws: { mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 },
          audit: {
            activeKeyArn: keyArn,
            verificationKeyArns: [keyArn],
            bucket,
            retentionDays: 1,
            workerId: 'matrix-main-worker-' + suffix.slice(0, 12),
          },
        }),
      ],
    })(MatrixRootModule);

    app = await NestFactory.createApplicationContext(MatrixRootModule, { logger: false });
    mainConnection = app.get(getConnectionToken(), { strict: false });
    const store = app.get(MongoAppendOnlyAuditStore, { strict: false });
    const outbox = app.get(MongoAuditCheckpointOutbox, { strict: false });
    const verifier = app.get(AwsS3AuditCheckpointVerifier, { strict: false });
    assert.ok(store instanceof MongoAppendOnlyAuditStore);
    assert.ok(outbox instanceof MongoAuditCheckpointOutbox);
    assert.ok(verifier instanceof AwsS3AuditCheckpointVerifier);
    await store.ensureIndexes();

    const tenantStreams = [
      { tenantId: mainTenantA, records: [] },
      { tenantId: mainTenantB, records: [] },
    ];
    for (const stream of tenantStreams) {
      for (let index = 1; index <= 3; index += 1) {
        const record = makeAuditRecord(stream.tenantId, suffix, 'audit.matrix.cross_plane_append', index);
        stream.records.push(await appendInTransaction(mainConnection, store, record));
      }
    }

    for (const stream of tenantStreams) {
      const streamId = stream.records[0].streamId;
      for (const record of stream.records) {
        await waitFor(async () => {
          const row = await mainConnection.collection('shared_audit_checkpoint_outbox').findOne({
            streamId, sequence: record.sequence,
          });
          return row?.status === 'PUBLISHED' ? row : null;
        }, 'AWS checkpoint delivery for ' + stream.tenantId + ' sequence ' + record.sequence);
      }
      const mongoVerification = await store.verifyStream(streamId);
      assert.equal(mongoVerification.valid, true);
      assert.equal(mongoVerification.complete, true);
      const externalVerification = await verifier.verifyStream(streamId, {
        sequence: stream.records.at(-1).sequence,
        recordHash: stream.records.at(-1).recordHash,
      });
      assert.equal(externalVerification.valid, true);
      assert.equal(externalVerification.complete, true);
      assert.equal(externalVerification.latestSequence, 3);
    }

    const healthyOutbox = await outbox.getOperationalStatus();
    assert.equal(healthyOutbox.counts.PUBLISHED, 6);
    assert.equal(healthyOutbox.activeCount, 0);
    assert.equal(healthyOutbox.capacityConsistent, true);

    // KMS is part of the synchronous append boundary: signing failure must roll
    // back the record, stream head and external-checkpoint intent together.
    const failedRecord = makeAuditRecord(mainTenantA, suffix, 'audit.matrix.kms_disabled', 4);
    const failedStreamId = createAuditStreamId(failedRecord);
    const failedSession = await mainConnection.startSession();
    await clients.kms.send(new DisableKeyCommand({ KeyId: keyArn }));
    try {
      await assert.rejects(() => failedSession.withTransaction(async () => {
        await store.append(failedRecord, failedStreamId, failedSession);
      }), /./, 'disabled KMS key must fail the EventAudit append transaction');
    } finally {
      await failedSession.endSession();
      await clients.kms.send(new EnableKeyCommand({ KeyId: keyArn }));
    }
    assert.equal(await mainConnection.collection('shared_audit_records').countDocuments({
      streamId: failedStreamId, auditId: failedRecord.auditId,
    }), 0);
    const mainStreamId = tenantStreams[0].records[0].streamId;
    const mainHead = await mainConnection.collection('shared_audit_stream_heads').findOne({ streamId: mainStreamId });
    assert.equal(mainHead.sequence, 3);
    assert.equal(await mainConnection.collection('shared_audit_checkpoint_outbox').countDocuments({
      streamId: mainStreamId, sequence: 4,
    }), 0);

    // S3 is asynchronous: an unavailable bucket must not roll back a committed
    // Audit fact. Its checkpoint remains durable and is delivered after recovery.
    class FaultRootModule {}
    Module({
      imports: [
        MongooseModule.forRoot(faultMongoUri, { serverSelectionTimeoutMS: 5_000, maxPoolSize: 20 }),
        SharedAuditAwsCompositionModule.register({
          aws: { mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 },
          audit: {
            activeKeyArn: keyArn,
            verificationKeyArns: [keyArn],
            bucket: faultBucket,
            retentionDays: 1,
            workerId: 'matrix-fault-worker-' + suffix.slice(0, 12),
          },
        }),
      ],
    })(FaultRootModule);

    faultApp = await NestFactory.createApplicationContext(FaultRootModule, { logger: false });
    faultConnection = faultApp.get(getConnectionToken(), { strict: false });
    const faultStore = faultApp.get(MongoAppendOnlyAuditStore, { strict: false });
    const faultVerifier = faultApp.get(AwsS3AuditCheckpointVerifier, { strict: false });
    await faultStore.ensureIndexes();

    const faultRecord = makeAuditRecord('matrix-s3-recovery-' + suffix, suffix,
      'audit.matrix.s3_unavailable_then_recovered', 1);
    const faultSaved = await appendInTransaction(faultConnection, faultStore, faultRecord);
    assert.equal(await faultConnection.collection('shared_audit_records').countDocuments({
      streamId: faultSaved.streamId, auditId: faultRecord.auditId,
    }), 1, 'S3 delivery outage must not roll back the committed Mongo Audit fact');

    const pending = await waitFor(async () => {
      const row = await faultConnection.collection('shared_audit_checkpoint_outbox').findOne({
        streamId: faultSaved.streamId, sequence: 1,
      });
      return row?.status === 'PENDING' && row.attempts >= 1 && row.lastErrorCode ? row : null;
    }, 'S3 outage to be represented as a durable retry');
    assert.notEqual(pending.status, 'PUBLISHED');

    await createImmutableBucket(clients.s3, faultBucket);
    const recovered = await waitFor(async () => {
      const row = await faultConnection.collection('shared_audit_checkpoint_outbox').findOne({
        streamId: faultSaved.streamId, sequence: 1,
      });
      return row?.status === 'PUBLISHED' ? row : null;
    }, 'S3 checkpoint delivery to recover after bucket restoration');
    assert.ok(recovered.attempts >= 2,
      'the recovery path must prove that the original failed intent was retried');
    const external = await faultVerifier.verifyStream(faultSaved.streamId, {
      sequence: faultSaved.sequence, recordHash: faultSaved.recordHash,
    });
    assert.equal(external.valid, true);
    assert.equal(external.complete, true);

    t.diagnostic(JSON.stringify({
      scenario: 'AWS_X_EVENT_AUDIT_CROSS_PLANE',
      result: 'PASS',
      independentTenantStreams: 2,
      publishedCheckpoints: 6,
      kmsDisabledAppend: 'REJECTED_AND_ROLLED_BACK',
      s3OutageAppend: 'COMMITTED_WITH_DURABLE_PENDING_CHECKPOINT',
      s3RecoveryAttempts: recovered.attempts,
      externalCheckpointVerification: 'VALID',
    }));
  } finally {
    if (faultApp) await faultApp.close().catch(() => undefined);
    if (app) await app.close().catch(() => undefined);
    if (faultConnection) await faultConnection.dropDatabase().catch(() => undefined);
    if (mainConnection) await mainConnection.dropDatabase().catch(() => undefined);
    if (keyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({
        KeyId: keyArn, PendingWindowInDays: 7,
      })).catch(() => undefined);
    }
    destroyAwsClients(clients);
  }
});
