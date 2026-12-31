import test from 'node:test';
import assert from 'node:assert/strict';
import { OtpConsumerId, OtpDomainEvent, OtpDomainError, OtpFlowId } from '../src/Modules/OTP/Domain/index.js';

test('typed value objects normalize and compare by type and value', () => {
  const left = new OtpConsumerId(' auth ');
  const same = new OtpConsumerId('auth');
  const differentType = new OtpFlowId('auth');
  assert.equal(left.toString(), 'auth');
  assert.equal(left.equals(same), true);
  assert.equal(left.equals(differentType), false);
  assert.throws(() => new OtpConsumerId('  '), OtpDomainError);
});

test('domain events are immutable and preserve compensation links', () => {
  const original = new OtpDomainEvent({
    eventId: 'event-1', aggregateId: 'tx-1', aggregateType: 'OtpTransaction',
    eventType: 'OtpIssued', schemaVersion: 1, sequence: 1, occurredAt: 100,
    correlationId: 'corr-1', payload: { status: 'ISSUED' },
  });
  const compensation = new OtpDomainEvent({
    eventId: 'event-2', aggregateId: 'tx-1', aggregateType: 'OtpTransaction',
    eventType: 'OtpIssuanceCompensated', schemaVersion: 1, sequence: 2, occurredAt: 200,
    correlationId: 'corr-1', causationId: 'event-1', compensatesEventId: original.eventId,
    payload: { reasonCode: 'ADMINISTRATIVE_REVOCATION' },
  });
  assert.equal(compensation.compensatesEventId, original.eventId);
  assert.equal(compensation.sequence, 2);
  assert.equal(Object.isFrozen(original), true);
  assert.equal(Object.isFrozen(original.payload), true);
  assert.throws(() => new OtpDomainEvent({
    eventId: 'event-3', aggregateId: 'tx-1', aggregateType: 'OtpTransaction',
    eventType: 'Invalid', schemaVersion: 1, sequence: 0, occurredAt: 300,
    correlationId: 'corr-1', payload: {},
  }), OtpDomainError);
});
