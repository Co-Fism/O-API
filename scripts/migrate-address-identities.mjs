import { createHash } from 'node:crypto';
import { ObjectId } from 'bson';
import { pathToFileURL } from 'node:url';

export const ADDRESS_IDENTITY_MIGRATION_VERSION = 1;
export const ADDRESS_IDENTITY_LEDGER_COLLECTION = 'address_identity_migration_ledger';
export const LEGACY_ADDRESS_COLLECTION = 'addresses';
export const ADDRESS_AGGREGATE_COLLECTION = 'address_aggregates';

function isObjectId(value) {
  return value instanceof ObjectId ||
    Boolean(value && value._bsontype === 'ObjectId' &&
      typeof value.toHexString === 'function' &&
      /^[0-9a-f]{24}$/i.test(value.toHexString()));
}

function objectIdHex(value) {
  if (!isObjectId(value)) throw new TypeError('ADDRESS_IDENTITY_OBJECT_ID_INVALID');
  return value.toHexString().toLowerCase();
}

function isValidOwnerUserId(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    value.length <= 128 &&
    !Array.from(value).some(character => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint < 0x20 || codePoint === 0x7f;
    });
}

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SOURCE_KINDS = Object.freeze({
  LEGACY_OBJECT_ID: 'LEGACY_OBJECT_ID',
  TRANSITIONAL_UUID: 'TRANSITIONAL_UUID',
});

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalize(value) {
  if (isObjectId(value)) return { $oid: objectIdHex(value) };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Buffer.isBuffer(value)) return { $binary: value.toString('base64') };
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export function fingerprintAddressSource(record) {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(record)))
    .digest('hex');
}

export function classifyAddressSource(collectionName, record) {
  if (collectionName === LEGACY_ADDRESS_COLLECTION) {
    if (!isObjectId(record?._id)) {
      return { kind: 'QUARANTINED', reason: 'LEGACY_SOURCE_ID_NOT_OBJECT_ID' };
    }
    return {
      kind: SOURCE_KINDS.LEGACY_OBJECT_ID,
      sourceId: objectIdHex(record._id),
      targetAddressId: objectIdHex(record._id),
      ownerUserId: typeof record.userId === 'string' ? record.userId : null,
      reason: 'LEGACY_ADDRESS_REQUIRES_EXPLICIT_COUNTRY_AND_SENDER_MAPPING',
    };
  }

  if (collectionName === ADDRESS_AGGREGATE_COLLECTION) {
    if (isObjectId(record?.aggregateId)) {
      return { kind: 'ALREADY_CANONICAL', targetAddressId: objectIdHex(record.aggregateId) };
    }
    if (typeof record?.aggregateId === 'string' && UUID_V4_PATTERN.test(record.aggregateId)) {
      return {
        kind: SOURCE_KINDS.TRANSITIONAL_UUID,
        sourceId: record.aggregateId,
        ownerUserId: typeof record.ownerUserId === 'string' ? record.ownerUserId : null,
      };
    }
    return { kind: 'QUARANTINED', reason: 'AGGREGATE_ID_UNSUPPORTED_OR_MALFORMED' };
  }

  throw new TypeError('ADDRESS_IDENTITY_MIGRATION_UNKNOWN_SOURCE_COLLECTION');
}

function assertMigrationMode(mode) {
  if (mode !== 'dry-run' && mode !== 'apply') {
    throw new TypeError('ADDRESS_IDENTITY_MIGRATION_MODE_INVALID');
  }
}

async function collectionExists(database, name) {
  const matches = await database.listCollections({ name }, { nameOnly: true }).toArray();
  return matches.length > 0;
}

async function ensureAggregateIdentityIndex(collection) {
  const indexes = await collection.listIndexes().toArray();
  const expectedName = 'uniq_address_aggregate_id';
  const named = indexes.find(index => index.name === expectedName);
  if (named) {
    const compatible = JSON.stringify(named.key) === JSON.stringify({ aggregateId: 1 }) &&
      named.unique === true &&
      named.sparse !== true &&
      !named.partialFilterExpression;
    if (!compatible) throw new Error('ADDRESS_AGGREGATE_IDENTITY_INDEX_INCOMPATIBLE');
    return;
  }

  const sameKey = indexes.find(index =>
    Object.keys(index.key ?? {}).length === 1 && index.key.aggregateId === 1,
  );
  if (sameKey) {
    throw new Error('ADDRESS_AGGREGATE_IDENTITY_INDEX_NAME_OR_OPTIONS_INCOMPATIBLE');
  }

  await collection.createIndex(
    { aggregateId: 1 },
    { unique: true, name: expectedName },
  );
}

