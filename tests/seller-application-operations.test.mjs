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
      assert.equal(event.evidenceType, 'PRE_COMMIT_INTENT');
      assert.equal(event.outcome, 'ATTEMPTED');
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
    'the signed row is pre-commit intent; the Mongo CAS is the commit proof');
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
  assert.ok(pipeline.some(stage => stage.$match?.['_id.reviewerId']?.$type === 'string'),
    'invalid/empty reviewer identities must not collapse into a null bucket');
});


test('every aggregate status transition adds a versioned lifecycle event with explicit before/after states', () => {
  const service = serviceWithoutDependencies();
  const transitions = [
    ['DRAFT', 'PENDING_REVIEW', 'SUBMITTED'],
    ['IN_REVIEW', 'CHANGES_REQUESTED', 'CHANGES_REQUESTED'],
    ['PENDING_REVIEW', 'APPROVED_ACTIVATION_PENDING', 'APPROVED_ACTIVATION_PENDING'],
    ['CHANGES_REQUESTED', 'REJECTED', 'REJECTED'],
    ['APPROVED_ACTIVATION_PENDING', 'ACTIVATION_IN_PROGRESS', 'ACTIVATION_STARTED'],
    ['ACTIVATION_IN_PROGRESS', 'COMPLETED', 'ACTIVATION_COMPLETED'],
    ['APPROVED_ACTIVATION_PENDING', 'DECLINED', 'ACTIVATION_DECLINED'],
    ['ACTIVATION_IN_PROGRESS', 'EXPIRED', 'ACTIVATION_EXPIRED'],
    ['ACTIVATION_IN_PROGRESS', 'APPROVED_ACTIVATION_PENDING', 'ACTIVATION_RECOVERABLE_RETRY'],
  ];

  for (const [previousStatus, nextStatus, action] of transitions) {
    const entries = service.createDomainEventOutboxItems({
      getDomainEvents: () => [],
      getStatus: () => nextStatus,
      toPrimitives: () => ({ id: '64b000000000000000000081' }),
    }, previousStatus, 'actor-1');

    assert.equal(entries.length, 1, `missing lifecycle event for ${previousStatus} -> ${nextStatus}`);
    const event = entries[0];
    assert.equal(event.eventName, 'SellerApplicationLifecycleEvent');
    assert.equal(event.schemaVersion, 1);
    assert.equal(event.payload.action, action);
    assert.equal(event.payload.previousStatus, previousStatus);
    assert.equal(event.payload.status, nextStatus);
    assert.equal(event.payload.actorId, 'actor-1');
    assert.equal(event.status, 'PENDING');
    assert.match(event.eventId, /^[0-9a-f-]{36}$/i);
  }
});

test('an aggregate operation without a status transition does not emit a duplicate lifecycle event', () => {
  const service = serviceWithoutDependencies();
  const entries = service.createDomainEventOutboxItems({
    getDomainEvents: () => [],
    getStatus: () => 'IN_REVIEW',
    toPrimitives: () => ({ id: '64b000000000000000000082' }),
  }, 'IN_REVIEW', 'actor-1');

  assert.deepEqual(entries, []);
});

