import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClientSession } from 'mongoose';
import { AddressAggregate } from '../src/Modules/Address/Domain/Aggregates/Address.aggregate.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';
import { CountryPostalCode } from '../src/Modules/Address/Domain/ValueObjects/CountryPostalCode.vo.ts';
import { AddressEventAuditAdapter, registerAddressDomainEvents } from '../src/Modules/Address/Infrastructure/EventAudit/AddressEventAudit.adapter.ts';
import { DomainEventSchemaRegistry } from '../src/Shared/EventAudit/Registry/DomainEventSchemaRegistry.ts';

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
  assert.deepEqual(Object.keys(created.payload).sort(), ['aggregateId', 'aggregateVersion']);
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

  const captured: Array<{ event: unknown; audit: unknown; session: unknown }> = [];
  const appender = {
    async append(event: unknown, audit: unknown, session: unknown) {
      captured.push({ event, audit, session });
      const envelope = event as { eventId: string };
      return { eventId: envelope.eventId, auditId: 'audit-1', streamId: 'address-stream' };
    },
  };
  const adapter = new AddressEventAuditAdapter(appender as never);
  const session = { inTransaction: () => true } as unknown as ClientSession;
  const results = await adapter.append(address.getAddressEvents(), {
    operationId: '123e4567-e89b-42d3-a456-426614174000',
    correlationId: 'request-123',
    actorId: 'user-123',
  }, session);

  assert.equal(results.length, 1);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].session, session);
  const envelope = registry.parse(captured[0].event);
  assert.equal(envelope.module, 'Address');
  assert.equal(envelope.eventName, 'Address.Created');
  assert.equal(JSON.stringify(envelope.payload).includes('Buyer Private Name'), false);
  assert.equal(JSON.stringify(envelope.payload).includes('+989123456789'), false);

  const audit = captured[0].audit as { evidenceType: string; outcome: string; details: Record<string, unknown> };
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
  const adapter = new AddressEventAuditAdapter({ append: async () => { throw new Error('must not append'); } } as never);
  await assert.rejects(
    adapter.append([], {
      operationId: '123e4567-e89b-42d3-a456-426614174000',
      correlationId: 'request-123',
    }, { inTransaction: () => false } as unknown as ClientSession),
    /ADDRESS_EVENT_AUDIT_REQUIRES_ACTIVE_TRANSACTION/,
  );
});
