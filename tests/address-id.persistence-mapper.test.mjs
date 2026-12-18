import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressAggregate } from '../src/Modules/Address/Domain/Aggregates/Address.aggregate.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';
import { AddressAggregatePersistenceMapper } from '../src/Modules/Address/Infrastructure/Mappers/AddressAggregatePersistence.mapper.ts';

function createAggregate() {
  const buyer = BuyerIdentity.create({ fullName: 'Buyer Name', phone: '+4915112345678' });
  return AddressAggregate.create({
    ownerUserId: '65b2f6d2a3c4d5e6f7a8b901',
    label: 'Home',
    location: AddressLocation.create({ countryCode: 'DE', city: { id: 'hamburg', name: 'Hamburg' } }),
    details: AddressDetails.create({ addressLine: 'Example Street 1' }),
    buyer,
    recipient: RecipientIdentity.sameAsBuyer(buyer),
  });
}

test('Address aggregate persistence maps canonical string identity to BSON ObjectId and back', () => {
  const aggregate = createAggregate();
  const stored = AddressAggregatePersistenceMapper.toPersistence(aggregate);

  assert.equal(typeof stored.aggregateId.toHexString, 'function');
  assert.equal(stored.aggregateId.toHexString(), aggregate.getId());

  const restored = AddressAggregatePersistenceMapper.toDomain(stored);
  assert.equal(restored.getId(), aggregate.getId());
  assert.equal(restored.getOwnerUserId(), aggregate.getOwnerUserId());
  assert.equal(restored.getVersion(), aggregate.getVersion());
});

test('Address persistence mapper rejects a transitional UUID instead of coercing it', () => {
  const aggregate = createAggregate();
  const stored = AddressAggregatePersistenceMapper.toPersistence(aggregate);
  assert.throws(
    () => AddressAggregatePersistenceMapper.toDomain({ ...stored, aggregateId: '4f8d7a2c-8a12-4f3d-9b72-6c8a9f3e2d10' }),
  );
});
