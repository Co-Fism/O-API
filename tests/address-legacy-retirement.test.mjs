import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AddressModule } from '../src/Modules/Address/Address.module.ts';
import { AddressAggregateController } from '../src/Modules/Address/Application/Controllers/AddressAggregate.controller.ts';

test('Address module exposes only the canonical aggregate controller and repository boundary', () => {
  const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AddressModule) ?? [];
  assert.deepEqual(controllers, [AddressAggregateController]);

  const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AddressModule) ?? [];
  assert.equal(
    providers.some(provider => provider && typeof provider === 'object' && provider.provide === 'IAddressRepository'),
    false,
    'legacy IAddressRepository must not be registered',
  );
  assert.equal(
    providers.some(provider => provider && typeof provider === 'object' && provider.provide === 'AddressAggregateRepositoryPort'),
    true,
    'canonical aggregate repository port must remain registered',
  );
});
