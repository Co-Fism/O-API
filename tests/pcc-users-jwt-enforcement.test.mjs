import test from 'node:test';
import assert from 'node:assert/strict';
import { ServiceUnavailableException } from '@nestjs/common';
import { JwtAuthGuard } from '../src/Shared/Guards/JwtAuth.guard.ts';
import { WsJwtGuard } from '../src/Shared/Guards/WsJwt.guard.ts';
import { OptionalJwtAuthGuard } from '../src/Shared/Guards/OptionalJwtAuth.guard.ts';
import { TokenRevocationService } from '../src/Shared/Security/TokenRevocation.service.ts';

test('TokenRevocationService converts Redis read failures into 503 without leaking backend errors', async () => {
  const service = new TokenRevocationService({
    mget: async () => { throw new Error('redis host and connection details'); },
  });
  await assert.rejects(
    () => service.isRevoked({ sub: 'user-1', jti: 'jti-1', ver: 1 }),
    error => error.getStatus?.() === 503 && !String(error.message).includes('redis host'),
  );
});

test('TokenRevocationService creates a fresh non-zero session epoch when Redis state is absent', async () => {
  let storedVersion = null;
  const redis = {
    get: async () => storedVersion,
    set: async (_key, value, mode) => {
      assert.equal(mode, 'NX');
      if (storedVersion === null) storedVersion = value;
      return storedVersion === value ? 'OK' : null;
    },
  };
  const service = new TokenRevocationService(redis);
  const firstVersion = await service.getCurrentVersion('user-1');
  assert.ok(Number.isSafeInteger(firstVersion) && firstVersion > 0);
  assert.equal(firstVersion, Number(storedVersion));

  // Simulate Redis losing its version key after a restart/flush.
  storedVersion = null;
  const recoveredVersion = await service.getCurrentVersion('user-1');
  assert.ok(Number.isSafeInteger(recoveredVersion) && recoveredVersion > 0);
  assert.notEqual(recoveredVersion, firstVersion);
});

test('TokenRevocationService seeds a random epoch when revoking after Redis version loss', async () => {
  let storedVersion = null;
  const redis = {
    eval: async (_script, _keyCount, _key, seed) => {
      if (storedVersion === null) storedVersion = seed;
      else storedVersion = String(Number(storedVersion) + 1);
      return Number(storedVersion);
    },
    mget: async () => [null, storedVersion],
  };
  const service = new TokenRevocationService(redis);
  await service.revokeAllUserTokens('user-1');
  assert.ok(Number.isSafeInteger(Number(storedVersion)) && Number(storedVersion) > 0);
  const staleVersion = Number(storedVersion) === 1 ? 2 : 1;
  assert.equal(await service.isRevoked({ sub: 'user-1', jti: 'old-jti', ver: staleVersion }), true);
});

test('TokenRevocationService rejects a session when its Redis version key is missing', async () => {
  const service = new TokenRevocationService({
    mget: async () => [null, null],
  });
  assert.equal(await service.isRevoked({ sub: 'user-1', jti: 'jti-1', ver: 1 }), true);
});

test('TokenRevocationService bounds failure semantics for revoke and version commands', async () => {
  const service = new TokenRevocationService({
    set: async () => { throw new Error('redis unavailable'); },
    eval: async () => { throw new Error('redis unavailable'); },
    get: async () => { throw new Error('redis unavailable'); },
  });
  await assert.rejects(() => service.revokeToken({ sub: 'user-1', jti: 'jti-1', exp: 9999999999 }), error => error.getStatus?.() === 503);
  await assert.rejects(() => service.revokeAllUserTokens('user-1'), error => error.getStatus?.() === 503);
  await assert.rejects(() => service.getCurrentVersion('user-1'), error => error.getStatus?.() === 503);
});

function context() {
  const request = { headers: { authorization: 'Bearer test-token' }, user: undefined };
  return {
    request,
    executionContext: { switchToHttp: () => ({ getRequest: () => request }) },
  };
}

function guardFor(profile, profileError, tokenRevocation = { isRevoked: async () => false }, payload = {}) {
  return new JwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', pccVer: 1, jti: 'jti-1', ver: 0, ...payload }) },
    tokenRevocation,
    {
      getAccountControlProfile: async () => {
        if (profileError) throw profileError;
        return profile;
      },
    },
  );
}

test('JWT guard allows only an ACTIVE PCC account-control profile', async () => {
  const { executionContext, request } = context();
  const allowed = await guardFor({ status: 'ACTIVE', version: 1 }).canActivate(executionContext);
  assert.equal(allowed, true);
  assert.equal(request.user.sub, 'user-1');
});

test('JWT guard denies LOCKED, SUSPENDED, RESTRICTED, DISABLED and DELETED profiles', async () => {
  for (const status of ['LOCKED', 'SUSPENDED', 'RESTRICTED', 'DISABLED', 'DELETION_PENDING', 'DELETED']) {
    const { executionContext } = context();
    await assert.rejects(
      () => guardFor({ status, version: 1 }).canActivate(executionContext),
      error => error.getStatus?.() === 401,
      `status ${status} must be denied`,
    );
  }
});

test('JWT guard denies a JWT issued against an older PCC profile version', async () => {
  const { executionContext } = context();
  await assert.rejects(
    () => guardFor({ status: 'ACTIVE', version: 2 }).canActivate(executionContext),
    error => error.getStatus?.() === 401,
  );
});

test('JWT guard rejects legacy JWTs without a PCC profile version', async () => {
  const { executionContext } = context();
  await assert.rejects(
    () => guardFor({ status: 'ACTIVE', version: 1 }, undefined, undefined, { pccVer: undefined }).canActivate(executionContext),
    error => error.getStatus?.() === 401,
  );
});

