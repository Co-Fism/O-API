import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { SellerApplicationLifecycleAuditService } from '../src/Modules/User/SellerApplication/Infrastructure/Audit/SellerApplicationLifecycleAudit.service.ts';
import { SellerApplicationLifecycleAuditMiddleware } from '../src/Modules/User/SellerApplication/Infrastructure/Audit/SellerApplicationLifecycleAudit.middleware.ts';
import { SellerApplicationService } from '../src/Modules/User/SellerApplication/Application/Services/SellerApplication.service.ts';
import { currentSellerApplicationCorrelationId } from '../src/Modules/User/SellerApplication/Infrastructure/Audit/SellerApplicationLifecycleContext.ts';
import { ServiceUnavailableException } from '@nestjs/common';

const SECRET = 'seller-application-audit-test-secret-32-characters';
process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY = SECRET;

test('lifecycle audit persists a bounded immutable event with a verifiable HMAC and no request payload', async () => {
  let persisted;
  const model = {
    create: async (document) => { persisted = document; return document; },
  };
  const audit = new SellerApplicationLifecycleAuditService(model);
  await audit.record({
    operation: 'seller_application.lifecycle.document_uploaded',
    applicationId: '64b000000000000000000001',
    documentId: '11111111-1111-4111-8111-111111111111',
    actorId: 'user-1',
    actorRole: 'CUSTOMER',
    method: 'INTERNAL',
    route: 'lifecycle/document_uploaded',
    evidenceType: 'PRE_COMMIT_INTENT',
    outcome: 'ATTEMPTED',
    statusCode: 102,
    durationMs: 0,
    correlationId: 'correlation-1',
  });

  assert.ok(persisted.eventId);
  assert.equal(persisted.applicationId, '64b000000000000000000001');
  assert.equal(persisted.outcome, 'ATTEMPTED');
  assert.equal(persisted.statusCode, 102);
  const { integrityHmac, ...immutableEvent } = persisted;
  const expected = createHmac('sha256', SECRET).update(JSON.stringify(immutableEvent)).digest('hex');
  assert.equal(integrityHmac, expected);
  assert.equal(audit.verifyIntegrity(persisted), true, 'the persisted event must verify against its HMAC');
  assert.equal(audit.verifyIntegrity({ ...persisted, statusCode: 403 }), false, 'tampering with a signed field must be detected');
  assert.equal('body' in persisted, false);
  assert.equal('otp' in persisted, false);
  assert.equal('file' in persisted, false);
  assert.equal(typeof audit.record, 'function');
  assert.equal('update' in audit, false);
  assert.equal('delete' in audit, false);
});

test('lifecycle audit history verifies signatures and never exposes the HMAC secret', async () => {
  const records = [];
  const model = {
    create: async document => { records.push(document); return document; },
    find: filter => ({
      sort: () => ({
        skip: offset => ({
          limit: limit => ({
            lean: async () => records
              .filter(record => record.applicationId === filter.applicationId)
              .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
              .slice(offset, offset + limit),
          }),
        }),
      }),
    }),
    countDocuments: async filter => records.filter(record => record.applicationId === filter.applicationId).length,
  };
  const audit = new SellerApplicationLifecycleAuditService(model);
  const event = {
    operation: 'seller_application.lifecycle.application_submitted',
    applicationId: '64b000000000000000000001',
    actorId: 'reviewer-1',
    actorRole: 'ADMIN',
    method: 'POST',
    route: '/users/admin/seller-applications/:applicationId/approve',
    evidenceType: 'HTTP_OUTCOME',
    outcome: 'SUCCESS',
    statusCode: 201,
    durationMs: 12,
    correlationId: 'request-1',
  };
  await audit.record(event);
  await audit.record({ ...event, operation: 'seller_application.lifecycle.application_approved', correlationId: 'request-2' });
  records[0].statusCode = 403;
  records[0].occurredAt = new Date(Date.now() + 10_000);

  const page = await audit.listByApplication(event.applicationId, 1, 0);
  assert.equal(page.total, 2);
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].integrityValid, false, 'modified audit records must be visibly flagged');
  assert.equal('integrityHmac' in page.events[0], false, 'the HMAC itself must never be exposed');
  const fullPage = await audit.listByApplication(event.applicationId, 10, 0);
  assert.equal(fullPage.events.filter(item => item.integrityValid).length, 1);
  assert.equal(fullPage.events.filter(item => !item.integrityValid).length, 1);
});

