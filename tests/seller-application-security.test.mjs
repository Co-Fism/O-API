import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException, NotFoundException, ConflictException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';
import { SellerApplicationStatus } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationStatus.enum.ts';
import { SellerDocumentReviewStatus } from '../src/Modules/User/SellerApplication/Domain/Policies/SellerApplicationVerification.policy.ts';
import { JwtAuthGuard } from '../src/Shared/Guards/JwtAuth.guard.ts';
import { OptionalJwtAuthGuard } from '../src/Shared/Guards/OptionalJwtAuth.guard.ts';
import { TokenRevocationService } from '../src/Shared/Security/TokenRevocation.service.ts';

function serviceWithoutDependencies() {
  return Object.create(SellerApplicationService.prototype);
}

test('malformed application ids are rejected before reaching MongoDB', async () => {
  const service = serviceWithoutDependencies();
  let queried = false;
  service.model = { findOne: async () => { queried = true; return null; } };

  await assert.rejects(
    () => service.getOwned('not-an-object-id', 'user-1'),
    error => error instanceof NotFoundException,
  );
  assert.equal(queried, false);
});

test('a non-owner cannot acquire or contend for an application mutation lock', async () => {
  const service = serviceWithoutDependencies();
  let lockTouched = false;
  service.getApplicant = async () => ({});
  service.getOwned = async () => { throw new NotFoundException('Seller application not found.'); };
  service.redis = {
    set: async () => { lockTouched = true; return 'OK'; },
  };

  await assert.rejects(
    () => service.uploadDocument('attacker-user', '64b000000000000000000001', {}, 'IDENTITY_FRONT'),
    error => error instanceof NotFoundException,
  );
  assert.equal(lockTouched, false, 'authorization must happen before the shared Redis lock is touched');
});

test('public application responses strip all internal audit and storage metadata', () => {
  const service = serviceWithoutDependencies();
  const result = service.publicView({
    toObject: () => ({
      _id: '64b000000000000000000001',
      applicantUserId: 'owner-1',
      status: SellerApplicationStatus.DRAFT,
      audit: [{ actorId: 'admin-1' }],
      notificationOutbox: [{ messageReason: 'private' }],
      documentCleanupOutbox: [{ storageKey: 'secret-key' }],
      sensitiveAccessAudit: [{ actorId: 'admin-1' }],
      documentRefs: [
        { id: 'doc-1', storageKey: 'secret-storage-key', originalName: 'id.pdf', mimeType: 'application/pdf' },
      ],
    }),
  });

  assert.equal(result.audit, undefined);
  assert.equal(result.notificationOutbox, undefined);
  assert.equal(result.documentCleanupOutbox, undefined);
  assert.equal(result.sensitiveAccessAudit, undefined);
  assert.equal(result.documentRefs[0].storageKey, undefined);
  assert.equal(result.documentRefs[0].originalName, 'id.pdf');
});

test('cross-applicant document download is denied before private storage is read', async () => {
  const service = serviceWithoutDependencies();
  let storageReads = 0;
  let audit;
  service.model = {
    findById: async () => ({ id: '64b000000000000000000001', applicantUserId: 'victim-user' }),
  };
  service.recordSensitiveAccess = async (...args) => { audit = args; };
  service.documentStorage = { get: async () => { storageReads++; return Buffer.from('secret'); } };

  await assert.rejects(
    () => service.getApplicantDocument('attacker-user', '64b000000000000000000001', 'doc-1'),
    error => error instanceof NotFoundException,
  );
  assert.equal(storageReads, 0);
  assert.equal(audit[1], 'attacker-user');
});

test('documents awaiting malware scan or marked scan-failed cannot be downloaded', async () => {
  for (const reviewStatus of [SellerDocumentReviewStatus.PENDING_SCAN, SellerDocumentReviewStatus.SCAN_FAILED]) {
    const service = serviceWithoutDependencies();
    let storageReads = 0;
    let accessOutcome;
    service.documentStorage = { get: async () => { storageReads++; return Buffer.from('secret'); } };
    service.recordSensitiveAccess = async (_app, _actor, _operation, _document, outcome) => { accessOutcome = outcome; };

    await assert.rejects(
      () => service.readDocument({
        id: '64b000000000000000000001',
        documentRefs: [{ id: 'doc-1', storageKey: '00000000-0000-4000-8000-000000000000', reviewStatus }],
      }, 'doc-1', 'user-1', 'APPLICANT_DOCUMENT_DOWNLOAD'),
      error => error instanceof ConflictException,
    );
    assert.equal(storageReads, 0);
    assert.equal(accessOutcome, 'DENIED');
  }
});