async function ensureLedger(database) {
  if (!(await collectionExists(database, ADDRESS_IDENTITY_LEDGER_COLLECTION))) {
    await database.createCollection(ADDRESS_IDENTITY_LEDGER_COLLECTION);
  }
  const ledger = database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION);
  const existing = await ledger.listIndexes().toArray();
  const definitions = [
    {
      keys: { sourceKind: 1, sourceId: 1 },
      options: { unique: true, name: 'uniq_address_identity_source' },
    },
    {
      keys: { targetAddressId: 1 },
      options: {
        unique: true,
        name: 'uniq_address_identity_target',
        partialFilterExpression: { targetAddressId: { $type: 'string' } },
      },
    },
    {
      keys: { status: 1, updatedAt: 1 },
      options: { name: 'address_identity_status_updated' },
    },
  ];

  for (const definition of definitions) {
    const found = existing.find(index => index.name === definition.options.name);
    if (found) {
      const sameKeys = JSON.stringify(found.key) === JSON.stringify(definition.keys);
      const sameUnique = Boolean(found.unique) === Boolean(definition.options.unique);
      const samePartial = JSON.stringify(found.partialFilterExpression ?? {}) ===
        JSON.stringify(definition.options.partialFilterExpression ?? {});
      if (!sameKeys || !sameUnique || !samePartial) {
        throw new Error('ADDRESS_IDENTITY_LEDGER_INDEX_INCOMPATIBLE:' + definition.options.name);
      }
    }
    await ledger.createIndex(definition.keys, definition.options);
  }
  return ledger;
}

function sourceDescriptor(collectionName, record) {
  const classification = classifyAddressSource(collectionName, record);
  if (classification.kind === 'QUARANTINED') {
    return {
      sourceCollection: collectionName,
      sourceKind: collectionName === LEGACY_ADDRESS_COLLECTION
        ? SOURCE_KINDS.LEGACY_OBJECT_ID
        : SOURCE_KINDS.TRANSITIONAL_UUID,
      sourceId: isObjectId(record?._id)
        ? objectIdHex(record._id)
        : String(record?.aggregateId ?? record?._id ?? 'UNKNOWN'),
      ownerUserId: typeof record?.userId === 'string'
        ? record.userId
        : typeof record?.ownerUserId === 'string' ? record.ownerUserId : null,
      sourceFingerprint: fingerprintAddressSource(record),
      targetAddressId: null,
      migrationVersion: ADDRESS_IDENTITY_MIGRATION_VERSION,
      status: 'QUARANTINED',
      quarantineReason: classification.reason,
    };
  }

  if (classification.kind === 'ALREADY_CANONICAL') return classification;

  return {
    sourceCollection: collectionName,
    sourceKind: classification.kind,
    sourceId: classification.sourceId,
    ownerUserId: classification.ownerUserId,
    sourceFingerprint: fingerprintAddressSource(record),
    ...(classification.targetAddressId ? { targetAddressId: classification.targetAddressId } : {}),
    migrationVersion: ADDRESS_IDENTITY_MIGRATION_VERSION,
    status: classification.reason ? 'QUARANTINED' : 'PLANNED',
    ...(classification.reason ? { quarantineReason: classification.reason } : {}),
  };
}

