import test from 'node:test';
import assert from 'node:assert/strict';
import { JwtAuthGuard } from '../src/Shared/Guards/JwtAuth.guard.ts';
import { WsJwtGuard } from '../src/Shared/Guards/WsJwt.guard.ts';
import { OptionalJwtAuthGuard } from '../src/Shared/Guards/OptionalJwtAuth.guard.ts';

function context() {
  const request = { headers: { authorization: 'Bearer test-token' }, user: undefined };
  return {
    request,
    executionContext: { switchToHttp: () => ({ getRequest: () => request }) },
  };
}

function guardFor(profile, profileError) {
  return new JwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER' }) },
    { isRevoked: async () => false },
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
      () => guardFor({ status, version: 2 }).canActivate(executionContext),
      error => error.getStatus?.() === 401,
      `status ${status} must be denied`,
    );
  }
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
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER' }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => ({ status: 'SUSPENDED', version: 3 }) },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToWs: () => ({ getClient: () => client }) }),
    error => error.getStatus?.() === 401,
  );
});

test('Optional JWT guard never attaches a blocked or ungoverned identity', async () => {
  const request = { headers: { authorization: 'Bearer test-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', jti: 'jti-1', ver: 1 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => ({ status: 'LOCKED', version: 4 }) },
  );
  assert.equal(await guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }), true);
  assert.equal(request.user, undefined);
});

test('Optional JWT guard does not downgrade a PCC outage to anonymous authentication', async () => {
  const request = { headers: { authorization: 'Bearer test-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'CUSTOMER', jti: 'jti-1', ver: 1 }) },
    { isRevoked: async () => false },
    { getAccountControlProfile: async () => { throw new Error('PCC unavailable'); } },
  );
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }),
    error => error.getStatus?.() === 503,
  );
});