test('inactive or low-level ADMIN accounts cannot use full-review authorization', async () => {
  const service = serviceWithoutDependencies();
  service.users = {
    findById: async () => ({
      getRole: () => ({ getValue: () => 'ADMIN' }),
      getAdminLevel: () => 'STANDARD',
    }),
  };
  service.pccUsers = { findByUserId: async () => ({ userId: 'reviewer' }), hasAccessProfile: async () => true, getAccountControlProfile: async () => ({ status: 'ACTIVE' }) };
  service.userModel = {
    findById: () => { throw new Error('legacy User.status must not be queried for reviewer authorization'); },
  };

  await assert.rejects(
    () => service.assertReviewer('64b000000000000000000011'),
    error => error instanceof ForbiddenException,
  );

  service.users.findById = async () => ({
    getRole: () => ({ getValue: () => 'ADMIN' }),
    getAdminLevel: () => 'OWNER',
  });
  service.pccUsers.getAccountControlProfile = async () => ({ status: 'SUSPENDED' });

  await assert.rejects(
    () => service.assertReviewer('64b000000000000000000012'),
    error => error instanceof ForbiddenException,
  );
});

function authContext(request) {
  return { switchToHttp: () => ({ getRequest: () => request }) };
}

test('token revocation Redis outage is surfaced as 503, never converted to an authentication success', async () => {
  const revocation = new TokenRevocationService({
    async mget() { throw Object.assign(new Error('Redis connection refused'), { code: 'ECONNREFUSED' }); },
  });
  await assert.rejects(
    () => revocation.isRevoked({ sub: 'user-1', jti: 'token-1', ver: 1 }),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
});

test('required JWT guard preserves 503 when the revocation store is unavailable', async () => {
  const request = { headers: { authorization: 'Bearer valid-token' } };
  const guard = new JwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'USER', jti: 'token-1', ver: 1, pccVer: 1 }) },
    { isRevoked: async () => { throw new ServiceUnavailableException('revocation unavailable'); } },
    { getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 1 }) },
  );
  await assert.rejects(
    () => guard.canActivate(authContext(request)),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
  assert.equal(request.user, undefined);
});

test('optional JWT guard does not downgrade a valid token to anonymous when revocation is unavailable', async () => {
  const request = { headers: { authorization: 'Bearer valid-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => ({ sub: 'user-1', role: 'USER', jti: 'token-1', ver: 1, pccVer: 1 }) },
    { isRevoked: async () => { throw new ServiceUnavailableException('revocation unavailable'); } },
    { getAccountControlProfile: async () => ({ status: 'ACTIVE', version: 1 }) },
  );
  await assert.rejects(
    () => guard.canActivate(authContext(request)),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
  assert.equal(request.user, undefined);
});

test('optional JWT guard still permits anonymous access when the supplied token is invalid', async () => {
  const request = { headers: { authorization: 'Bearer invalid-token' } };
  const guard = new OptionalJwtAuthGuard(
    { verifyAsync: async () => { throw new UnauthorizedException('invalid token'); } },
    { isRevoked: async () => false },
  );
  assert.equal(await guard.canActivate(authContext(request)), true);
  assert.equal(request.user, undefined);
});


test('PCC ACTIVE is authoritative for reviewer status even when the legacy User model is unavailable', async () => {
  const service = serviceWithoutDependencies();
  service.users = {
    findById: async () => ({
      getRole: () => ({ getValue: () => 'ADMIN' }),
      getAdminLevel: () => 'OWNER',
    }),
  };
  service.pccUsers = {
    findByUserId: async () => ({ userId: 'reviewer' }),
    hasAccessProfile: async () => true,
    getAccountControlProfile: async () => ({ status: 'ACTIVE' }),
  };
  service.userModel = new Proxy({}, {
    get() { throw new Error('reviewer authorization must not read legacy User.status'); },
  });

  const reviewer = await service.assertReviewer('64b000000000000000000013');
  assert.equal(reviewer.getRole().getValue(), 'ADMIN');
});

test('eligible reviewers are filtered by PCC account-control status, not legacy User.status', async () => {
  const service = serviceWithoutDependencies();
  service.users = {
    findById: async () => ({
      getRole: () => ({ getValue: () => 'DEVELOPER' }),
      getAdminLevel: () => null,
    }),
  };
  service.userModel = {
    find: () => ({
      select: () => ({
        sort: () => ({
          lean: async () => [
            { _id: '64b000000000000000000041', fullName: 'Active', role: 'ADMIN', adminLevel: 'OWNER' },
            { _id: '64b000000000000000000042', fullName: 'Locked', role: 'ADMIN', adminLevel: 'OWNER' },
          ],
        }),
      }),
    }),
  };
  service.pccUsers = {
    findByUserId: async userId => ({ userId }),
    hasAccessProfile: async () => true,
    getAccountControlProfile: async userId => ({
      status: ['64b000000000000000000041', '64b000000000000000000043'].includes(userId) ? 'ACTIVE' : 'LOCKED',
    }),
  };

  const result = await service.eligibleReviewers('64b000000000000000000043');
  assert.deepEqual(result.map(item => item.reviewerId), ['64b000000000000000000041']);
});