test('lifecycle audit rejects weak integrity keys instead of writing unverifiable events', async () => {
  const previous = process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY;
  process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY = 'weak';
  let writes = 0;
  const audit = new SellerApplicationLifecycleAuditService({ create: async () => { writes += 1; } });
  try {
    await assert.rejects(() => audit.record({
      operation: 'test',
      method: 'GET',
      route: '/test',
      evidenceType: 'HTTP_OUTCOME',
      outcome: 'SUCCESS',
      statusCode: 200,
      durationMs: 1,
      correlationId: 'test',
    }), error => error instanceof ServiceUnavailableException && error.getStatus() === 503);
    assert.equal(writes, 0);
  } finally {
    if (previous === undefined) delete process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY;
    else process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY = previous;
  }
});

test('HTTP lifecycle middleware records denied routes without capturing query strings or request bodies', async () => {
  const events = [];
  const middleware = new SellerApplicationLifecycleAuditMiddleware({
    record: async event => { events.push(event); },
  });
  const response = new EventEmitter();
  response.statusCode = 403;
  response.writableFinished = false;
  const request = {
    method: 'POST',
    path: '/users/admin/seller-applications/64b000000000000000000001/review',
    originalUrl: '/users/admin/seller-applications/64b000000000000000000001/review?secret=query-secret',
    headers: { 'x-request-id': 'attacker-spoofed-id' },
    id: 'server-generated-id',
    params: { applicationId: '64b000000000000000000001' },
    user: { sub: 'admin-1', role: 'ADMIN' },
    body: { otp: '123456', password: 'must-never-be-logged' },
    route: { path: '/admin/seller-applications/:applicationId/review' },
  };
  let contextCorrelationId;
  middleware.use(request, response, () => { contextCorrelationId = currentSellerApplicationCorrelationId(); });
  response.emit('finish');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(contextCorrelationId, 'server-generated-id',
    'the same trusted request ID must be available inside the service call context');
  assert.equal(events.length, 1);
  assert.equal(events[0].evidenceType, 'HTTP_OUTCOME');
  assert.equal(events[0].outcome, 'REJECTED');
  assert.equal(events[0].statusCode, 403);
  assert.equal(events[0].applicationId, '64b000000000000000000001');
  assert.equal(events[0].correlationId, 'server-generated-id');
  assert.equal(events[0].route, '/admin/seller-applications/:applicationId/review');
  assert.equal(JSON.stringify(events).includes('query-secret'), false);
  assert.equal(JSON.stringify(events).includes('123456'), false);
  assert.equal(JSON.stringify(events).includes('must-never-be-logged'), false);
});

test('HTTP lifecycle middleware records an aborted multipart connection once', async () => {
  const events = [];
  const middleware = new SellerApplicationLifecycleAuditMiddleware({
    record: async event => { events.push(event); },
  });
  const response = new EventEmitter();
  response.statusCode = 200;
  response.writableFinished = false;
  const request = {
    method: 'POST',
    path: '/users/me/seller-applications/64b000000000000000000001/documents',
    headers: {},
    params: { applicationId: '64b000000000000000000001' },
    user: undefined,
    route: { path: '/me/seller-applications/:applicationId/documents' },
  };
  middleware.use(request, response, () => undefined);
  response.emit('close');
  response.emit('finish');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(events.length, 1);
  assert.equal(events[0].statusCode, 499);
  assert.equal(events[0].evidenceType, 'HTTP_OUTCOME');
  assert.equal(events[0].outcome, 'ERROR');
});


test('business lifecycle audit distinguishes signed pre-commit intent from atomic commit evidence', async () => {
  const service = Object.create(SellerApplicationService.prototype);
  const records = [];
  service.lifecycleAudit = { record: async event => { records.push(event); } };
  const application = {
    id: '64b000000000000000000001',
    status: 'DRAFT',
    audit: [],
    save: async () => { application.persistedAudit = [...application.audit]; },
  };
  await service.audit(application, 'DRAFT_UPDATED', 'user-1');
  assert.equal(records.length, 1);
  assert.equal(records[0].evidenceType, 'PRE_COMMIT_INTENT');
  assert.equal(records[0].outcome, 'ATTEMPTED');
  assert.equal(application.audit[0].evidenceType, 'COMMITTED_WITH_APPLICATION');
  assert.equal(application.audit[0].correlationId, records[0].correlationId);
  await application.save();
  assert.equal(application.persistedAudit[0].correlationId, records[0].correlationId);
});

