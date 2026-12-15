import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateAddressAggregateDto } from '../src/Modules/Address/Application/Dtos/CreateAddressAggregate.dto.ts';
import { UpdateAddressAggregateDto } from '../src/Modules/Address/Application/Dtos/UpdateAddressAggregate.dto.ts';
import { AddressAggregateApplicationService } from '../src/Modules/Address/Application/Services/AddressAggregateApplication.service.ts';
import { AddressCountryPolicyRegistry } from '../src/Modules/Address/Domain/Policies/AddressCountryPolicyRegistry.ts';
import { ConfiguredCountryAddressValidationPolicy } from '../src/Modules/Address/Domain/Policies/ConfiguredCountryAddressValidation.policy.ts';
import { AddressAggregatePersistenceSchema, AddressAggregatePersistenceSchemaFactory } from '../src/Modules/Address/Infrastructure/Schemas/AddressAggregatePersistence.schema.ts';
import { AddressAggregateMongoRepository } from '../src/Modules/Address/Infrastructure/Repositories/AddressAggregateRepository.mongo.ts';
import { MongoAddressUnitOfWork } from '../src/Modules/Address/Infrastructure/Transactions/MongoAddressUnitOfWork.ts';

const owners = [
  new mongoose.Types.ObjectId().toHexString(),
  new mongoose.Types.ObjectId().toHexString(),
  new mongoose.Types.ObjectId().toHexString(),
  new mongoose.Types.ObjectId().toHexString(),
];
const context = owner => ({ operationId: randomUUID(), correlationId: randomUUID(), actorId: owner });
let connection;
let model;
let repository;
let unitOfWork;
let service;
let audit;
let countryPolicies;