async function quarantineSource(ledger, descriptor, now, session) {
  const options = session ? { session } : {};
  const existing = await ledger.findOne(
    { sourceKind: descriptor.sourceKind, sourceId: descriptor.sourceId },
    options,
  );
  if (existing && existing.sourceFingerprint !== descriptor.sourceFingerprint) {
    await ledger.updateOne(
      { _id: existing._id },
      { $set: { status: 'QUARANTINED', quarantineReason: 'SOURCE_FINGERPRINT_DRIFT', updatedAt: now } },
      options,
    );
    return 'conflict';
  }
  if (existing) {
    if (existing.status === 'QUARANTINED' &&
        existing.quarantineReason === descriptor.quarantineReason &&
        (existing.targetAddressId ?? null) === (descriptor.targetAddressId ?? null)) {
      return 'existing';
    }
    await ledger.updateOne({ _id: existing._id }, {
      $set: {
        status: 'QUARANTINED',
        quarantineReason: descriptor.quarantineReason,
        targetAddressId: descriptor.targetAddressId ?? null,
        updatedAt: now,
      },
    }, options);
    return 'updated';
  }
  await ledger.insertOne({ ...descriptor, createdAt: now, updatedAt: now }, options);
  return 'inserted';
}

async function applyUuidSource({ connection, database, ledger, record, descriptor, now }) {
  const session = await connection.startSession();
  let outcome = 'conflict';
  let ledgerEntryCreated = false;
  try {
    await session.withTransaction(async () => {
      outcome = 'conflict';
      ledgerEntryCreated = false;
      const sourceFilter = { sourceKind: SOURCE_KINDS.TRANSITIONAL_UUID, sourceId: descriptor.sourceId };
      let mapping = await ledger.findOne(sourceFilter, { session });

      if (!isValidOwnerUserId(descriptor.ownerUserId)) {
        if (mapping) {
          await ledger.updateOne({ _id: mapping._id }, {
            $set: { status: 'QUARANTINED', quarantineReason: 'OWNER_ID_MISSING', updatedAt: now },
          }, { session });
        } else {
          await ledger.insertOne({
            ...descriptor,
            status: 'QUARANTINED',
            quarantineReason: 'OWNER_ID_MISSING',
            createdAt: now,
            updatedAt: now,
          }, { session });
          ledgerEntryCreated = true;
        }
        outcome = 'quarantined';
        return;
      }

      if (mapping?.status === 'QUARANTINED') {
        outcome = 'conflict';
        return;
      }

      if (mapping && mapping.sourceFingerprint !== descriptor.sourceFingerprint) {
        await ledger.updateOne({ _id: mapping._id }, {
          $set: { status: 'QUARANTINED', quarantineReason: 'SOURCE_FINGERPRINT_DRIFT', updatedAt: now },
        }, { session });
        outcome = 'conflict';
        return;
      }

      if (!mapping) {
        const targetAddressId = new ObjectId().toHexString();
        const targetMappingCollision = await ledger.findOne({ targetAddressId }, { session });
        if (targetMappingCollision) {
          await ledger.insertOne({
            ...descriptor,
            targetAddressId: null,
            status: 'QUARANTINED',
            quarantineReason: 'TARGET_ADDRESS_ID_ALREADY_MAPPED',
            createdAt: now,
            updatedAt: now,
          }, { session });
          ledgerEntryCreated = true;
          outcome = 'conflict';
          return;
        }
        mapping = {
          sourceKind: SOURCE_KINDS.TRANSITIONAL_UUID,
          sourceId: descriptor.sourceId,
          targetAddressId,
          ownerUserId: descriptor.ownerUserId,
          sourceCollection: ADDRESS_AGGREGATE_COLLECTION,
          sourceFingerprint: descriptor.sourceFingerprint,
          migrationVersion: ADDRESS_IDENTITY_MIGRATION_VERSION,
          status: 'PLANNED',
          createdAt: now,
          updatedAt: now,
        };
        await ledger.insertOne(mapping, { session });
        ledgerEntryCreated = true;
        mapping = await ledger.findOne(sourceFilter, { session });
      }

      if (!mapping?.targetAddressId || !/^[0-9a-f]{24}$/.test(mapping.targetAddressId) ||
          mapping.ownerUserId !== descriptor.ownerUserId) {
        if (mapping) {
          await ledger.updateOne({ _id: mapping._id }, {
            $set: { status: 'QUARANTINED', quarantineReason: 'MAPPING_OWNER_OR_TARGET_INVALID', updatedAt: now },
          }, { session });
        }
        outcome = 'conflict';
        return;
      }

      const targetId = new ObjectId(mapping.targetAddressId);
      const collision = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({
        aggregateId: targetId,
        _id: { $ne: record._id },
      }, { session });
      if (collision) {
        await ledger.updateOne({ _id: mapping._id }, {
          $set: { status: 'QUARANTINED', quarantineReason: 'TARGET_ADDRESS_ID_COLLISION', updatedAt: now },
        }, { session });
        outcome = 'conflict';
        return;
      }

      const sourceResult = await database.collection(ADDRESS_AGGREGATE_COLLECTION).updateOne(
        { _id: record._id, aggregateId: descriptor.sourceId, ownerUserId: descriptor.ownerUserId },
        {
          $set: {
            aggregateId: targetId,
            migrationIdentity: {
              sourceKind: SOURCE_KINDS.TRANSITIONAL_UUID,
              sourceId: descriptor.sourceId,
              sourceFingerprint: descriptor.sourceFingerprint,
              migrationVersion: ADDRESS_IDENTITY_MIGRATION_VERSION,
              migratedAt: now,
            },
          },
        },
        { session },
      );

      if (sourceResult.matchedCount !== 1) {
        await ledger.updateOne({ _id: mapping._id }, {
          $set: { status: 'QUARANTINED', quarantineReason: 'SOURCE_CHANGED_DURING_MIGRATION', updatedAt: now },
        }, { session });
        outcome = 'conflict';
        return;
      }

      await ledger.updateOne({ _id: mapping._id }, {
        $set: { status: 'APPLIED', appliedAt: now, updatedAt: now },
      }, { session });

      const verified = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({
        _id: record._id,
        aggregateId: targetId,
        ownerUserId: descriptor.ownerUserId,
        'migrationIdentity.sourceId': descriptor.sourceId,
        'migrationIdentity.sourceFingerprint': descriptor.sourceFingerprint,
      }, { session });

      if (!verified) throw new Error('ADDRESS_IDENTITY_TARGET_VERIFICATION_FAILED');

      await ledger.updateOne({ _id: mapping._id }, {
        $set: { status: 'VERIFIED', verifiedAt: now, updatedAt: now },
        $unset: { quarantineReason: '' },
      }, { session });
      outcome = 'verified';
    }, {
      readPreference: 'primary',
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });
  } finally {
    await session.endSession();
  }
  return { status: outcome, ledgerEntryCreated };
}