test('domain events are durably queued with stable IDs before publication', () => {
  const service = serviceWithoutDependencies();
  const app = { domainEventOutbox: [] };
  const aggregate = SellerApplication.create('64b000000000000000000099', '64b000000000000000000098');
  service.queueDomainEvents(app, aggregate);
  assert.equal(app.domainEventOutbox.length, 1);
  const event = app.domainEventOutbox[0];
  assert.equal(event.eventName, 'SellerApplicationCreatedEvent');
  assert.equal(event.schemaVersion, 1);
  assert.equal(event.payload.applicationId, '64b000000000000000000099');
  assert.equal('applicantUserId' in event.payload, false);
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
  assert.equal(emitted.payload.eventName, 'SellerApplicationCreatedEvent');
  assert.equal(emitted.payload.schemaVersion, 1);
  assert.equal('applicantUserId' in emitted.payload, false, 'legacy payloads are allowlisted before publication');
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



test('dispatcher rejects unsupported event schema versions without publishing or dropping the outbox item', async () => {
  const service = serviceWithoutDependencies();
  const now = new Date();
  const event = {
    eventId: 'event-unsupported-version',
    eventName: 'SellerApplicationCreatedEvent',
    schemaVersion: 2,
    payload: { applicationId: 'app-version-2', applicantUserId: 'must-not-leak' },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  };
  const app = { _id: 'app-version-2', domainEventOutbox: [event] };
  let emitted = false;
  service.eventEmitter.emitAsync = async () => { emitted = true; };
  service.model = {
    findOne: () => ({ sort: async () => event.status === 'PENDING' && event.nextAttemptAt <= new Date() ? app : null }),
    findOneAndUpdate: async () => { event.status = 'PROCESSING'; return app; },
    updateOne: async (_filter, update) => {
      Object.assign(event, {
        status: update.$set['domainEventOutbox.$.status'],
        attempts: update.$set['domainEventOutbox.$.attempts'],
        nextAttemptAt: update.$set['domainEventOutbox.$.nextAttemptAt'],
        lockedAt: update.$set['domainEventOutbox.$.lockedAt'],
        lastError: update.$set['domainEventOutbox.$.lastError'],
      });
      return { matchedCount: 1 };
    },
  };

  await service.dispatchDomainEventOutbox();
  assert.equal(emitted, false);
  assert.equal(event.status, 'PENDING');
  assert.equal(event.attempts, 1);
  assert.equal(event.lastError, 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION');
  assert.ok(event.nextAttemptAt > now);
});


test('activation decline shares the activation lease and commits with an atomic Mongo compare-and-set', async () => {
  const service = serviceWithoutDependencies();
  const expiresAt = new Date(Date.now() + 60_000);
  const application = {
    _id: '64b000000000000000000011',
    id: '64b000000000000000000011',
    applicantUserId: 'applicant-1',
    status: 'APPROVED_ACTIVATION_PENDING',
    activationExpiresAt: expiresAt,
    retentionCleanupQueued: false,
    __v: 9,
    audit: [],
    lastActivityAt: new Date(),
  };
  const event = { eventId: 'event-declined', eventName: 'SellerApplicationActivationEvent', status: 'PENDING' };
  let filter;
  let update;
  let lockArgs;
  let releaseArgs;
  service.redis = {
    set: async (...args) => { lockArgs = args; return 'OK'; },
    eval: async (...args) => { releaseArgs = args; return 1; },
  };
  service.model = {
    findOne: async () => application,
    findOneAndUpdate: async (query, mutation) => {
      filter = query;
      update = mutation;
      return { status: 'DECLINED' };
    },
  };
  service.toDomain = () => ({ declineActivation: () => undefined, clearEvents: () => undefined });
  service.createDomainEventOutboxItems = () => [event];
  service.audit = async (app, action, actorId) => {
    app.audit.push({ action, actorId, details: { status: app.status }, at: new Date() });
    app.lastActivityAt = new Date();
  };

  const result = await service.declineActivation('applicant-1');

  assert.deepEqual(result, { status: 'DECLINED' });
  assert.deepEqual(lockArgs.slice(0, 4), ['seller-activation:lock:' + application.id, lockArgs[1], 'EX', 600]);
  assert.equal(lockArgs[4], 'NX');
  assert.equal(filter._id, application._id);
  assert.equal(filter.applicantUserId, 'applicant-1');
  assert.equal(filter.status, 'APPROVED_ACTIVATION_PENDING');
  assert.equal(filter.__v, 9, 'the compare-and-set must reject stale document versions');
  assert.ok(filter.activationExpiresAt.$gt instanceof Date);
  assert.equal(update.$set.status, 'DECLINED');
  assert.equal(update.$inc.__v, 1);
  assert.deepEqual(update.$push.domainEventOutbox.$each, [event]);
  assert.equal(update.$push.audit.action, 'ACTIVATION_DECLINED');
  assert.equal(releaseArgs[1], 1);
  assert.equal(releaseArgs[2], lockArgs[0]);
  assert.equal(releaseArgs[3], lockArgs[1]);
});

test('activation decline returns conflict when its atomic compare-and-set loses a race', async () => {
  const service = serviceWithoutDependencies();
  const application = {
    _id: '64b000000000000000000012',
    id: '64b000000000000000000012',
    applicantUserId: 'applicant-2',
    status: 'APPROVED_ACTIVATION_PENDING',
    activationExpiresAt: new Date(Date.now() + 60_000),
    retentionCleanupQueued: false,
    __v: 3,
    audit: [],
    lastActivityAt: new Date(),
  };
  let released = false;
  service.redis = {
    set: async () => 'OK',
    eval: async () => { released = true; return 1; },
  };
  service.model = {
    findOne: async () => application,
    findOneAndUpdate: async () => null,
  };
  service.toDomain = () => ({ declineActivation: () => undefined, clearEvents: () => undefined });
  service.createDomainEventOutboxItems = () => [];
  service.audit = async (app, action, actorId) => {
    app.audit.push({ action, actorId, at: new Date() });
  };

  await assert.rejects(
    () => service.declineActivation('applicant-2'),
    error => error instanceof ConflictException,
  );
  assert.equal(released, true, 'the activation lease must be released even when the CAS loses');
});

test('activation decline fails closed when another replica owns the activation lease', async () => {
  const service = serviceWithoutDependencies();
  const application = {
    _id: '64b000000000000000000013',
    id: '64b000000000000000000013',
    applicantUserId: 'applicant-3',
    status: 'APPROVED_ACTIVATION_PENDING',
  };
  let databaseTouched = false;
  service.redis = { set: async () => null };
  service.model = {
    findOne: async () => application,
    findOneAndUpdate: async () => { databaseTouched = true; return null; },
  };

  await assert.rejects(
    () => service.declineActivation('applicant-3'),
    error => error instanceof ConflictException,
  );
  assert.equal(databaseTouched, false, 'Redis lock contention must not bypass activation serialization');
});


test('applicant cancellation writes its lifecycle event in the same Mongo compare-and-set', async () => {
  const service = serviceWithoutDependencies();
  const application = {
    _id: '64b000000000000000000021',
    id: '64b000000000000000000021',
    applicantUserId: 'applicant-cancel',
    status: 'PENDING_REVIEW',
    __v: 4,
    retentionCleanupQueued: false,
    documentRefs: [],
    notificationOutbox: [],
    documentCleanupOutbox: [],
    sensitiveAccessAudit: [],
  };
  let mutation;
  service.getApplicant = async () => ({});
  service.getOwned = async () => application;
  service.capacity = {
    acquire: async () => ({ assertActive: () => undefined, release: async () => undefined }),
  };
  service.redis = {
    eval: async () => 1,
    set: async () => 'OK',
  };
  service.model = {
    findOneAndUpdate: async (_filter, update) => { mutation = update; return { status: 'CANCELLED_BY_APPLICANT' }; },
  };
  service.audit = async () => undefined;
  const result = await service.cancelMyApplication('applicant-cancel', application.id);

  assert.equal(result.status, 'CANCELLED_BY_APPLICANT');
  const event = mutation.$push.domainEventOutbox;
  assert.equal(event.eventName, 'SellerApplicationLifecycleEvent');
  assert.equal(event.payload.action, 'CANCELLED_BY_APPLICANT');
  assert.equal(event.payload.actorId, 'applicant-cancel');
  assert.equal(event.payload.previousStatus, 'PENDING_REVIEW');
  assert.equal(event.payload.status, 'CANCELLED_BY_APPLICANT');
  assert.match(event.eventId, /^[0-9a-f-]{36}$/i);
  assert.equal(event.status, 'PENDING');
});

test('lifecycle event payload is minimal and contains no applicant or document PII', () => {
  const service = serviceWithoutDependencies();
  const event = service.createLifecycleDomainEventOutboxItem(
    '64b000000000000000000031',
    'APPLICATION_RETENTION_EXPIRED',
    'system',
    'PENDING_REVIEW',
    'EXPIRED',
    new Date('2026-12-03T00:00:00.000Z'),
  );

  assert.equal(event.eventName, 'SellerApplicationLifecycleEvent');
  assert.equal(event.schemaVersion, 1);
  assert.ok(event.correlationId);
  assert.deepEqual(Object.keys(event.payload).sort(), [
    'action', 'actorId', 'applicationId', 'occurredAt', 'previousStatus', 'status',
  ]);
  assert.equal(event.payload.action, 'APPLICATION_RETENTION_EXPIRED');
  assert.equal(event.status, 'PENDING');
  assert.equal(event.attempts, 0);
});

test('domain event dispatcher accepts lifecycle events and acknowledges only after publish', async () => {
  const service = serviceWithoutDependencies();
  const event = {
    eventId: 'lifecycle-event-1',
    eventName: 'SellerApplicationLifecycleEvent',
    payload: { applicationId: 'app-lifecycle', action: 'CANCELLED_BY_APPLICANT' },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: new Date(),
  };
  const app = { _id: 'app-lifecycle', domainEventOutbox: [event] };
  let emittedName;
  service.eventEmitter.emitAsync = async (name) => { emittedName = name; };
  service.model = {
    findOne: () => ({ sort: async () => event.status === 'PENDING' ? app : null }),
    findOneAndUpdate: async () => { event.status = 'PROCESSING'; return app; },
    updateOne: async (_filter, update) => {
      event.status = update.$set['domainEventOutbox.$.status'];
      return { matchedCount: 1 };
    },
  };

  await service.dispatchDomainEventOutbox();
  assert.equal(emittedName, 'SellerApplicationLifecycleEvent');
  assert.equal(event.status, 'PUBLISHED');
});


test('non-draft retention expiry stores the lifecycle event atomically with EXPIRED status', async () => {
  const service = serviceWithoutDependencies();
  const oldDate = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  const application = {
    _id: '64b000000000000000000041',
    id: '64b000000000000000000041',
    status: 'PENDING_REVIEW',
    lastActivityAt: oldDate,
    updatedAt: oldDate,
    createdAt: oldDate,
    retentionCleanupQueued: false,
    documentRefs: [],
    notificationOutbox: [],
    decisionReason: null,
  };
  let mutation;
  service.model = {
    find: () => ({ limit: async () => [application] }),
    updateOne: async (_filter, update) => { mutation = update; return { matchedCount: 1 }; },
  };
  service.audit = async () => undefined;

  await service.expireInactiveSellerApplications();

  assert.equal(mutation.$set.status, 'EXPIRED');
  const event = mutation.$push.domainEventOutbox;
  assert.equal(event.eventName, 'SellerApplicationLifecycleEvent');
  assert.equal(event.payload.action, 'APPLICATION_RETENTION_EXPIRED');
  assert.equal(event.payload.previousStatus, 'PENDING_REVIEW');
  assert.equal(event.payload.status, 'EXPIRED');
  assert.equal(event.status, 'PENDING');
});


test('draft cancellation preserves an outbox tombstone instead of deleting an unpublished event', async () => {
  const service = serviceWithoutDependencies();
  const application = {
    _id: '64b000000000000000000051',
    id: '64b000000000000000000051',
    applicantUserId: 'draft-owner',
    status: 'DRAFT',
    __v: 2,
    retentionCleanupQueued: false,
    documentRefs: [],
    documentCleanupOutbox: [],
  };
  let mutation;
  let deleted = false;
  service.getApplicant = async () => ({});
  service.getOwned = async () => application;
  service.capacity = {
    acquire: async () => ({ assertActive: () => undefined, release: async () => undefined }),
  };
  service.redis = { eval: async () => 1, set: async () => 'OK' };
  service.model = {
    findOneAndUpdate: async (_filter, update) => { mutation = update; return { __v: 3 }; },
    deleteOne: async () => { deleted = true; return { deletedCount: 1 }; },
  };
  service.audit = async () => undefined;

  const result = await service.cancelMyApplication('draft-owner', application.id);

  assert.equal(result.status, 'DRAFT_DELETION_PENDING');
  assert.equal(result.deleted, false);
  assert.equal(result.domainEventPending, true);
  assert.equal(deleted, false, 'the request path must not delete the durable event before publication');
  const event = mutation.$push.domainEventOutbox;
  assert.equal(event.eventName, 'SellerApplicationLifecycleEvent');
  assert.equal(event.payload.action, 'CANCELLED_BY_APPLICANT');
  assert.equal(event.payload.status, 'DRAFT_DELETION_QUEUED');
});


test('review alerts expose failed domain-event delivery without exposing payload data', async () => {
  const service = serviceWithoutDependencies();
  const failedEvent = {
    eventId: 'failed-event-1',
    eventName: 'SellerApplicationLifecycleEvent',
    payload: { applicantUserId: 'must-not-be-returned', nationalId: 'must-not-be-returned' },
    status: 'FAILED',
    attempts: 12,
    nextAttemptAt: new Date(),
    lastError: 'PUBLISH_FAILED',
  };
  service.assertReviewer = async () => ({});
  service.model = {
    find: (filter) => {
      const docs = filter.domainEventOutbox
        ? [{ _id: '64b000000000000000000061', domainEventOutbox: [failedEvent] }]
        : [];
      const query = {
        select: () => query,
        sort: () => query,
        limit: () => query,
        lean: async () => docs,
      };
      return query;
    },
    countDocuments: async () => 0,
    aggregate: async (pipeline) => pipeline.some(stage => stage.$unwind === '$domainEventOutbox')
      ? [{ count: 1 }]
      : [{ count: 0 }],
  };

  const result = await service.reviewAlerts('reviewer-1');
  assert.equal(result.deliveryFailures.domainEventJobs, 1);
  const item = result.deliveryFailures.items.find(entry => entry.jobType === 'DOMAIN_EVENT');
  assert.ok(item);
  assert.equal(item.jobId, 'failed-event-1');
  assert.equal(item.eventType, 'SellerApplicationLifecycleEvent');
  assert.equal(item.status, 'FAILED');
  assert.equal(JSON.stringify(result).includes('must-not-be-returned'), false);
  assert.equal(JSON.stringify(result).includes('payload'), false);
});


test('lifecycle event metadata is allowlisted and excludes arbitrary sensitive fields', () => {
  const service = serviceWithoutDependencies();
  const event = service.createLifecycleDomainEventOutboxItem(
    '64b000000000000000000071',
    'DOCUMENT_REVIEWED',
    'reviewer-1',
    'IN_REVIEW',
    'IN_REVIEW',
    new Date('2026-12-03T00:00:00.000Z'),
    {
      documentId: 'doc-1',
      decision: 'APPROVED',
      documentKind: 'IDENTITY_FRONT',
      nationalId: 'must-not-leak',
      originalName: 'private.pdf',
      storageKey: 'private-storage-key',
    },
  );
  assert.equal(event.payload.documentId, 'doc-1');
  assert.equal(event.payload.decision, 'APPROVED');
  assert.equal(event.payload.documentKind, 'IDENTITY_FRONT');
  assert.equal(event.schemaVersion, 1);
  assert.ok(event.correlationId);
  assert.equal('nationalId' in event.payload, false);
  assert.equal('originalName' in event.payload, false);
  assert.equal('storageKey' in event.payload, false);
});

test('document review persists its lifecycle event in the same optimistic document save', async () => {
  const service = serviceWithoutDependencies();
  const app = {
    id: '64b000000000000000000072',
    status: 'IN_REVIEW',
    reviewOwnerId: 'reviewer-1',
    retentionCleanupQueued: false,
    __v: 1,
    profile: { businessType: 'INDIVIDUAL' },
    documentRefs: [{
      id: 'doc-review-1',
      documentKind: 'IDENTITY_FRONT',
      reviewStatus: 'PENDING_REVIEW',
    }],
    domainEventOutbox: [],
    audit: [],
    save: async () => { app.saved = true; },
  };
  service.assertReviewer = async () => ({});
  service.assertReviewOwnership = async () => undefined;
  service.withApplicationMutationLease = async (_id, operation) => operation({ assertActive: () => undefined });
  service.model = { findById: async () => app };
  service.audit = async () => undefined;
  const result = await service.reviewDocument('reviewer-1', app.id, 'doc-review-1', 'APPROVED');
  assert.equal(result.reviewStatus, 'APPROVED');
  assert.equal(app.saved, true);
  assert.equal(app.domainEventOutbox.length, 1);
  assert.equal(app.domainEventOutbox[0].payload.action, 'DOCUMENT_REVIEWED');
  assert.equal(app.domainEventOutbox[0].payload.documentId, 'doc-review-1');
  assert.equal(app.domainEventOutbox[0].payload.decision, 'APPROVED');
});

test('applicant return-to-preview stores the document lifecycle event with the document mutation', async () => {
  const service = serviceWithoutDependencies();
  const app = {
    id: '64b000000000000000000073',
    applicantUserId: 'applicant-1',
    status: 'CHANGES_REQUESTED',
    retentionCleanupQueued: false,
    revision: 1,
    documentRefs: [{
      id: 'doc-preview-1',
      storageKey: 'opaque-key',
      scannedAt: new Date(),
      reviewStatus: 'REJECTED',
      reviewedBy: 'reviewer-1',
      reviewedAt: new Date(),
      reviewReason: 'invalid',
    }],
    domainEventOutbox: [],
    audit: [],
    save: async () => { app.saved = true; },
  };
  service.getApplicant = async () => ({});
  service.getOwned = async () => app;
  service.withApplicationMutationLease = async (_id, operation) => operation({ assertActive: () => undefined });
  service.audit = async () => undefined;
  const result = await service.returnApplicantDocumentToPreview('applicant-1', app.id, 'doc-preview-1');
  assert.equal(result.documentStatus, 'PREVIEW');
  assert.equal(app.saved, true);
  assert.equal(app.domainEventOutbox.length, 1);
  assert.equal(app.domainEventOutbox[0].payload.action, 'APPLICANT_DOCUMENT_RETURNED_TO_PREVIEW');
  assert.equal(app.domainEventOutbox[0].payload.documentId, 'doc-preview-1');
  assert.equal(app.domainEventOutbox[0].payload.previousReviewStatus, 'REJECTED');
});

test('document removal stores its lifecycle event with the document cleanup outbox', async () => {
  const service = serviceWithoutDependencies();
  const app = {
    id: '64b000000000000000000074',
    applicantUserId: 'applicant-2',
    status: 'CHANGES_REQUESTED',
    retentionCleanupQueued: false,
    documentRefs: [{ id: 'doc-delete-1', storageKey: '7f3d6e10-2a8b-4c91-9d62-5e4a1b7c8f30', originalName: 'document.pdf', mimeType: 'application/pdf', size: 100, uploadedAt: new Date() }],
    documentCleanupOutbox: [],
    domainEventOutbox: [],
    audit: [],
    save: async () => { app.saved = true; },
  };
  service.getApplicant = async () => ({});
  service.getOwned = async () => app;
  service.withApplicationMutationLease = async (_id, operation) => operation({ assertActive: () => undefined });
  service.audit = async () => undefined;
  const result = await service.deleteApplicantDocument('applicant-2', app.id, 'doc-delete-1');
  assert.equal(result.deleted, true);
  assert.equal(app.saved, true);
  assert.equal(app.documentCleanupOutbox.length, 1);
  assert.equal(app.domainEventOutbox.length, 1);
  assert.equal(app.domainEventOutbox[0].payload.action, 'DOCUMENT_REMOVED');
  assert.equal(app.domainEventOutbox[0].payload.documentId, 'doc-delete-1');
});


function domainEventOutboxHarness(event, options = {}) {
  const app = { _id: 'app-outbox-harness', createdAt: new Date(), domainEventOutbox: [event] };
  const published = [];
  const ackFilters = [];
  let ackFailuresRemaining = options.ackFailures ?? 0;
  let crashAtAck = options.crashAtAck ?? false;
  const service = serviceWithoutDependencies();
  service.eventEmitter.emitAsync = async (name, payload) => {
    published.push({ name, payload: structuredClone(payload) });
    return [];
  };
  service.model = {
    findOne: () => ({
      sort: async () => {
        const now = new Date();
        const stale = new Date(now.getTime() - 2 * 60 * 1000);
        const eligible = app.domainEventOutbox.some(item =>
          (item.status === 'PENDING' && item.nextAttemptAt <= now) ||
          (item.status === 'PROCESSING' && (!item.lockedAt || item.lockedAt <= stale))
        );
        return eligible ? app : null;
      },
    }),
    findOneAndUpdate: async (_filter, update) => {
      const item = app.domainEventOutbox[0];
      const now = new Date();
      const stale = new Date(now.getTime() - 2 * 60 * 1000);
      const canClaim = (item.status === 'PENDING' && item.nextAttemptAt <= now) ||
        (item.status === 'PROCESSING' && (!item.lockedAt || item.lockedAt <= stale));
      if (!canClaim) return null;
      item.status = update.$set['domainEventOutbox.$.status'];
      item.lockedAt = update.$set['domainEventOutbox.$.lockedAt'];
      item.lockToken = update.$set['domainEventOutbox.$.lockToken'];
      return app;
    },
    updateOne: async (filter, update) => {
      ackFilters.push(filter);
      const item = app.domainEventOutbox[0];
      const expected = filter.domainEventOutbox.$elemMatch;
      if (item.eventId !== expected.eventId || item.status !== expected.status ||
          (expected.lockToken && item.lockToken !== expected.lockToken)) return { matchedCount: 0 };
      if (crashAtAck) throw new Error('simulated process termination at publish/ack boundary');
      if (update.$set['domainEventOutbox.$.status'] === 'PUBLISHED' && ackFailuresRemaining > 0) {
        ackFailuresRemaining -= 1;
        throw new Error('simulated acknowledgement write failure');
      }
      for (const [key, value] of Object.entries(update.$set)) {
        const field = key.replace('domainEventOutbox.$.', '');
        item[field] = value;
      }
      return { matchedCount: 1 };
    },
  };
  return { service, app, published, ackFilters, resumeAfterCrash: () => { crashAtAck = false; } };
}

test('two concurrent workers cannot claim and publish the same pending event simultaneously', async () => {
  const event = {
    eventId: 'race-event-1', eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'race-app' }, status: 'PENDING', attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1000), lockedAt: null, createdAt: new Date(),
  };
  const harness = domainEventOutboxHarness(event);
  await Promise.all([
    harness.service.dispatchDomainEventOutbox(),
    harness.service.dispatchDomainEventOutbox(),
  ]);
  assert.equal(harness.published.length, 1, 'Mongo compare-and-set must admit only one active claimant');
  assert.equal(harness.app.domainEventOutbox[0].status, 'PUBLISHED');
  assert.equal(harness.app.domainEventOutbox[0].lockToken, null);
});

test('stale PROCESSING jobs are reclaimed after a crash with a new fencing token', async () => {
  const event = {
    eventId: 'stale-event-1', eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'stale-app' }, status: 'PROCESSING', attempts: 0,
    nextAttemptAt: new Date(), lockedAt: new Date(Date.now() - 5 * 60 * 1000),
    lockToken: 'dead-worker-token', createdAt: new Date(),
  };
  const harness = domainEventOutboxHarness(event);
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(harness.published.length, 1);
  assert.equal(harness.app.domainEventOutbox[0].status, 'PUBLISHED');
  assert.notEqual(harness.ackFilters[0].domainEventOutbox.$elemMatch.lockToken, 'dead-worker-token');
  assert.equal(harness.app.domainEventOutbox[0].lockToken, null);
});

