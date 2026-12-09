import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { UnauthorizedException } from '@nestjs/common';
import { UserService } from '../src/Modules/User/Application/Services/User.service.ts';
import { AuthService } from '../src/Modules/Auth/Application/Services/Auth.service.ts';
import { UserRepositoryImpl } from '../src/Modules/User/Infrastructure/Repositories/User.repsitory.impl.ts';
import { OtpChannel } from '../src/Modules/Auth/Domain/Enums/OtpChannel.enum.ts';
import {
  buildUserInventoryPipeline,
  classifyLegacyMigrationCandidate,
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
  assert.ok(project.role);
  assert.ok(project.customerLevel);
  assert.ok(project.sellerLevel);
  assert.ok(project.adminLevel);
  assert.ok(project.developerLevel);
});

test('inventory joins User identities to PCC records using the immutable string userId', () => {
  const pipeline = buildUserInventoryPipeline();
  assert.ok(pipeline.some(stage => stage.$addFields?._inventoryUserId?.$toString === '$_id'));
  assert.ok(pipeline.some(stage => stage.$lookup?.from === 'pcc_user_access_profiles'));
  assert.ok(pipeline.some(stage => stage.$lookup?.from === 'pcc_user_registry'));
});


test('password login does not silently backfill a missing legacy PCC profile', async () => {
  const service = Object.create(UserService.prototype);
  let registerCalls = 0;
  service.redis = { eval: async () => 1 };
  service.securityLogger = { securityFailure: () => undefined };
  service.pccUsers = {
    findByUserId: async () => null,
    hasAccessProfile: async () => false,
    getAccountControlProfile: async () => null,
    registerUser: async () => { registerCalls += 1; },
  };
  const user = {
    getPassword: () => ({ compare: async () => true }),
    getId: () => ({ toString: () => 'legacy-user-id' }),
  };

  await assert.rejects(
    () => service.handlePasswordLogin(user, 'valid-password', 'verified-challenge'),
    error => error instanceof UnauthorizedException,
  );
  assert.equal(registerCalls, 0, 'legacy password login must not create PCC records');
});

test('existing-user OTP verification denies missing PCC governance without backfill', async () => {
  const service = Object.create(AuthService.prototype);
  let registerCalls = 0;
  let readyMarkerCalls = 0;
  const user = {
    getId: () => ({ toString: () => 'legacy-user-id' }),
  };
  service.otpRepository = {
    consumeByRequest: async () => ({ getChannel: () => OtpChannel.EMAIL }),
  };
  service.userRepository = {
    findByEmail: async () => user,
    markPccProvisioningReady: async () => { readyMarkerCalls += 1; return true; },
  };
  service.securityLogger = { securityFailure: () => undefined };
  service.pccUsers = {
    findByUserId: async () => null,
    hasAccessProfile: async () => false,
    getAccountControlProfile: async () => null,
    registerUser: async () => { registerCalls += 1; },
  };

  await assert.rejects(
    () => service.verifyOtp('legacy@example.test', '123456', 'otp-request'),
    error => error instanceof UnauthorizedException,
  );
  assert.equal(registerCalls, 0, 'existing-user OTP verification must not create PCC records');
  assert.equal(readyMarkerCalls, 0, 'login must not mark an unreviewed identity as PCC-ready');
});


test('generic User repository saves cannot overwrite legacy status on existing identities', async () => {
  const repository = Object.create(UserRepositoryImpl.prototype);
  let captured;
  repository.userModel = {
    updateOne: async (...args) => { captured = args; return { modifiedCount: 1 }; },
  };
  const user = {
    getId: () => ({ getValue: () => '64b000000000000000000099' }),
    getFullname: () => ({ getValue: () => 'Inventory Test' }),
    getRole: () => ({ getValue: () => 'USER' }),
    getStatus: () => ({ getValue: () => 'BLOCKED' }),
    getCustomerLevel: () => null,
    getSellerLevel: () => null,
    getAdminLevel: () => null,
    getDeveloperLevel: () => null,
    getCreatedAt: () => new Date('2026-01-01T00:00:00.000Z'),
    getUpdatedAt: () => new Date('2026-01-02T00:00:00.000Z'),
    getUsername: () => null,
    getEmail: () => null,
    getPassword: () => null,
    getPhonenumber: () => null,
  };

  await repository.save(user);
  assert.equal(captured[1].$set.status, undefined);
  assert.equal(captured[1].$set._id, undefined, 'immutable _id must not be included in $set');
  assert.equal(captured[1].$setOnInsert.status, 'BLOCKED');
  assert.equal(captured[1].$setOnInsert.pccProvisioningInitialUserStatus, 'BLOCKED');
});


test('legacy migration dry-run only selects missing, unambiguous records with known status', () => {
  assert.deepEqual(classifyLegacyMigrationCandidate({
    legacyStatus: 'ACTIVE', provisioningState: '__MISSING__',
    profileCount: 0, registryCount: 0,
  }), { classification: 'CANDIDATE_CREATE_PROFILE', mappedStatus: 'ACTIVE' });

  assert.deepEqual(classifyLegacyMigrationCandidate({
    legacyStatus: 'PENDING', provisioningState: '__MISSING__',
    profileCount: 0, registryCount: 0,
  }), { classification: 'CANDIDATE_CREATE_PROFILE', mappedStatus: 'DISABLED' });
});

test('legacy migration dry-run defers durable provisioning work and never double-provisions it', () => {
  for (const provisioningState of ['PENDING', 'PROCESSING']) {
    assert.equal(classifyLegacyMigrationCandidate({
      legacyStatus: 'ACTIVE', provisioningState,
      profileCount: 0, registryCount: 0,
    }).classification, 'DEFER_TO_PROVISIONING_RECONCILIATION');
  }
});

