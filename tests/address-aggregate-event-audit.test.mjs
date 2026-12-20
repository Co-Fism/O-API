import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressAggregate } from '../src/Modules/Address/Domain/Aggregates/Address.aggregate.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';
import { CountryPostalCode } from '../src/Modules/Address/Domain/ValueObjects/CountryPostalCode.vo.ts';
import { AddressEventAuditAdapter, registerAddressDomainEvents } from '../src/Modules/Address/Infrastructure/EventAudit/AddressEventAudit.adapter.ts';
import { DomainEventSchemaRegistry } from '../src/Shared/EventAudit/Registry/DomainEventSchemaRegistry.ts';
import { TransactionalEventAuditAppender } from '../src/Shared/EventAudit/Operations/TransactionalEventAuditAppender.ts';
import { createMongoAddressTransactionContext, revokeMongoAddressTransactionContext } from '../src/Modules/Address/Infrastructure/Transactions/MongoAddressTransactionContext.ts';

function createAggregate() {
  const buyer = BuyerIdentity.create({ fullName: 'Buyer Private Name', phone: '+989123456789' });
  return AddressAggregate.create({
    ownerUserId: 'user-123',
    label: ' Home ',
    location: AddressLocation.create({
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    }),
    details: AddressDetails.create({
      addressLine: 'خیابان نمونه، پلاک ۱۲',
      street: 'خیابان نمونه',
    }),
    postalCode: CountryPostalCode.create('IR', '۱۲۳۴۵۶۷۸۹۰'),
    buyer,
    recipient: RecipientIdentity.sameAsBuyer(buyer),
  }, new Date('2026-12-15T10:00:00.000Z'));
}

test('Address aggregate raises immutable metadata-only events and versions every state change', () => {
  const address = createAggregate();
  assert.equal(address.getVersion(), 1);
  assert.equal(address.getAddressEvents().length, 1);
  const created = address.getAddressEvents()[0];
  assert.equal(created.eventName, 'Address.Created');
  assert.equal(created.aggregateVersion, 1);
  assert.equal(Object.isFrozen(created), true);
  assert.equal(Object.isFrozen(created.payload), true);
  assert.deepEqual(Object.keys(created.payload).sort(), ['aggregateId', 'aggregateVersion', 'isDefault']);
  assert.equal(JSON.stringify(created).includes('Buyer Private Name'), false);
  assert.equal(JSON.stringify(created).includes('+989123456789'), false);

  address.update({ label: '  Work  ' }, new Date('2026-12-15T10:01:00.000Z'));
  assert.equal(address.getLabel(), 'Work');
  assert.equal(address.getVersion(), 2);
  assert.deepEqual(address.getAddressEvents()[1].payload.changedFields, ['label']);

  address.update({ label: 'Work' }, new Date('2026-12-15T10:02:00.000Z'));
  assert.equal(address.getVersion(), 2, 'no-op updates must not emit events or increment the version');
});

test('default changes are idempotent and deleted aggregates reject further mutations', () => {
  const address = createAggregate();
  address.markAsDefault(new Date('2026-12-15T10:01:00.000Z'));
  address.markAsDefault(new Date('2026-12-15T10:02:00.000Z'));
  assert.equal(address.getIsDefault(), true);
  assert.equal(address.getVersion(), 2);
  assert.equal(address.getAddressEvents()[1].eventName, 'Address.DefaultChanged');

  address.delete(new Date('2026-12-15T10:03:00.000Z'));
  assert.equal(address.isDeleted(), true);
  assert.equal(address.getAddressEvents().at(-1)?.eventName, 'Address.Deleted');
  assert.throws(() => address.markAsDefault(), /is deleted/);
});

test('restore rehydrates state without replaying creation events', () => {
  const original = createAggregate();
  const restored = AddressAggregate.restore({
    id: original.getId(),
    ownerUserId: original.getOwnerUserId(),
    label: original.getLabel(),
    location: original.getLocation(),
    details: original.getDetails(),
    postalCode: CountryPostalCode.create('IR', '1234567890'),
    buyer: original.getBuyer(),
    recipient: original.getRecipient(),
    isDefault: original.getIsDefault(),
    version: original.getVersion(),
    createdAt: original.getCreatedAt(),
    updatedAt: original.getUpdatedAt(),
  });
  assert.equal(restored.getId(), original.getId());
  assert.equal(restored.getVersion(), original.getVersion());
  assert.equal(restored.getAddressEvents().length, 0);
});