test('process crash after publish and before PUBLISHED acknowledgement causes safe redelivery with the same eventId', async () => {
  const event = {
    eventId: 'crash-boundary-event', eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'crash-app' }, status: 'PENDING', attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1000), lockedAt: null, createdAt: new Date(),
  };
  const harness = domainEventOutboxHarness(event, { crashAtAck: true });
  await assert.rejects(() => harness.service.dispatchDomainEventOutbox(), /simulated process termination/);
  assert.equal(harness.published.length, 1, 'event was externally emitted before process termination');
  assert.equal(harness.app.domainEventOutbox[0].status, 'PROCESSING',
    'the dead process cannot acknowledge or reset its claimed event');
  assert.ok(harness.app.domainEventOutbox[0].lockToken);

  // Model lease expiry after the crashed process is gone; another worker recovers it.
  harness.app.domainEventOutbox[0].lockedAt = new Date(Date.now() - 5 * 60 * 1000);
  harness.resumeAfterCrash();
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(harness.published.length, 2);
  assert.equal(harness.published[0].payload.eventId, 'crash-boundary-event');
  assert.equal(harness.published[1].payload.eventId, 'crash-boundary-event',
    'consumers must deduplicate redelivery by the stable eventId');
  assert.equal(harness.app.domainEventOutbox[0].status, 'PUBLISHED');
});

