import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';
import { SellerApplication } from '../src/Modules/User/SellerApplication/Domain/Entities/SellerApplication.entity.ts';

function serviceWithoutDependencies() {
  const service = Object.create(SellerApplicationService.prototype);
  service.lifecycleAudit = { record: async () => undefined };
  service.eventEmitter = { emitAsync: async () => [] };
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
  const finalGroup = pipeline.filter(stage => stage.$group).at(-1);
  assert.equal(finalGroup.$group._id, '$_id.reviewerId',
    'the final aggregation must group by the reviewer identity established in the first group, not a nonexistent actorId');
  assert.ok(pipeline.some(stage => stage.$match?.performanceReviewerId?.$type === 'string'),
    'invalid/empty reviewer identities must not collapse into a null bucket');
});

test('domain events are durably queued with stable IDs before publication', () => {
  const service = serviceWithoutDependencies();
  const app = { domainEventOutbox: [] };
  const aggregate = SellerApplication.create('64b000000000000000000099', '64b000000000000000000098');
  service.queueDomainEvents(app, aggregate);
  assert.equal(app.domainEventOutbox.length, 1);
  const event = app.domainEventOutbox[0];
  assert.equal(event.eventName, 'SellerApplicationCreatedEvent');
  assert.match(event.eventId, /^[0-9a-f-]{36}$/i);
  assert.equal(event.status, 'PENDING');
  assert.equal(event.attempts, 0);
  assert.equal(aggregate.getDomainEvents().length, 0, 'events are cleared only after they have been copied into the durable outbox');
});

test('domain event outbox emits asynchronously and acknowledges only after successful publication', async () => {
  const service = serviceWithoutDependencies();
  const now = new Date();
  const event = {
    eventId: 'event-1',
    eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'app-1', applicantUserId: 'user-1' },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  };
  const app = { _id: 'app-1', domainEventOutbox: [event] };
  let emitted;
  service.eventEmitter.emitAsync = async (name, payload) => { emitted = { name, payload }; return []; };
  service.model = {
    findOne: () => ({ sort: async () => app.domainEventOutbox.some(item => item.status === 'PENDING') ? app : null }),
    findOneAndUpdate: async () => {
      event.status = 'PROCESSING';
      return app;
    },
    updateOne: async (_filter, update) => {
      if (update.$set['domainEventOutbox.$.status'] === 'PUBLISHED') event.status = 'PUBLISHED';
      return { matchedCount: 1 };
    },
  };
  await service.dispatchDomainEventOutbox();
  assert.equal(emitted.name, 'SellerApplicationCreatedEvent');
  assert.equal(emitted.payload.eventId, 'event-1');
  assert.equal(event.status, 'PUBLISHED');
});

test('failed domain event publication remains durable and retryable', async () => {
  const service = serviceWithoutDependencies();
  const now = new Date();
  const event = {
    eventId: 'event-2',
    eventName: 'SellerApplicationSubmittedEvent',
    payload: { applicationId: 'app-2' },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  };
  const app = { _id: 'app-2', domainEventOutbox: [event] };
  service.eventEmitter.emitAsync = async () => { throw new Error('listener unavailable'); };
  service.model = {
    findOne: () => ({ sort: async () => app.domainEventOutbox.some(item => (item.status === 'PENDING' || item.status === 'FAILED') && item.nextAttemptAt <= new Date()) ? app : null }),
    findOneAndUpdate: async () => { event.status = 'PROCESSING'; return app; },
    updateOne: async (_filter, update) => {
      event.status = update.$set['domainEventOutbox.$.status'];
      event.attempts = update.$set['domainEventOutbox.$.attempts'];
      event.nextAttemptAt = update.$set['domainEventOutbox.$.nextAttemptAt'];
      return { matchedCount: 1 };
    },
  };
  await service.dispatchDomainEventOutbox();
  assert.equal(event.status, 'PENDING');
  assert.equal(event.attempts, 1);
  assert.ok(event.nextAttemptAt > now);
});

