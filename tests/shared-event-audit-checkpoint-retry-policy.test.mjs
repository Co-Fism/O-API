import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AuditCheckpointDeliveryWorker,
  classifyAuditCheckpointFailure,
} from '../src/Shared/EventAudit/Operations/AuditCheckpointDeliveryWorker.ts';

const cases = [
  ['AWS AccessDeniedException', { code: 'AccessDeniedException', kind: 'ACCESS_DENIED', httpStatusCode: 403 }, 'DEAD'],
  ['invalid request', { code: 'InvalidRequest', kind: 'INVALID_REQUEST', httpStatusCode: 400 }, 'DEAD'],
  ['immutable checkpoint conflict', new Error('AUDIT_CHECKPOINT_IMMUTABLE_KEY_CONFLICT'), 'DEAD'],
  ['bucket immutability configuration failure', new Error('AWS_S3_AUDIT_BUCKET_NOT_IMMUTABLE'), 'DEAD'],
  ['unclassified AWS conflict remains bounded', { code: 'ConflictException', kind: 'CONFLICT', httpStatusCode: 409 }, 'RETRY'],
  ['missing bucket during provisioning', { code: 'NoSuchBucket', kind: 'NOT_FOUND', httpStatusCode: 404 }, 'RETRY'],
  ['missing object', { code: 'NoSuchKey', kind: 'NOT_FOUND', httpStatusCode: 404 }, 'DEAD'],
  ['throttling', { code: 'ThrottlingException', kind: 'THROTTLED', httpStatusCode: 429 }, 'RETRY'],
  ['service outage', { code: 'InternalError', kind: 'TRANSIENT', httpStatusCode: 500 }, 'RETRY'],
  ['unknown provider failure', new Error('provider response was malformed'), 'RETRY'],
  ['local input type error', new TypeError('invalid local input'), 'DEAD'],
];

test('checkpoint failure classifier distinguishes terminal, recoverable and bounded-unknown failures', () => {
  for (const [label, error, expected] of cases) {
    assert.equal(classifyAuditCheckpointFailure(error), expected, label);
  }
});

test('worker immediately dead-letters terminal failures and preserves bounded retry for recoverable failures', async () => {
  for (const [label, error, expected] of cases) {
    let failed;
    const claim = {
      streamId: 'audit-stream-test', sequence: 1, previousHash: 'a'.repeat(64), recordHash: 'b'.repeat(64),
      keyId: 'test-key', signatureAlgorithm: 'HMAC_SHA256', signature: 'signature',
      appendedAt: new Date(), checkpointId: 'c'.repeat(64), leaseToken: 'lease-token',
      fence: 1, attempts: 1, workerId: 'retry-policy-worker',
    };
    const outbox = {
      async claimNext() { return failed ? null : claim; },
      async markPublished() { return true; },
      async markFailed(_claim, _code, _retryAt, terminal) {
        failed = { terminal };
        return terminal ? 'DEAD' : 'RETRY';
      },
    };
    const worker = new AuditCheckpointDeliveryWorker(outbox, {
      async publish() { throw error; },
    }, {
      workerId: 'retry-policy-worker',
      batchSize: 1,
      random: () => 0.5,
    });
    const result = await worker.pollOnce();
    assert.equal(result.claimed, 1, label);
    assert.equal(result.dead, expected === 'DEAD' ? 1 : 0, label);
    assert.equal(result.retried, expected === 'RETRY' ? 1 : 0, label);
    assert.equal(failed.terminal, expected === 'DEAD', label);
  }
});
