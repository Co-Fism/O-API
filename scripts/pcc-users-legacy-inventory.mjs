import mongoose from 'mongoose';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const LEGACY_TO_PCC_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  BLOCKED: 'LOCKED',
  SUSPENDED: 'SUSPENDED',
  INACTIVE: 'DISABLED',
  PENDING: 'DISABLED',
  DELETED: 'DELETED',
});

const REQUIRED_COLLECTIONS = Object.freeze([
  'users',
  'pcc_user_access_profiles',
  'pcc_user_registry',
  'seller_applications',
]);

export function mapLegacyUserStatus(status) {
  return Object.hasOwn(LEGACY_TO_PCC_STATUS, status)
    ? LEGACY_TO_PCC_STATUS[status]
    : null;
}

export function classifyLegacyMigrationCandidate({
  legacyStatus,
  provisioningState,
  profileCount,
  registryCount,
  profileStatus,
}) {
  if (profileCount > 1 || registryCount > 1) return { classification: 'BLOCK_DUPLICATE_CONTROL_RECORDS' };
  if (registryCount === 1 && profileCount === 0) return { classification: 'BLOCK_REGISTRY_WITHOUT_PROFILE' };
  if (profileCount === 1 && registryCount === 0) return { classification: 'BLOCK_PROFILE_WITHOUT_REGISTRY' };
  if (profileCount === 1 && registryCount === 1) {
    const mappedStatus = mapLegacyUserStatus(legacyStatus);
    return mappedStatus === profileStatus
      ? { classification: 'ALREADY_GOVERNED', mappedStatus }
      : { classification: 'BLOCK_EXISTING_STATUS_MISMATCH', mappedStatus };
  }
  if (provisioningState === 'PENDING' || provisioningState === 'PROCESSING') {
    return { classification: 'DEFER_TO_PROVISIONING_RECONCILIATION' };
  }
  if (provisioningState === 'READY') return { classification: 'BLOCK_READY_WITHOUT_CONTROL_RECORDS' };
  const mappedStatus = mapLegacyUserStatus(legacyStatus);
  return mappedStatus
    ? { classification: 'CANDIDATE_CREATE_PROFILE', mappedStatus }
    : { classification: 'BLOCK_UNKNOWN_LEGACY_STATUS' };
}

export function buildUserInventoryPipeline() {
  return [
    { $addFields: { _inventoryUserId: { $toString: '$_id' } } },
    {
      $lookup: {
        from: 'pcc_user_access_profiles',
        localField: '_inventoryUserId',
        foreignField: 'userId',
        as: '_profiles',
      },
    },
    {
      $lookup: {
        from: 'pcc_user_registry',
        localField: '_inventoryUserId',
        foreignField: 'userId',
        as: '_registries',
      },
    },
    {
      $project: {
        _id: 0,
        legacyStatus: { $ifNull: ['$status', '__MISSING__'] },
        provisioningState: { $ifNull: ['$pccProvisioningState', '__MISSING__'] },
        initialStatus: { $ifNull: ['$pccProvisioningInitialUserStatus', '__MISSING__'] },
        provisioningAttempts: { $ifNull: ['$pccProvisioningAttempts', 0] },
        role: { $ifNull: ['$role', '__MISSING__'] },
        customerLevel: { $ifNull: ['$customerLevel', '__NONE__'] },
        sellerLevel: { $ifNull: ['$sellerLevel', '__NONE__'] },
        adminLevel: { $ifNull: ['$adminLevel', '__NONE__'] },
        developerLevel: { $ifNull: ['$developerLevel', '__NONE__'] },
        provisioningNextAttemptAt: '$pccProvisioningNextAttemptAt',
        provisioningLeaseUntil: '$pccProvisioningLeaseUntil',
        profileCount: { $size: '$_profiles' },
        profileStatuses: {
          $map: { input: '$_profiles', as: 'profile', in: '$$profile.status' },
        },
        registryCount: { $size: '$_registries' },
        registryStates: {
          $map: { input: '$_registries', as: 'registry', in: '$$registry.provisioningState' },
        },
      },
    },
  ];
}

function increment(target, key, amount = 1) {
  target[key] = (target[key] ?? 0) + amount;
}

function sortedCounts(counts) {
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

async function assertRequiredCollections(db) {
  const existing = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map(item => item.name),
  );
  const missing = REQUIRED_COLLECTIONS.filter(name => !existing.has(name));
  if (missing.length) {
    throw new Error(
      'Inventory stopped: required collections are missing; absence is not treated as an empty dataset: ' +
      missing.join(', '),
    );
  }
}

async function countOrphans(collection, foreignCollection, localField, foreignExpression, session) {
  const pipeline = [
    {
      $lookup: {
        from: foreignCollection,
        let: { localValue: '$' + localField },
        pipeline: [{ $match: { $expr: foreignExpression } }, { $limit: 1 }],
        as: '_matches',
      },
    },
    { $match: { _matches: { $size: 0 } } },
    { $count: 'count' },
  ];
  const [result] = await collection.aggregate(pipeline, { session }).toArray();
  return result?.count ?? 0;
}

