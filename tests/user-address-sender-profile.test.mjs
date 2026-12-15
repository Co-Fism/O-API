import test from 'node:test';
import assert from 'node:assert/strict';
import { UserService } from '../src/Modules/User/Application/Services/User.service.ts';
import { loadAddressSenderProfileCompletionEnabled } from '../src/Modules/Address/Infrastructure/Configuration/AddressSenderProfileCompletion.config.ts';

function createHarness(initialFullName) {
  let fullName = initialFullName;
  let saveCalls = 0;
  let revokeCalls = 0;
  let tokenCalls = 0;
  const user = {
    canLogin: () => true,
    getFullname: () => ({ getValue: () => fullName }),
    getPhonenumber: () => ({ getValue: () => '+4915112345678' }),
    changeFullName(value) { fullName = value; },
    getId: () => ({ toString: () => '507f1f77bcf86cd799439011' }),
    getRole: () => ({ getValue: () => 'USER' }),
    getAdminLevel: () => null,
  };
  const service = Object.create(UserService.prototype);
  service.userRepository = {
    async findById() { return user; },
    async save() { saveCalls += 1; },
  };
  service.jwtService = {
    async signAsync() { tokenCalls += 1; return 'replacement-access-token'; },
  };
  service.tokenRevocation = {
    async getCurrentVersion() { return 7; },
  };
  service.securityLogger = {
    tokensCreated() {},
    tokensRevoked() {},
  };
  service.revokeUserSessions = async () => { revokeCalls += 1; };
  service.publishEvents = () => {};
  return {
    service,
    getFullName: () => fullName,
    get saveCalls() { return saveCalls; },
    get revokeCalls() { return revokeCalls; },
    get tokenCalls() { return tokenCalls; },
  };
}

test('existing account full name remains unchanged when an address-specific sender name is supplied', async () => {
  const h = createHarness('Canonical Account Name');
  const result = await h.service.ensureAddressSenderProfile(
    '507f1f77bcf86cd799439011',
    'Different Delivery Sender',
    true,
  );
  assert.equal(result.fullName, 'Different Delivery Sender');
  assert.equal(h.getFullName(), 'Canonical Account Name');
  assert.equal(h.saveCalls, 0);
  assert.equal(h.revokeCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(result.accessToken, undefined);
});

test('disabled sender profile completion stores no User mutation and returns the address snapshot name', async () => {
  const h = createHarness('New User');
  const result = await h.service.ensureAddressSenderProfile(
    '507f1f77bcf86cd799439011',
    'Address Only Sender',
    false,
  );
  assert.equal(result.fullName, 'Address Only Sender');
  assert.equal(h.getFullName(), 'New User');
  assert.equal(h.saveCalls, 0);
  assert.equal(h.revokeCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(result.accessToken, undefined);
});

test('enabled sender profile completion updates placeholder account and rotates all sessions', async () => {
  const h = createHarness('New User');
  const result = await h.service.ensureAddressSenderProfile(
    '507f1f77bcf86cd799439011',
    'Completed Account Name',
    true,
  );
  assert.equal(result.fullName, 'Completed Account Name');
  assert.equal(h.getFullName(), 'Completed Account Name');
  assert.equal(h.saveCalls, 1);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.tokenCalls, 1);
  assert.equal(result.accessToken, 'replacement-access-token');
});

test('placeholder account cannot produce an address sender identity without an explicit name', async () => {
  const h = createHarness('New User');
  await assert.rejects(
    h.service.ensureAddressSenderProfile('507f1f77bcf86cd799439011', undefined, false),
    error => error.getStatus?.() === 400,
  );
  assert.equal(h.getFullName(), 'New User');
  assert.equal(h.saveCalls, 0);
  assert.equal(h.revokeCalls, 0);
});


test('sender profile completion feature flag defaults on, accepts explicit booleans, and rejects ambiguous values', () => {
  assert.equal(loadAddressSenderProfileCompletionEnabled(undefined), true);
  assert.equal(loadAddressSenderProfileCompletionEnabled(''), true);
  assert.equal(loadAddressSenderProfileCompletionEnabled(' true '), true);
  assert.equal(loadAddressSenderProfileCompletionEnabled('1'), true);
  assert.equal(loadAddressSenderProfileCompletionEnabled('yes'), true);
  assert.equal(loadAddressSenderProfileCompletionEnabled('false'), false);
  assert.equal(loadAddressSenderProfileCompletionEnabled('0'), false);
  assert.equal(loadAddressSenderProfileCompletionEnabled('no'), false);
  assert.throws(() => loadAddressSenderProfileCompletionEnabled('sometimes'), /must be a boolean/);
});