test('domain event retries use capped exponential backoff and stop permanently at the retry limit', async () => {
  const event = {
    eventId: 'retry-limit-event', eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'retry-app' }, status: 'PENDING', attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1000), lockedAt: null, createdAt: new Date(),
  };
  const harness = domainEventOutboxHarness(event);
  harness.service.eventEmitter.emitAsync = async () => { throw new Error('broker unavailable'); };
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(event.status, 'PENDING');
  assert.equal(event.attempts, 1);
  const firstDelay = event.nextAttemptAt.getTime() - Date.now();
  assert.ok(firstDelay >= 29_000 && firstDelay <= 31_000, 'first retry is approximately 30 seconds');

  event.nextAttemptAt = new Date(Date.now() - 1000);
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(event.status, 'PENDING');
  assert.equal(event.attempts, 2);
  const secondDelay = event.nextAttemptAt.getTime() - Date.now();
  assert.ok(secondDelay >= 59_000 && secondDelay <= 61_000, 'second retry doubles to approximately 60 seconds');

  event.attempts = 11;
  event.nextAttemptAt = new Date(Date.now() - 1000);
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(event.status, 'FAILED');
  assert.equal(event.attempts, 12);
  assert.equal(event.lastError, 'PUBLISH_FAILED');
  const cappedDelay = event.nextAttemptAt.getTime() - Date.now();
  assert.ok(cappedDelay >= 59 * 60 * 1000 && cappedDelay <= 60 * 60 * 1000,
    'the retry delay is capped at one hour on the final attempt');
  const attemptsAfterFailure = event.attempts;
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(event.status, 'FAILED');
  assert.equal(event.attempts, attemptsAfterFailure,
    'terminal FAILED events must not be automatically claimed again');
});