function dto(label, options = {}) {
  return {
    label,
    location: {
      countryCode: 'DE',
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
    details: { addressLine: 'Example Street 10', street: 'Example Street', unit: '4B' },
    recipient: options.sameAsBuyer === false
      ? { sameAsBuyer: false, fullName: 'Recipient Person', phone: '+4915111111111' }
      : { sameAsBuyer: true },
    ...(options.isDefault === undefined ? {} : { isDefault: options.isDefault }),
  };
}

function fakeUser(phone = '+4915112345678') {
  return {
    // Deliberately has no getRole() method: Address must not require CUSTOMER role.
    getFullname: () => ({ getValue: () => 'Buyer Snapshot' }),
    getPhonenumber: () => phone ? ({ getValue: () => phone }) : null,
  };
}

function configuredTestPolicy(countryCode, options = {}) {
  const isIran = countryCode === 'IR';
  return new ConfiguredCountryAddressValidationPolicy({
    countryCode,
    policyVersion: 1,
    postalCode: {
      required: options.postalRequired ?? false,
      format: isIran ? 'DIGITS' : 'ALPHANUMERIC',
      minLength: options.postalRequired ? 5 : (isIran ? 10 : 1),
      maxLength: isIran ? 10 : 15,
    },
    phone: isIran
      ? { mode: 'NATIONAL_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalMinLength: 11, nationalMaxLength: 11 }
      : { mode: 'E164' },
    requiredAdministrativeAreas: options.requiredAreas ?? (isIran ? ['province', 'city'] : []),
    requiredDetails: options.requiredDetails ?? [],
    fields: {
      senderFullName: { required: true, type: 'NAME', minLength: 3, maxLength: 100, pattern: '^[\\p{L}\\p{M}][\\p{L}\\p{M}\\s.\u0027’\\-]{1,99}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      senderPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      recipientFullName: { required: true, type: 'NAME', minLength: 1, maxLength: 160, pattern: '^.{1,160}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      recipientPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      postalCode: {
        required: options.postalRequired ?? false, type: 'POSTAL_CODE',
        minLength: options.postalRequired ? 5 : (isIran ? 10 : 1),
        maxLength: isIran ? 10 : 15,
        pattern: isIran ? '^[0-9]{10}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
 : (options.postalRequired ? '^[0-9]{5}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
 : '^[A-Z0-9][A-Z0-9 -]{0,14}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
),
        flags: 'u',
      },
      label: { required: true, type: 'STRING', minLength: 1, maxLength: 80, pattern: '^.{1,80}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      addressLine: { required: true, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      street: { required: (options.requiredDetails ?? []).includes('street'), type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      alley: { required: (options.requiredDetails ?? []).includes('alley'), type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      plaque: { required: (options.requiredDetails ?? []).includes('plaque'), type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      unit: { required: (options.requiredDetails ?? []).includes('unit'), type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      buildingName: { required: (options.requiredDetails ?? []).includes('buildingName'), type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      deliveryInstructions: { required: false, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      province: { required: (options.requiredAreas ?? (isIran ? ['province', 'city'] : [])).includes('province'), type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      city: { required: (options.requiredAreas ?? (isIran ? ['province', 'city'] : [])).includes('city'), type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      district: { required: (options.requiredAreas ?? []).includes('district'), type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
      region: { required: (options.requiredAreas ?? []).includes('region'), type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
, flags: 'u' },
    },
  });
}

function testCountryPolicies(defaultCountryCode = 'IR') {
  return new AddressCountryPolicyRegistry([
    configuredTestPolicy('IR'),
    configuredTestPolicy('DE'),
  ], defaultCountryCode);
}

function fakeUserService(phone = '+4915112345678') {
  return {
    async ensureAddressSenderProfile() {
      if (!phone) throw Object.assign(new Error('A phone number on the account is required.'), { getStatus: () => 422 });
      const ascii = phone.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
      const compact = ascii.trim().replace(/[\s().-]/gu, '');
      const normalized = /^09[0-9]{9}$/.test(compact)
        ? '+98' + compact.slice(1)
        : /^(?:\\+98|0098|98)9[0-9]{9}$/.test(compact)
          ? '+' + (compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact)
          : compact;
      return { fullName: 'Buyer Snapshot', phone: normalized };
    },
  };
}

before(async () => {
  const uri = process.env.ADDRESS_TEST_MONGO_URI;
  if (!uri) throw new Error('ADDRESS_TEST_MONGO_URI is required; application integration tests never silently skip.');
  const databaseName = new URL(uri).pathname.replace(/^\/+/, '').split('?')[0];
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error('Address application tests require an explicitly named test database.');
  }
  connection = await mongoose.createConnection(uri).asPromise();
  model = connection.model(AddressAggregatePersistenceSchema.name, AddressAggregatePersistenceSchemaFactory);
  repository = new AddressAggregateMongoRepository(model);
  await repository.onModuleInit();
  unitOfWork = new MongoAddressUnitOfWork(connection);
  audit = {
    calls: [],
    failNext: false,
    async append(events, auditContext, session) {
      assert.equal(session.inTransaction(), true, 'audit append must share the business transaction');
      assert.ok(auditContext.operationId);
      assert.ok(auditContext.correlationId);
      if (this.failNext) {
        this.failNext = false;
        throw new Error('ADDRESS_TEST_AUDIT_APPEND_FAILED');
      }
      this.calls.push(...events);
      return events.map(event => ({ eventId: event.eventId, auditId: randomUUID(), streamId: 'address-test-stream' }));
    },
  };
  countryPolicies = testCountryPolicies('IR');
  service = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
});

after(async () => {
  if (connection) {
    await model.deleteMany({ ownerUserId: { $in: owners } }).exec();
    await connection.close();
  }
});

test('USER account can create address without a CUSTOMER role and buyer/recipient snapshots are separated', async () => {
  const result = await service.create(owners[0], dto('Home', { sameAsBuyer: false, isDefault: true }), context(owners[0]));
  assert.equal(result.label, 'Home');
  assert.equal(result.isDefault, true);
  assert.deepEqual(result.buyer, { fullName: 'Buyer Snapshot', phone: '+4915112345678' });
  assert.deepEqual(result.recipient, { fullName: 'Recipient Person', phone: '+4915111111111', sameAsBuyer: false });
  assert.equal(result.version, 1);
  assert.ok(audit.calls.some(event => event.eventName === 'Address.Created'));
});

test('update edits supplied fields, refreshes buyer snapshot, and rejects stale versions', async () => {
  const created = await service.create(owners[0], dto('Office'), context(owners[0]));
  const updated = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Work',
    details: { addressLine: 'New Road 5', unit: '12' },
    recipient: { sameAsBuyer: false, fullName: 'Another Recipient', phone: '+4915112222222' },
  }, context(owners[0]));
  assert.equal(updated.label, 'Work');
  assert.equal(updated.details.addressLine, 'New Road 5');
  assert.equal(updated.recipient.fullName, 'Another Recipient');
  assert.equal(updated.version, 2);
  await assert.rejects(
    service.update(owners[0], created.id, { expectedVersion: 1, label: 'Stale' }, context(owners[0])),
    error => error.getStatus?.() === 409,
  );
});

test('get and mutation operations conceal addresses belonging to another account', async () => {
  const created = await service.create(owners[0], dto('Private'), context(owners[0]));
  await assert.rejects(service.get(owners[1], created.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.update(owners[1], created.id, { expectedVersion: 1, label: 'Takeover' }, context(owners[1])),
    error => error.getStatus?.() === 404,
  );
});

test('cursor pagination returns stable pages without duplicates', async () => {
  await service.create(owners[1], dto('One'), context(owners[1]));
  await service.create(owners[1], dto('Two'), context(owners[1]));
  await service.create(owners[1], dto('Three'), context(owners[1]));
  const first = await service.list(owners[1], { limit: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await service.list(owners[1], { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.ok(second.nextCursor);
});

test('setting default switches old and new addresses in one transaction', async () => {
  const first = await service.create(owners[1], dto('Primary', { isDefault: true }), context(owners[1]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[1], dto('Secondary'), context(owners[1]));
  const switched = await service.setDefault(owners[1], second.id, second.version, context(owners[1]));
  assert.equal(switched.isDefault, true);
  const previous = await service.get(owners[1], first.id);
  assert.equal(previous.isDefault, false);
  assert.equal(previous.version, 2);
  assert.equal(switched.version, 2);
  const defaults = await model.find({ ownerUserId: owners[1], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
});

test('deleting the default promotes the newest remaining address atomically', async () => {
  const first = await service.create(owners[0], dto('First', { isDefault: true }), context(owners[0]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[0], dto('Second'), context(owners[0]));
  const deleted = await service.delete(owners[0], first.id, first.version, context(owners[0]));
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.promotedDefaultId, second.id);
  const promoted = await service.get(owners[0], second.id);
  assert.equal(promoted.isDefault, true);
  await assert.rejects(service.get(owners[0], first.id), error => error.getStatus?.() === 404);
  await assert.rejects(
    service.delete(owners[0], first.id, first.version, context(owners[0])),
    error => error.getStatus?.() === 404,
  );
});

test('audit append failure aborts the aggregate write and leaves no partial address', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  audit.failNext = true;
  await assert.rejects(
    service.create(owners[0], dto('Must Roll Back'), context(owners[0])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  const afterCount = await model.countDocuments({ ownerUserId: owners[0] }).exec();
  assert.equal(afterCount, beforeCount);
});

test('account without a canonical phone cannot create an address', async () => {
  const noPhoneService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(null),
    audit,
    countryPolicies,
  );
  await assert.rejects(
    noPhoneService.create(owners[1], dto('No Phone'), context(owners[1])),
    error => error.getStatus?.() === 422,
  );
});


test('failed Audit append rolls back a default switch without leaving either aggregate changed', async () => {
  const first = await service.create(owners[2], dto('Audit Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await service.create(owners[2], dto('Audit Secondary'), context(owners[2]));
  audit.failNext = true;
  await assert.rejects(
    service.setDefault(owners[2], second.id, second.version, context(owners[2])),
    /ADDRESS_TEST_AUDIT_APPEND_FAILED/,
  );
  assert.equal((await service.get(owners[2], first.id)).isDefault, true);
  assert.equal((await service.get(owners[2], second.id)).isDefault, false);
});

test('concurrent duplicate default commands serialize and stale retry is rejected', async () => {
  const first = await service.create(owners[2], dto('Concurrent Primary', { isDefault: true }), context(owners[2]));
  await new Promise(resolve => setTimeout(resolve, 5));
  const target = await service.create(owners[2], dto('Concurrent Target'), context(owners[2]));
  const outcomes = await Promise.allSettled([
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
    service.setDefault(owners[2], target.id, target.version, context(owners[2])),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.getStatus?.() === 409).length, 1);
  const defaults = await model.find({ ownerUserId: owners[2], isDefault: true, deletedAt: null }).exec();
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].aggregateId, target.id);
  assert.ok(first.id);
});

test('country and postal-code mismatch is rejected before any transaction write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], {
      ...dto('Invalid Postal'),
      location: {
        countryCode: 'IR',
        province: { name: 'Tehran' },
        city: { name: 'Tehran' },
      },
      postalCode: '12345',
    }, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});

test('semantically identical updates are no-ops and explicit null clears postal code', async () => {
  const created = await service.create(owners[0], {
    ...dto('Postal Home'),
    postalCode: '20095',
  }, context(owners[0]));
  const noOp = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    label: 'Postal Home',
    location: dto('unused').location,
    details: dto('unused').details,
    postalCode: '20095',
    recipient: { sameAsBuyer: true },
  }, context(owners[0]));
  assert.equal(noOp.version, 1);
  assert.equal(noOp.postalCode, '20095');

  const cleared = await service.update(owners[0], created.id, {
    expectedVersion: 1,
    postalCode: null,
  }, context(owners[0]));
  assert.equal(cleared.version, 2);
  assert.equal(cleared.postalCode, null);
  const persisted = await model.findOne({ aggregateId: created.id }).exec();
  assert.equal(persisted.postalCode, null);
});


test('create DTO rejects incomplete recipient identity and untrusted owner fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Invalid Recipient'),
    recipient: { sameAsBuyer: false },
    ownerUserId: owners[0],
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'ownerUserId'));
  const recipientError = errors.find(error => error.property === 'recipient');
  assert.ok(recipientError?.children?.length);
});

test('canonical Iranian account phone formats are normalized to E.164 snapshots', async () => {
  const iranianUserService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService('۰۹۱۲۳۴۵۶۷۸۹'),
    audit,
    countryPolicies,
  );
  const created = await iranianUserService.create(owners[2], dto('Iran Phone'), context(owners[2]));
  assert.equal(created.buyer.phone, '+989123456789');
});

