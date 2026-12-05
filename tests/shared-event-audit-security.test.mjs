import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuditRecord } from '../src/Shared/EventAudit/Contracts/AuditRecord.ts';

function record(details) {
  return {
    operationId: '11111111-1111-4111-8111-111111111111',
    correlationId: 'audit-security-test',
    module: 'SellerApplication',
    action: 'seller_application.security_test',
    evidenceType: 'HTTP_OUTCOME',
    outcome: 'REJECTED',
    details,
  };
}

test('audit details reject normalized credential, session and transport-secret key variants recursively', () => {
  const sensitiveKeys = [
    'apiKey', 'api_key', 'privateKey', 'private_key', 'accessKey',
    'session_key', 'authorization', 'cookie', 'setCookie',
    'credential', 'bearerToken', 'refresh_token', 'secretAccessKey',
  ];
  for (const key of sensitiveKeys) {
    assert.throws(() => createAuditRecord(record({ nested: [{ [key]: 'must-not-be-persisted' }] })), undefined, key);
  }
});

test('audit details continue to allow bounded non-sensitive operational facts', () => {
  const audit = createAuditRecord(record({
    revision: 4,
    decision: 'REJECTED',
    policyCode: 'DOCUMENT_MISMATCH',
    nested: { retryable: false, source: 'review-workflow' },
  }));
  assert.equal(audit.details.revision, 4);
  assert.equal(audit.details.nested.source, 'review-workflow');
});
