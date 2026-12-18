import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AddressAggregate } from '../src/Modules/Address/Domain/Aggregates/Address.aggregate.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';
import { AddressAggregatePersistenceSchema, AddressAggregatePersistenceSchemaFactory } from '../src/Modules/Address/Infrastructure/Schemas/AddressAggregatePersistence.schema.ts';
import { AddressAggregateMongoRepository, AddressAggregateConcurrencyError, AddressDefaultConflictError } from '../src/Modules/Address/Infrastructure/Repositories/AddressAggregateRepository.mongo.ts';
import { MongoAddressUnitOfWork } from '../src/Modules/Address/Infrastructure/Transactions/MongoAddressUnitOfWork.ts';

const ownerUserId = 'address-stage-b:test-owner';
let connection;
let repository;
let unitOfWork;
let model;

function createAggregate(options = {}) {
  const buyer = BuyerIdentity.create({ fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  return AddressAggregate.create({
    ownerUserId: options.ownerUserId ?? ownerUserId,
    label: options.label ?? 'Home',
    location: AddressLocation.create({
      countryCode: 'DE',
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    }),
    details: AddressDetails.create({
      addressLine: 'Example Street 10',
      street: 'Example Street',
      unit: '4B',
    }),
    buyer,
    recipient: options.recipientIsBuyer === false
      ? RecipientIdentity.create({ fullName: 'Recipient Snapshot', phone: '+4915111111111' })
      : RecipientIdentity.sameAsBuyer(buyer),
    ...(options.isDefault === undefined ? {} : { isDefault: options.isDefault }),
  });
}

async function persistNew(aggregate) {
  await unitOfWork.execute(async session => repository.save(aggregate, session));
  aggregate.clearEvents();
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; Address persistence tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address persistence tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  unitOfWork = new MongoAddressUnitOfWork(connection);
  await repository.onModuleInit();
  await model.deleteMany({ ownerUserId: /^address-stage-b:/ }).exec();
});

after(async () => {
  if (connection) await connection.close();
});

test('aggregate persistence round-trips buyer and recipient snapshots without touching the legacy collection', async () => {
  const aggregate = createAggregate({ recipientIsBuyer: false });
  await persistNew(aggregate);

  const restored = await unitOfWork.execute(session =>
    repository.findById(aggregate.getId(), ownerUserId, session),
  );

  assert.ok(restored);
  assert.equal(restored.getId(), aggregate.getId());
  assert.equal(restored.getVersion(), 1);
  assert.equal(restored.getBuyer().getFullName(), 'Buyer Snapshot');
  assert.equal(restored.getRecipient().getFullName(), 'Recipient Snapshot');
  assert.equal(restored.getRecipient().isBuyer(), false);
  assert.equal(restored.getLocation().getCity().name, 'Hamburg');
  assert.equal(restored.getDetails().getUnit(), '4B');
  assert.equal(restored.getAddressEvents().length, 0);
  const crossOwner = await unitOfWork.execute(session =>
    repository.findById(aggregate.getId(), 'another-owner', session),
  );
  assert.equal(crossOwner, null, 'aggregate reads must be owner-scoped');
  assert.equal(await connection.collection('addresses').countDocuments({}), 0);
});

test('repository preserves pending events and uses optimistic aggregate-version matching', async () => {
  const aggregate = createAggregate();
  await unitOfWork.execute(async session => repository.save(aggregate, session));
  assert.equal(aggregate.getAddressEvents().length, 1, 'repository must not clear events before commit');
  aggregate.clearEvents();

  const firstCopy = await unitOfWork.execute(session =>
    repository.findById(aggregate.getId(), ownerUserId, session),
  );
  const staleCopy = await unitOfWork.execute(session =>
    repository.findById(aggregate.getId(), ownerUserId, session),
  );
  assert.ok(firstCopy && staleCopy);

  firstCopy.update({ label: 'Work' });
  await unitOfWork.execute(async session => repository.save(firstCopy, session));
  firstCopy.clearEvents();

  staleCopy.update({ label: 'Stale write' });
  await assert.rejects(
    unitOfWork.execute(async session => repository.save(staleCopy, session)),
    error => error instanceof AddressAggregateConcurrencyError,
  );

  const latest = await unitOfWork.execute(session =>
    repository.findById(aggregate.getId(), ownerUserId, session),
  );
  assert.equal(latest?.getLabel(), 'Work');
  assert.equal(latest?.getVersion(), 2);
});

test('transaction abort rolls back the aggregate write', async () => {
  const aggregate = createAggregate();
  await assert.rejects(
    unitOfWork.execute(async session => {
      await repository.save(aggregate, session);
      throw new Error('forced-transaction-abort');
    }),
    /forced-transaction-abort/,
  );
  const found = await model.findOne({ aggregateId: aggregate.getId() }).exec();
  assert.equal(found, null);
  assert.equal(aggregate.getAddressEvents().length, 1);
});

test('one active default per owner is enforced and switching defaults is atomic', async () => {
  const first = createAggregate({ isDefault: true });
  const second = createAggregate({ isDefault: false });
  await persistNew(first);
  await persistNew(second);

  const conflicting = createAggregate({ isDefault: true });
  await assert.rejects(
    unitOfWork.execute(async session => repository.save(conflicting, session)),
    error => error instanceof AddressDefaultConflictError,
  );

  await unitOfWork.execute(async session => {
    const currentDefault = await repository.findDefaultByOwner(ownerUserId, session);
    const target = await repository.findById(second.getId(), ownerUserId, session);
    assert.ok(currentDefault && target);
    currentDefault.unmarkAsDefault();
    target.markAsDefault();
    await repository.save(currentDefault, session);
    await repository.save(target, session);
  });

  const defaults = await model.find({
    ownerUserId,
    isDefault: true,
    deletedAt: null,
  }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId.toHexString(), second.getId());
});

test('soft deletion is persisted and excluded from active owner listings', async () => {
  const aggregate = createAggregate();
  await persistNew(aggregate);
  aggregate.delete();
  await unitOfWork.execute(async session => repository.save(aggregate, session));

  const active = await unitOfWork.execute(session =>
    repository.findActiveByOwner(ownerUserId, session),
  );
  const deleted = await unitOfWork.execute(session =>
    repository.findById(aggregate.getId(), ownerUserId, session),
  );
  assert.equal(active.some(item => item.getId() === aggregate.getId()), false);
  assert.equal(deleted?.isDeleted(), true);
});


test('repository reads fail closed without an active transaction', async () => {
  await assert.rejects(
    repository.findById('00000000-0000-4000-8000-000000000000', ownerUserId, { inTransaction: () => false }),
    /ADDRESS_AGGREGATE_REPOSITORY_REQUIRES_ACTIVE_TRANSACTION/,
  );
});

test('persistence mapper rejects a corrupted same-as-buyer recipient snapshot', async () => {
  const aggregate = createAggregate({ recipientIsBuyer: true });
  await persistNew(aggregate);
  await model.updateOne(
    { aggregateId: aggregate.getId() },
    { $set: { 'recipient.fullName': 'Tampered Recipient' } },
  ).exec();

  await assert.rejects(
    unitOfWork.execute(session => repository.findById(aggregate.getId(), ownerUserId, session)),
    /ADDRESS_PERSISTED_BUYER_RECIPIENT_SNAPSHOT_MISMATCH/,
  );
});

test('repository startup fails closed on transitional UUID aggregate IDs without rewriting them', async () => {
  const transitionalId = '4f8d7a2c-8a12-4f3d-9b72-6c8a9f3e2d10';
  await model.collection.insertOne({ aggregateId: transitionalId, ownerUserId });
  try {
    const guardedRepository = new AddressAggregateMongoRepository(model);
    await assert.rejects(
      guardedRepository.onModuleInit(),
      /ADDRESS_CANONICAL_ID_MIGRATION_REQUIRED:1/,
    );
    const untouched = await model.collection.findOne({ aggregateId: transitionalId });
    assert.equal(untouched?.aggregateId, transitionalId, 'the startup guard must never mutate transitional records');
  } finally {
    await model.collection.deleteOne({ aggregateId: transitionalId });
  }
});
