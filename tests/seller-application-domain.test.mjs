import test from 'node:test';
import assert from 'node:assert/strict';
import { SellerApplication } from '../src/Modules/User/SellerApplication/Domain/Entities/SellerApplication.entity.ts';
import { SellerApplicationStatus } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationStatus.enum.ts';
import { SellerApplicationActorType } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationActorType.enum.ts';
import { SellerApplicationException } from '../src/Modules/User/SellerApplication/Domain/Exceptions/SellerApplication.exception.ts';

const addRequiredDocument = (app, id = '11111111-1111-4111-8111-111111111111') => {
  app.addDocument({
    id,
    storageKey: '22222222-2222-4222-8222-222222222222',
    originalName: 'identity.pdf',
    mimeType: 'application/pdf',
    size: 1024,
    uploadedAt: new Date(),
  });
};

test('seller application follows draft, contact proof, required document, submission and approval lifecycle', () => {
  const app = SellerApplication.create('application-1', 'user-1');
  app.updateProfile({ legalName: 'Sample Ltd', storefrontName: 'Sample Store' });
  app.requestContactVerification('EMAIL');
  assert.equal(app.getStatus(), SellerApplicationStatus.CONTACT_VERIFICATION_PENDING);
  app.verifyContact('EMAIL', 'owner@example.com');
  addRequiredDocument(app);
  app.submitForReview();
  assert.equal(app.getStatus(), SellerApplicationStatus.PENDING_REVIEW);
  app.beginReview('admin-1');
  app.approve('admin-1', SellerApplicationActorType.ADMIN, new Date(Date.now() + 86400000));
  assert.equal(app.getStatus(), SellerApplicationStatus.APPROVED_ACTIVATION_PENDING);
  app.startActivation();
  app.completeActivation();
  assert.equal(app.getStatus(), SellerApplicationStatus.COMPLETED);
});

test('seller application rejects invalid transitions and incomplete submissions', () => {
  const app = SellerApplication.create('application-2', 'user-2');
  assert.throws(() => app.submitForReview(), SellerApplicationException);
  app.updateProfile({ legalName: 'Sample Ltd' });
  app.verifyContact('EMAIL', 'owner@example.com');
  assert.throws(() => app.submitForReview(), SellerApplicationException);
  assert.throws(() => app.approve('admin-1', SellerApplicationActorType.ADMIN, new Date(Date.now() + 86400000)), SellerApplicationException);
});

test('seller application rejection clears document references and records domain event', () => {
  const app = SellerApplication.create('application-3', 'user-3');
  app.updateProfile({ legalName: 'Sample Ltd' });
  app.requestContactVerification('EMAIL');
  app.verifyContact('EMAIL', 'owner@example.com');
  addRequiredDocument(app, '33333333-3333-4333-8333-333333333333');
  app.submitForReview();
  app.reject('admin-1', SellerApplicationActorType.ADMIN, 'Invalid legal document');
  assert.equal(app.getStatus(), SellerApplicationStatus.REJECTED);
  assert.equal(app.getDocumentRefs().length, 0);
  assert.ok(app.getDomainEvents().length >= 2);
});


test('normalized profile replacement removes fields that are no longer valid for the selected business type', () => {
  const app = SellerApplication.create('application-profile-replacement', 'user-profile-replacement');
  app.updateProfile({ businessType: 'SOLE_PROPRIETOR', legalName: 'Sample Store', licenseNumber: 'LICENSE-1' });
  app.replaceProfile({ businessType: 'INDIVIDUAL', legalName: 'Sample Store' });
  assert.equal(app.getProfile().businessType, 'INDIVIDUAL');
  assert.equal('licenseNumber' in app.getProfile(), false);
  assert.equal(app.getProfile().legalName, 'Sample Store');
});


test('retrying an incomplete activation restores the pending state and emits a retryable event', () => {
  const now = new Date();
  const app = SellerApplication.restore({
    id: 'application-retryable',
    applicantUserId: 'user-retryable',
    status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
    profile: {},
    documentRefs: [],
    verifiedChannel: 'EMAIL',
    verifiedContact: 'owner@example.test',
    reviewOwnerId: null,
    decision: null,
    activationExpiresAt: new Date(Date.now() + 60_000),
    activationApprovedBy: 'admin-1',
    activatedAt: null,
    submittedAt: now,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  });
  app.retryActivation();
  assert.equal(app.getStatus(), SellerApplicationStatus.APPROVED_ACTIVATION_PENDING);
  assert.equal(app.getDomainEvents().at(-1).action, 'RETRYABLE');
});

test('activation with missing expiry metadata fails closed into EXPIRED and emits a domain event', () => {
  const now = new Date();
  const app = SellerApplication.restore({
    id: 'application-missing-expiry',
    applicantUserId: 'user-missing-expiry',
    status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
    profile: {},
    documentRefs: [],
    verifiedChannel: 'EMAIL',
    verifiedContact: 'owner@example.test',
    reviewOwnerId: null,
    decision: null,
    activationExpiresAt: null,
    activationApprovedBy: 'admin-1',
    activatedAt: null,
    submittedAt: now,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  });
  app.expire();
  assert.equal(app.getStatus(), SellerApplicationStatus.EXPIRED);
  assert.equal(app.getDomainEvents().at(-1).action, 'EXPIRED');
});
