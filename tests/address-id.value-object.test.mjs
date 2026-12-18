import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AddressId } from '../src/Modules/Address/Domain/ValueObjects/AddressId.vo.ts';

test('AddressId generates canonical lowercase 24-hex identifiers', () => {
  const id = AddressId.generate();
  assert.match(id.toString(), /^[0-9a-f]{24}$/);
});

test('AddressId parses uppercase hex and serializes to lowercase', () => {
  const id = AddressId.createFromPlain('65B2F6D2A3C4D5E6F7A8B901');
  assert.equal(id.toString(), '65b2f6d2a3c4d5e6f7a8b901');
});

test('AddressId equality compares identifier values', () => {
  const left = AddressId.createFromPlain('65b2f6d2a3c4d5e6f7a8b901');
  const same = AddressId.createFromPlain('65B2F6D2A3C4D5E6F7A8B901');
  const different = AddressId.createFromPlain('65b2f6d2a3c4d5e6f7a8b902');
  assert.equal(left.equals(same), true);
  assert.equal(left.equals(different), false);
});

test('AddressId rejects UUIDs, malformed strings and implicit coercion', () => {
  for (const value of [randomUUID(), 'not-an-id', '65b2f6d2a3c4d5e6f7a8b90', '65b2f6d2a3c4d5e6f7a8b901-extra', '', null, 123]) {
    assert.throws(() => AddressId.createFromPlain(value), /Invalid address value for addressId/);
  }
});
