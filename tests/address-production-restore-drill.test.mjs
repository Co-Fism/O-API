import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertIsolatedReplicaSets,
  assertTargetEmpty,
  executeAddressProductionRestoreDrill,
  readAddressRestoreDrillConfig,
  verifyRestoredManifest,
} from '../scripts/address-production-restore-drill.mjs';

const requiredManifest = [
  {
    database: 'shop_db',
    collection: 'address_aggregates',
    estimatedDocumentCount: 17,
    indexes: ['_id_', 'uniq_address_aggregate_id', 'uniq_address_create_request_per_owner'],
  },
  {
    database: 'shop_db',
    collection: 'shared_domain_event_outbox',
    estimatedDocumentCount: 21,
    indexes: ['_id_', 'uniq_shared_outbox_event_id'],
  },
  {
    database: 'shop_db',
    collection: 'shared_domain_event_delivery_attempts',
    estimatedDocumentCount: 9,
    indexes: ['_id_', 'uniq_shared_delivery_attempt_id', 'uniq_shared_delivery_event_attempt_number'],
  },
  {
    database: 'shop_db',
    collection: 'shared_audit_records',
    estimatedDocumentCount: 31,
    indexes: ['_id_', 'uniq_shared_audit_id', 'uniq_shared_audit_stream_sequence'],
  },
  {
    database: 'shop_db',
    collection: 'shared_audit_stream_heads',
    estimatedDocumentCount: 7,
    indexes: ['_id_', 'uniq_shared_audit_stream_head'],
  },
];

function makeProbe({ setName, hosts, userDatabases = ['shop_db'], manifest = requiredManifest }) {
  return {
    setName,
    serverVersion: '7.0.26',
    hosts,
    primary: hosts[0],
    isWritablePrimary: true,
    userDatabases,
    manifest,
  };
}