async function countDuplicateKeys(collection, key, session, filter = {}) {
  const [result] = await collection.aggregate([
    { $match: filter },
    { $group: { _id: '

async function runInventory() {
  const uri = process.env.PCC_USERS_MONGO_URI ?? process.env.MONGO_URI;
  if (!uri) {
    throw new Error('Set PCC_USERS_MONGO_URI (or MONGO_URI) to the database to inspect.');
  }

  const parsed = new URL(uri);
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!localHosts.has(parsed.hostname) && process.env.PCC_USERS_INVENTORY_ALLOW_REMOTE !== '1') {
    throw new Error(
      'Safety stop: inventory is local-only by default. Set PCC_USERS_INVENTORY_ALLOW_REMOTE=1 only for an explicitly approved remote read.',
    );
  }

  const connection = await mongoose.createConnection(uri, {
    serverSelectionTimeoutMS: 10_000,
    readPreference: 'primary',
    maxPoolSize: 5,
  }).asPromise();

  try {
    const db = connection.db;
    await assertRequiredCollections(db);

    const hello = await db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary !== true || !hello.setName) {
      throw new Error('Inventory requires a healthy replica-set PRIMARY; no standalone or secondary reads are accepted.');
    }

    const session = await connection.startSession();
    let report;
    try {
      await session.withTransaction(async () => {
        const users = db.collection('users');
        const profiles = db.collection('pcc_user_access_profiles');
        const registries = db.collection('pcc_user_registry');
        const applications = db.collection('seller_applications');

        const totals = {
          users: 0,
          missingProfiles: 0,
          duplicateProfileAssignments: 0,
          missingRegistries: 0,
          duplicateRegistryAssignments: 0,
          registryWithoutProfile: 0,
          profileWithoutRegistry: 0,
          readyWithoutProfile: 0,
          profilePresentButProvisioningNotReady: 0,
          staleProvisioningLeases: 0,
          legacyStatusWithoutMapping: 0,
          mappedStatusMismatches: 0,
        };
        const legacyStatuses = {};
        const provisioningStates = {};
        const profileStatuses = {};
        const registryStates = {};
        const mismatchPairs = {};
        const roleCounts = {};
        const roleStatusPairs = {};
        const levelCounts = {
          customer: {},
          seller: {},
          admin: {},
          developer: {},
        };
        const provisioningInitialStatusDifferences = {};
        const migrationPlan = {
          alreadyGoverned: 0,
          candidateProfilesByMappedStatus: {},
          deferredToProvisioningReconciliation: 0,
          blockedRegistryWithoutProfile: 0,
          blockedProfileWithoutRegistry: 0,
          blockedDuplicateControlRecords: 0,
          blockedReadyWithoutControlRecords: 0,
          blockedUnknownLegacyStatus: 0,
          blockedExistingStatusMismatch: 0,
        };

        const cursor = users.aggregate(buildUserInventoryPipeline(), {
          session,
          allowDiskUse: true,
          batchSize: 500,
        });

        for await (const user of cursor) {
          totals.users += 1;
          increment(legacyStatuses, user.legacyStatus);
          increment(provisioningStates, user.provisioningState);
          increment(roleCounts, user.role);
          increment(roleStatusPairs, user.role + ' / ' + user.legacyStatus);
          increment(levelCounts.customer, user.customerLevel);
          increment(levelCounts.seller, user.sellerLevel);
          increment(levelCounts.admin, user.adminLevel);
          increment(levelCounts.developer, user.developerLevel);

          for (const status of user.profileStatuses) increment(profileStatuses, status ?? '__MISSING_STATUS__');
          for (const state of user.registryStates) increment(registryStates, state ?? '__MISSING_STATE__');

          if (user.profileCount === 0) totals.missingProfiles += 1;
          if (user.profileCount > 1) totals.duplicateProfileAssignments += 1;
          if (user.registryCount === 0) totals.missingRegistries += 1;
          if (user.registryCount > 1) totals.duplicateRegistryAssignments += 1;
          if (user.registryCount > 0 && user.profileCount === 0) totals.registryWithoutProfile += 1;
          if (user.profileCount > 0 && user.registryCount === 0) totals.profileWithoutRegistry += 1;
          if (user.provisioningState === 'READY' && user.profileCount === 0) totals.readyWithoutProfile += 1;
          if (user.profileCount > 0 && user.provisioningState !== 'READY') {
            totals.profilePresentButProvisioningNotReady += 1;
          }
          if (
            user.provisioningState === 'PROCESSING' &&
            user.provisioningLeaseUntil instanceof Date &&
            user.provisioningLeaseUntil.getTime() < Date.now()
          ) {
            totals.staleProvisioningLeases += 1;
          }

          const mappedStatus = mapLegacyUserStatus(user.legacyStatus);
          if (!mappedStatus) {
            totals.legacyStatusWithoutMapping += 1;
          } else if (user.profileCount === 1 && user.profileStatuses[0] !== mappedStatus) {
            totals.mappedStatusMismatches += 1;
            increment(mismatchPairs, user.legacyStatus + ' -> ' + String(user.profileStatuses[0]));
          }

          if (
            user.initialStatus !== '__MISSING__' &&
            user.initialStatus !== user.legacyStatus
          ) {
            increment(provisioningInitialStatusDifferences, user.initialStatus + ' -> ' + user.legacyStatus);
          }

          // Dry-run migration classification only. No userId or personal data is emitted,
          // and no document is created or changed by this inventory command.
          const migrationDecision = classifyLegacyMigrationCandidate({
            legacyStatus: user.legacyStatus,
            provisioningState: user.provisioningState,
            profileCount: user.profileCount,
            registryCount: user.registryCount,
            profileStatus: user.profileStatuses[0],
          });
          switch (migrationDecision.classification) {
            case 'ALREADY_GOVERNED':
              migrationPlan.alreadyGoverned += 1;
              break;
            case 'CANDIDATE_CREATE_PROFILE':
              increment(migrationPlan.candidateProfilesByMappedStatus, migrationDecision.mappedStatus);
              break;
            case 'DEFER_TO_PROVISIONING_RECONCILIATION':
              migrationPlan.deferredToProvisioningReconciliation += 1;
              break;
            case 'BLOCK_REGISTRY_WITHOUT_PROFILE':
              migrationPlan.blockedRegistryWithoutProfile += 1;
              break;
            case 'BLOCK_PROFILE_WITHOUT_REGISTRY':
              migrationPlan.blockedProfileWithoutRegistry += 1;
              break;
            case 'BLOCK_DUPLICATE_CONTROL_RECORDS':
              migrationPlan.blockedDuplicateControlRecords += 1;
              break;
            case 'BLOCK_READY_WITHOUT_CONTROL_RECORDS':
              migrationPlan.blockedReadyWithoutControlRecords += 1;
              break;
            case 'BLOCK_UNKNOWN_LEGACY_STATUS':
              migrationPlan.blockedUnknownLegacyStatus += 1;
              break;
            case 'BLOCK_EXISTING_STATUS_MISMATCH':
              migrationPlan.blockedExistingStatusMismatch += 1;
              break;
          }
        }

        const sellerApplicationStatuses = {};
        const sellerCurrentStatuses = {};
        const sellerApplications = applications.aggregate([
          {
            $project: {
              _id: 0,
              status: { $ifNull: ['$status', '__MISSING__'] },
              isCurrent: { $ifNull: ['$isCurrent', false] },
            },
          },
        ], { session, allowDiskUse: true, batchSize: 500 });

        let sellerApplicationCount = 0;
        for await (const application of sellerApplications) {
          sellerApplicationCount += 1;
          increment(sellerApplicationStatuses, application.status);
          if (application.isCurrent) increment(sellerCurrentStatuses, application.status);
        }

        // MongoDB does not support parallel operations on one transaction session.
        // Keep every snapshot read sequential so the report is one consistent view.
        const orphanProfiles = await countOrphans(
          profiles,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanRegistries = await countOrphans(
          registries,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanSellerApplications = await countOrphans(
          applications,
          'users',
          'applicantUserId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const duplicateProfiles = await countDuplicateKeys(
          profiles,
          'userId',
          session,
          { userId: { $type: 'string', $ne: '' } },
        );
        const duplicateRegistries = await countDuplicateKeys(
          registries,
          'userId',
          session,
          { userId: { $type: 'string', $ne: '' } },
        );
        const malformedProfileUserIds = await countMalformedStringKeys(profiles, 'userId', session);
        const malformedRegistryUserIds = await countMalformedStringKeys(registries, 'userId', session);
        const duplicateCurrentSellerApplicants = await countDuplicateCurrentSellerApplications(applications, session);

        report = {
          generatedAt: new Date().toISOString(),
          database: db.databaseName,
          replicaSet: hello.setName,
          readMode: 'PRIMARY + SNAPSHOT TRANSACTION',
          mutationPerformed: false,
          personalDataIncluded: false,
          totals,
          legacyStatuses: sortedCounts(legacyStatuses),
          userRoles: sortedCounts(roleCounts),
          roleAndLegacyStatus: sortedCounts(roleStatusPairs),
          legacyLevels: {
            customer: sortedCounts(levelCounts.customer),
            seller: sortedCounts(levelCounts.seller),
            admin: sortedCounts(levelCounts.admin),
            developer: sortedCounts(levelCounts.developer),
          },
          provisioningStates: sortedCounts(provisioningStates),
          pccProfileStatuses: sortedCounts(profileStatuses),
          pccRegistryStates: sortedCounts(registryStates),
          mappedStatusMismatches: sortedCounts(mismatchPairs),
          provisioningInitialStatusDifferences: sortedCounts(provisioningInitialStatusDifferences),
          sellerApplications: {
            total: sellerApplicationCount,
            statuses: sortedCounts(sellerApplicationStatuses),
            currentStatuses: sortedCounts(sellerCurrentStatuses),
          },
          orphanRecords: {
            profilesWithoutUserIdentity: orphanProfiles,
            registriesWithoutUserIdentity: orphanRegistries,
            sellerApplicationsWithoutUserIdentity: orphanSellerApplications,
          },
          duplicateControlRecords: {
            duplicateProfileUserIds: duplicateProfiles,
            duplicateRegistryUserIds: duplicateRegistries,
            duplicateCurrentSellerApplicants,
          },
          malformedControlRecords: {
            profileDocumentsWithInvalidUserId: malformedProfileUserIds,
            registryDocumentsWithInvalidUserId: malformedRegistryUserIds,
          },
          mapping: LEGACY_TO_PCC_STATUS,
          migrationPlan: {
            ...migrationPlan,
            candidateProfilesByMappedStatus: sortedCounts(migrationPlan.candidateProfilesByMappedStatus),
            automaticApplyAllowed: false,
            idempotentProvisioningAvailable: true,
            requiresReviewedInventoryAndVerifiedBackup: true,
          },
          notes: [
            'This report is read-only. It does not create, update, delete, or backfill any document.',
            'PENDING is conservatively mapped to DISABLED for comparison only; this does not authorize migration.',
            'Seller application lifecycle states are reported separately and are never cast to UserStatus.',
            'A missing profile, registry, or provisioning marker is reported as an integrity condition, not as ACTIVE.',
            'Migration plan is classification-only: candidates are counts, not writes; existing mismatches and partial records are blocked.',
            'PENDING/PROCESSING records are deferred to the durable provisioning reconciler and are never double-provisioned by migration.',
          ],
        };
      }, {
        readConcern: { level: 'snapshot' },
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
      });
    } finally {
      await session.endSession();
    }

    if (!report) throw new Error('Inventory transaction completed without producing a report.');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    await connection.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runInventory().catch(error => {
    process.stderr.write('[PCC_USERS_INVENTORY_FAILED] ' + (error?.message ?? 'Unknown inventory failure') + '\n');
    process.exitCode = 1;
  });
}
 + key, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $count: 'duplicateKeys' },
  ], { session }).toArray();
  return result?.duplicateKeys ?? 0;
}

async function countMalformedStringKeys(collection, key, session) {
  const [result] = await collection.aggregate([
    {
      $match: {
        $expr: {
          $not: [{
            $and: [
              { $eq: [{ $type: '

async function runInventory() {
  const uri = process.env.PCC_USERS_MONGO_URI ?? process.env.MONGO_URI;
  if (!uri) {
    throw new Error('Set PCC_USERS_MONGO_URI (or MONGO_URI) to the database to inspect.');
  }

  const parsed = new URL(uri);
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!localHosts.has(parsed.hostname) && process.env.PCC_USERS_INVENTORY_ALLOW_REMOTE !== '1') {
    throw new Error(
      'Safety stop: inventory is local-only by default. Set PCC_USERS_INVENTORY_ALLOW_REMOTE=1 only for an explicitly approved remote read.',
    );
  }

  const connection = await mongoose.createConnection(uri, {
    serverSelectionTimeoutMS: 10_000,
    readPreference: 'primary',
    maxPoolSize: 5,
  }).asPromise();

  try {
    const db = connection.db;
    await assertRequiredCollections(db);

    const hello = await db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary !== true || !hello.setName) {
      throw new Error('Inventory requires a healthy replica-set PRIMARY; no standalone or secondary reads are accepted.');
    }

    const session = await connection.startSession();
    let report;
    try {
      await session.withTransaction(async () => {
        const users = db.collection('users');
        const profiles = db.collection('pcc_user_access_profiles');
        const registries = db.collection('pcc_user_registry');
        const applications = db.collection('seller_applications');

        const totals = {
          users: 0,
          missingProfiles: 0,
          duplicateProfileAssignments: 0,
          missingRegistries: 0,
          duplicateRegistryAssignments: 0,
          registryWithoutProfile: 0,
          profileWithoutRegistry: 0,
          readyWithoutProfile: 0,
          profilePresentButProvisioningNotReady: 0,
          staleProvisioningLeases: 0,
          legacyStatusWithoutMapping: 0,
          mappedStatusMismatches: 0,
        };
        const legacyStatuses = {};
        const provisioningStates = {};
        const profileStatuses = {};
        const registryStates = {};
        const mismatchPairs = {};
        const provisioningInitialStatusDifferences = {};

        const cursor = users.aggregate(buildUserInventoryPipeline(), {
          session,
          allowDiskUse: true,
          batchSize: 500,
        });

        for await (const user of cursor) {
          totals.users += 1;
          increment(legacyStatuses, user.legacyStatus);
          increment(provisioningStates, user.provisioningState);

          for (const status of user.profileStatuses) increment(profileStatuses, status ?? '__MISSING_STATUS__');
          for (const state of user.registryStates) increment(registryStates, state ?? '__MISSING_STATE__');

          if (user.profileCount === 0) totals.missingProfiles += 1;
          if (user.profileCount > 1) totals.duplicateProfileAssignments += 1;
          if (user.registryCount === 0) totals.missingRegistries += 1;
          if (user.registryCount > 1) totals.duplicateRegistryAssignments += 1;
          if (user.registryCount > 0 && user.profileCount === 0) totals.registryWithoutProfile += 1;
          if (user.profileCount > 0 && user.registryCount === 0) totals.profileWithoutRegistry += 1;
          if (user.provisioningState === 'READY' && user.profileCount === 0) totals.readyWithoutProfile += 1;
          if (user.profileCount > 0 && user.provisioningState !== 'READY') {
            totals.profilePresentButProvisioningNotReady += 1;
          }
          if (
            user.provisioningState === 'PROCESSING' &&
            user.provisioningLeaseUntil instanceof Date &&
            user.provisioningLeaseUntil.getTime() < Date.now()
          ) {
            totals.staleProvisioningLeases += 1;
          }

          const mappedStatus = mapLegacyUserStatus(user.legacyStatus);
          if (!mappedStatus) {
            totals.legacyStatusWithoutMapping += 1;
          } else if (user.profileCount === 1 && user.profileStatuses[0] !== mappedStatus) {
            totals.mappedStatusMismatches += 1;
            increment(mismatchPairs, user.legacyStatus + ' -> ' + String(user.profileStatuses[0]));
          }

          if (
            user.initialStatus !== '__MISSING__' &&
            user.initialStatus !== user.legacyStatus
          ) {
            increment(provisioningInitialStatusDifferences, user.initialStatus + ' -> ' + user.legacyStatus);
          }
        }

        const sellerApplicationStatuses = {};
        const sellerCurrentStatuses = {};
        const sellerApplications = applications.aggregate([
          {
            $project: {
              _id: 0,
              status: { $ifNull: ['$status', '__MISSING__'] },
              isCurrent: { $ifNull: ['$isCurrent', false] },
            },
          },
        ], { session, allowDiskUse: true, batchSize: 500 });

        let sellerApplicationCount = 0;
        for await (const application of sellerApplications) {
          sellerApplicationCount += 1;
          increment(sellerApplicationStatuses, application.status);
          if (application.isCurrent) increment(sellerCurrentStatuses, application.status);
        }

        // MongoDB does not support parallel operations on one transaction session.
        // Keep every snapshot read sequential so the report is one consistent view.
        const orphanProfiles = await countOrphans(
          profiles,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanRegistries = await countOrphans(
          registries,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanSellerApplications = await countOrphans(
          applications,
          'users',
          'applicantUserId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const duplicateProfiles = await countDuplicateKeys(profiles, 'userId', session);
        const duplicateRegistries = await countDuplicateKeys(registries, 'userId', session);

        report = {
          generatedAt: new Date().toISOString(),
          database: db.databaseName,
          replicaSet: hello.setName,
          readMode: 'PRIMARY + SNAPSHOT TRANSACTION',
          mutationPerformed: false,
          personalDataIncluded: false,
          totals,
          legacyStatuses: sortedCounts(legacyStatuses),
          provisioningStates: sortedCounts(provisioningStates),
          pccProfileStatuses: sortedCounts(profileStatuses),
          pccRegistryStates: sortedCounts(registryStates),
          mappedStatusMismatches: sortedCounts(mismatchPairs),
          provisioningInitialStatusDifferences: sortedCounts(provisioningInitialStatusDifferences),
          sellerApplications: {
            total: sellerApplicationCount,
            statuses: sortedCounts(sellerApplicationStatuses),
            currentStatuses: sortedCounts(sellerCurrentStatuses),
          },
          orphanRecords: {
            profilesWithoutUserIdentity: orphanProfiles,
            registriesWithoutUserIdentity: orphanRegistries,
            sellerApplicationsWithoutUserIdentity: orphanSellerApplications,
          },
          duplicateControlRecords: {
            duplicateProfileUserIds: duplicateProfiles,
            duplicateRegistryUserIds: duplicateRegistries,
          },
          mapping: LEGACY_TO_PCC_STATUS,
          notes: [
            'This report is read-only. It does not create, update, delete, or backfill any document.',
            'PENDING is conservatively mapped to DISABLED for comparison only; this does not authorize migration.',
            'Seller application lifecycle states are reported separately and are never cast to UserStatus.',
            'A missing profile, registry, or provisioning marker is reported as an integrity condition, not as ACTIVE.',
          ],
        };
      }, {
        readConcern: { level: 'snapshot' },
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
      });
    } finally {
      await session.endSession();
    }

    if (!report) throw new Error('Inventory transaction completed without producing a report.');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    await connection.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runInventory().catch(error => {
    process.stderr.write('[PCC_USERS_INVENTORY_FAILED] ' + (error?.message ?? 'Unknown inventory failure') + '\n');
    process.exitCode = 1;
  });
}
 + key }, 'string'] },
              { $ne: ['

async function runInventory() {
  const uri = process.env.PCC_USERS_MONGO_URI ?? process.env.MONGO_URI;
  if (!uri) {
    throw new Error('Set PCC_USERS_MONGO_URI (or MONGO_URI) to the database to inspect.');
  }

  const parsed = new URL(uri);
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!localHosts.has(parsed.hostname) && process.env.PCC_USERS_INVENTORY_ALLOW_REMOTE !== '1') {
    throw new Error(
      'Safety stop: inventory is local-only by default. Set PCC_USERS_INVENTORY_ALLOW_REMOTE=1 only for an explicitly approved remote read.',
    );
  }

  const connection = await mongoose.createConnection(uri, {
    serverSelectionTimeoutMS: 10_000,
    readPreference: 'primary',
    maxPoolSize: 5,
  }).asPromise();

  try {
    const db = connection.db;
    await assertRequiredCollections(db);

    const hello = await db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary !== true || !hello.setName) {
      throw new Error('Inventory requires a healthy replica-set PRIMARY; no standalone or secondary reads are accepted.');
    }

    const session = await connection.startSession();
    let report;
    try {
      await session.withTransaction(async () => {
        const users = db.collection('users');
        const profiles = db.collection('pcc_user_access_profiles');
        const registries = db.collection('pcc_user_registry');
        const applications = db.collection('seller_applications');

        const totals = {
          users: 0,
          missingProfiles: 0,
          duplicateProfileAssignments: 0,
          missingRegistries: 0,
          duplicateRegistryAssignments: 0,
          registryWithoutProfile: 0,
          profileWithoutRegistry: 0,
          readyWithoutProfile: 0,
          profilePresentButProvisioningNotReady: 0,
          staleProvisioningLeases: 0,
          legacyStatusWithoutMapping: 0,
          mappedStatusMismatches: 0,
        };
        const legacyStatuses = {};
        const provisioningStates = {};
        const profileStatuses = {};
        const registryStates = {};
        const mismatchPairs = {};
        const provisioningInitialStatusDifferences = {};

        const cursor = users.aggregate(buildUserInventoryPipeline(), {
          session,
          allowDiskUse: true,
          batchSize: 500,
        });

        for await (const user of cursor) {
          totals.users += 1;
          increment(legacyStatuses, user.legacyStatus);
          increment(provisioningStates, user.provisioningState);

          for (const status of user.profileStatuses) increment(profileStatuses, status ?? '__MISSING_STATUS__');
          for (const state of user.registryStates) increment(registryStates, state ?? '__MISSING_STATE__');

          if (user.profileCount === 0) totals.missingProfiles += 1;
          if (user.profileCount > 1) totals.duplicateProfileAssignments += 1;
          if (user.registryCount === 0) totals.missingRegistries += 1;
          if (user.registryCount > 1) totals.duplicateRegistryAssignments += 1;
          if (user.registryCount > 0 && user.profileCount === 0) totals.registryWithoutProfile += 1;
          if (user.profileCount > 0 && user.registryCount === 0) totals.profileWithoutRegistry += 1;
          if (user.provisioningState === 'READY' && user.profileCount === 0) totals.readyWithoutProfile += 1;
          if (user.profileCount > 0 && user.provisioningState !== 'READY') {
            totals.profilePresentButProvisioningNotReady += 1;
          }
          if (
            user.provisioningState === 'PROCESSING' &&
            user.provisioningLeaseUntil instanceof Date &&
            user.provisioningLeaseUntil.getTime() < Date.now()
          ) {
            totals.staleProvisioningLeases += 1;
          }

          const mappedStatus = mapLegacyUserStatus(user.legacyStatus);
          if (!mappedStatus) {
            totals.legacyStatusWithoutMapping += 1;
          } else if (user.profileCount === 1 && user.profileStatuses[0] !== mappedStatus) {
            totals.mappedStatusMismatches += 1;
            increment(mismatchPairs, user.legacyStatus + ' -> ' + String(user.profileStatuses[0]));
          }

          if (
            user.initialStatus !== '__MISSING__' &&
            user.initialStatus !== user.legacyStatus
          ) {
            increment(provisioningInitialStatusDifferences, user.initialStatus + ' -> ' + user.legacyStatus);
          }
        }

        const sellerApplicationStatuses = {};
        const sellerCurrentStatuses = {};
        const sellerApplications = applications.aggregate([
          {
            $project: {
              _id: 0,
              status: { $ifNull: ['$status', '__MISSING__'] },
              isCurrent: { $ifNull: ['$isCurrent', false] },
            },
          },
        ], { session, allowDiskUse: true, batchSize: 500 });

        let sellerApplicationCount = 0;
        for await (const application of sellerApplications) {
          sellerApplicationCount += 1;
          increment(sellerApplicationStatuses, application.status);
          if (application.isCurrent) increment(sellerCurrentStatuses, application.status);
        }

        // MongoDB does not support parallel operations on one transaction session.
        // Keep every snapshot read sequential so the report is one consistent view.
        const orphanProfiles = await countOrphans(
          profiles,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanRegistries = await countOrphans(
          registries,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanSellerApplications = await countOrphans(
          applications,
          'users',
          'applicantUserId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const duplicateProfiles = await countDuplicateKeys(profiles, 'userId', session);
        const duplicateRegistries = await countDuplicateKeys(registries, 'userId', session);

        report = {
          generatedAt: new Date().toISOString(),
          database: db.databaseName,
          replicaSet: hello.setName,
          readMode: 'PRIMARY + SNAPSHOT TRANSACTION',
          mutationPerformed: false,
          personalDataIncluded: false,
          totals,
          legacyStatuses: sortedCounts(legacyStatuses),
          provisioningStates: sortedCounts(provisioningStates),
          pccProfileStatuses: sortedCounts(profileStatuses),
          pccRegistryStates: sortedCounts(registryStates),
          mappedStatusMismatches: sortedCounts(mismatchPairs),
          provisioningInitialStatusDifferences: sortedCounts(provisioningInitialStatusDifferences),
          sellerApplications: {
            total: sellerApplicationCount,
            statuses: sortedCounts(sellerApplicationStatuses),
            currentStatuses: sortedCounts(sellerCurrentStatuses),
          },
          orphanRecords: {
            profilesWithoutUserIdentity: orphanProfiles,
            registriesWithoutUserIdentity: orphanRegistries,
            sellerApplicationsWithoutUserIdentity: orphanSellerApplications,
          },
          duplicateControlRecords: {
            duplicateProfileUserIds: duplicateProfiles,
            duplicateRegistryUserIds: duplicateRegistries,
          },
          mapping: LEGACY_TO_PCC_STATUS,
          notes: [
            'This report is read-only. It does not create, update, delete, or backfill any document.',
            'PENDING is conservatively mapped to DISABLED for comparison only; this does not authorize migration.',
            'Seller application lifecycle states are reported separately and are never cast to UserStatus.',
            'A missing profile, registry, or provisioning marker is reported as an integrity condition, not as ACTIVE.',
          ],
        };
      }, {
        readConcern: { level: 'snapshot' },
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
      });
    } finally {
      await session.endSession();
    }

    if (!report) throw new Error('Inventory transaction completed without producing a report.');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    await connection.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runInventory().catch(error => {
    process.stderr.write('[PCC_USERS_INVENTORY_FAILED] ' + (error?.message ?? 'Unknown inventory failure') + '\n');
    process.exitCode = 1;
  });
}
 + key, ''] },
            ],
          }],
        },
      },
    },
    { $count: 'malformedKeys' },
  ], { session }).toArray();
  return result?.malformedKeys ?? 0;
}

async function countDuplicateCurrentSellerApplications(collection, session) {
  const [result] = await collection.aggregate([
    { $match: { isCurrent: true, applicantUserId: { $type: 'string', $ne: '' } } },
    { $group: { _id: '$applicantUserId', count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $count: 'duplicateApplicants' },
  ], { session }).toArray();
  return result?.duplicateApplicants ?? 0;
}

async function runInventory() {
  const uri = process.env.PCC_USERS_MONGO_URI ?? process.env.MONGO_URI;
  if (!uri) {
    throw new Error('Set PCC_USERS_MONGO_URI (or MONGO_URI) to the database to inspect.');
  }

  const parsed = new URL(uri);
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!localHosts.has(parsed.hostname) && process.env.PCC_USERS_INVENTORY_ALLOW_REMOTE !== '1') {
    throw new Error(
      'Safety stop: inventory is local-only by default. Set PCC_USERS_INVENTORY_ALLOW_REMOTE=1 only for an explicitly approved remote read.',
    );
  }

  const connection = await mongoose.createConnection(uri, {
    serverSelectionTimeoutMS: 10_000,
    readPreference: 'primary',
    maxPoolSize: 5,
  }).asPromise();

  try {
    const db = connection.db;
    await assertRequiredCollections(db);

    const hello = await db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary !== true || !hello.setName) {
      throw new Error('Inventory requires a healthy replica-set PRIMARY; no standalone or secondary reads are accepted.');
    }

    const session = await connection.startSession();
    let report;
    try {
      await session.withTransaction(async () => {
        const users = db.collection('users');
        const profiles = db.collection('pcc_user_access_profiles');
        const registries = db.collection('pcc_user_registry');
        const applications = db.collection('seller_applications');

        const totals = {
          users: 0,
          missingProfiles: 0,
          duplicateProfileAssignments: 0,
          missingRegistries: 0,
          duplicateRegistryAssignments: 0,
          registryWithoutProfile: 0,
          profileWithoutRegistry: 0,
          readyWithoutProfile: 0,
          profilePresentButProvisioningNotReady: 0,
          staleProvisioningLeases: 0,
          legacyStatusWithoutMapping: 0,
          mappedStatusMismatches: 0,
        };
        const legacyStatuses = {};
        const provisioningStates = {};
        const profileStatuses = {};
        const registryStates = {};
        const mismatchPairs = {};
        const provisioningInitialStatusDifferences = {};

        const cursor = users.aggregate(buildUserInventoryPipeline(), {
          session,
          allowDiskUse: true,
          batchSize: 500,
        });

        for await (const user of cursor) {
          totals.users += 1;
          increment(legacyStatuses, user.legacyStatus);
          increment(provisioningStates, user.provisioningState);

          for (const status of user.profileStatuses) increment(profileStatuses, status ?? '__MISSING_STATUS__');
          for (const state of user.registryStates) increment(registryStates, state ?? '__MISSING_STATE__');

          if (user.profileCount === 0) totals.missingProfiles += 1;
          if (user.profileCount > 1) totals.duplicateProfileAssignments += 1;
          if (user.registryCount === 0) totals.missingRegistries += 1;
          if (user.registryCount > 1) totals.duplicateRegistryAssignments += 1;
          if (user.registryCount > 0 && user.profileCount === 0) totals.registryWithoutProfile += 1;
          if (user.profileCount > 0 && user.registryCount === 0) totals.profileWithoutRegistry += 1;
          if (user.provisioningState === 'READY' && user.profileCount === 0) totals.readyWithoutProfile += 1;
          if (user.profileCount > 0 && user.provisioningState !== 'READY') {
            totals.profilePresentButProvisioningNotReady += 1;
          }
          if (
            user.provisioningState === 'PROCESSING' &&
            user.provisioningLeaseUntil instanceof Date &&
            user.provisioningLeaseUntil.getTime() < Date.now()
          ) {
            totals.staleProvisioningLeases += 1;
          }

          const mappedStatus = mapLegacyUserStatus(user.legacyStatus);
          if (!mappedStatus) {
            totals.legacyStatusWithoutMapping += 1;
          } else if (user.profileCount === 1 && user.profileStatuses[0] !== mappedStatus) {
            totals.mappedStatusMismatches += 1;
            increment(mismatchPairs, user.legacyStatus + ' -> ' + String(user.profileStatuses[0]));
          }

          if (
            user.initialStatus !== '__MISSING__' &&
            user.initialStatus !== user.legacyStatus
          ) {
            increment(provisioningInitialStatusDifferences, user.initialStatus + ' -> ' + user.legacyStatus);
          }
        }

        const sellerApplicationStatuses = {};
        const sellerCurrentStatuses = {};
        const sellerApplications = applications.aggregate([
          {
            $project: {
              _id: 0,
              status: { $ifNull: ['$status', '__MISSING__'] },
              isCurrent: { $ifNull: ['$isCurrent', false] },
            },
          },
        ], { session, allowDiskUse: true, batchSize: 500 });

        let sellerApplicationCount = 0;
        for await (const application of sellerApplications) {
          sellerApplicationCount += 1;
          increment(sellerApplicationStatuses, application.status);
          if (application.isCurrent) increment(sellerCurrentStatuses, application.status);
        }

        // MongoDB does not support parallel operations on one transaction session.
        // Keep every snapshot read sequential so the report is one consistent view.
        const orphanProfiles = await countOrphans(
          profiles,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanRegistries = await countOrphans(
          registries,
          'users',
          'userId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const orphanSellerApplications = await countOrphans(
          applications,
          'users',
          'applicantUserId',
          { $eq: [{ $toString: '$_id' }, '$localValue'] },
          session,
        );
        const duplicateProfiles = await countDuplicateKeys(profiles, 'userId', session);
        const duplicateRegistries = await countDuplicateKeys(registries, 'userId', session);

        report = {
          generatedAt: new Date().toISOString(),
          database: db.databaseName,
          replicaSet: hello.setName,
          readMode: 'PRIMARY + SNAPSHOT TRANSACTION',
          mutationPerformed: false,
          personalDataIncluded: false,
          totals,
          legacyStatuses: sortedCounts(legacyStatuses),
          provisioningStates: sortedCounts(provisioningStates),
          pccProfileStatuses: sortedCounts(profileStatuses),
          pccRegistryStates: sortedCounts(registryStates),
          mappedStatusMismatches: sortedCounts(mismatchPairs),
          provisioningInitialStatusDifferences: sortedCounts(provisioningInitialStatusDifferences),
          sellerApplications: {
            total: sellerApplicationCount,
            statuses: sortedCounts(sellerApplicationStatuses),
            currentStatuses: sortedCounts(sellerCurrentStatuses),
          },
          orphanRecords: {
            profilesWithoutUserIdentity: orphanProfiles,
            registriesWithoutUserIdentity: orphanRegistries,
            sellerApplicationsWithoutUserIdentity: orphanSellerApplications,
          },
          duplicateControlRecords: {
            duplicateProfileUserIds: duplicateProfiles,
            duplicateRegistryUserIds: duplicateRegistries,
          },
          mapping: LEGACY_TO_PCC_STATUS,
          notes: [
            'This report is read-only. It does not create, update, delete, or backfill any document.',
            'PENDING is conservatively mapped to DISABLED for comparison only; this does not authorize migration.',
            'Seller application lifecycle states are reported separately and are never cast to UserStatus.',
            'A missing profile, registry, or provisioning marker is reported as an integrity condition, not as ACTIVE.',
          ],
        };
      }, {
        readConcern: { level: 'snapshot' },
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
      });
    } finally {
      await session.endSession();
    }

    if (!report) throw new Error('Inventory transaction completed without producing a report.');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    await connection.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runInventory().catch(error => {
    process.stderr.write('[PCC_USERS_INVENTORY_FAILED] ' + (error?.message ?? 'Unknown inventory failure') + '\n');
    process.exitCode = 1;
  });
}
