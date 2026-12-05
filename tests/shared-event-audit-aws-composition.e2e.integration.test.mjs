import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CreateKeyCommand, DisableKeyCommand, EnableKeyCommand, ScheduleKeyDeletionCommand } from '@aws-sdk/client-kms';
import {
  CreateBucketCommand, PutBucketVersioningCommand,
} from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import test from 'node:test';
import {
  createAuditRecord, createAuditStreamId, MongoAppendOnlyAuditStore, MongoAuditCheckpointOutbox,
  AwsS3AuditCheckpointVerifier,
} from '../src/Shared/EventAudit/index.ts';
import { AwsKmsService } from '../src/Shared/Aws/AwsKmsService.ts';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';
import { createAwsClients, destroyAwsClients } from '../src/Shared/Aws/AwsClientFactory.ts';
import { SharedAuditAwsCompositionModule } from '../src/Shared/Composition/SharedAuditAwsComposition.module.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const endpoint = process.env.AWS_LOCALSTACK_ENDPOINT;
const region = process.env.AWS_REGION ?? 'us-east-1';

async function waitFor(assertion, description, timeoutMs = 20_000) {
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

test('NestJS EventAudit -> Mongo transaction -> LocalStack KMS -> checkpoint outbox -> S3 -> independent verification and recovery', {
  timeout: 120_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is mandatory; this integration test must not silently skip');
  assert.ok(endpoint, 'AWS_LOCALSTACK_ENDPOINT is mandatory; this integration test must not silently skip');
  const databaseName = new URL(mongoUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');
  assert.notEqual(process.env.NODE_ENV, 'production', 'LocalStack integration must never run in production');

  const suffix = randomUUID().replaceAll('-', '');
  const tenantId = 'audit-e2e-' + suffix;
  const bucket = 'o-api-audit-e2e-' + suffix.slice(0, 20);
  const clients = createAwsClients({ mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 });
  let keyArn;
  let app;
  let faultApp;
  let connection;
  let faultConnection;
  let records;
  let heads;
  let outboxRows;

  try {
    const key = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'ECC_NIST_P256', KeyUsage: 'SIGN_VERIFY',
      Description: 'Ephemeral O-API EventAudit end-to-end signing key',
    }));
    keyArn = key.KeyMetadata?.Arn;
    assert.ok(keyArn, 'LocalStack must return a real KMS key ARN');

    await clients.s3.send(new CreateBucketCommand({
      Bucket: bucket, ObjectLockEnabledForBucket: true,
    }));
    await clients.s3.send(new PutBucketVersioningCommand({
      Bucket: bucket, VersioningConfiguration: { Status: 'Enabled' },
    }));

    class AuditE2eRootModule {}
    Module({
      imports: [
        MongooseModule.forRoot(mongoUri, { serverSelectionTimeoutMS: 5_000, maxPoolSize: 20 }),
        SharedAuditAwsCompositionModule.register({
          aws: { mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 },
          audit: {
            activeKeyArn: keyArn, verificationKeyArns: [keyArn], bucket,
            retentionDays: 1, workerId: 'audit-e2e-worker-' + suffix.slice(0, 16),
          },
        }),
      ],
    })(AuditE2eRootModule);

    app = await NestFactory.createApplicationContext(AuditE2eRootModule, { logger: false });
    connection = app.get(getConnectionToken(), { strict: false });
    records = connection.collection('shared_audit_records');
    heads = connection.collection('shared_audit_stream_heads');
    outboxRows = connection.collection('shared_audit_checkpoint_outbox');

    const store = app.get(MongoAppendOnlyAuditStore, { strict: false });
    const outbox = app.get(MongoAuditCheckpointOutbox, { strict: false });
    const verifier = app.get(AwsS3AuditCheckpointVerifier, { strict: false });
    const kms = app.get(AwsKmsService, { strict: false });
    const s3 = app.get(AwsS3Service, { strict: false });
    assert.ok(verifier instanceof AwsS3AuditCheckpointVerifier,
      'composition root must expose the external checkpoint verifier to operational callers');
    await store.ensureIndexes();

    const streamRecord = (action, revision) => createAuditRecord({
      operationId: randomUUID(), correlationId: 'audit-e2e-' + suffix, tenantId,
      module: 'AuditCompositionE2E', action, evidenceType: 'PRE_COMMIT_INTENT',
      outcome: 'ATTEMPTED', details: { revision, scenario: 'real-composition-root' },
    });
    const streamId = createAuditStreamId(streamRecord('audit.seed', 0));
    const append = async record => {
      const session = await connection.startSession();
      try {
        let saved;
        await session.withTransaction(async () => {
          saved = await store.append(record, streamId, session);
        });
        return saved;
      } finally {
        await session.endSession();
      }
    };
    const waitUntilPublished = sequence => waitFor(async () => {
      const row = await outboxRows.findOne({ streamId, sequence });
      return row?.status === 'PUBLISHED' ? row : null;
    }, 'checkpoint ' + sequence + ' to be durably published');

    const first = await append(streamRecord('audit.e2e.first', 1));
    assert.equal(first.sequence, 1);
    assert.equal(first.previousHash, '0'.repeat(64));
    const firstOutbox = await waitUntilPublished(1);
    assert.ok(firstOutbox.objectKey);
    assert.ok(firstOutbox.versionId);
    assert.equal((await outbox.countByStatus()).PUBLISHED, 1);
    const firstVerification = await verifier.verifyStream(streamId, {
      sequence: first.sequence, recordHash: first.recordHash,
    });
    assert.deepEqual(
      { valid: firstVerification.valid, complete: firstVerification.complete, latestSequence: firstVerification.latestSequence, reason: firstVerification.reason },
      { valid: true, complete: true, latestSequence: 1, reason: 'OK' },
      'S3 verifier must independently read the retained version and verify its KMS signature',
    );

    const second = await append(streamRecord('audit.e2e.second', 2));
    assert.equal(second.sequence, 2);
    await waitUntilPublished(2);
    const secondVerification = await verifier.verifyStream(streamId, {
      sequence: second.sequence, recordHash: second.recordHash,
    });
    assert.equal(secondVerification.valid, true);
    assert.equal(secondVerification.complete, true);
    assert.equal(secondVerification.latestSequence, 2);

    // Exercise a real S3 resource outage. A separate Mongo database gives this
    // worker an isolated outbox, so the healthy worker cannot consume its row.
    const faultSuffix = randomUUID().replaceAll('-', '');
    const faultTenantId = 'audit-s3-fault-' + faultSuffix;
    const faultBucket = 'o-api-audit-fault-' + faultSuffix.slice(0, 20);
    const faultMongoUrl = new URL(mongoUri);
    faultMongoUrl.pathname = (faultMongoUrl.pathname.endsWith('/') ? faultMongoUrl.pathname.slice(0, -1) : faultMongoUrl.pathname) + '_s3_fault_' + faultSuffix.slice(0, 8);
    class AuditS3FaultRootModule {}
    Module({
      imports: [
        MongooseModule.forRoot(faultMongoUrl.toString(), { serverSelectionTimeoutMS: 5_000, maxPoolSize: 20 }),
        SharedAuditAwsCompositionModule.register({
          aws: { mode: 'localstack', region, endpoint, requestTimeoutMs: 10_000 },
          audit: {
            activeKeyArn: keyArn, verificationKeyArns: [keyArn], bucket: faultBucket,
            retentionDays: 1, workerId: 'audit-s3-fault-worker-' + faultSuffix.slice(0, 12),
          },
        }),
      ],
    })(AuditS3FaultRootModule);
    faultApp = await NestFactory.createApplicationContext(AuditS3FaultRootModule, { logger: false });
    faultConnection = faultApp.get(getConnectionToken(), { strict: false });
    const faultRecords = faultConnection.collection('shared_audit_records');
    const faultOutboxRows = faultConnection.collection('shared_audit_checkpoint_outbox');
    const faultStore = faultApp.get(MongoAppendOnlyAuditStore, { strict: false });
    const faultOutbox = faultApp.get(MongoAuditCheckpointOutbox, { strict: false });
    const faultVerifier = faultApp.get(AwsS3AuditCheckpointVerifier, { strict: false });
    await faultStore.ensureIndexes();
    const faultRecord = createAuditRecord({
      operationId: randomUUID(), correlationId: 'audit-s3-fault-' + faultSuffix,
      tenantId: faultTenantId, module: 'AuditCompositionE2E',
      action: 'audit.e2e.s3_bucket_unavailable', evidenceType: 'PRE_COMMIT_INTENT',
      outcome: 'ATTEMPTED', details: { scenario: 'missing-s3-bucket-recovery' },
    });
    const faultStreamId = createAuditStreamId(faultRecord);
    const faultSession = await faultConnection.startSession();
    let faultSaved;
    try {
      await faultSession.withTransaction(async () => {
        faultSaved = await faultStore.append(faultRecord, faultStreamId, faultSession);
      });
    } finally {
      await faultSession.endSession();
    }
    const failedDelivery = await waitFor(async () => {
      const row = await faultOutboxRows.findOne({ streamId: faultStreamId, sequence: 1 });
      return row?.status === 'PENDING' && row.attempts >= 1 && row.lastErrorCode ? row : null;
    }, 'missing S3 bucket failure to be persisted as a retry, not swallowed');
    assert.notEqual(failedDelivery.status, 'PUBLISHED');

    // Restore the dependency without changing the outbox row; the same worker
    // must retry and publish the original checkpoint exactly once.
    await clients.s3.send(new CreateBucketCommand({
      Bucket: faultBucket, ObjectLockEnabledForBucket: true,
    }));
    await clients.s3.send(new PutBucketVersioningCommand({
      Bucket: faultBucket, VersioningConfiguration: { Status: 'Enabled' },
    }));
    const recovered = await waitFor(async () => {
      const row = await faultOutboxRows.findOne({ streamId: faultStreamId, sequence: 1 });
      return row?.status === 'PUBLISHED' ? row : null;
    }, 'S3 dependency recovery to publish the pending checkpoint');
    assert.ok(recovered.attempts >= 2, 'recovery must exercise a retry rather than a first-attempt success');
    const recoveredVerification = await faultVerifier.verifyStream(faultStreamId, {
      sequence: 1, recordHash: faultSaved.recordHash,
    });
    assert.equal(recoveredVerification.valid, true);
    assert.equal(recoveredVerification.complete, true);
    assert.equal(recoveredVerification.latestSequence, 1);

    // A disabled KMS key must abort the entire Mongo transaction (record, head and outbox).
    await clients.kms.send(new DisableKeyCommand({ KeyId: keyArn }));
    const thirdRecord = streamRecord('audit.e2e.kms_disabled', 3);
    const thirdSession = await connection.startSession();
    try {
      await assert.rejects(() => thirdSession.withTransaction(async () => {
        await store.append(thirdRecord, streamId, thirdSession);
      }), /./, 'KMS signing with a disabled key must fail the append transaction');
    } finally {
      await thirdSession.endSession();
      await clients.kms.send(new EnableKeyCommand({ KeyId: keyArn }));
    }
    assert.equal(await records.countDocuments({ streamId, 'record.auditId': thirdRecord.auditId }), 0,
      'failed KMS signing must not persist an unsigned audit row');
    const persistedHead = await heads.findOne({ streamId });
    assert.equal(persistedHead.sequence, 2, 'failed KMS signing must not advance the stream head');
    assert.equal(await outboxRows.countDocuments({ streamId, sequence: 3 }), 0,
      'failed KMS signing must not enqueue an external checkpoint');

    // A post-write database mutation must be detected by the Mongo hash-chain verifier.
    const original = await records.findOne({ streamId, sequence: 1 });
    await records.updateOne({ streamId, sequence: 1 }, { $set: { 'record.details.revision': 999 } });
    const tampered = await store.verifyStream(streamId);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.reason, 'RECORD_HASH_MISMATCH');
    const integritySignal = await connection.collection('shared_reliability_signals').findOne({
      source: 'SharedEvent.AppendOnlyAudit', errorCode: 'RECORD_HASH_MISMATCH',
    });
    assert.ok(integritySignal, 'tamper detection must persist a durable critical reliability signal');
    const externalAfterTamper = await verifier.verifyStream(streamId, {
      sequence: second.sequence, recordHash: second.recordHash,
    });
    assert.equal(externalAfterTamper.valid, true, 'the independently retained S3 anchor must remain verifiable after Mongo tampering');
    await records.updateOne({ streamId, sequence: 1 }, {
      $set: { 'record.details.revision': original.record.details.revision },
    });
    const restored = await store.verifyStream(streamId);
    assert.equal(restored.valid, true);
    assert.equal(restored.complete, true);

    // COMPLIANCE retention cannot be bypassed even by privileged cleanup. The
    // LocalStack service is ephemeral per CI job, so its isolated test bucket is
    // intentionally left to container teardown instead of weakening retention.
    assert.ok((await s3.getBucketReadiness(bucket)).objectLockEnabled);
    assert.equal((await outbox.countByStatus()).PUBLISHED, 1);
    assert.equal((await faultOutbox.countByStatus()).PUBLISHED, 1);
  } finally {
    if (faultApp) {
      if (faultConnection) {
        await faultConnection.collection('shared_audit_records').deleteMany({ 'record.tenantId': { $regex: '^audit-s3-fault-' } }).catch(() => undefined);
        await faultConnection.collection('shared_audit_stream_heads').deleteMany({}).catch(() => undefined);
        await faultConnection.collection('shared_audit_checkpoint_outbox').deleteMany({}).catch(() => undefined);
      }
      await faultApp.close().catch(() => undefined);
    }
    if (app) {
      if (connection && records && heads && outboxRows) {
        await records.deleteMany({ 'record.tenantId': tenantId }).catch(() => undefined);
        await heads.deleteMany({ streamId: { $regex: suffix } }).catch(() => undefined);
        await outboxRows.deleteMany({ streamId: { $regex: suffix } }).catch(() => undefined);
      }
      await app.close().catch(() => undefined);
    }
    if (keyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({ KeyId: keyArn, PendingWindowInDays: 7 })).catch(() => undefined);
    }
    destroyAwsClients(clients);
  }
});
