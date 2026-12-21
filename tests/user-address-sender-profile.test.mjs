import test from 'node:test';
import assert from 'node:assert/strict';
import { UserService } from '../src/Modules/User/Application/Services/User.service.ts';
import { TokenRevocationService } from '../src/Shared/Security/TokenRevocation.service.ts';
import { AuthService } from '../src/Modules/Auth/Application/Services/Auth.service.ts';
import { OtpChannel } from '../src/Modules/Auth/Domain/Enums/OtpChannel.enum.ts';
import { loadAddressSenderProfileCompletionEnabled } from '../src/Modules/Address/Infrastructure/Configuration/AddressSenderProfileCompletion.config.ts';

const USER_ID = '507f1f77bcf86cd799439011';
const REPLACEMENT_TOKEN = 'replacement-access-token';

function createHarness(initialFullName, failures = {}) {
  let fullName = initialFullName;
  let saveCalls = 0;
  let revokeCalls = 0;
  let tokenCalls = 0;
  let versionCalls = 0;
  let publishCalls = 0;
  const calls = [];
  const securityEvents = [];
  const user = {
    canLogin: () => true,
    getFullname: () => ({ getValue: () => fullName }),
    getPhonenumber: () => ({ getValue: () => '+4915112345678' }),
    changeFullName(value) { fullName = value; },
    getId: () => ({ toString: () => USER_ID }),
    getRole: () => ({ getValue: () => 'USER' }),
    getAdminLevel: () => null,
    getPassword: () => null,
  };
  const service = Object.create(UserService.prototype);
  service.userRepository = {
    async findById() { calls.push('user.read'); return user; },
    async save() {
      calls.push('user.save');
      saveCalls += 1;
      if (failures.save) throw failures.save;
    },
  };
  service.jwtService = {
    async signAsync() {
      calls.push('jwt.sign');
      tokenCalls += 1;
      if (failures.sign) throw failures.sign;
      return REPLACEMENT_TOKEN;
    },
  };
  service.tokenRevocation = {
    async getCurrentVersion() {
      calls.push('token.version.read');
      versionCalls += 1;
      if (failures.version) throw failures.version;
      return 7;
    },
  };
  service.securityLogger = {
    tokensCreated(event) { calls.push('log.token.created'); securityEvents.push(event); },
    tokensRevoked(event) { calls.push('log.token.revoked'); securityEvents.push(event); },
    securityFailure(event, metadata) { calls.push('log.security.failure'); securityEvents.push({ event, metadata }); },
  };
  service.revokeUserSessions = async () => {
    calls.push('sessions.revoke');
    revokeCalls += 1;
    if (failures.revoke) throw failures.revoke;
  };
  service.publishEvents = () => {
    calls.push('domain-event.publish');
    publishCalls += 1;
    if (failures.publish) throw failures.publish;
  };
  return {
    service,
    user,
    calls,
    securityEvents,
    getFullName: () => fullName,
    get saveCalls() { return saveCalls; },
    get revokeCalls() { return revokeCalls; },
    get tokenCalls() { return tokenCalls; },
    get versionCalls() { return versionCalls; },
    get publishCalls() { return publishCalls; },
  };
}

test('existing account full name remains unchanged when an address-specific sender name is supplied', async () => {
  const h = createHarness('Canonical Account Name');
  const result = await h.service.ensureAddressSenderProfile(USER_ID, 'Different Delivery Sender', true);
  assert.equal(result.fullName, 'Different Delivery Sender');
  assert.equal(h.getFullName(), 'Canonical Account Name');
  assert.equal(h.saveCalls, 0);
  assert.equal(h.revokeCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(result.accessToken, undefined);
});

test('disabled sender profile completion stores no User mutation and returns the address snapshot name', async () => {
  const h = createHarness('New User');
  const result = await h.service.ensureAddressSenderProfile(USER_ID, 'Address Only Sender', false);
  assert.equal(result.fullName, 'Address Only Sender');
  assert.equal(h.getFullName(), 'New User');
  assert.equal(h.saveCalls, 0);
  assert.equal(h.revokeCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(result.accessToken, undefined);
});

test('enabled sender profile completion persists, revokes sessions, publishes, then issues a replacement token', async () => {
  const h = createHarness('New User');
  const result = await h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true);
  assert.equal(result.fullName, 'Completed Account Name');
  assert.equal(h.getFullName(), 'Completed Account Name');
  assert.equal(h.saveCalls, 1);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.publishCalls, 1);
  assert.equal(h.tokenCalls, 1);
  assert.equal(result.accessToken, REPLACEMENT_TOKEN);
  assert.deepEqual(h.calls.filter(call => [
    'sessions.revoke', 'user.save', 'domain-event.publish', 'token.version.read', 'jwt.sign',
  ].includes(call)), [
    'sessions.revoke', 'user.save', 'domain-event.publish', 'token.version.read', 'jwt.sign',
  ]);
  assert.equal(h.securityEvents.some(event => JSON.stringify(event).includes(REPLACEMENT_TOKEN)), false);
});