test('retention deletion query blocks every unpublished or terminal-failed domain event', async () => {
  const service = serviceWithoutDependencies();
  let retentionQuery;
  let deleteFilter;
  service.lifecycleAudit = { record: async () => undefined };
  service.accessAuditModel = { deleteMany: async () => ({ deletedCount: 0 }) };
  service.model = {
    findOne: () => ({ sort: async () => ({ documentCleanupOutbox: [] }) }),
    find: (filter) => {
      retentionQuery = filter;
      const query = { select: () => query, limit: () => query, lean: async () => [{ _id: 'retention-app' }] };
      return query;
    },
    deleteOne: async (filter) => { deleteFilter = filter; return { deletedCount: 0 }; },
  };
  await service.dispatchDocumentCleanupOutbox();
  const expected = { $not: { $elemMatch: { status: { $ne: 'PUBLISHED' } } } };
  assert.deepEqual(retentionQuery.domainEventOutbox, expected);
  // $ne: PUBLISHED also blocks FAILED, PROCESSING, unknown and legacy rows without a status.
  assert.deepEqual(deleteFilter.domainEventOutbox, expected,
    'the final conditional delete must repeat the unpublished-event guard after the initial read');
});

test('a committed status mutation and its lifecycle outbox event share one Mongo CAS update', async () => {
  const service = serviceWithoutDependencies();
  const app = {
    _id: '64b000000000000000000091', id: '64b000000000000000000091',
    applicantUserId: 'applicant-atomic', status: 'APPROVED_ACTIVATION_PENDING',
    activationExpiresAt: new Date(Date.now() + 60_000), retentionCleanupQueued: false,
    __v: 4, audit: [], lastActivityAt: new Date(),
  };
  let committedUpdate;
  service.redis = { set: async () => 'OK', eval: async () => 1 };
  service.model = {
    findOne: async () => app,
    findOneAndUpdate: async (_filter, update) => { committedUpdate = update; return { status: 'DECLINED' }; },
  };
  service.toDomain = () => ({ declineActivation: () => undefined });
  service.createDomainEventOutboxItems = () => [{
    eventId: 'atomic-event', eventName: 'SellerApplicationLifecycleEvent',
    status: 'PENDING', payload: { action: 'ACTIVATION_DECLINED' },
  }];
  service.audit = async () => undefined;
  await service.declineActivation('applicant-atomic');
  assert.equal(committedUpdate.$set.status, 'DECLINED');
  assert.equal(committedUpdate.$push.domainEventOutbox.$each[0].eventId, 'atomic-event');
  assert.equal(committedUpdate.$inc.__v, 1);
});


