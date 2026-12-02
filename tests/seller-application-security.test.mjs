import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException, NotFoundException, ConflictException } from '@nestjs/common';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';
import { SellerApplicationStatus } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationStatus.enum.ts';
import { SellerDocumentReviewStatus } from '../src/Modules/User/SellerApplication/Domain/Policies/SellerApplicationVerification.policy.ts';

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
  service.userModel = {
    findById: () => ({ select: () => ({ lean: async () => ({ status: 'ACTIVE' }) }) }),
  };

  await assert.rejects(
    () => service.assertReviewer('64b000000000000000000011'),
    error => error instanceof ForbiddenException,
  );

  service.users.findById = async () => ({
    getRole: () => ({ getValue: () => 'ADMIN' }),
    getAdminLevel: () => 'OWNER',
  });
  service.userModel.findById = () => ({ select: () => ({ lean: async () => ({ status: 'SUSPENDED' }) }) });

  await assert.rejects(
    () => service.assertReviewer('64b000000000000000000012'),
    error => error instanceof ForbiddenException,
  );
});