test('placeholder account cannot produce an address sender identity without an explicit name', async () => {
  const h = createHarness('New User');
  await assert.rejects(
    h.service.ensureAddressSenderProfile(USER_ID, undefined, false),
    error => error.getStatus?.() === 400,
  );
  assert.equal(h.getFullName(), 'New User');
  assert.equal(h.saveCalls, 0);
  assert.equal(h.revokeCalls, 0);
  assert.equal(h.tokenCalls, 0);
});

test('Redis/session revocation failure is fail-closed and prevents persistence and token issuance', async () => {
  const h = createHarness('New User', { revoke: new Error('REDIS_UNAVAILABLE') });
  await assert.rejects(h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true), /REDIS_UNAVAILABLE/);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 0);
  assert.equal(h.publishCalls, 0);
  assert.equal(h.versionCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(h.calls.includes('jwt.sign'), false);
});

test('User persistence failure after revocation does not publish or issue a replacement token', async () => {
  const h = createHarness('New User', { save: new Error('USER_STORE_UNAVAILABLE') });
  await assert.rejects(h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true), /USER_STORE_UNAVAILABLE/);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 1);
  assert.equal(h.publishCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(h.calls.includes('log.token.created'), false);
});

test('domain-event publication failure is surfaced and never reported as a successful token rotation', async () => {
  const h = createHarness('New User', { publish: new Error('DOMAIN_EVENT_LISTENER_FAILED') });
  await assert.rejects(h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true), /DOMAIN_EVENT_LISTENER_FAILED/);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 1);
  assert.equal(h.publishCalls, 1);
  assert.equal(h.versionCalls, 0);
  assert.equal(h.tokenCalls, 0);
  assert.equal(h.calls.includes('log.token.created'), false);
});

test('token-version lookup failure is surfaced after profile persistence without issuing a token', async () => {
  const h = createHarness('New User', { version: new Error('REDIS_VERSION_READ_TIMEOUT') });
  await assert.rejects(h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true), /REDIS_VERSION_READ_TIMEOUT/);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 1);
  assert.equal(h.publishCalls, 1);
  assert.equal(h.versionCalls, 1);
  assert.equal(h.tokenCalls, 0);
  assert.equal(h.calls.includes('log.token.created'), false);
});

test('JWT signing rejection is surfaced and never returns a fabricated replacement token', async () => {
  const h = createHarness('New User', { sign: new Error('JWT_SIGNING_FAILED') });
  await assert.rejects(h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true), /JWT_SIGNING_FAILED/);
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 1);
  assert.equal(h.publishCalls, 1);
  assert.equal(h.versionCalls, 1);
  assert.equal(h.tokenCalls, 1);
  assert.equal(h.calls.includes('log.token.created'), false);
});

