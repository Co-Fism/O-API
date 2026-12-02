import test from 'node:test';
import assert from 'node:assert/strict';
import { SellerApplication } from '../src/Modules/User/SellerApplication/Domain/Entities/SellerApplication.entity.ts';
import { SellerApplicationStatus } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationStatus.enum.ts';
import { SellerApplicationActorType } from '../src/Modules/User/SellerApplication/Domain/Enums/SellerApplicationActorType.enum.ts';
import { SellerApplicationException } from '../src/Modules/User/SellerApplication/Domain/Exceptions/SellerApplication.exception.ts';

test('seller application follows draft, contact proof, submission and approval lifecycle', () => {
  const app = SellerApplication.create('application-1', 'user-1');
  app.updateProfile({ legalName: 'Sample Ltd', storefrontName: 'Sample Store' });
  app.requestContactVerification('EMAIL');
  assert.equal(app.getStatus(), SellerApplicationStatus.CONTACT_VERIFICATION_PENDING);
  app.verifyContact('EMAIL', 'owner@example.com');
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
  assert.throws(() => app.approve('admin-1', SellerApplicationActorType.ADMIN, new Date(Date.now() + 86400000)), SellerApplicationException);
});

test('seller application rejection clears document references and records domain event', () => {
  const app = SellerApplication.create('application-3', 'user-3');
  app.updateProfile({ legalName: 'Sample Ltd' });
  app.requestContactVerification('EMAIL');
  app.verifyContact('EMAIL', 'owner@example.com');
  app.submitForReview();
  app.reject('admin-1', SellerApplicationActorType.ADMIN, 'Invalid legal document');
  assert.equal(app.getStatus(), SellerApplicationStatus.REJECTED);
  assert.equal(app.getDocumentRefs().length, 0);
  assert.ok(app.getDomainEvents().length >= 2);
});