async function verifyExistingMappings(database, ledger, now, { mutate = true } = {}) {
  const mappings = await ledger.find({
    sourceKind: SOURCE_KINDS.TRANSITIONAL_UUID,
    status: { $in: ['APPLIED', 'VERIFIED'] },
  }).toArray();
  let verified = 0;
  let conflicts = 0;
  for (const mapping of mappings) {
    if (typeof mapping.targetAddressId !== 'string' || !/^[0-9a-f]{24}$/.test(mapping.targetAddressId)) {
      if (mutate) {
        await ledger.updateOne({ _id: mapping._id }, {
          $set: { status: 'QUARANTINED', quarantineReason: 'MAPPING_TARGET_ID_INVALID', updatedAt: now },
        });
      }
      conflicts += 1;
      continue;
    }
    const target = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({
      aggregateId: new ObjectId(mapping.targetAddressId),
      ownerUserId: mapping.ownerUserId,
      'migrationIdentity.sourceId': mapping.sourceId,
      'migrationIdentity.sourceFingerprint': mapping.sourceFingerprint,
    }, { projection: { _id: 1 } });
    if (!target) {
      if (mutate) {
        await ledger.updateOne({ _id: mapping._id }, {
          $set: { status: 'QUARANTINED', quarantineReason: 'VERIFIED_TARGET_MISSING_OR_CHANGED', updatedAt: now },
        });
      }
      conflicts += 1;
      continue;
    }
    if (mutate && (mapping.status !== 'VERIFIED' || !mapping.verifiedAt)) {
      await ledger.updateOne({ _id: mapping._id }, {
        $set: { status: 'VERIFIED', verifiedAt: mapping.verifiedAt ?? now, updatedAt: now },
        $unset: { quarantineReason: '' },
      });
    }
    verified += 1;
  }
  return { verified, conflicts };
}

