import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ServiceUnavailableException } from '@nestjs/common';
import { UploadAdmissionGuard } from '../src/Shared/Guards/UploadAdmission.guard.ts';

function createRequest() {
  const request = new EventEmitter();
  request.destroyed = false;
  request.destroy = () => { request.destroyed = true; };
  return request;
}

function contextFor(response, request = createRequest()) {
  return { switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }) };
}

test('upload admission rejects overload before multipart parsing can start', async () => {
  let resource;
  const response = new EventEmitter();
  response.setHeader = (name, value) => { response[name] = value; };
  response.status = () => response;
  response.json = () => response;
  const guard = new UploadAdmissionGuard({
    acquire: async name => { resource = name; return null; },
  });
  await assert.rejects(
    () => guard.canActivate(contextFor(response)),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
  assert.equal(resource, 'http-file-upload');
  assert.equal(response['Retry-After'], '2');
});

test('Redis outage is propagated as 503 and does not grant upload admission', async () => {
  let responseStarted = false;
  const response = new EventEmitter();
  response.setHeader = () => {};
  response.status = () => { responseStarted = true; return response; };
  response.json = () => { responseStarted = true; return response; };
  const guard = new UploadAdmissionGuard({
    acquire: async () => {
      throw new ServiceUnavailableException('Capacity control is temporarily unavailable.');
    },
  });
  await assert.rejects(
    () => guard.canActivate(contextFor(response)),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
  assert.equal(responseStarted, false, 'guard must reject before upload parsing or response-side processing');
});

test('upload admission releases the distributed slot after the response closes', async () => {
  const response = new EventEmitter();
  response.setHeader = () => {};
  let releases = 0;
  const guard = new UploadAdmissionGuard({
    acquire: async () => ({
      assertActive() {},
      async release() { releases += 1; },
    }),
  });
  assert.equal(await guard.canActivate(contextFor(response)), true);
  response.emit('finish');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases, 1);
});

test('lost upload admission lease terminates the response instead of continuing unbounded work', async () => {
  const response = new EventEmitter();
  response.destroyed = false;
  response.writableEnded = false;
  response.headersSent = false;
  response.setHeader = (name, value) => { response[name] = value; };
  response.status = status => { response.statusCode = status; return response; };
  response.json = body => { response.body = body; response.writableEnded = true; return response; };
  let onLost;
  const guard = new UploadAdmissionGuard({
    acquire: async (_name, _capacity, _ttl, callback) => {
      onLost = callback;
      return { assertActive() {}, async release() {} };
    },
  });
  const request = createRequest();
  await guard.canActivate(contextFor(response, request));
  onLost();
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.statusCode, 503);
  response.emit('finish');
  assert.equal(request.destroyed, true);
});
