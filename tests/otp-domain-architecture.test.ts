import test from 'node:test';
import assert from 'node:assert/strict';
import { OtpAggregateRoot, OtpConsumerId, OtpDomainEvent, OtpDomainError, OtpFlowId } from '../src/Modules/OTP/Domain/index.js';

class TestAggregate extends OtpAggregateRoot<OtpConsumerId> {
  public constructor() { super(new OtpConsumerId('aggregate-1')); }
  public record(event: OtpDomainEvent): void { this.recordDomainEvent(event); }
}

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
    eventId: 'event-1', aggregateId: 'aggregate-1', aggregateType: 'TestAggregate',
    eventType: 'OtpIssued', schemaVersion: 1, sequence: 1, occurredAt: 100,
    correlationId: 'corr-1', payload: { status: 'ISSUED' },
  });
  const compensation = new OtpDomainEvent({
    eventId: 'event-2', aggregateId: 'aggregate-1', aggregateType: 'TestAggregate',
    eventType: 'OtpIssuanceCompensated', schemaVersion: 1, sequence: 2, occurredAt: 200,
    correlationId: 'corr-1', causationId: 'event-1', compensatesEventId: original.eventId,
    payload: { reasonCode: 'ADMINISTRATIVE_REVOCATION' },
  });
  assert.equal(compensation.compensatesEventId, original.eventId);
  assert.equal(compensation.sequence, 2);
  assert.equal(Object.isFrozen(original), true);
  assert.equal(Object.isFrozen(original.payload), true);
  assert.throws(() => new OtpDomainEvent({
    eventId: 'event-3', aggregateId: 'aggregate-1', aggregateType: 'TestAggregate',
    eventType: 'Invalid', schemaVersion: 1, sequence: 0, occurredAt: 300,
    correlationId: 'corr-1', payload: {},
  }), OtpDomainError);
});

test('aggregate event buffer retains events until atomic commit acknowledgement', () => {
  const aggregate = new TestAggregate();
  const event = new OtpDomainEvent({
    eventId: 'event-1', aggregateId: 'aggregate-1', aggregateType: 'TestAggregate',
    eventType: 'OtpIssued', schemaVersion: 1, sequence: 1, occurredAt: 100,
    correlationId: 'corr-1', payload: { status: 'ISSUED' },
  });
  aggregate.record(event);
  assert.equal(aggregate.uncommittedEvents.length, 1);
  assert.throws(() => aggregate.record(event), OtpDomainError);
  assert.throws(() => aggregate.markCommitted(0), OtpDomainError);
  assert.equal(aggregate.uncommittedEvents.length, 1);
  aggregate.markCommitted(1);
  assert.equal(aggregate.aggregateVersion, 1);
  assert.equal(aggregate.uncommittedEvents.length, 0);
});