test('legacy migration dry-run blocks partial, duplicate, READY-missing, and unknown records', () => {
  const cases = [
    [{ legacyStatus: 'ACTIVE', provisioningState: '__MISSING__', profileCount: 0, registryCount: 1 }, 'BLOCK_REGISTRY_WITHOUT_PROFILE'],
    [{ legacyStatus: 'ACTIVE', provisioningState: '__MISSING__', profileCount: 1, registryCount: 0 }, 'BLOCK_PROFILE_WITHOUT_REGISTRY'],
    [{ legacyStatus: 'ACTIVE', provisioningState: '__MISSING__', profileCount: 2, registryCount: 1 }, 'BLOCK_DUPLICATE_CONTROL_RECORDS'],
    [{ legacyStatus: 'ACTIVE', provisioningState: 'READY', profileCount: 0, registryCount: 0 }, 'BLOCK_READY_WITHOUT_CONTROL_RECORDS'],
    [{ legacyStatus: 'UNKNOWN', provisioningState: '__MISSING__', profileCount: 0, registryCount: 0 }, 'BLOCK_UNKNOWN_LEGACY_STATUS'],
    [{ legacyStatus: 'BLOCKED', provisioningState: '__MISSING__', profileCount: 1, registryCount: 1, profileStatus: 'ACTIVE' }, 'BLOCK_EXISTING_STATUS_MISMATCH'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(classifyLegacyMigrationCandidate(input).classification, expected);
  }
});

test('legacy migration blocks drift from immutable initial status when no PCC control record exists', () => {
  assert.equal(classifyLegacyMigrationCandidate({
    legacyStatus: 'BLOCKED',
    initialStatus: 'ACTIVE',
    provisioningState: '__MISSING__',
    profileCount: 0,
    registryCount: 0,
  }).classification, 'BLOCK_INITIAL_STATUS_MISMATCH');
});

test('already governed legacy records are never reset by migration planning', () => {
  assert.deepEqual(classifyLegacyMigrationCandidate({
    legacyStatus: 'SUSPENDED', provisioningState: 'READY',
    profileCount: 1, registryCount: 1, profileStatus: 'SUSPENDED',
  }), { classification: 'ALREADY_GOVERNED', mappedStatus: 'SUSPENDED' });
});


test('legacy Role and Level mapping uses canonical PCC identities without inventing secondary Roles', async () => {
  const { classifyLegacyAccessProfile } = await import('../scripts/pcc-users-legacy-inventory.mjs');

  assert.deepEqual(classifyLegacyAccessProfile({ role: 'USER' }), {
    classification: 'CANDIDATE_STANDARD_ACCESS',
    roleId: 'pcc.role.user',
    roleKey: 'user',
    levelId: null,
    levelField: null,
  });
  assert.deepEqual(classifyLegacyAccessProfile({ role: 'CUSTOMER', customerLevel: 'LOYAL' }), {
    classification: 'CANDIDATE_STANDARD_ACCESS',
    roleId: 'pcc.role.customer',
    roleKey: 'customer',
    levelId: 'pcc.level.customer.loyal',
    levelField: 'customerLevel',
  });
  assert.deepEqual(classifyLegacyAccessProfile({ role: 'SELLER', sellerLevel: 'EXPERIENCED' }), {
    classification: 'REQUIRES_SELLER_TRUSTED_PROVISIONING',
    roleId: 'pcc.role.seller',
    roleKey: 'seller',
    levelId: 'pcc.level.seller.experienced',
    levelField: 'sellerLevel',
  });
  assert.deepEqual(classifyLegacyAccessProfile({ role: 'ADMIN', adminLevel: 'OWNER' }), {
    classification: 'REQUIRES_PRIVILEGED_PROVISIONING',
    roleId: 'pcc.role.admin',
    roleKey: 'admin',
    levelId: 'pcc.level.admin.owner',
    levelField: 'adminLevel',
  });
  assert.equal(classifyLegacyAccessProfile({ role: 'BOT' }).classification, 'REQUIRES_TRUSTED_PROVISIONING');
  assert.equal(classifyLegacyAccessProfile({ role: 'DEVELOPER', developerLevel: 'LEAD' }).levelId, 'pcc.level.developer.lead');
});

test('legacy Role/Level mapping blocks unknown roles, unknown levels and cross-role level fields', async () => {
  const { classifyLegacyAccessProfile } = await import('../scripts/pcc-users-legacy-inventory.mjs');

  assert.deepEqual(classifyLegacyAccessProfile({ role: 'ROOT' }), {
    classification: 'BLOCK_UNKNOWN_LEGACY_ROLE',
  });
  assert.equal(classifyLegacyAccessProfile({ role: 'CUSTOMER', customerLevel: 'PLATINUM' }).classification, 'BLOCK_UNKNOWN_LEGACY_LEVEL');
  assert.deepEqual(classifyLegacyAccessProfile({ role: 'SELLER', customerLevel: 'NEW', sellerLevel: 'NEW' }), {
    classification: 'BLOCK_UNMAPPED_LEGACY_LEVELS',
    roleId: 'pcc.role.seller',
    unexpectedLevels: ['customerLevel'],
  });
  assert.equal(classifyLegacyAccessProfile({ role: 'SUPPORT', customerLevel: 'NEW' }).classification, 'BLOCK_UNMAPPED_LEGACY_LEVELS');
  assert.equal(classifyLegacyAccessProfile({ role: 'ADMIN', adminLevel: 'OWNER', sellerLevel: 'TOP' }).classification, 'BLOCK_UNMAPPED_LEGACY_LEVELS');
});