export async function runAddressIdentityMigration({
  database,
  connection,
  mode = 'dry-run',
  limit = 0,
  expectedPlanFingerprint,
  now = new Date(),
}) {
  assertMigrationMode(mode);
  if (!database || typeof database.collection !== 'function') {
    throw new TypeError('ADDRESS_IDENTITY_MIGRATION_DATABASE_REQUIRED');
  }
  if (mode === 'apply' && (!connection || typeof connection.startSession !== 'function')) {
    throw new TypeError('ADDRESS_IDENTITY_MIGRATION_TRANSACTION_CONNECTION_REQUIRED');
  }
  if (!Number.isSafeInteger(limit) || limit < 0) throw new TypeError('ADDRESS_IDENTITY_MIGRATION_LIMIT_INVALID');
  if (mode === 'apply' && limit > 0) {
    throw new TypeError('ADDRESS_IDENTITY_MIGRATION_APPLY_DOES_NOT_SUPPORT_PARTIAL_LIMITS');
  }

  const legacyExists = await collectionExists(database, LEGACY_ADDRESS_COLLECTION);
  const aggregateExists = await collectionExists(database, ADDRESS_AGGREGATE_COLLECTION);
  const ledgerExists = await collectionExists(database, ADDRESS_IDENTITY_LEDGER_COLLECTION);
  const ledger = ledgerExists
    ? database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION)
    : null;

  const report = {
    mode,
    migrationVersion: ADDRESS_IDENTITY_MIGRATION_VERSION,
    sourceCounts: { legacyAddresses: 0, transitionalAggregates: 0, canonicalAggregates: 0, malformedAggregates: 0 },
    planned: 0,
    verified: 0,
    quarantined: 0,
    conflicts: 0,
    writes: { ledgerEntries: 0, aggregateIdentityUpdates: 0, legacyDocumentsChanged: 0, orderDocumentsChanged: 0 },
  };

  const legacyRecords = legacyExists
    ? await database.collection(LEGACY_ADDRESS_COLLECTION).find({}).limit(limit || 0).toArray()
    : [];
  const aggregateRecords = aggregateExists
    ? await database.collection(ADDRESS_AGGREGATE_COLLECTION).find({}).limit(limit || 0).toArray()
    : [];

  const sourcePlanEntries = [
    ...legacyRecords.map(record => ({
      sourceCollection: LEGACY_ADDRESS_COLLECTION,
      sourceId: isObjectId(record?._id) ? objectIdHex(record._id) : String(record?._id ?? 'UNKNOWN'),
      sourceDocumentId: isObjectId(record?._id) ? objectIdHex(record._id) : String(record?._id ?? 'UNKNOWN'),
      sourceFingerprint: fingerprintAddressSource(record),
    })),
    ...aggregateRecords.map(record => ({
      sourceCollection: ADDRESS_AGGREGATE_COLLECTION,
      sourceId: isObjectId(record?.aggregateId)
        ? objectIdHex(record.aggregateId)
        : String(record?.aggregateId ?? record?._id ?? 'UNKNOWN'),
      sourceDocumentId: isObjectId(record?._id) ? objectIdHex(record._id) : String(record?._id ?? 'UNKNOWN'),
      sourceFingerprint: fingerprintAddressSource(record),
    })),
  ].sort((left, right) =>
    compareText(left.sourceCollection, right.sourceCollection) ||
    compareText(left.sourceId, right.sourceId) ||
    compareText(left.sourceDocumentId, right.sourceDocumentId) ||
    compareText(left.sourceFingerprint, right.sourceFingerprint),
  );
  const ledgerPlanEntries = ledger
    ? await ledger.find({}, {
        projection: {
          sourceKind: 1,
          sourceId: 1,
          sourceCollection: 1,
          migrationVersion: 1,
          targetAddressId: 1,
          ownerUserId: 1,
          sourceFingerprint: 1,
          status: 1,
          quarantineReason: 1,
        },
      }).toArray()
    : [];
  ledgerPlanEntries.sort((left, right) =>
    compareText(String(left.sourceKind), String(right.sourceKind)) ||
    compareText(String(left.sourceId), String(right.sourceId)) ||
    compareText(String(left.targetAddressId ?? ''), String(right.targetAddressId ?? '')) ||
    compareText(String(left.sourceFingerprint ?? ''), String(right.sourceFingerprint ?? '')) ||
    compareText(String(left.status ?? ''), String(right.status ?? '')) ||
    compareText(String(left.ownerUserId ?? ''), String(right.ownerUserId ?? '')) ||
    compareText(String(left.quarantineReason ?? ''), String(right.quarantineReason ?? '')),
  );
  const planFingerprint = createHash('sha256')
    .update(JSON.stringify(canonicalize({ sourcePlanEntries, ledgerPlanEntries })))
    .digest('hex');
  report.planFingerprint = planFingerprint;

  if (mode === 'apply') {
    if (typeof expectedPlanFingerprint !== 'string' ||
        !/^[0-9a-f]{64}$/.test(expectedPlanFingerprint)) {
      throw new TypeError('ADDRESS_IDENTITY_MIGRATION_EXPECTED_PLAN_FINGERPRINT_REQUIRED');
    }
    if (expectedPlanFingerprint !== planFingerprint) {
      throw new Error('ADDRESS_IDENTITY_MIGRATION_PLAN_FINGERPRINT_MISMATCH');
    }
  }

  report.sourceCounts.legacyAddresses = legacyRecords.length;
  const uuidRecords = [];
  const malformedAggregateRecords = [];
  for (const record of aggregateRecords) {
    const classification = classifyAddressSource(ADDRESS_AGGREGATE_COLLECTION, record);
    if (classification.kind === SOURCE_KINDS.TRANSITIONAL_UUID) uuidRecords.push(record);
    else if (classification.kind === 'ALREADY_CANONICAL') report.sourceCounts.canonicalAggregates += 1;
    else {
      report.sourceCounts.malformedAggregates += 1;
      malformedAggregateRecords.push(record);
    }
  }
  report.sourceCounts.transitionalAggregates = uuidRecords.length;

  if (mode === 'dry-run') {
    for (const record of legacyRecords) {
      const descriptor = sourceDescriptor(LEGACY_ADDRESS_COLLECTION, record);
      const existing = ledger
        ? await ledger.findOne({ sourceKind: descriptor.sourceKind, sourceId: descriptor.sourceId })
        : null;
      if (existing && existing.sourceFingerprint !== descriptor.sourceFingerprint) report.conflicts += 1;
      else report.quarantined += 1;
    }
    for (const record of malformedAggregateRecords) {
      const descriptor = sourceDescriptor(ADDRESS_AGGREGATE_COLLECTION, record);
      const existing = ledger
        ? await ledger.findOne({ sourceKind: descriptor.sourceKind, sourceId: descriptor.sourceId })
        : null;
      if (existing && existing.sourceFingerprint !== descriptor.sourceFingerprint) report.conflicts += 1;
      else report.quarantined += 1;
    }
    for (const record of uuidRecords) {
      const descriptor = sourceDescriptor(ADDRESS_AGGREGATE_COLLECTION, record);
      const existing = ledger
        ? await ledger.findOne({ sourceKind: descriptor.sourceKind, sourceId: descriptor.sourceId })
        : null;
      if (existing && existing.sourceFingerprint !== descriptor.sourceFingerprint) report.conflicts += 1;
      else if (existing?.status === 'QUARANTINED') report.quarantined += 1;
      else if (existing && ['APPLIED', 'VERIFIED'].includes(existing.status)) report.conflicts += 1;
      else report.planned += 1;
    }
    if (ledger) {
      const prior = await verifyExistingMappings(database, ledger, now, { mutate: false });
      report.verified += prior.verified;
      report.conflicts += prior.conflicts;
    }
    return report;
  }

  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('ADDRESS_IDENTITY_MIGRATION_REQUIRES_REPLICA_SET_OR_SHARDED_CLUSTER');
  }
  const writableLedger = await ensureLedger(database);

  for (const record of legacyRecords) {
    const descriptor = sourceDescriptor(LEGACY_ADDRESS_COLLECTION, record);
    const targetId = descriptor.targetAddressId ? new ObjectId(descriptor.targetAddressId) : null;
    const aggregateCollision = targetId && aggregateExists
      ? await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ aggregateId: targetId }, { projection: { _id: 1 } })
      : null;
    const ledgerCollision = descriptor.targetAddressId
      ? await writableLedger.findOne({
          targetAddressId: descriptor.targetAddressId,
          $or: [
            { sourceKind: { $ne: descriptor.sourceKind } },
            { sourceId: { $ne: descriptor.sourceId } },
          ],
        })
      : null;
    if (aggregateCollision || ledgerCollision) {
      descriptor.targetAddressId = null;
      descriptor.quarantineReason = aggregateCollision
        ? 'LEGACY_TARGET_ADDRESS_ID_ALREADY_USED_BY_AGGREGATE'
        : 'LEGACY_TARGET_ADDRESS_ID_ALREADY_MAPPED';
    }
    const result = await quarantineSource(writableLedger, descriptor, now);
    if (result === 'conflict') report.conflicts += 1;
    else report.quarantined += 1;
    if (result === 'inserted' || result === 'updated') report.writes.ledgerEntries += 1;
  }

  for (const record of malformedAggregateRecords) {
    const descriptor = sourceDescriptor(ADDRESS_AGGREGATE_COLLECTION, record);
    const result = await quarantineSource(writableLedger, descriptor, now);
    if (result === 'conflict') report.conflicts += 1;
    else report.quarantined += 1;
    if (result === 'inserted' || result === 'updated') report.writes.ledgerEntries += 1;
  }

  if (malformedAggregateRecords.length > 0) {
    const priorVerification = await verifyExistingMappings(database, writableLedger, now, { mutate: false });
    report.verified += priorVerification.verified;
    report.conflicts += priorVerification.conflicts;
    return report;
  }

  if (aggregateExists) {
    await ensureAggregateIdentityIndex(database.collection(ADDRESS_AGGREGATE_COLLECTION));
  }

  for (const record of uuidRecords) {
    const descriptor = sourceDescriptor(ADDRESS_AGGREGATE_COLLECTION, record);
    const result = await applyUuidSource({ connection, database, ledger: writableLedger, record, descriptor, now });
    if (result.ledgerEntryCreated) report.writes.ledgerEntries += 1;
    if (result.status === 'verified') {
      report.verified += 1;
      report.writes.aggregateIdentityUpdates += 1;
    } else if (result.status === 'quarantined') report.quarantined += 1;
    else report.conflicts += 1;
  }

  const finalVerification = await verifyExistingMappings(database, writableLedger, now);
  report.verified = finalVerification.verified;
  report.conflicts += finalVerification.conflicts;
  return report;
}