test('create DTO rejects explicit nulls in optional non-nullable nested fields', async () => {
  const invalid = plainToInstance(CreateAddressAggregateDto, {
    ...dto('Null Fields'),
    location: {
      ...dto('unused').location,
      region: null,
    },
    details: {
      addressLine: 'Street 1',
      street: null,
    },
  });
  const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
  assert.ok(errors.some(error => error.property === 'location'));
  assert.ok(errors.some(error => error.property === 'details'));
});

test('default address query returns the current default and hides absence', async () => {
  const created = await service.create(owners[1], dto('Default Query', { isDefault: true }), context(owners[1]));
  const found = await service.getDefault(owners[1]);
  assert.equal(found.id, created.id);
  assert.equal(found.isDefault, true);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
});


test('class-transformed partial update leaves omitted postal code untouched', async () => {
  const created = await service.create(owners[0], {
    ...dto('Partial DTO'),
    postalCode: '20095',
  }, context(owners[0]));
  const updateDto = plainToInstance(UpdateAddressAggregateDto, {
    expectedVersion: 1,
    label: 'Partial DTO Updated',
  });
  const updated = await service.update(owners[0], created.id, updateDto, context(owners[0]));
  assert.equal(updated.label, 'Partial DTO Updated');
  assert.equal(updated.postalCode, '20095');
  assert.equal(updated.version, 2);
});

