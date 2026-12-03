import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import {
  createAuditRecord,
  MongoAppendOnlyAuditStore,
  StaticAuditKeyring,
  createAuditStreamId,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const keyA = Buffer.from('audit-test-key-version-a-32-bytes!!');
const keyB = Buffer.from('audit-test-key-version-b-32-bytes!!');

test('shared audit is transaction-bound, append-only, hash chained, tamper evident and rotation safe', {
  skip: !mongoUri,
  timeout: 30000,
}, async () => {
  const databaseName = new URL(mongoUri).pathname.replace(/^\\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 20 });
  const db = mongoose.connection.db;
  const streamId = createAuditStreamId({ module: 'SellerApplication' });
  const records = db.collection('shared_audit_records');
  const heads = db.collection('shared_audit_stream_heads');
  const keyringV1 = new StaticAuditKeyring('audit-v1', { 'audit-v1': keyA });
  const keyringV2 = new StaticAuditKeyring('audit-v2', { 'audit-v1': keyA, 'audit-v2': keyB });
  const storeV1 = new MongoAppendOnlyAuditStore(mongoose.connection, keyringV1);
  const storeV2 = new MongoAppendOnlyAuditStore(mongoose.connection, keyringV2);

  const makeRecord = (action, revision) => createAuditRecord({
    operationId: '11111111-1111-4111-8111-111111111111',
    correlationId: 'audit-test-correlation',
    module: 'SellerApplication',
    action,
    evidenceType: 'PRE_COMMIT_INTENT',
    outcome: 'ATTEMPTED',
    details: { revision },
  });

  try {
    await storeV1.ensureIndexes();
    const rollback = await mongoose.startSession();
    try {
      await assert.rejects(() => rollback.withTransaction(async () => {
        await storeV1.append(makeRecord('application.submit', 0), streamId, rollback);
        throw new Error('AUDIT_TEST_ABORT');
      }), /AUDIT_TEST_ABORT/);
    } finally {
      await rollback.endSession();
    }
    assert.equal(await records.countDocuments({ streamId }), 0, 'audit intent must roll back with its business transaction');
    assert.equal(await heads.countDocuments({ streamId }), 0, 'stream head must roll back with its audit append');

    const append = async (store, record) => {
      const session = await mongoose.startSession();
      try {
        let saved;
        await session.withTransaction(async () => { saved = await store.append(record, streamId, session); });
        return saved;
      } finally {
        await session.endSession();
      }
    };

    const first = await append(storeV1, makeRecord('application.submit', 1));
    assert.equal(first.sequence, 1);
    assert.equal(first.previousHash, '0'.repeat(64));
    const secondRecord = makeRecord('application.approve', 2);
    const second = await append(storeV2, secondRecord);
    const duplicate = await append(storeV2, secondRecord);
    assert.equal(duplicate.sequence, second.sequence, 'retrying the same auditId and content must be idempotent');
    await assert.rejects(() => append(storeV2, { ...secondRecord, details: { revision: 999 } }), /SHARED_AUDIT_IDENTITY_CONFLICT/);
    assert.equal(second.sequence, 2);
    assert.equal(second.previousHash, first.recordHash);
    assert.equal(first.keyId, 'audit-v1');
    assert.equal(second.keyId, 'audit-v2');

    const valid = await storeV2.verifyStream(streamId);
    assert.deepEqual(valid, {
      streamId, checked: 2, valid: true, complete: true, firstInvalidSequence: null, reason: 'OK',
    }, 'old signatures must remain verifiable after key rotation');

    const concurrent = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      append(storeV2, makeRecord('application.concurrent_' + index, index + 3))));
    assert.deepEqual(concurrent.map(item => item.sequence).sort((a, b) => a - b), [3,4,5,6,7,8,9,10],
      'concurrent appenders must receive a gap-free, unique sequence');
    const completeChain = await storeV2.verifyStream(streamId);
    assert.equal(completeChain.valid, true);
    assert.equal(completeChain.complete, true);
    const partialChain = await storeV2.verifyStream(streamId, { limit: 3 });
    assert.equal(partialChain.valid, true);
    assert.equal(partialChain.complete, false, 'a bounded page must not claim whole-stream verification');

    const originalRecord = await records.findOne({ streamId, sequence: 4 });
    await records.updateOne({ streamId, sequence: 4 }, { $set: { 'record.details.revision': 999 } });
    const tampered = await storeV2.verifyStream(streamId);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.firstInvalidSequence, 4);
    assert.equal(tampered.reason, 'RECORD_HASH_MISMATCH');

    await records.updateOne({ streamId, sequence: 4 }, { $set: {
      'record.details.revision': originalRecord.record.details.revision,
      signature: 'f'.repeat(64),
    } });
    const signatureTamper = await storeV2.verifyStream(streamId);
    assert.equal(signatureTamper.valid, false);
    assert.equal(signatureTamper.reason, 'SIGNATURE_INVALID');
    await records.updateOne({ streamId, sequence: 4 }, { $set: { signature: originalRecord.signature } });

    await records.deleteOne({ streamId, sequence: 10 });
    const truncated = await storeV2.verifyStream(streamId);
    assert.equal(truncated.valid, false, 'deleting the tail must be detected against the independently stored stream head');
    assert.equal(truncated.reason, 'SEQUENCE_GAP');
    assert.equal(truncated.firstInvalidSequence, 10);

    await records.deleteMany({ streamId });
    await heads.deleteMany({ streamId });
  } finally {
    await records.deleteMany({ streamId }).catch(() => undefined);
    await heads.deleteMany({ streamId }).catch(() => undefined);
    await mongoose.disconnect();
  }
});
