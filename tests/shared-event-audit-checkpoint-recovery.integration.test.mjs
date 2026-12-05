import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import test from 'node:test';
import {
  AuditCheckpointRecoveryService,
  MongoAppendOnlyAuditStore,
  MongoAuditCheckpointOutbox,
  StaticAuditKeyring,
  createAuditRecord,
  createAuditStreamId,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const signingKey = Buffer.from('checkpoint-recovery-test-key-material-32');

test('terminal checkpoint replay requires authorization and atomically records its global Audit fact', {
  timeout: 30_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; no silent skip');
  const databaseName = new URL(mongoUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a non-test database');
  const databaseUri = new URL(mongoUri);
  databaseUri.pathname = '/' + databaseUri.pathname.replace(/^\/+|\/+$/g, '') + '_checkpoint_replay_' + randomUUID().replaceAll('-', '').slice(0, 10);
  const connection = await mongoose.createConnection(databaseUri.toString(), {
    serverSelectionTimeoutMS: 5_000, maxPoolSize: 20,
  }).asPromise();
  const suffix = randomUUID();
  const outbox = new MongoAuditCheckpointOutbox(connection, { leaseMs: 1_000, maxAttempts: 2, maxActive: 32 });
  const store = new MongoAppendOnlyAuditStore(
    connection,
    new StaticAuditKeyring('checkpoint-recovery-key', {
      'checkpoint-recovery-key': signingKey,
    }),
    undefined,
    outbox,
  );
  const rows = connection.collection('shared_audit_checkpoint_outbox');
  const auditRows = connection.collection('shared_audit_records');
  const capacity = connection.collection('shared_audit_checkpoint_capacity');

  try {
    await store.ensureIndexes();
    const record = createAuditRecord({
      operationId: randomUUID(),
      correlationId: 'checkpoint-replay-seed-' + suffix,
      tenantId: 'checkpoint-replay-test-' + suffix,
      module: 'CheckpointReplayTest',
      action: 'checkpoint.replay.seed',
      evidenceType: 'PRE_COMMIT_INTENT',
      outcome: 'ATTEMPTED',
      details: { seed: 1 },
    });
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await store.append(record, createAuditStreamId(record), session);
      });
    } finally {
      await session.endSession();
    }

    const claim = await outbox.claimNext('checkpoint-replay-worker');
    assert.ok(claim);
    assert.equal(await outbox.markFailed(claim, 'ACCESSDENIEDEXCEPTION', new Date(), true), 'DEAD');
    const checkpointId = claim.checkpointId;
    const before = await rows.findOne({ checkpointId });
    assert.equal(before.status, 'DEAD');
    assert.equal(before.attempts, 1);

    const authorizedCalls = [];
    const recovery = new AuditCheckpointRecoveryService(connection, outbox, store, {
      async authorizeAndResolveActor(input) {
        authorizedCalls.push(input);
        assert.equal(input.principal.subject, 'verified-ops');
        assert.equal(input.action, 'REPLAY_AUDIT_CHECKPOINT');
        return { actorId: 'ops-admin-1' };
      },
    });
    const replayCommand = {
      principal: { subject: 'verified-ops' },
      checkpointId,
      expectedErrorCode: 'ACCESSDENIEDEXCEPTION',
      expectedAttempts: 1,
      reasonCode: 'IAM_POLICY_CORRECTED',
      // Deliberately supply an untrusted legacy field; runtime must ignore it.
      occurredAt: new Date('2000-01-01T00:00:00.000Z'),
    };
    const concurrentReplay = await Promise.allSettled([
      recovery.replay(replayCommand),
      recovery.replay(replayCommand),
    ]);
    const successfulReplays = concurrentReplay.filter(result => result.status === 'fulfilled');
    const rejectedReplays = concurrentReplay.filter(result => result.status === 'rejected');
    assert.equal(successfulReplays.length, 1, 'only one concurrent replay may win the terminal-state compare-and-set');
    assert.equal(rejectedReplays.length, 1, 'the losing replay must observe a state conflict');
    const replayed = successfulReplays[0].value;
    assert.equal(replayed.checkpointId, checkpointId);
    assert.equal(replayed.replayCount, 1);
    assert.match(replayed.auditId, /^[0-9a-f-]{36}$/);
    assert.equal(authorizedCalls.length, 2, 'each competing replay request must be independently authorized');

    const pending = await rows.findOne({ checkpointId });
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.attempts, 0, 'replay starts a fresh bounded delivery attempt budget');
    assert.equal(pending.replayCount, 1);
    assert.equal(pending.lastErrorCode, 'ACCESSDENIEDEXCEPTION');

    const recoveryAudit = await auditRows.findOne({ auditId: replayed.auditId });
    assert.ok(recoveryAudit);
    assert.equal(recoveryAudit.record.action, 'audit.checkpoint.replay');
    assert.equal(recoveryAudit.record.actorId, 'ops-admin-1');
    assert.equal(recoveryAudit.record.details.checkpointId, checkpointId);
    assert.equal(recoveryAudit.record.details.previousAttempts, 1);
    assert.equal(recoveryAudit.record.details.reasonCode, 'IAM_POLICY_CORRECTED');
    assert.ok(new Date(recoveryAudit.record.occurredAt).getTime() > new Date('2000-01-01T00:00:00.000Z').getTime(),
      'caller-supplied timestamps must never backdate privileged recovery evidence');
    assert.equal(await auditRows.countDocuments({
      'record.action': 'audit.checkpoint.replay',
      'record.details.checkpointId': checkpointId,
    }), 1, 'a losing concurrent replay must not leave an orphan Audit record');

    const status = await outbox.getOperationalStatus();
    assert.equal(status.capacityConsistent, true);
    assert.equal(status.activeCount, status.actualActive);

    const deniedRecovery = new AuditCheckpointRecoveryService(connection, outbox, store, {
      async authorizeAndResolveActor() { throw new Error('AUDIT_CHECKPOINT_REPLAY_FORBIDDEN'); },
    });
    await assert.rejects(() => deniedRecovery.replay({
      principal: { subject: 'untrusted' },
      checkpointId,
      expectedErrorCode: 'ACCESSDENIEDEXCEPTION',
      expectedAttempts: 1,
      reasonCode: 'UNAUTHORIZED_REPLAY',
    }), /AUDIT_CHECKPOINT_REPLAY_FORBIDDEN/);
    assert.equal((await rows.findOne({ checkpointId })).status, 'PENDING',
      'authorization failure must not mutate the checkpoint');
  } finally {
    await connection.dropDatabase().catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
});