test('missing Shared EventAudit composition fails closed with HTTP 503 and no write', async () => {
  const beforeCount = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  const unavailableAuditService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    { append: async () => { throw new Error('ADDRESS_EVENT_AUDIT_UNAVAILABLE'); } },
    countryPolicies,
  );
  await assert.rejects(
    unavailableAuditService.create(owners[2], dto('Audit Required'), context(owners[2])),
    error => error.getStatus?.() === 503,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), beforeCount);
});


test('deleting the last default leaves the account without an active default or active addresses', async () => {
  const created = await service.create(owners[3], dto('Only Address', { isDefault: true }), context(owners[3]));
  const deleted = await service.delete(owners[3], created.id, created.version, context(owners[3]));
  assert.equal(deleted.promotedDefaultId, null);
  await assert.rejects(service.getDefault(owners[3]), error => error.getStatus?.() === 404);
  const page = await service.list(owners[3]);
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
});

test('invalid pagination cursors are rejected rather than silently restarting the list', async () => {
  await assert.rejects(
    service.list(owners[1], { limit: 10, cursor: 'not-a-valid-cursor' }),
    error => error.getStatus?.() === 400,
  );
  await assert.rejects(
    service.list(owners[1], { limit: 101 }),
    error => error.getStatus?.() === 400,
  );
});