test('legacy PROCESSING outbox entries without lockedAt are recoverable after deployment', async () => {
  const event = {
    eventId: 'legacy-processing-event', eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'legacy-processing-app' }, status: 'PROCESSING',
    attempts: 0, nextAttemptAt: new Date(), lockedAt: null, createdAt: new Date(),
  };
  const harness = domainEventOutboxHarness(event);
  await harness.service.dispatchDomainEventOutbox();
  assert.equal(harness.published.length, 1);
  assert.equal(event.status, 'PUBLISHED');
  assert.equal(event.lockToken, null);
});


test('manual domain-event replay atomically claims FAILED, preserves eventId and records a bounded safe attempt', async () => {
  const service = serviceWithoutDependencies();
  const event = {
    eventId: 'stable-event-id-1234', eventName: 'SellerApplicationCreatedEvent',
    schemaVersion: 1, payload: { applicationId: 'app-replay' },
    status: 'FAILED', attempts: 12, replayCount: 0,
    attemptHistory: Array.from({ length: 50 }, (_, index) => ({
      attempt: index + 1, kind: 'AUTOMATIC', outcome: 'FAILED', errorCode: 'PUBLISH_FAILED',
    })),
  };
  const app = { _id: '64b000000000000000000101', domainEventOutbox: [event] };
  let emitted;
  service.assertReviewer = async () => ({});
  service.eventEmitter.emitAsync = async (name, payload) => { emitted = { name, payload }; };
  service.model = {
    findOneAndUpdate: async (filter, update) => {
      assert.equal(filter.domainEventOutbox.$elemMatch.eventId, event.eventId);
      assert.equal(filter.domainEventOutbox.$elemMatch.status, 'FAILED');
      if (event.status !== 'FAILED') return null;
      event.status = update.$set['domainEventOutbox.$.status'];
      event.lockToken = update.$set['domainEventOutbox.$.lockToken'];
      event.attempts += 1;
      event.replayCount += 1;
      event.lastReplayBy = update.$set['domainEventOutbox.$.lastReplayBy'];
      return app;
    },
    updateOne: async (filter, update) => {
      assert.equal(filter.domainEventOutbox.$elemMatch.eventId, event.eventId);
      assert.equal(filter.domainEventOutbox.$elemMatch.lockToken, event.lockToken);
      event.status = update.$set['domainEventOutbox.$.status'];
      event.publishedAt = update.$set['domainEventOutbox.$.publishedAt'];
      event.attemptHistory = update.$set['domainEventOutbox.$.attemptHistory'];
      return { matchedCount: 1 };
    },
  };
  // Redis is intentionally absent: replay ownership is fenced by MongoDB.
  const result = await service.replayDomainEvent('operator-1', app._id, event.eventId);
  assert.equal(result.status, 'PUBLISHED');
  assert.equal(emitted.payload.eventId, 'stable-event-id-1234');
  assert.equal(event.eventId, 'stable-event-id-1234');
  assert.equal(event.replayCount, 1);
  assert.equal(event.attemptHistory.length, 50, 'attempt history must remain capped at 50 entries');
  assert.equal(event.attemptHistory[0].attempt, 2, 'bounded history must retain the newest prior attempts');
  assert.equal(event.attemptHistory.at(-1).kind, 'MANUAL_REPLAY');
  assert.equal(event.attemptHistory.at(-1).outcome, 'PUBLISHED');
});