async function withTempDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-restore-drill-'));
  try {
    return await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function makeEnv(directory, overrides = {}) {
  return {
    ADDRESS_RESTORE_APPROVAL: 'I_APPROVE_ISOLATED_RESTORE',
    ADDRESS_RESTORE_APPROVAL_REFERENCE: 'CHG-2026-1201',
    ADDRESS_BACKUP_SOURCE_URI: 'mongodb://source-rs:27017/?replicaSet=sourceRs',
    ADDRESS_BACKUP_TARGET_URI: 'mongodb://recovery-rs:27117/?replicaSet=recoveryRs',
    ADDRESS_BACKUP_ARCHIVE: join(directory, 'full-backup.archive.gz'),
    ADDRESS_BACKUP_RECEIPT: join(directory, 'restore-receipt.json'),
    ...overrides,
  };
}

test('operator drill requires explicit approval, full-deployment URIs and absolute evidence paths', () => withTempDirectory(directory => {
  const env = makeEnv(directory);
  const config = readAddressRestoreDrillConfig(env);
  assert.equal(config.approvalReference, 'CHG-2026-1201');
  assert.equal(config.archivePath, env.ADDRESS_BACKUP_ARCHIVE);
  const multiHostAndSrv = readAddressRestoreDrillConfig({
    ...env,
    ADDRESS_BACKUP_SOURCE_URI: 'mongodb://backup:secret@source-a:27017,source-b:27017/?replicaSet=sourceRs&authSource=admin',
    ADDRESS_BACKUP_TARGET_URI: 'mongodb+srv://recovery.cluster.example/?authSource=admin',
  });
  assert.equal(multiHostAndSrv.sourceUri.includes('source-b:27017'), true);
  assert.equal(multiHostAndSrv.targetUri.startsWith('mongodb+srv://'), true);

  assert.throws(
    () => readAddressRestoreDrillConfig({ ...env, ADDRESS_RESTORE_APPROVAL: 'yes' }),
    /ADDRESS_RESTORE_DRILL_EXPLICIT_APPROVAL_REQUIRED/,
  );
  assert.throws(
    () => readAddressRestoreDrillConfig({ ...env, ADDRESS_BACKUP_SOURCE_URI: 'mongodb://source-rs:27017/shop_db?replicaSet=sourceRs' }),
    /ADDRESS_RESTORE_DRILL_FULL_DEPLOYMENT_URI_REQUIRED/,
  );
  assert.throws(
    () => readAddressRestoreDrillConfig({ ...env, ADDRESS_BACKUP_ARCHIVE: 'relative.archive' }),
    /ADDRESS_RESTORE_DRILL_PATHS_MUST_BE_ABSOLUTE/,
  );
  assert.throws(
    () => readAddressRestoreDrillConfig({ ...env, ADDRESS_RESTORE_APPROVAL_REFERENCE: 'operator@example.com' }),
    /ADDRESS_RESTORE_DRILL_APPROVAL_REFERENCE_INVALID/,
  );
}));

test('source and recovery replica sets must be distinct and have no overlapping members', () => {
  const source = makeProbe({ setName: 'sourceRs', hosts: ['source:27017', 'source2:27017'] });
  const distinct = makeProbe({ setName: 'recoveryRs', hosts: ['recovery:27117', 'recovery2:27117'], userDatabases: [], manifest: [] });
  assert.doesNotThrow(() => assertIsolatedReplicaSets(source, distinct));
  assert.throws(
    () => assertIsolatedReplicaSets(source, { ...distinct, setName: 'sourceRs' }),
    /ADDRESS_RESTORE_DRILL_TARGET_REPLICA_SET_NAME_MUST_DIFFER/,
  );
  assert.throws(
    () => assertIsolatedReplicaSets(source, { ...distinct, hosts: ['source2:27017'] }),
    /ADDRESS_RESTORE_DRILL_SOURCE_TARGET_MEMBERS_OVERLAP/,
  );
});

test('restore target must be empty before any archive command can run', () => {
  assert.doesNotThrow(() => assertTargetEmpty(makeProbe({
    setName: 'recoveryRs',
    hosts: ['recovery:27117'],
    userDatabases: [],
    manifest: [],
  })));
  assert.throws(
    () => assertTargetEmpty(makeProbe({ setName: 'recoveryRs', hosts: ['recovery:27117'] })),
    /ADDRESS_RESTORE_DRILL_TARGET_NOT_EMPTY/,
  );
});

test('restored manifest must retain Address idempotency and shared EventAudit indexes', () => {
  assert.equal(verifyRestoredManifest(requiredManifest, requiredManifest).length, 5);
  const missingIndex = requiredManifest.map(item => item.collection === 'address_aggregates'
    ? { ...item, indexes: ['_id_', 'uniq_address_aggregate_id'] }
    : item);
  assert.throws(
    () => verifyRestoredManifest(requiredManifest, missingIndex),
    /ADDRESS_RESTORE_DRILL_RESTORED_INDEX_MISSING:address_aggregates/,
  );
  const mismatchedIndexSet = requiredManifest.map(item => item.collection === 'shared_audit_records'
    ? { ...item, indexes: [...item.indexes, 'unexpected_index'] }
    : item);
  assert.throws(
    () => verifyRestoredManifest(requiredManifest, mismatchedIndexSet),
    /ADDRESS_RESTORE_DRILL_INDEX_MANIFEST_MISMATCH:shared_audit_records/,
  );
});

test('full replica-set backup and isolated oplog restore produce a sanitized, pending-signoff receipt', async () => withTempDirectory(async directory => {
  const env = makeEnv(directory);
  const source = makeProbe({ setName: 'sourceRs', hosts: ['source-rs:27017', 'source-rs-2:27017'] });
  const emptyTarget = makeProbe({
    setName: 'recoveryRs',
    hosts: ['recovery-rs:27117', 'recovery-rs-2:27117'],
    userDatabases: [],
    manifest: [],
  });
  const restoredTarget = makeProbe({
    setName: 'recoveryRs',
    hosts: ['recovery-rs:27117', 'recovery-rs-2:27117'],
    userDatabases: ['shop_db'],
    manifest: requiredManifest,
  });
  const calls = [];
  let restored = false;
  let clock = Date.parse('2026-12-18T18:00:00.000Z');
  const runCommand = (binary, args) => {
    calls.push({ binary, args });
    if (binary === 'mongodump' && args[0] === '--version') return { stdout: 'mongodump version: 100.12.0', stderr: '' };
    if (binary === 'mongorestore' && args[0] === '--version') return { stdout: 'mongorestore version: 100.12.0', stderr: '' };
    if (binary === 'mongosh') {
      const uri = args[0];
      const probe = uri === env.ADDRESS_BACKUP_SOURCE_URI
        ? source
        : restored ? restoredTarget : emptyTarget;
      return { stdout: `ADDRESS_RESTORE_PROBE:${JSON.stringify(probe)}\n`, stderr: '' };
    }
    if (binary === 'mongodump') {
      const archiveIndex = args.indexOf('--archive');
      assert.notEqual(archiveIndex, -1);
      writeFileSync(args[archiveIndex + 1], 'synthetic full replica-set archive');
      return { stdout: '', stderr: '' };
    }
    if (binary === 'mongorestore') {
      restored = true;
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected binary: ${binary}`);
  };

  const result = await executeAddressProductionRestoreDrill(env, {
    runCommand,
    now: () => new Date(clock += 1000),
  });
  const dump = calls.find(call => call.binary === 'mongodump' && call.args.includes('--oplog'));
  const restore = calls.find(call => call.binary === 'mongorestore' && call.args.includes('--oplogReplay'));
  assert.ok(dump.args.includes('--oplog'));
  assert.ok(restore.args.includes('--oplogReplay'));
  assert.ok(!dump.args.includes('--drop'));
  assert.ok(!restore.args.includes('--drop'));
  assert.ok(!dump.args.includes('--db'));
  assert.ok(!restore.args.includes('--nsInclude'));

  const archive = readFileSync(env.ADDRESS_BACKUP_ARCHIVE);
  const receipt = JSON.parse(readFileSync(env.ADDRESS_BACKUP_RECEIPT, 'utf8'));
  assert.equal(receipt.status, 'RESTORE_VERIFIED_PENDING_OPERATOR_SIGNOFF');
  assert.equal(receipt.archiveSha256, createHash('sha256').update(archive).digest('hex'));
  assert.equal(receipt.sourceReplicaSetName, 'sourceRs');
  assert.equal(receipt.targetReplicaSetName, 'recoveryRs');
  assert.equal(receipt.mongoServerVersion, '7.0.26');
  assert.equal(receipt.mongoDatabaseToolsVersion, '100.12.0');
  assert.equal(receipt.targetWasEmptyBeforeRestore, true);
  assert.equal(receipt.sourceUntouched, true);
  assert.equal(receipt.destructiveDropOptionUsed, false);
  assert.equal(receipt.productionCutoverApproved, false);
  assert.equal(receipt.rpoMeasurement, 'NOT_MEASURED_BY_THIS_DRILL');
  assert.equal(receipt.requiredCollectionChecks.length, 5);
  assert.equal(JSON.stringify(receipt).includes(env.ADDRESS_BACKUP_SOURCE_URI), false);
  assert.equal(JSON.stringify(receipt).includes(env.ADDRESS_BACKUP_TARGET_URI), false);
  assert.equal(result.receiptPath, env.ADDRESS_BACKUP_RECEIPT);
}));

test('restore command failure never writes a successful receipt or approves cutover', async () => withTempDirectory(async directory => {
  const env = makeEnv(directory);
  const source = makeProbe({ setName: 'sourceRs', hosts: ['source-rs:27017'] });
  const emptyTarget = makeProbe({
    setName: 'recoveryRs',
    hosts: ['recovery-rs:27117'],
    userDatabases: [],
    manifest: [],
  });
  const runCommand = (binary, args) => {
    if (binary === 'mongodump' && args[0] === '--version') return { stdout: 'mongodump version: 100.12.0', stderr: '' };
    if (binary === 'mongorestore' && args[0] === '--version') return { stdout: 'mongorestore version: 100.12.0', stderr: '' };
    if (binary === 'mongosh') {
      return { stdout: `ADDRESS_RESTORE_PROBE:${JSON.stringify(args[0] === env.ADDRESS_BACKUP_SOURCE_URI ? source : emptyTarget)}\n`, stderr: '' };
    }
    if (binary === 'mongodump') {
      const archiveIndex = args.indexOf('--archive');
      writeFileSync(args[archiveIndex + 1], 'synthetic archive');
      return { stdout: '', stderr: '' };
    }
    if (binary === 'mongorestore') throw new Error('simulated-restore-failure');
    throw new Error('unexpected-command');
  };
  await assert.rejects(executeAddressProductionRestoreDrill(env, { runCommand }), /simulated-restore-failure/);
  assert.equal(existsSync(env.ADDRESS_BACKUP_RECEIPT), false);
}));


test('operator drill refuses a recovery cluster on a different MongoDB server version', async () => withTempDirectory(async directory => {
  const env = makeEnv(directory);
  const source = makeProbe({ setName: 'sourceRs', hosts: ['source-rs:27017'] });
  const target = {
    ...makeProbe({ setName: 'recoveryRs', hosts: ['recovery-rs:27117'], userDatabases: [], manifest: [] }),
    serverVersion: '8.0.0',
  };
  const calls = [];
  const runCommand = (binary, args) => {
    calls.push({ binary, args });
    return { stdout: `ADDRESS_RESTORE_PROBE:${JSON.stringify(args[0] === env.ADDRESS_BACKUP_SOURCE_URI ? source : target)}\n`, stderr: '' };
  };
  await assert.rejects(
    executeAddressProductionRestoreDrill(env, { runCommand }),
    /ADDRESS_RESTORE_DRILL_SERVER_VERSION_MISMATCH/,
  );
  assert.equal(calls.some(call => call.binary === 'mongodump'), false);
}));


test('operator drill refuses mismatched MongoDB Database Tools before creating an archive', async () => withTempDirectory(async directory => {
  const env = makeEnv(directory);
  const source = makeProbe({ setName: 'sourceRs', hosts: ['source-rs:27017'] });
  const target = makeProbe({
    setName: 'recoveryRs',
    hosts: ['recovery-rs:27117'],
    userDatabases: [],
    manifest: [],
  });
  const calls = [];
  const runCommand = (binary, args) => {
    calls.push({ binary, args });
    if (binary === 'mongosh') {
      return { stdout: `ADDRESS_RESTORE_PROBE:${JSON.stringify(args[0] === env.ADDRESS_BACKUP_SOURCE_URI ? source : target)}\n`, stderr: '' };
    }
    if (binary === 'mongodump' && args[0] === '--version') return { stdout: 'mongodump version: 100.12.0', stderr: '' };
    if (binary === 'mongorestore' && args[0] === '--version') return { stdout: 'mongorestore version: 100.13.0', stderr: '' };
    throw new Error('archive command must not run for a mismatched toolchain');
  };
  await assert.rejects(
    executeAddressProductionRestoreDrill(env, { runCommand }),
    /ADDRESS_RESTORE_DRILL_DATABASE_TOOLS_VERSION_MISMATCH/,
  );
  assert.equal(calls.some(call => call.binary === 'mongodump' && call.args.includes('--oplog')), false);
  assert.equal(existsSync(env.ADDRESS_BACKUP_ARCHIVE), false);
}));


test('Docker-backed mongosh probes use isolated source and target containers without a host mongosh install', async () => withTempDirectory(async directory => {
  const env = makeEnv(directory, {
    ADDRESS_MONGOSH_SOURCE_CONTAINER: 'shop-mongodb',
    ADDRESS_MONGOSH_TARGET_CONTAINER: 'address-restore-local',
    ADDRESS_MONGOSH_SOURCE_URI: 'mongodb://127.0.0.1:27017/?directConnection=true',
    ADDRESS_MONGOSH_TARGET_URI: 'mongodb://127.0.0.1:27017/?directConnection=true',
  });
  const source = makeProbe({ setName: 'sourceRs', hosts: ['mongodb:27017'] });
  const emptyTarget = makeProbe({
    setName: 'recoveryRs',
    hosts: ['127.0.0.1:27017'],
    userDatabases: [],
    manifest: [],
  });
  const restoredTarget = makeProbe({
    setName: 'recoveryRs',
    hosts: ['127.0.0.1:27017'],
    manifest: requiredManifest,
  });
  const calls = [];
  let restored = false;
  const runCommand = (binary, args) => {
    calls.push({ binary, args });
    if (binary === 'docker') {
      assert.equal(args[0], 'exec');
      const container = args[1];
      assert.ok(['shop-mongodb', 'address-restore-local'].includes(container));
      assert.equal(args[2], 'mongosh');
      const probe = container === 'shop-mongodb'
        ? source
        : restored ? restoredTarget : emptyTarget;
      return { stdout: `ADDRESS_RESTORE_PROBE:${JSON.stringify(probe)}\\n`, stderr: '' };
    }
    if (binary === 'mongodump' && args[0] === '--version') return { stdout: 'mongodump version: 100.20.1', stderr: '' };
    if (binary === 'mongorestore' && args[0] === '--version') return { stdout: 'mongorestore version: 100.20.1', stderr: '' };
    if (binary === 'mongodump') {
      const archiveIndex = args.indexOf('--archive');
      writeFileSync(args[archiveIndex + 1], 'docker-probed synthetic archive');
      return { stdout: '', stderr: '' };
    }
    if (binary === 'mongorestore') {
      restored = true;
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected binary: ${binary}`);
  };

  const result = await executeAddressProductionRestoreDrill(env, { runCommand });
  assert.equal(result.receipt.status, 'RESTORE_VERIFIED_PENDING_OPERATOR_SIGNOFF');
  assert.equal(calls.filter(call => call.binary === 'docker').length, 4);
  assert.equal(calls.some(call => call.binary === 'mongosh'), false);
  assert.ok(calls.some(call => call.binary === 'docker' && call.args[1] === 'shop-mongodb'));
  assert.ok(calls.some(call => call.binary === 'docker' && call.args[1] === 'address-restore-local'));
}));

test('Docker-backed mongosh configuration must provide both containers and both internal URIs', () => withTempDirectory(directory => {
  const env = makeEnv(directory, {
    ADDRESS_MONGOSH_SOURCE_CONTAINER: 'shop-mongodb',
  });
  assert.throws(
    () => readAddressRestoreDrillConfig(env),
    /ADDRESS_RESTORE_DRILL_DOCKER_MONGOSH_CONFIG_INCOMPLETE/,
  );
}));
