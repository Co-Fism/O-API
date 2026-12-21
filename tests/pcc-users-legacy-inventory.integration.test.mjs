import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { buildLegacyUserInventoryReport } from '../scripts/pcc-users-legacy-inventory.mjs';

const baseUri = process.env.PCC_USERS_MONGO_URI;
if (!baseUri) {
  throw new Error('PCC_USERS_MONGO_URI is required; legacy inventory integration tests must never be silently skipped.');
}

test('legacy inventory reads a consistent replica-set snapshot and classifies migration without mutation', async () => {
  const databaseName = 'pccusers_legacy_inventory_test_' + randomUUID().replaceAll('-', '');
  const parsed = new URL(baseUri);
  parsed.pathname = '/' + databaseName;
  const connection = await mongoose.createConnection(parsed.toString(), {
    serverSelectionTimeoutMS: 10_000,
    readPreference: 'primary',
    maxPoolSize: 5,
  }).asPromise();

  try {
    const db = connection.db;
    await Promise.all([
      db.createCollection('users'),
      db.createCollection('pcc_user_access_profiles'),
      db.createCollection('pcc_user_registry'),
      db.createCollection('seller_applications'),
    ]);

    const ids = Object.fromEntries(
      ['candidate', 'deferred', 'mismatch', 'governed', 'partial', 'readyMissing', 'unknown', 'initialDrift']
        .map(key => [key, new mongoose.Types.ObjectId()]),
    );
    const users = db.collection('users');
    const profiles = db.collection('pcc_user_access_profiles');
    const registries = db.collection('pcc_user_registry');
    const applications = db.collection('seller_applications');

    await users.insertMany([
      { _id: ids.candidate, status: 'ACTIVE', role: 'CUSTOMER', customerLevel: 'NEW' },
      { _id: ids.deferred, status: 'PENDING', pccProvisioningState: 'PENDING', role: 'USER' },
      { _id: ids.mismatch, status: 'BLOCKED', role: 'ADMIN', adminLevel: 'OWNER' },
      { _id: ids.governed, status: 'SUSPENDED', pccProvisioningState: 'READY', role: 'SELLER', sellerLevel: 'NEW' },
      { _id: ids.partial, status: 'INACTIVE', role: 'CUSTOMER' },
      { _id: ids.readyMissing, status: 'ACTIVE', pccProvisioningState: 'READY', role: 'USER' },
      { _id: ids.unknown, status: 'UNRECOGNIZED', role: 'USER' },
      { _id: ids.initialDrift, status: 'BLOCKED', pccProvisioningInitialUserStatus: 'ACTIVE', role: 'USER' }, 
    ]);

    await profiles.insertMany([
      { userId: String(ids.mismatch), status: 'ACTIVE', version: 1 },
      { userId: String(ids.governed), status: 'SUSPENDED', version: 2 },
      { userId: 'orphan-profile', status: 'ACTIVE', version: 1 },
    ]);
    await registries.insertMany([
      { userId: String(ids.mismatch), provisioningState: 'REGISTERED' },
      { userId: String(ids.governed), provisioningState: 'REGISTERED' },
      { userId: String(ids.partial), provisioningState: 'REGISTERED' },
      { userId: 'orphan-registry', provisioningState: 'REGISTERED' },
    ]);
    await applications.insertMany([
      { applicantUserId: String(ids.candidate), status: 'APPROVED_ACTIVATION_PENDING', isCurrent: true },
      { applicantUserId: String(ids.candidate), status: 'COMPLETED', isCurrent: true },
      { applicantUserId: 'orphan-applicant', status: 'PENDING_REVIEW', isCurrent: true },
    ]);

    const before = {
      users: await users.countDocuments(),
      profiles: await profiles.countDocuments(),
      registries: await registries.countDocuments(),
      applications: await applications.countDocuments(),
    };

    const report = await buildLegacyUserInventoryReport(connection);

    assert.equal(report.mutationPerformed, false);
    assert.equal(report.personalDataIncluded, false);
    assert.equal(report.totals.users, 8);
    assert.equal(report.migrationPlan.candidateProfilesByMappedStatus.ACTIVE, 1);
    assert.equal(report.migrationPlan.deferredToProvisioningReconciliation, 1);
    assert.equal(report.migrationPlan.blockedExistingStatusMismatch, 1);
    assert.equal(report.migrationPlan.alreadyGoverned, 1);
    assert.equal(report.migrationPlan.blockedRegistryWithoutProfile, 1);
    assert.equal(report.migrationPlan.blockedReadyWithoutControlRecords, 1);
    assert.equal(report.migrationPlan.blockedUnknownLegacyStatus, 1);
    assert.equal(report.migrationPlan.blockedInitialStatusMismatch, 1,
      'inventory must pass the immutable initial User status into migration classification');
    assert.equal(report.orphanRecords.profilesWithoutUserIdentity, 1);
    assert.equal(report.orphanRecords.registriesWithoutUserIdentity, 1);
    assert.equal(report.orphanRecords.sellerApplicationsWithoutUserIdentity, 1);
    assert.equal(report.duplicateControlRecords.duplicateCurrentSellerApplicants, 1);
    assert.equal(report.sellerApplications.statuses.APPROVED_ACTIVATION_PENDING, 1);
    assert.equal(report.sellerApplications.statuses.COMPLETED, 1);
    assert.equal(report.migrationPlan.automaticApplyAllowed, false);
    assert.deepEqual(report.legacyAccessProfileMapping.classifications, {
      CANDIDATE_STANDARD_ACCESS: 6,
      REQUIRES_PRIVILEGED_PROVISIONING: 1,
      REQUIRES_SELLER_TRUSTED_PROVISIONING: 1,
    });
    assert.equal(report.legacyAccessProfileMapping.automaticAssignmentAllowed, false);

    assert.deepEqual({
      users: await users.countDocuments(),
      profiles: await profiles.countDocuments(),
      registries: await registries.countDocuments(),
      applications: await applications.countDocuments(),
    }, before, 'inventory must not mutate any source collection');
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});
