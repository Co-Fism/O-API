import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccessScope,
  AssignmentPeriod,
  AuthorityCeiling,
  UserId,
  ActorContext,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

test('resource-bound PLATFORM scope does not widen to another resource family', () => {
  const ordersPlatformScope = AccessScope.create('PLATFORM', 'orders');
  const tenantOrders = AccessScope.create('TENANT', 'orders', 'tenant-1');
  const tenantCustomers = AccessScope.create('TENANT', 'customers', 'tenant-1');

  assert.equal(ordersPlatformScope.contains(tenantOrders), true);
  assert.equal(ordersPlatformScope.contains(tenantCustomers), false);
});

test('global PLATFORM scope contains bounded scopes', () => {
  const global = AccessScope.create('PLATFORM', '*');
  assert.equal(global.contains(AccessScope.create('TENANT', 'orders', 'tenant-1')), true);
  assert.equal(global.contains(AccessScope.create('RESOURCE', 'orders', 'order-1')), true);
});

test('non-platform scopes cannot widen across scope types or tenant identifiers', () => {
  const tenantOne = AccessScope.create('TENANT', '*', 'tenant-1');
  assert.equal(tenantOne.contains(AccessScope.create('TENANT', 'orders', 'tenant-1')), true);
  assert.equal(tenantOne.contains(AccessScope.create('TENANT', 'orders', 'tenant-2')), false);
  assert.equal(tenantOne.contains(AccessScope.create('RESOURCE', 'orders', 'order-1')), false);
});

test('tenant and resource scopes require an identifier', () => {
  assert.throws(() => AccessScope.create('TENANT', 'orders'));
  assert.throws(() => AccessScope.create('RESOURCE', 'orders'));
});

test('AssignmentPeriod does not expose mutable internal Date instances', () => {
  const start = new Date('2026-01-01T00:00:00.000Z');
  const end = new Date('2026-02-01T00:00:00.000Z');
  const period = AssignmentPeriod.create(start, end);

  start.setUTCFullYear(2030);
  end.setUTCFullYear(2031);
  const exposedStart = period.startsAt;
  exposedStart.setUTCFullYear(2040);

  assert.equal(period.startsAt.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(period.endsAt?.toISOString(), '2026-02-01T00:00:00.000Z');
});

test('AuthorityCeiling defensively freezes permission and scope collections', () => {
  const ceiling = AuthorityCeiling.create({
    maxRoleRank: 10,
    maxLevelRank: 10,
    permissionCodes: ['orders.read'],
    scopes: [AccessScope.create('TENANT', 'orders', 'tenant-1')],
  });

  assert.equal(Object.isFrozen(ceiling.permissionCodes), true);
  assert.equal(Object.isFrozen(ceiling.scopes), true);
});

test('ActorContext returns a defensive copy of its authentication timestamp', () => {
  const authenticatedAt = new Date('2026-01-01T00:00:00.000Z');
  const context = new ActorContext(
    UserId.create('admin-1'),
    AuthorityCeiling.create({ maxRoleRank: 10, maxLevelRank: 10 }),
    authenticatedAt,
  );

  authenticatedAt.setUTCFullYear(2040);
  const exposed = context.authenticatedAt;
  exposed.setUTCFullYear(2050);

  assert.equal(context.authenticatedAt.toISOString(), '2026-01-01T00:00:00.000Z');
});