test('Address EventAudit adapter appends strict PII-free envelopes and committed audit facts in one session', async () => {
  const address = createAggregate();
  const registry = new DomainEventSchemaRegistry();
  registerAddressDomainEvents(registry, {
    policyId: 'AddressAudit',
    policyVersion: 1,
    mode: 'TTL',
    ttlSeconds: 31_536_000,
    retentionScore: '100',
    legalHold: false,
  });

  const outboxCalls = [];
  const auditCalls = [];
  const outbox = {
    async append(event, retention, session) {
      outboxCalls.push({ event, retention, session });
    },
  };
  const auditStore = {
    async append(record, streamId, session) {
      auditCalls.push({ record, streamId, session });
      return { auditId: record.auditId, streamId, sequence: 1, record, previousHash: '0'.repeat(64), recordHash: '1'.repeat(64), keyId: 'test-key', signature: 'test-signature', appendedAt: new Date() };
    },
  };
  const appender = new TransactionalEventAuditAppender(registry, outbox, auditStore);
  const adapter = new AddressEventAuditAdapter(appender);
  const session = { inTransaction: () => true };
  const transaction = createMongoAddressTransactionContext(session);
  const results = await adapter.append(address.getAddressEvents(), {
    operationId: '123e4567-e89b-42d3-a456-426614174000',
    correlationId: 'request-123',
    actorId: 'user-123',
  }, transaction);
  revokeMongoAddressTransactionContext(transaction);

  assert.equal(results.length, 1);
  assert.equal(outboxCalls.length, 1);
  assert.equal(auditCalls.length, 1);
  assert.equal(outboxCalls[0].session, session);
  assert.equal(auditCalls[0].session, session);
  const envelope = registry.parse(outboxCalls[0].event);
  assert.equal(envelope.module, 'Address');
  assert.equal(envelope.eventName, 'Address.Created');
  assert.equal(envelope.schemaVersion, 2, 'new events must use the canonical AddressId schema version');
  const historicalUuidEnvelope = {
    ...envelope,
    schemaVersion: 1,
    payload: { ...envelope.payload, aggregateId: '4f8d7a2c-8a12-4f3d-9b72-6c8a9f3e2d10' },
  };
  assert.doesNotThrow(() => registry.parse(historicalUuidEnvelope), 'historical UUID event envelopes remain readable under schema version 1');
  assert.equal(JSON.stringify(envelope.payload).includes('Buyer Private Name'), false);
  assert.equal(JSON.stringify(envelope.payload).includes('+989123456789'), false);

  const audit = auditCalls[0].record;
  assert.equal(audit.evidenceType, 'COMMITTED');
  assert.equal(audit.outcome, 'SUCCEEDED');
  assert.deepEqual(Object.keys(audit.details).sort(), ['aggregateId', 'aggregateVersion', 'domainEventId']);
  assert.equal(JSON.stringify(audit).includes('+989123456789'), false);

  assert.throws(() => registry.parse({
    ...envelope,
    payload: { ...envelope.payload, receiverPhone: '+989123456789' },
  }));
});

test('Address EventAudit adapter fails closed outside an active transaction', async () => {
  const adapter = new AddressEventAuditAdapter({ append: async () => { throw new Error('must not append'); } });
  await assert.rejects(
    adapter.append([], {
      operationId: '123e4567-e89b-42d3-a456-426614174000',
      correlationId: 'request-123',
    }, { inTransaction: () => false }),
    /ADDRESS_EVENT_AUDIT_REQUIRES_ACTIVE_TRANSACTION/,
  );
});

test('country/postal invariants and invalid timestamps fail before mutating aggregate state', () => {
  const address = createAggregate();
  const originalVersion = address.getVersion();
  const originalLabel = address.getLabel();
  const germanLocation = AddressLocation.create({
    countryCode: 'DE',
    province: { id: 'de-berlin', name: 'Berlin' },
    city: { id: 'de-berlin-city', name: 'Berlin' },
  });

  assert.throws(() => address.update({ location: germanLocation }));
  assert.equal(address.getLocation().getCountryCode(), 'IR');
  assert.equal(address.getVersion(), originalVersion);
  assert.equal(address.getLabel(), originalLabel);

  assert.throws(() => address.update({ label: 'Changed' }, new Date(Number.NaN)));
  assert.equal(address.getLabel(), originalLabel);
  assert.equal(address.getVersion(), originalVersion);

  assert.throws(() => AddressAggregate.create({
    ownerUserId: 'user-123',
    label: 'Home',
    location: germanLocation,
    details: AddressDetails.create({ addressLine: 'Berlin' }),
    postalCode: CountryPostalCode.create('IR', '1234567890'),
    buyer: BuyerIdentity.create({ fullName: 'Buyer', phone: '+4915112345678' }),
    recipient: RecipientIdentity.create({ fullName: 'Recipient', phone: '+4915112345678' }),
  }), /country must match/);
});
