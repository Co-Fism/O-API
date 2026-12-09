import test from 'node:test';
import assert from 'node:assert/strict';
import { JwtAuthGuard } from '../src/Shared/Guards/JwtAuth.guard.ts';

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
