import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  AuditRecordSchema,
  createAuditRecord,
  createDomainEventEnvelope,
  createOperationAttempt,
  finishOperationAttempt,
  DomainEventSchemaRegistry,
  OperationAttemptSchema,
  UnsupportedDomainEventVersionError,
} from '../src/Shared/EventAudit/index.ts';

const eventPayloadSchema = z.object({
  aggregateId: z.string().min(1),
  revision: z.number().int().positive(),
}).strict();

test('domain event factory creates stable identities and a timezone-aware envelope', () => {
  const event = createDomainEventEnvelope({
    module: 'SellerApplication',
    eventName: 'SellerApplication.Submitted',
    schemaVersion: 1,
    correlationId: 'request-correlation-1',
    payload: { aggregateId: 'application-1', revision: 3 },
  });

  assert.match(event.eventId, /^[0-9a-f-]{36}$/i);
  assert.match(event.operationId, /^[0-9a-f-]{36}$/i);
  assert.equal(event.correlationId, 'request-correlation-1');
  assert.equal(event.schemaVersion, 1);
  assert.ok(Number.isFinite(Date.parse(event.occurredAt)));
  assert.ok(Object.isFrozen(event));
  assert.ok(Object.isFrozen(event.payload));
});

test('domain event factory rejects malformed identity, versions and payload shape', () => {
  assert.throws(() => createDomainEventEnvelope({
    module: 'SellerApplication',
    eventName: 'SellerApplication.Submitted',
    schemaVersion: 0,
    payload: {},
  }));

  assert.throws(() => createDomainEventEnvelope({
    module: 'SellerApplication',
    eventName: 'SellerApplication.Submitted',
    schemaVersion: 1,
    payload: { invalid: Number.NaN },
  }));

  assert.throws(() => createDomainEventEnvelope({
    module: 'Seller Application',
    eventName: 'SellerApplication.Submitted',
    schemaVersion: 1,
    payload: {},
  }));
});

test('registry validates payloads and rejects unsupported event versions', () => {
  const registry = new DomainEventSchemaRegistry();
  registry.register('SellerApplication.Submitted', 1, eventPayloadSchema, { retentionPolicy: { policyId: 'seller-application-record', policyVersion: 1, mode: 'PERMANENT', retentionScore: '100' } });

  const envelope = createDomainEventEnvelope({
    module: 'SellerApplication',
    eventName: 'SellerApplication.Submitted',
    schemaVersion: 1,
    payload: { aggregateId: 'application-1', revision: 3 },
  });

  assert.deepEqual(registry.parse(envelope).payload, {
    aggregateId: 'application-1',
    revision: 3,
  });
  assert.throws(() => registry.register('SellerApplication.Submitted', 1, eventPayloadSchema));

  const unsupported = { ...envelope, schemaVersion: 2 };
  assert.throws(
    () => registry.parse(unsupported),
    error => error instanceof UnsupportedDomainEventVersionError,
  );

  const invalidPayload = { ...envelope, payload: { aggregateId: 'application-1', revision: '3' } };
  assert.throws(() => registry.parse(invalidPayload));
});

test('operation attempt separates per-attempt identity from stable event identity', () => {
  const first = createOperationAttempt({
    operationId: '11111111-1111-4111-8111-111111111111',
    eventId: '22222222-2222-4222-8222-222222222222',
    attemptNumber: 1,
    kind: 'AUTOMATIC',
  });
  const replay = createOperationAttempt({
    operationId: first.operationId,
    eventId: first.eventId,
    attemptNumber: 2,
    kind: 'MANUAL_REPLAY',
    actorId: 'operator-1',
  });

  assert.notEqual(first.attemptId, replay.attemptId);
  assert.equal(first.eventId, replay.eventId);
  assert.equal(replay.attemptNumber, 2);
  assert.equal(replay.kind, 'MANUAL_REPLAY');
  const completed = finishOperationAttempt(replay, 'FAILED', { errorCode: 'PUBLISH_TIMEOUT' });
  assert.equal(completed.outcome, 'FAILED');
  assert.equal(completed.errorCode, 'PUBLISH_TIMEOUT');
  assert.throws(() => finishOperationAttempt(completed, 'SUCCEEDED'));
  assert.throws(() => finishOperationAttempt(first, 'FAILED'));
  assert.equal(OperationAttemptSchema.safeParse({
    ...first,
    outcome: 'FAILED',
  }).success, false);
});

test('audit record requires explicit evidence classification and normalized outcome', () => {
  const record = createAuditRecord({
    operationId: '11111111-1111-4111-8111-111111111111',
    correlationId: 'request-correlation-1',
    module: 'SellerApplication',
    action: 'seller_application.submitted',
    evidenceType: 'COMMITTED',
    outcome: 'SUCCEEDED',
    details: { revision: 3 },
  });

  assert.match(record.auditId, /^[0-9a-f-]{36}$/i);
  assert.equal(record.evidenceType, 'COMMITTED');
  assert.equal(AuditRecordSchema.safeParse({ ...record, outcome: 'FAILED' }).success, false,
    'COMMITTED evidence cannot describe a failed or uncommitted mutation');
  assert.equal(AuditRecordSchema.safeParse({ ...record, evidenceType: 'PRE_COMMIT_INTENT', outcome: 'SUCCEEDED' }).success, false,
    'pre-commit intent must never be represented as a committed success');
  assert.equal(AuditRecordSchema.safeParse({
    ...record,
    evidenceType: 'SUCCESS',
  }).success, false);
  assert.throws(() => createAuditRecord({
    operationId: '11111111-1111-4111-8111-111111111111',
    correlationId: 'request-correlation-1',
    module: 'SellerApplication',
    action: 'seller_application.submitted',
    evidenceType: 'COMMITTED',
    outcome: 'SUCCEEDED',
    details: { nested: { phoneNumber: '+12025550123' } },
  }));
});