test('Iran country policy rejects malformed postal codes before any aggregate write', async () => {
  const iranDto = dto('Iran Home');
  iranDto.location.countryCode = 'IR';
  iranDto.location.province = { id: 'ir-23', name: 'تهران' };
  iranDto.location.city = { id: 'ir-23-01', name: 'تهران' };
  iranDto.postalCode = '12345';
  const before = await model.countDocuments({ ownerUserId: owners[2] }).exec();
  await assert.rejects(
    service.create(owners[2], iranDto, context(owners[2])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[2] }).exec(), before);
});

test('countries without an owner-enabled policy are rejected before persistence', async () => {
  const countryPolicies = testCountryPolicies('DE');
  const restrictedService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const unsupported = dto('Unsupported Country');
  unsupported.location.countryCode = 'CA';
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    restrictedService.create(owners[3], unsupported, context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('owner-configured required postal code policy is enforced before persistence', async () => {
  const countryPolicies = new AddressCountryPolicyRegistry([
    configuredTestPolicy('DE', { postalRequired: true, requiredAreas: ['province', 'city'], requiredDetails: ['street'] }),
  ], 'DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const before = await model.countDocuments({ ownerUserId: owners[3] }).exec();
  await assert.rejects(
    policyService.create(owners[3], dto('Missing German Postal'), context(owners[3])),
    error => error.getStatus?.() === 400,
  );
  assert.equal(await model.countDocuments({ ownerUserId: owners[3] }).exec(), before);
});


test('omitted country code resolves from the active default policy (Iran by default)', async () => {
  const iranLocation = {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  };
  const iranDto = {
    ...dto('Default Iran'),
    location: iranLocation,
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
});


test('PCC-composed default country changes are applied to new addresses', async () => {
  const countryPolicies = testCountryPolicies('IR');
  countryPolicies.setDefaultCountryCode('DE');
  const policyService = new AddressAggregateApplicationService(
    repository,
    unitOfWork,
    fakeUserService(),
    audit,
    countryPolicies,
  );
  const input = {
    ...dto('Editable Default'),
    location: {
      province: { id: 'de-hh', name: 'Hamburg' },
      city: { id: 'de-hh-city', name: 'Hamburg' },
    },
  };
  const result = await policyService.create(owners[3], input, context(owners[3]));
  assert.equal(result.location.countryCode, 'DE');
});


test('Iranian recipient national mobile numbers normalize Persian digits to E.164', async () => {
  const iranDto = {
    ...dto('Iran Recipient'),
    location: {
      countryCode: 'IR',
      province: { id: 'ir-23', name: 'تهران' },
      city: { id: 'ir-23-01', name: 'تهران' },
    },
    recipient: { sameAsBuyer: false, fullName: 'گیرنده نمونه', phone: '۰۹۱۲۳۴۵۶۷۸۹' },
  };
  const result = await service.create(owners[3], iranDto, context(owners[3]));
  assert.equal(result.location.countryCode, 'IR');
  assert.equal(result.recipient.phone, '+989123456789');
});