test('JWT guard fails closed with service unavailable when Redis session validation is unavailable', async () => {
  const { executionContext } = context();
  await assert.rejects(
    () => guardFor({ status: 'ACTIVE', version: 1 }, undefined, {
      isRevoked: async () => { throw new ServiceUnavailableException('redis unavailable'); },
    }).canActivate(executionContext),
    error => error.getStatus?.() === 503,
  );
});

test('JWT guard denies missing PCC profiles', async () => {
  const { executionContext } = context();
  await assert.rejects(
    () => guardFor(null).canActivate(executionContext),
    error => error.getStatus?.() === 401,
  );
});

test('JWT guard fails closed with service unavailable when PCC cannot be reached', async () => {
  const { executionContext } = context();
  await assert.rejects(
    () => guardFor(null, new Error('database connection details')).canActivate(executionContext),
    error => error.getStatus?.() === 503,
  );
});

test('WebSocket guard also denies non-active PCC profiles', async () => {
  const client = { handshake: { auth: { token: 'test-token' }, headers: {} }, data: {} };
  const guard = new WsJwtGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', pccVer: 1, jti: 'jti-1', ver: 0 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => ({ status: 'SUSPENDED', version: 1 }) },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToWs: () => ({ getClient: () => client }) }),
    error => error.getStatus?.() === 401,
  );
});

test('WebSocket guard fails closed with service unavailable when Redis is unavailable', async () => {
  const client = { handshake: { auth: { token: 'test-token' }, headers: {} }, data: {} };
  const guard = new WsJwtGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', pccVer: 1, jti: 'jti-1', ver: 0 }) },
    { isRevoked: async () => { throw new ServiceUnavailableException('redis unavailable'); } },
    { getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 1 }) },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToWs: () => ({ getClient: () => client }) }),
    error => error.getStatus?.() === 503,
  );
});

test('WebSocket guard fails closed with service unavailable when PCC is unavailable', async () => {
  const client = { handshake: { auth: { token: 'test-token' }, headers: {} }, data: {} };
  const guard = new WsJwtGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', pccVer: 1, jti: 'jti-1', ver: 0 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => { throw new Error('PCC unavailable'); } },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToWs: () => ({ getClient: () => client }) }),
    error => error.getStatus?.() === 503,
  );
});

test('Optional JWT guard never attaches a blocked or ungoverned identity', async () => {
  const request = { headers: { authorization: 'Bearer test-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', jti: 'jti-1', ver: 1, pccVer: 1 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => ({ status: 'LOCKED', version: 1 }) },
  );
  assert.equal(await guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }), true);
  assert.equal(request.user, undefined);
});

test('Optional JWT guard does not downgrade a Redis outage to anonymous authentication', async () => {
  const request = { headers: { authorization: 'Bearer test-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', jti: 'jti-1', ver: 1, pccVer: 1 }) },
    { isRevoked: async () => { throw new ServiceUnavailableException('redis unavailable'); } },
    { getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 1 }) },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }),
    error => error.getStatus?.() === 503,
  );
});

test('Optional JWT guard does not attach an identity with an outdated PCC profile version', async () => {
  const request = { headers: { authorization: 'Bearer test-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', jti: 'jti-1', ver: 1, pccVer: 1 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 2 }) },
  );
  assert.equal(await guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }), true);
  assert.equal(request.user, undefined);
});

test('Optional JWT guard does not downgrade a PCC outage to anonymous authentication', async () => {
  const request = { headers: { authorization: 'Bearer test-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', jti: 'jti-1', ver: 1, pccVer: 1 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => { throw new Error('PCC unavailable'); } },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }),
    error => error.getStatus?.() === 503,
  );
});


test('JWT guard in PCC ENFORCE mode requires the token Role to exist in the PCC access profile', async () => {
  const previous = process.env.PCC_AUTHORIZATION_MODE;
  process.env.PCC_AUTHORIZATION_MODE = 'ENFORCE';
  try {
    const { executionContext, request } = context();
    const guard = new JwtAuthGuard(
      { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', pccVer: 1, jti: 'jti-1', ver: 0 }) },
      { isRevoked: async () => false },
      {
        getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 1 }),
        getEffectiveAccessProfile: async () => ({ roles: [{ key: 'CUSTOMER' }], levels: [] }),
      },
    );
    assert.equal(await guard.canActivate(executionContext), true);
    assert.deepEqual(request.user.pccRoles, ['CUSTOMER']);
    assert.equal(request.user.pccAuthorizationMode, 'ENFORCE');
  } finally {
    if (previous === undefined) delete process.env.PCC_AUTHORIZATION_MODE;
    else process.env.PCC_AUTHORIZATION_MODE = previous;
  }
});

test('JWT guard in PCC ENFORCE mode rejects a stale privileged Role claim', async () => {
  const previous = process.env.PCC_AUTHORIZATION_MODE;
  process.env.PCC_AUTHORIZATION_MODE = 'ENFORCE';
  try {
    const guard = new JwtAuthGuard(
      { verifyAsync: async () => ({ sub: 'user-1', role: 'ADMIN', pccVer: 1, jti: 'jti-1', ver: 0 }) },
      { isRevoked: async () => false },
      {
        getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 1 }),
        getEffectiveAccessProfile: async () => ({ roles: [{ key: 'CUSTOMER' }], levels: [] }),
      },
    );
    const { executionContext } = context();
    await assert.rejects(() => guard.canActivate(executionContext), error => error.getStatus?.() === 401);
  } finally {
    if (previous === undefined) delete process.env.PCC_AUTHORIZATION_MODE;
    else process.env.PCC_AUTHORIZATION_MODE = previous;
  }
});
