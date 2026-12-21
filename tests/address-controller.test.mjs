import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AddressAggregateController } from '../src/Modules/Address/Application/Controllers/AddressAggregate.controller.ts';
import { plainToInstance } from 'class-transformer';
import { AddressLocationDto } from '../src/Modules/Address/Application/Dtos/AddressLocation.dto.ts';

function route(method, expectedMethod, expectedPath) {
  assert.equal(Reflect.getMetadata(METHOD_METADATA, AddressAggregateController.prototype[method]), expectedMethod);
  assert.equal(Reflect.getMetadata(PATH_METADATA, AddressAggregateController.prototype[method]), expectedPath);
}

test('aggregate controller exposes every versioned address route', () => {
  assert.equal(Reflect.getMetadata(PATH_METADATA, AddressAggregateController), 'addresses/v2');
  route('create', RequestMethod.POST, '/');
  route('list', RequestMethod.GET, '/');
  route('getDefault', RequestMethod.GET, 'default');
  route('get', RequestMethod.GET, ':id');
  route('update', RequestMethod.PATCH, ':id');
  route('setDefault', RequestMethod.POST, ':id/default');
  assert.equal(Reflect.getMetadata(HTTP_CODE_METADATA, AddressAggregateController.prototype.setDefault), 200);
  route('delete', RequestMethod.DELETE, ':id');
});

test('controller binds trusted actor and request correlation, exposes ETags, and delegates commands', async () => {
  const calls = [];
  const result = { id: 'address-id', version: 7 };
  const service = {
    async create(...args) { calls.push(['create', ...args]); return result; },
    async list(...args) { calls.push(['list', ...args]); return { items: [], nextCursor: null }; },
    async getDefault(...args) { calls.push(['getDefault', ...args]); return result; },
    async get(...args) { calls.push(['get', ...args]); return result; },
    async update(...args) { calls.push(['update', ...args]); return result; },
    async setDefault(...args) { calls.push(['setDefault', ...args]); return result; },
    async delete(...args) { calls.push(['delete', ...args]); return { id: 'address-id', deleted: true, promotedDefaultId: null }; },
  };
  const controller = new AddressAggregateController(service);
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
  const request = { id: 'request-id', traceId: 'trusted-trace-id' };
  const body = { label: 'Home' };

  const idempotencyKey = '2b6f4a61-7f6d-4c45-8b2f-2e5b7f4a6d21';
  await controller.create('owner-1', body, idempotencyKey, request, response);
  assert.equal(response.headers.ETag, '"7"');
  assert.equal(calls[0][0], 'create');
  assert.equal(calls[0][1], 'owner-1');
  assert.equal(calls[0][2], body);
  assert.equal(calls[0][3].correlationId, 'trusted-trace-id');
  assert.equal(calls[0][3].actorId, 'owner-1');
  assert.equal(calls[0][3].idempotencyKey, idempotencyKey);
  assert.match(calls[0][3].operationId, /^[0-9a-f-]{36}$/);

  await controller.list('owner-1', '50', 'opaque-cursor');
  assert.deepEqual(calls[1], ['list', 'owner-1', { limit: 50, cursor: 'opaque-cursor' }]);

  await controller.getDefault('owner-1', response);
  assert.equal(response.headers.ETag, '"7"');
  assert.deepEqual(calls[2], ['getDefault', 'owner-1']);

  await controller.get('owner-1', 'address-id', response);
  assert.equal(response.headers.ETag, '"7"');

  await controller.update('owner-1', 'address-id', { expectedVersion: 6 }, request, response);
  assert.equal(calls[4][0], 'update');

  await controller.setDefault('owner-1', 'address-id', { expectedVersion: 6 }, request, response);
  assert.deepEqual(calls[5].slice(0, 3), ['setDefault', 'owner-1', 'address-id']);
  assert.equal(calls[5][3], 6);

  await controller.delete('owner-1', 'address-id', '6', request);
  assert.deepEqual(calls[6].slice(0, 3), ['delete', 'owner-1', 'address-id']);
  assert.equal(calls[6][3], 6);
});

test('controller rejects missing or malformed create idempotency keys with HTTP 400', async () => {
  const controller = new AddressAggregateController({
    async create() { throw new Error('create must not be called for an invalid key'); },
  });
  const response = { setHeader() {} };
  const request = { id: 'request-id' };
  await assert.rejects(controller.create('owner-1', {}, undefined, request, response), error => error.getStatus?.() === 400);
  await assert.rejects(controller.create('owner-1', {}, 'not-a-uuid', request, response), error => error.getStatus?.() === 400);
});

test('controller rejects malformed pagination and delete versions with HTTP 400', async () => {
  const controller = new AddressAggregateController({});
  await assert.rejects(controller.list('owner-1', '0'), error => error.getStatus?.() === 400);
  await assert.rejects(controller.list('owner-1', '1e2'), error => error.getStatus?.() === 400);
  await assert.rejects(controller.delete('owner-1', 'address-id', '0', {}), error => error.getStatus?.() === 400);
  await assert.rejects(controller.delete('owner-1', 'address-id', 'invalid', {}), error => error.getStatus?.() === 400);
});


test('new address location DTO preserves omission for registry-based country defaults', () => {
  const location = plainToInstance(AddressLocationDto, {
    province: { id: 'ir-23', name: 'تهران' },
    city: { id: 'ir-23-01', name: 'تهران' },
  });
  assert.equal(location.countryCode, undefined);
  const lowercase = plainToInstance(AddressLocationDto, {
    countryCode: 'ir',
    province: { name: 'تهران' },
    city: { name: 'تهران' },
  });
  assert.equal(lowercase.countryCode, 'ir');
});