test('an indeterminate token-signing timeout is treated as failure, not as evidence of token delivery', async () => {
  const h = createHarness('New User', { sign: new Error('JWT_SIGNING_OUTCOME_UNKNOWN_TIMEOUT') });
  await assert.rejects(
    h.service.ensureAddressSenderProfile(USER_ID, 'Completed Account Name', true),
    /JWT_SIGNING_OUTCOME_UNKNOWN_TIMEOUT/,
  );
  assert.equal(h.calls.includes('log.token.created'), false);
  assert.equal(h.securityEvents.some(event => JSON.stringify(event).includes(REPLACEMENT_TOKEN)), false);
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

test('OTP authentication restores access after sender-profile token issuance failure', async () => {
  const h = createHarness('New User', { sign: new Error('JWT_SIGNING_FAILED_FOR_ADDRESS_COMPLETION') });
  await assert.rejects(
    h.service.ensureAddressSenderProfile(USER_ID, 'Recovered Account Name', true),
    /JWT_SIGNING_FAILED_FOR_ADDRESS_COMPLETION/,
  );
  assert.equal(h.getFullName(), 'Recovered Account Name');
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 1);

  const auth = Object.create(AuthService.prototype);
  auth.normalizeOtpIdentifier = () => ({ channel: OtpChannel.SMS, value: '+4915112345678' });
  auth.otpRepository = {
    async consumeByRequest() { return { getChannel: () => OtpChannel.SMS }; },
  };
  auth.userRepository = {
    async findByPhone() { return h.user; },
  };
  auth.pccUsers = {
    async findByUserId(userId) { assert.equal(userId, USER_ID); return { userId }; },
    async hasAccessProfile(userId) { assert.equal(userId, USER_ID); return true; },
    async getAccountControlProfile(userId) { assert.equal(userId, USER_ID); return { status: 'ACTIVE', version: 1 }; },
    async getEffectiveAccessProfile() { return { roles: [{ key: 'USER' }] }; },
  };
  auth.tokenRevocation = {
    async getCurrentVersion() { return 7; },
  };
  auth.jwtService = {
    async signAsync(payload) {
      assert.equal(payload.sub, USER_ID);
      assert.equal(payload.ver, 7);
      assert.equal(payload.pccVer, 1);
      return 'otp-recovery-access-token';
    },
  };
  auth.securityLogger = { tokensCreated() {}, securityFailure() {} };

  const recovered = await auth.verifyOtp('+4915112345678', '000000', 'phase8-otp-request');
  assert.equal(recovered.accessToken, 'otp-recovery-access-token');
  assert.equal(recovered.requiresPassword, false);
});

test('explicit User full-name update does not persist when session revocation fails', async () => {
  const h = createHarness('Previous Canonical Name', { revoke: new Error('REDIS_REVOKE_UNAVAILABLE') });
  await assert.rejects(
    h.service.updateFullNameAndRotateToken(USER_ID, 'New Canonical Name'),
    /REDIS_REVOKE_UNAVAILABLE/,
  );
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 0);
  assert.equal(h.publishCalls, 0);
  assert.equal(h.tokenCalls, 0);
});

test('explicit User full-name update surfaces JWT signing failure after persistence and revocation', async () => {
  const h = createHarness('Previous Canonical Name', { sign: new Error('JWT_SIGNING_FAILED_FOR_PROFILE_UPDATE') });
  await assert.rejects(
    h.service.updateFullNameAndRotateToken(USER_ID, 'New Canonical Name'),
    /JWT_SIGNING_FAILED_FOR_PROFILE_UPDATE/,
  );
  assert.equal(h.revokeCalls, 1);
  assert.equal(h.saveCalls, 1);
  assert.equal(h.publishCalls, 1);
  assert.equal(h.versionCalls, 1);
  assert.equal(h.tokenCalls, 1);
  assert.equal(h.calls.includes('log.token.created'), false);
});

test('token validation accepts only the current token version and rejects revoked or incomplete claims', async () => {
  const service = new TokenRevocationService({
    async mget(revokedKey) {
      return [revokedKey.endsWith('jti-revoked') ? '1' : null, '8'];
    },
  });
  assert.equal(await service.isRevoked({ sub: USER_ID, jti: 'jti-current', ver: 8 }), false);
  assert.equal(await service.isRevoked({ sub: USER_ID, jti: 'jti-stale', ver: 7 }), true);
  assert.equal(await service.isRevoked({ sub: USER_ID, jti: 'jti-revoked', ver: 8 }), true);
  assert.equal(await service.isRevoked({ sub: USER_ID, jti: '', ver: 8 }), true);
});

test('token validation fails closed with Service Unavailable when Redis session state cannot be read', async () => {
  const service = new TokenRevocationService({
    async mget() { throw new Error('REDIS_SESSION_STATE_TIMEOUT'); },
  });
  await assert.rejects(
    service.isRevoked({ sub: USER_ID, jti: 'jti-valid-shape', ver: 8 }),
    error => error.getStatus?.() === 503,
  );
});

test('global token revocation propagates Redis failure and never reports revocation success', async () => {
  const service = new TokenRevocationService({
    async eval() { throw new Error('REDIS_TOKEN_VERSION_WRITE_FAILED'); },
  });
  await assert.rejects(
    service.revokeAllUserTokens(USER_ID),
    error => error.getStatus?.() === 503 && /REDIS_TOKEN_VERSION_WRITE_FAILED/.test(error.message),
  );
});

test('global token revocation reports indeterminate Redis timeout as an error even if the increment may have committed', async () => {
  let version = 4;
  const service = new TokenRevocationService({
    async eval() {
      version += 1;
      throw new Error('REDIS_TOKEN_VERSION_REPLY_LOST');
    },
  });
  await assert.rejects(
    service.revokeAllUserTokens(USER_ID),
    error => error.getStatus?.() === 503 && /REDIS_TOKEN_VERSION_REPLY_LOST/.test(error.message),
  );
  assert.equal(version, 5, 'the simulated server-side mutation may have committed despite the lost reply');
});
