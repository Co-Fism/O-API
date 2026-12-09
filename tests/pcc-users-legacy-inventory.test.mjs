import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUserInventoryPipeline,
  mapLegacyUserStatus,
} from '../scripts/pcc-users-legacy-inventory.mjs';

test('legacy User statuses map explicitly to PCC account-control statuses', () => {
  assert.equal(mapLegacyUserStatus('ACTIVE'), 'ACTIVE');
  assert.equal(mapLegacyUserStatus('BLOCKED'), 'LOCKED');
  assert.equal(mapLegacyUserStatus('SUSPENDED'), 'SUSPENDED');
  assert.equal(mapLegacyUserStatus('INACTIVE'), 'DISABLED');
  assert.equal(mapLegacyUserStatus('PENDING'), 'DISABLED');
  assert.equal(mapLegacyUserStatus('DELETED'), 'DELETED');
});

test('unknown, missing, and non-string legacy statuses are not silently mapped', () => {
  assert.equal(mapLegacyUserStatus(''), null);
  assert.equal(mapLegacyUserStatus('UNKNOWN'), null);
  assert.equal(mapLegacyUserStatus(undefined), null);
  assert.equal(mapLegacyUserStatus(null), null);
});

test('inventory aggregation projects only lifecycle metadata and never personal fields', () => {
  const pipeline = buildUserInventoryPipeline();
  const project = pipeline.find(stage => stage.$project)?.$project;
  assert.ok(project);
  assert.equal(project.fullName, undefined);
  assert.equal(project.email, undefined);
  assert.equal(project.phoneNumber, undefined);
  assert.equal(project.password, undefined);
  assert.ok(project.profileStatuses);
  assert.ok(project.registryStates);
  assert.ok(project.provisioningState);
});

test('inventory joins User identities to PCC records using the immutable string userId', () => {
  const pipeline = buildUserInventoryPipeline();
  assert.ok(pipeline.some(stage => stage.$addFields?._inventoryUserId?.$toString === '$_id'));
  assert.ok(pipeline.some(stage => stage.$lookup?.from === 'pcc_user_access_profiles'));
  assert.ok(pipeline.some(stage => stage.$lookup?.from === 'pcc_user_registry'));
});