test('persisted business audit details redact sensitive fields recursively before application save', async () => {
  const service = Object.create(SellerApplicationService.prototype);
  service.lifecycleAudit = { record: async () => undefined };
  const application = {
    id: '64b000000000000000000001',
    status: 'DRAFT',
    audit: [],
    save: async () => { application.persistedAudit = structuredClone(application.audit); },
  };
  await service.audit(application, 'DOCUMENT_UPLOADED', 'user-1', {
    documentId: '11111111-1111-4111-8111-111111111111',
    contentHash: 'sha256-sensitive-content-hash',
    storageKey: 'private/storage/key',
    originalName: 'passport.pdf',
    email: 'private@example.test',
    nested: { otp: '123456', phone: '+10000000000', safeCount: 7 },
    safeReason: 'A routine review reason',
  });
  await application.save();

  const details = application.persistedAudit[0].details;
  assert.equal(details.documentId, '11111111-1111-4111-8111-111111111111');
  assert.equal(details.status, 'DRAFT');
  assert.equal(details.nested.safeCount, 7);
  assert.equal(details.safeReason, 'A routine review reason');
  for (const key of ['contentHash', 'storageKey', 'originalName', 'email']) {
    assert.equal(Object.hasOwn(details, key), false, key + ' must not be persisted in audit details');
  }
  for (const key of ['otp', 'phone']) {
    assert.equal(Object.hasOwn(details.nested, key), false, key + ' must not be persisted in nested audit details');
  }
  assert.equal(JSON.stringify(application.persistedAudit).includes('sha256-sensitive-content-hash'), false);
  assert.equal(JSON.stringify(application.persistedAudit).includes('private/storage/key'), false);
  assert.equal(JSON.stringify(application.persistedAudit).includes('private@example.test'), false);
});

test('pre-commit audit sink failures prevent the caller from persisting the application mutation', async () => {
  const service = Object.create(SellerApplicationService.prototype);
  service.lifecycleAudit = { record: async () => { throw new TypeError('audit sink unavailable'); } };
  const application = { id: '64b000000000000000000001', status: 'DRAFT', audit: [] };
  await assert.rejects(() => service.audit(application, 'DRAFT_UPDATED', 'user-1'),
    error => error instanceof TypeError && error.message === 'audit sink unavailable');
  assert.equal(application.audit[0].evidenceType, 'COMMITTED_WITH_APPLICATION');
});

test('JWT signing secret is never accepted as a substitute for the dedicated audit key', async () => {
  const previousAuditKey = process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY;
  const previousJwtSecret = process.env.JWT_SECRET;
  delete process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY;
  process.env.JWT_SECRET = SECRET;
  const audit = new SellerApplicationLifecycleAuditService({ create: async () => undefined });
  try {
    await assert.rejects(() => audit.record({
      operation: 'test',
      method: 'POST',
      route: '/test',
      evidenceType: 'PRE_COMMIT_INTENT',
      outcome: 'ATTEMPTED',
      statusCode: 102,
      durationMs: 0,
      correlationId: 'test',
    }), error => error instanceof ServiceUnavailableException && error.getStatus() === 503);
  } finally {
    if (previousAuditKey === undefined) delete process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY;
    else process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY = previousAuditKey;
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  }
});

test('middleware captures safe lifecycle route templates before Express populates route params', async () => {
  const events = [];
  const middleware = new SellerApplicationLifecycleAuditMiddleware({
    record: async event => { events.push(event); },
  });
  const response = new EventEmitter();
  response.statusCode = 200;
  response.writableFinished = false;
  const request = {
    method: 'GET',
    path: '/users/me/seller-applications/64b000000000000000000001/documents/11111111-1111-4111-8111-111111111111',
    headers: {},
    params: {},
    user: { sub: 'applicant-1', role: 'CUSTOMER' },
  };
  middleware.use(request, response, () => undefined);
  response.emit('finish');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(events.length, 1);
  assert.equal(events[0].route, '/users/me/seller-applications/:applicationId/documents/:documentId');
  assert.equal(events[0].applicationId, '64b000000000000000000001');
  assert.equal(events[0].documentId, '11111111-1111-4111-8111-111111111111');
});

test('unmatched URL paths are normalized and never persist attacker-controlled path fragments', async () => {
  const events = [];
  const middleware = new SellerApplicationLifecycleAuditMiddleware({
    record: async event => { events.push(event); },
  });
  const response = new EventEmitter();
  response.statusCode = 404;
  response.writableFinished = false;
  const request = {
    method: 'GET',
    path: '/users/me/seller-applications/private@example.test/secret-fragment',
    params: {},
    user: undefined,
  };
  middleware.use(request, response, () => undefined);
  response.emit('finish');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(events.length, 1);
  assert.equal(events[0].route, '/users/me/seller-applications/:segment/:segment');
  assert.equal(JSON.stringify(events).includes('private@example.test'), false);
  assert.equal(JSON.stringify(events).includes('secret-fragment'), false);
});