function parseArguments(argv) {
  const args = new Set(argv);
  if (args.has('--dry-run') && args.has('--apply')) {
    throw new TypeError('Choose exactly one of --dry-run or --apply.');
  }
  const mode = args.has('--apply') ? 'apply' : 'dry-run';
  const limitArg = argv.find(value => value.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.slice('--limit='.length)) : 0;
  const fingerprintArg = argv.find(value => value.startsWith('--expected-plan-sha256='));
  const expectedPlanFingerprint = fingerprintArg
    ? fingerprintArg.slice('--expected-plan-sha256='.length)
    : undefined;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new TypeError('--limit must be a non-negative integer.');
  if (mode === 'apply' && !expectedPlanFingerprint) {
    throw new TypeError('--apply requires --expected-plan-sha256 from a reviewed dry-run.');
  }
  if (mode === 'dry-run' && expectedPlanFingerprint) {
    throw new TypeError('--expected-plan-sha256 is only valid with --apply.');
  }
  const unknown = argv.filter(value =>
    !['--dry-run', '--apply'].includes(value) &&
    !value.startsWith('--limit=') &&
    !value.startsWith('--expected-plan-sha256='));
  if (unknown.length) throw new TypeError('Unknown migration arguments: ' + unknown.join(', '));
  return { mode, limit, expectedPlanFingerprint };
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI must be configured before Address identity migration.');
  const { mode, limit, expectedPlanFingerprint } = parseArguments(process.argv.slice(2));
  const mongoose = await import('mongoose');
  try {
    await mongoose.default.connect(uri);
    const report = await runAddressIdentityMigration({
      database: mongoose.default.connection.db,
      connection: mongoose.default.connection,
      mode,
      limit,
      expectedPlanFingerprint,
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.conflicts > 0 || report.sourceCounts.malformedAggregates > 0) {
      process.exitCode = 2;
    }
  } finally {
    await mongoose.default.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Address identity migration failed:', error);
    process.exitCode = 1;
  });
}
