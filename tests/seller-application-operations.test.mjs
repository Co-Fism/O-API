import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';

function serviceWithoutDependencies() {
  const service = Object.create(SellerApplicationService.prototype);
  service.lifecycleAudit = { record: async () => undefined };
  service.capacity = {
    acquire: async () => ({ assertActive: () => undefined, release: async () => undefined }),
  };
  return service;
}

test('OTP dispatch does not extend the 30-day meaningful-activity clock', async () => {
  const service = serviceWithoutDependencies();
  const previous = new Date('2026-01-01T00:00:00.000Z');
  const app = { audit: [], lastActivityAt: previous };

  await service.audit(app, 'CONTACT_OTP_SENT', 'applicant', { channel: 'EMAIL' });

  assert.equal(app.lastActivityAt, previous);
  assert.equal(app.audit.length, 1);
});

test('meaningful applicant and reviewer actions extend the retention clock', async () => {
  const service = serviceWithoutDependencies();
  const previous = new Date('2026-01-01T00:00:00.000Z');
  const app = { audit: [], lastActivityAt: previous };

  await service.audit(app, 'DRAFT_UPDATED', 'applicant', { revision: 2 });
  const afterApplicantAction = app.lastActivityAt;
  assert.ok(afterApplicantAction instanceof Date);
  assert.ok(afterApplicantAction.getTime() >= previous.getTime());

  await service.audit(app, 'DOCUMENT_REVIEWED', 'reviewer', { documentId: 'doc-1' });
  assert.ok(app.lastActivityAt.getTime() >= afterApplicantAction.getTime());
});

test('background/system audit events do not extend the retention clock', async () => {
  const service = serviceWithoutDependencies();
  const previous = new Date('2026-01-01T00:00:00.000Z');
  const app = { audit: [], lastActivityAt: previous };

  await service.audit(app, 'APPLICATION_RETENTION_EXPIRED', 'system', { previousStatus: 'PENDING_REVIEW' });

  assert.equal(app.lastActivityAt, previous);
});

test('audit history redacts contact fields, storage keys and document fingerprints', () => {
  const service = serviceWithoutDependencies();
  const timestamp = new Date('2026-01-01T00:00:00.000Z');
  const result = service.sanitizeAuditDetails({
    documentId: 'doc-1',
    email: 'private@example.test',
    phoneNumber: '+31612345678',
    storageKey: 'private/object-key',
    contentHash: 'abcdef123456',
    originalName: 'national-id-scan.pdf',
    at: timestamp,
  });

  assert.equal(result.documentId, 'doc-1');
  assert.equal(result.email, undefined);
  assert.equal(result.phoneNumber, undefined);
  assert.equal(result.storageKey, undefined);
  assert.equal(result.contentHash, undefined);
  assert.equal(result.originalName, undefined);
  assert.equal(result.at, timestamp);
});

test('an unassigned review-queue application cannot be decided directly', async () => {
  const service = serviceWithoutDependencies();
  await assert.rejects(
    () => service.assertReviewOwnership('admin-1', { status: 'PENDING_REVIEW' }),
    (error) => error instanceof ConflictException,
  );
});

test('only the assigned reviewer or a developer override can act on IN_REVIEW', async () => {
  const service = serviceWithoutDependencies();
  await service.assertReviewOwnership('reviewer-1', { status: 'IN_REVIEW', reviewOwnerId: 'reviewer-1' });

  service.assertReviewer = async () => ({ getRole: () => ({ getValue: () => 'ADMIN' }) });
  await assert.rejects(
    () => service.assertReviewOwnership('reviewer-2', { status: 'IN_REVIEW', reviewOwnerId: 'reviewer-1' }),
    (error) => error instanceof ForbiddenException,
  );

  service.assertReviewer = async () => ({ getRole: () => ({ getValue: () => 'DEVELOPER' }) });
  await service.assertReviewOwnership('developer-1', { status: 'IN_REVIEW', reviewOwnerId: 'reviewer-1' });
});


test('review assignment audit attributes the action and the workload owner separately', async () => {
  const service = serviceWithoutDependencies();
  const applicationId = '64b000000000000000000001';
  const reviewerId = '64b000000000000000000002';
  const assignerId = '64b000000000000000000003';
  let update;
  const operationOrder = [];
  service.lifecycleAudit = {
    record: async (event) => {
      operationOrder.push('lifecycle-audit');
      assert.match(event.operation, /review_assigned/);
      assert.equal(event.actorId, assignerId);
    },
  };
  service.assertReviewer = async () => ({ getRole: () => ({ getValue: () => 'ADMIN' }) });
  service.userModel = { exists: async () => true };
  service.model = {
    findById: async () => ({
      status: 'PENDING_REVIEW',
      __v: 7,
      reviewOwnerId: null,
      audit: [],
    }),
    findOneAndUpdate: async (_filter, updateDoc) => {
      operationOrder.push('database-update');
      update = updateDoc;
      return {
        audit: [],
        toObject: () => ({ audit: [], _id: applicationId, status: 'IN_REVIEW' }),
      };
    },
  };

  await service.assignReview(assignerId, applicationId, reviewerId);

  assert.deepEqual(operationOrder, ['lifecycle-audit', 'database-update'],
    'the independent lifecycle audit must be durable before the state transition');
  const event = update.$push.audit;
  assert.equal(event.actorId, assignerId);
  assert.equal(event.details.assignedBy, assignerId);
  assert.equal(event.details.reviewerId, reviewerId);
  assert.equal(event.details.assignedReviewerId, reviewerId);
});

test('reviewer performance pipeline attributes assignment workload to the assigned reviewer', async () => {
  const service = serviceWithoutDependencies();
  let pipeline;
  service.assertReviewer = async () => ({});
  service.model = {
    aggregate: async (value) => { pipeline = value; return []; },
  };
  service.userModel = {
    find: () => ({ select: () => ({ lean: async () => [] }) }),
  };

  await service.reviewerPerformance('64b000000000000000000003');

  const addFields = pipeline.find((stage) => stage.$addFields)?.$addFields;
  assert.ok(addFields);
  assert.deepEqual(
    addFields.performanceReviewerId.$cond[0],
    { $in: ['$audit.action', ['REVIEW_ASSIGNED', 'REVIEW_REASSIGNED']] },
  );
  assert.equal(
    addFields.performanceReviewerId.$cond[2],
    '$audit.actorId',
  );
  assert.deepEqual(
    addFields.performanceReviewerId.$cond[1],
    { $ifNull: ['$audit.details.assignedReviewerId', { $ifNull: ['$audit.details.reviewerId', '$audit.actorId'] }] },
  );
});