test('concurrent manual replays cannot claim the same FAILED event twice', async () => {
  const service = serviceWithoutDependencies();
  const event = {
    eventId: 'single-replay-event-1234', eventName: 'SellerApplicationCreatedEvent',
    schemaVersion: 1, payload: { applicationId: 'app-race' },
    status: 'FAILED', attempts: 12, replayCount: 0,
  };
  const app = { _id: '64b000000000000000000102', domainEventOutbox: [event] };
  let emitCount = 0;
  service.assertReviewer = async () => ({});
  service.eventEmitter.emitAsync = async () => { emitCount += 1; };
  service.model = {
    findOneAndUpdate: async (_filter, update) => {
      if (event.status !== 'FAILED') return null;
      event.status = update.$set['domainEventOutbox.$.status'];
      event.lockToken = update.$set['domainEventOutbox.$.lockToken'];
      event.attempts += 1;
      event.replayCount += 1;
      await Promise.resolve();
      return app;
    },
    updateOne: async (_filter, update) => {
      event.status = update.$set['domainEventOutbox.$.status'];
      return { matchedCount: 1 };
    },
  };
  const results = await Promise.allSettled([
    service.replayDomainEvent('operator-1', app._id, event.eventId),
    service.replayDomainEvent('operator-2', app._id, event.eventId),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal(emitCount, 1);
  assert.equal(event.replayCount, 1);
});

test('domain event dispatcher survives MongoDB outage by leaving the durable event for post-reconnect recovery', async () => {
  const service = serviceWithoutDependencies();
  const event = {
    eventId: 'mongo-recovery-event', eventName: 'SellerApplicationCreatedEvent',
    payload: { applicationId: 'app-mongo-recovery' }, status: 'PENDING',
    attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), createdAt: new Date(),
  };
  const app = { _id: '64b000000000000000000103', domainEventOutbox: [event] };
  let mongoAvailable = false;
  let emitted = 0;
  service.eventEmitter.emitAsync = async () => { emitted += 1; };
  service.model = {
    findOne: () => ({ sort: async () => {
      if (!mongoAvailable) throw new Error('simulated MongoDB unavailable');
      return event.status === 'PENDING' ? app : null;
    } }),
    findOneAndUpdate: async (_filter, update) => {
      if (!mongoAvailable || event.status !== 'PENDING') return null;
      event.status = update.$set['domainEventOutbox.$.status'];
      event.lockToken = update.$set['domainEventOutbox.$.lockToken'];
      return app;
    },
    updateOne: async (_filter, update) => {
      if (!mongoAvailable) throw new Error('simulated MongoDB unavailable');
      event.status = update.$set['domainEventOutbox.$.status'];
      return { matchedCount: 1 };
    },
  };
  await assert.rejects(() => service.dispatchDomainEventOutbox(), /MongoDB unavailable/);
  assert.equal(emitted, 0);
  assert.equal(event.status, 'PENDING');
  mongoAvailable = true;
  await service.dispatchDomainEventOutbox();
  assert.equal(emitted, 1);
  assert.equal(event.status, 'PUBLISHED');
});



test('failed manual replay records only a normalized error code and remains terminal FAILED', async () => {
  const service = serviceWithoutDependencies();
  const event = {
    eventId: 'failed-replay-event-1234', eventName: 'SellerApplicationCreatedEvent',
    schemaVersion: 1, payload: { applicationId: 'app-failed-replay' },
    status: 'FAILED', attempts: 12, replayCount: 0, attemptHistory: [],
  };
  const app = { _id: '64b000000000000000000104', domainEventOutbox: [event] };
  service.assertReviewer = async () => ({});
  service.eventEmitter.emitAsync = async () => { throw new Error('SMTP auth token secret@example.test'); };
  service.model = {
    findOneAndUpdate: async (_filter, update) => {
      if (event.status !== 'FAILED') return null;
      event.status = update.$set['domainEventOutbox.$.status'];
      event.lockToken = update.$set['domainEventOutbox.$.lockToken'];
      event.attempts += 1;
      event.replayCount += 1;
      return app;
    },
    updateOne: async (_filter, update) => {
      event.status = update.$set['domainEventOutbox.$.status'];
      event.lastError = update.$set['domainEventOutbox.$.lastError'];
      event.attemptHistory = update.$set['domainEventOutbox.$.attemptHistory'];
      return { matchedCount: 1 };
    },
  };
  await assert.rejects(() => service.replayDomainEvent('operator-1', app._id, event.eventId), /replay failed/i);
  assert.equal(event.status, 'FAILED');
  assert.equal(event.lastError, 'PUBLISH_FAILED');
  assert.equal(event.attemptHistory.at(-1).errorCode, 'PUBLISH_FAILED');
  assert.equal(JSON.stringify(event.attemptHistory).includes('secret@example.test'), false);
  assert.equal(JSON.stringify(event.attemptHistory).includes('SMTP auth token'), false);
});

