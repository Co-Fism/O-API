import test from 'node:test';
import assert from 'node:assert/strict';
import { OtpAggregateRoot, OtpConsumerId, OtpDomainError, OtpFlowId } from '../src/Modules/OTP/Domain/index.js';
import type { OtpEventMetadata } from '../src/Modules/OTP/Domain/index.js';

class TestAggregate extends OtpAggregateRoot<OtpConsumerId> {
  public constructor() { super(new OtpConsumerId('aggregate-1')); }
  public record(metadata: OtpEventMetadata): void {
    this.recordEvent('Otp.TestRecorded', metadata.occurredAt, metadata, { status: 'RECORDED' });
  }
}

const metadata: OtpEventMetadata = {
  eventId: '00000000-0000-4000-8000-000000000001',
  operationId: '00000000-0000-4000-8000-000000000002',
  correlationId: 'correlation-1',
  occurredAt: 100,
};

test('typed value objects normalize and compare by type and value', () => {
  const left = new OtpConsumerId(' auth ');
  const same = new OtpConsumerId('auth');
  const differentType = new OtpFlowId('auth');
  assert.equal(left.toString(), 'auth');
  assert.equal(left.equals(same), true);
  assert.equal(left.equals(differentType), false);
  assert.throws(() => new OtpConsumerId('  '), OtpDomainError);
});

test('aggregate event buffer is immutable, ordered and retained until commit', () => {
  const aggregate = new TestAggregate();
  aggregate.record(metadata);
  const [event] = aggregate.uncommittedEvents;
  assert.ok(event);
  assert.equal(event.eventType, 'Otp.TestRecorded');
  assert.equal(event.sequence, 1);
  assert.equal(Object.isFrozen(event), true);
  assert.equal(Object.isFrozen(event.payload), true);
  assert.throws(() => aggregate.record(metadata), OtpDomainError);
  assert.throws(() => aggregate.markCommitted(0), OtpDomainError);
  assert.equal(aggregate.uncommittedEvents.length, 1);
  aggregate.markCommitted(1);
  assert.equal(aggregate.aggregateVersion, 1);
  assert.equal(aggregate.uncommittedEvents.length, 0);
});
