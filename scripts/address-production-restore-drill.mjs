#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const APPROVAL_PHRASE = 'I_APPROVE_ISOLATED_RESTORE';
const SYSTEM_DATABASES = new Set(['admin', 'config', 'local']);
const REQUIRED_INDEXES = Object.freeze({
  address_aggregates: ['uniq_address_aggregate_id', 'uniq_address_create_request_per_owner'],
  shared_domain_event_outbox: ['uniq_shared_outbox_event_id'],
  shared_domain_event_delivery_attempts: ['uniq_shared_delivery_attempt_id', 'uniq_shared_delivery_event_attempt_number'],
  shared_audit_records: ['uniq_shared_audit_id', 'uniq_shared_audit_stream_sequence'],
  shared_audit_stream_heads: ['uniq_shared_audit_stream_head'],
});

const PROBE_SCRIPT = String.raw`
const hello = db.adminCommand({ hello: 1 });
const build = db.adminCommand({ buildInfo: 1 });
if (!hello.ok || !hello.setName || !Array.isArray(hello.hosts) || hello.hosts.length === 0 ||
    !build.ok || typeof build.version !== 'string') {
  throw new Error('ADDRESS_RESTORE_DRILL_REPLICA_SET_REQUIRED');
}
const listed = db.adminCommand({ listDatabases: 1, nameOnly: true });
if (!listed.ok || !Array.isArray(listed.databases)) {
  throw new Error('ADDRESS_RESTORE_DRILL_DATABASE_LIST_FAILED');
}
const userDatabases = listed.databases.map(item => item.name).filter(name => !['admin', 'config', 'local'].includes(name));
const manifest = [];
for (const databaseName of userDatabases) {
  const database = db.getSiblingDB(databaseName);
  for (const info of database.getCollectionInfos()) {
    if (info.type !== 'collection' || info.name.startsWith('system.')) continue;
    const collection = database.getCollection(info.name);
    manifest.push({
      database: databaseName,
      collection: info.name,
      estimatedDocumentCount: collection.estimatedDocumentCount(),
      indexes: collection.getIndexes().map(index => index.name).sort(),
    });
  }
}
print('ADDRESS_RESTORE_PROBE:' + JSON.stringify({
  setName: hello.setName,
  serverVersion: build.version,
  hosts: hello.hosts,
  primary: hello.primary || null,
  isWritablePrimary: hello.isWritablePrimary === true,
  userDatabases,
  manifest,
}));
`;

function requireText(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`ADDRESS_RESTORE_DRILL_CONFIG_REQUIRED:${name}`);
  }
  return value.trim();
}

function validateMongoUri(value, name) {
  const uri = requireText(value, name);
  const match = /^(mongodb(?:\+srv)?:\/\/)([^/?#]+)(\/[^?#]*)?(?:\?[^#]*)?$/i.exec(uri);
  if (!match) {
    throw new Error('ADDRESS_RESTORE_DRILL_MONGO_URI_INVALID:' + name);
  }
  const protocol = match[1].toLowerCase();
  const authority = match[2];
  const databasePath = match[3] || '';
  if (databasePath !== '' && databasePath !== '/') {
    throw new Error('ADDRESS_RESTORE_DRILL_FULL_DEPLOYMENT_URI_REQUIRED:' + name);
  }
  const hostList = authority.slice(authority.lastIndexOf('@') + 1).split(',');
  const hostPattern = /^(?:\[[0-9a-f:.%]+\](?::[0-9]{1,5})?|[a-z0-9.-]+(?::[0-9]{1,5})?)$/i;
  if (hostList.length === 0 || hostList.some(host => !hostPattern.test(host))) {
    throw new Error('ADDRESS_RESTORE_DRILL_MONGO_URI_INVALID:' + name);
  }
  if (protocol === 'mongodb+srv://' && (hostList.length !== 1 || hostList[0].includes(':'))) {
    throw new Error('ADDRESS_RESTORE_DRILL_MONGO_URI_INVALID:' + name);
  }
  return uri;
}

export function readAddressRestoreDrillConfig(env) {
  if (env.ADDRESS_RESTORE_APPROVAL !== APPROVAL_PHRASE) {
    throw new Error('ADDRESS_RESTORE_DRILL_EXPLICIT_APPROVAL_REQUIRED');
  }
  const sourceUri = validateMongoUri(env.ADDRESS_BACKUP_SOURCE_URI, 'ADDRESS_BACKUP_SOURCE_URI');
  const targetUri = validateMongoUri(env.ADDRESS_BACKUP_TARGET_URI, 'ADDRESS_BACKUP_TARGET_URI');
  if (sourceUri === targetUri) throw new Error('ADDRESS_RESTORE_DRILL_SOURCE_TARGET_MUST_DIFFER');

  const rawArchivePath = requireText(env.ADDRESS_BACKUP_ARCHIVE, 'ADDRESS_BACKUP_ARCHIVE');
  const rawReceiptPath = requireText(env.ADDRESS_BACKUP_RECEIPT, 'ADDRESS_BACKUP_RECEIPT');
  if (!isAbsolute(rawArchivePath) || !isAbsolute(rawReceiptPath)) {
    throw new Error('ADDRESS_RESTORE_DRILL_PATHS_MUST_BE_ABSOLUTE');
  }
  const archivePath = resolve(rawArchivePath);
  const receiptPath = resolve(rawReceiptPath);
  if (archivePath === receiptPath) throw new Error('ADDRESS_RESTORE_DRILL_PATHS_INVALID');
  const approvalReference = requireText(env.ADDRESS_RESTORE_APPROVAL_REFERENCE, 'ADDRESS_RESTORE_APPROVAL_REFERENCE');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/#:-]{0,199}$/.test(approvalReference)) {
    throw new Error('ADDRESS_RESTORE_DRILL_APPROVAL_REFERENCE_INVALID');
  }

  return Object.freeze({
    sourceUri,
    targetUri,
    archivePath,
    receiptPath,
    approvalReference,
    mongoshBinary: env.ADDRESS_MONGOSH_BIN || 'mongosh',
    mongoshDocker: (() => {
      const values = [
        env.ADDRESS_MONGOSH_SOURCE_CONTAINER,
        env.ADDRESS_MONGOSH_TARGET_CONTAINER,
        env.ADDRESS_MONGOSH_SOURCE_URI,
        env.ADDRESS_MONGOSH_TARGET_URI,
      ];
      if (values.every(value => value === undefined || value === '')) return null;
      if (values.some(value => typeof value !== 'string' || value.trim() === '')) {
        throw new Error('ADDRESS_RESTORE_DRILL_DOCKER_MONGOSH_CONFIG_INCOMPLETE');
      }
      return Object.freeze({
        dockerBinary: env.ADDRESS_DOCKER_BINARY || 'docker',
        sourceContainer: requireText(env.ADDRESS_MONGOSH_SOURCE_CONTAINER, 'ADDRESS_MONGOSH_SOURCE_CONTAINER'),
        targetContainer: requireText(env.ADDRESS_MONGOSH_TARGET_CONTAINER, 'ADDRESS_MONGOSH_TARGET_CONTAINER'),
        sourceUri: validateMongoUri(env.ADDRESS_MONGOSH_SOURCE_URI, 'ADDRESS_MONGOSH_SOURCE_URI'),
        targetUri: validateMongoUri(env.ADDRESS_MONGOSH_TARGET_URI, 'ADDRESS_MONGOSH_TARGET_URI'),
      });
    })(),
    mongodumpBinary: env.ADDRESS_MONGODUMP_BIN || 'mongodump',
    mongorestoreBinary: env.ADDRESS_MONGORESTORE_BIN || 'mongorestore',
  });
}

function defaultCommandRunner(binary, args) {
  const result = spawnSync(binary, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    // Never echo raw command output: Database Tools errors can include connection details.
    throw new Error(`ADDRESS_RESTORE_DRILL_COMMAND_FAILED:${binary}`);
  }
  return { stdout: result.stdout || '', stderr: result.stderr || '' };
}

function parseProbe(stdout) {
  const marker = 'ADDRESS_RESTORE_PROBE:';
  const line = String(stdout).split(/\r?\n/).reverse().find(item => item.startsWith(marker));
  if (!line) throw new Error('ADDRESS_RESTORE_DRILL_PROBE_OUTPUT_INVALID');
  let value;
  try {
    value = JSON.parse(line.slice(marker.length));
  } catch {
    throw new Error('ADDRESS_RESTORE_DRILL_PROBE_JSON_INVALID');
  }
  if (typeof value.setName !== 'string' || !value.setName ||
      typeof value.serverVersion !== 'string' || !value.serverVersion ||
      !Array.isArray(value.hosts) || value.hosts.length === 0 ||
      typeof value.primary !== 'string' || !value.hosts.includes(value.primary) ||
      value.isWritablePrimary !== true ||
      !Array.isArray(value.userDatabases) || !Array.isArray(value.manifest)) {
    throw new Error('ADDRESS_RESTORE_DRILL_REPLICA_SET_PROBE_INVALID');
  }
  return value;
}

function getDatabaseToolsVersion(binary, runCommand) {
  const result = runCommand(binary, ['--version']);
  const match = /\bversion:\s*([0-9]+(?:\.[0-9A-Za-z+-]+)*)/i.exec(result.stdout);
  if (!match) throw new Error('ADDRESS_RESTORE_DRILL_DATABASE_TOOLS_VERSION_UNREADABLE');
  return match[1];
}

function probeMongo(uri, mongoshBinary, runCommand, dockerConfig, role) {
  const probeUri = dockerConfig
    ? (role === 'source' ? dockerConfig.sourceUri : dockerConfig.targetUri)
    : uri;
  const args = [probeUri, '--quiet', '--eval', PROBE_SCRIPT];
  const result = dockerConfig
    ? runCommand(dockerConfig.dockerBinary, [
      'exec',
      role === 'source' ? dockerConfig.sourceContainer : dockerConfig.targetContainer,
      mongoshBinary,
      ...args,
    ])
    : runCommand(mongoshBinary, args);
  return parseProbe(result.stdout);
}

export function assertIsolatedReplicaSets(source, target) {
  if (source.setName === target.setName) {
    throw new Error('ADDRESS_RESTORE_DRILL_TARGET_REPLICA_SET_NAME_MUST_DIFFER');
  }
  const sourceHosts = new Set(source.hosts.map(host => String(host).toLowerCase()));
  if (target.hosts.some(host => sourceHosts.has(String(host).toLowerCase()))) {
    throw new Error('ADDRESS_RESTORE_DRILL_SOURCE_TARGET_MEMBERS_OVERLAP');
  }
}

export function assertTargetEmpty(target) {
  if (target.userDatabases.length !== 0 || target.manifest.length !== 0) {
    throw new Error('ADDRESS_RESTORE_DRILL_TARGET_NOT_EMPTY');
  }
}

function findCollections(manifest, collectionName) {
  return manifest.filter(item => item.collection === collectionName);
}

export function assertRequiredSourceIndexes(sourceManifest) {
  for (const [collectionName, requiredIndexes] of Object.entries(REQUIRED_INDEXES)) {
    const collections = findCollections(sourceManifest, collectionName);
    if (collections.length === 0 || collections.some(collection =>
      requiredIndexes.some(index => !collection.indexes.includes(index)))) {
      throw new Error(`ADDRESS_RESTORE_DRILL_SOURCE_INDEX_MISSING:${collectionName}`);
    }
  }
}

export function verifyRestoredManifest(sourceManifest, restoredManifest) {
  const checks = [];
  for (const [collectionName, requiredIndexes] of Object.entries(REQUIRED_INDEXES)) {
    const sourceCollections = findCollections(sourceManifest, collectionName);
    const restoredCollections = findCollections(restoredManifest, collectionName);
    if (sourceCollections.length === 0 || sourceCollections.length !== restoredCollections.length) {
      throw new Error(`ADDRESS_RESTORE_DRILL_REQUIRED_COLLECTION_MISSING:${collectionName}`);
    }
    let estimatedDocumentCount = 0;
    for (const source of sourceCollections) {
      const restored = restoredCollections.find(item => item.database === source.database);
      if (!restored) throw new Error(`ADDRESS_RESTORE_DRILL_REQUIRED_COLLECTION_MISSING:${collectionName}`);
      if (requiredIndexes.some(index => !restored.indexes.includes(index))) {
        throw new Error(`ADDRESS_RESTORE_DRILL_RESTORED_INDEX_MISSING:${collectionName}`);
      }
      const sourceIndexes = [...source.indexes].sort();
      const restoredIndexes = [...restored.indexes].sort();
      if (JSON.stringify(sourceIndexes) !== JSON.stringify(restoredIndexes)) {
        throw new Error(`ADDRESS_RESTORE_DRILL_INDEX_MANIFEST_MISMATCH:${collectionName}`);
      }
      estimatedDocumentCount += Number(restored.estimatedDocumentCount || 0);
    }
    checks.push({
      collection: collectionName,
      instances: sourceCollections.length,
      estimatedDocumentCount,
      verifiedIndexes: requiredIndexes,
      sourceAndRestoreIndexSetsMatch: true,
    });
  }
  return checks;
}

function sha256File(path) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', chunk => hash.update(chunk))
      .on('error', rejectHash)
      .on('end', () => resolveHash(hash.digest('hex')));
  });
}

function summarizeManifest(manifest) {
  return {
    databaseCount: new Set(manifest.map(item => item.database)).size,
    collectionCount: manifest.length,
    totalEstimatedDocuments: manifest.reduce((total, item) => total + Number(item.estimatedDocumentCount || 0), 0),
  };
}

export async function executeAddressProductionRestoreDrill(
  env = process.env,
  { runCommand = defaultCommandRunner, now = () => new Date() } = {},
) {
  const config = readAddressRestoreDrillConfig(env);
  mkdirSync(dirname(config.archivePath), { recursive: true });
  mkdirSync(dirname(config.receiptPath), { recursive: true });
  if (existsSync(config.archivePath)) throw new Error('ADDRESS_RESTORE_DRILL_ARCHIVE_ALREADY_EXISTS');
  if (existsSync(config.receiptPath)) throw new Error('ADDRESS_RESTORE_DRILL_RECEIPT_ALREADY_EXISTS');

  const source = probeMongo(config.sourceUri, config.mongoshBinary, runCommand, config.mongoshDocker, 'source');
  const targetBefore = probeMongo(config.targetUri, config.mongoshBinary, runCommand, config.mongoshDocker, 'target');
  assertIsolatedReplicaSets(source, targetBefore);
  if (source.serverVersion !== targetBefore.serverVersion) {
    throw new Error('ADDRESS_RESTORE_DRILL_SERVER_VERSION_MISMATCH');
  }
  assertTargetEmpty(targetBefore);
  assertRequiredSourceIndexes(source.manifest);
  const mongodumpVersion = getDatabaseToolsVersion(config.mongodumpBinary, runCommand);
  const mongorestoreVersion = getDatabaseToolsVersion(config.mongorestoreBinary, runCommand);
  if (mongodumpVersion !== mongorestoreVersion) {
    throw new Error('ADDRESS_RESTORE_DRILL_DATABASE_TOOLS_VERSION_MISMATCH');
  }

  const backupStartedAt = now();
  const previousUmask = process.umask(0o077);
  try {
    runCommand(config.mongodumpBinary, [
      '--uri', config.sourceUri,
      '--oplog',
      '--archive', config.archivePath,
      '--gzip',
    ]);
  } finally {
    process.umask(previousUmask);
  }
  const backupCompletedAt = now();
  if (!existsSync(config.archivePath) || statSync(config.archivePath).size <= 0) {
    throw new Error('ADDRESS_RESTORE_DRILL_ARCHIVE_EMPTY');
  }
  if (process.platform !== 'win32') chmodSync(config.archivePath, 0o600);
  const archiveBytes = statSync(config.archivePath).size;
  const archiveSha256 = await sha256File(config.archivePath);

  const targetBeforeRestore = probeMongo(config.targetUri, config.mongoshBinary, runCommand, config.mongoshDocker, 'target');
  assertIsolatedReplicaSets(source, targetBeforeRestore);
  assertTargetEmpty(targetBeforeRestore);

  const restoreStartedAt = now();
  runCommand(config.mongorestoreBinary, [
    '--uri', config.targetUri,
    '--oplogReplay',
    '--archive', config.archivePath,
    '--gzip',
  ]);
  const restored = probeMongo(config.targetUri, config.mongoshBinary, runCommand, config.mongoshDocker, 'target');
  if (restored.setName !== targetBefore.setName ||
      JSON.stringify([...restored.hosts].sort()) !== JSON.stringify([...targetBefore.hosts].sort())) {
    throw new Error('ADDRESS_RESTORE_DRILL_TARGET_IDENTITY_CHANGED');
  }
  const requiredCollectionChecks = verifyRestoredManifest(source.manifest, restored.manifest);
  const verificationCompletedAt = now();
  const receipt = {
    schemaVersion: 1,
    status: 'RESTORE_VERIFIED_PENDING_OPERATOR_SIGNOFF',
    approvalReference: config.approvalReference,
    sourceReplicaSetName: source.setName,
    targetReplicaSetName: restored.setName,
    mongoServerVersion: source.serverVersion,
    mongoDatabaseToolsVersion: mongodumpVersion,
    sourceUntouched: true,
    targetWasEmptyBeforeRestore: true,
    fullReplicaSetOplogBackup: true,
    oplogReplay: true,
    destructiveDropOptionUsed: false,
    archiveBytes,
    archiveSha256,
    backupStartedAt: backupStartedAt.toISOString(),
    backupCompletedAt: backupCompletedAt.toISOString(),
    backupDurationMs: backupCompletedAt.getTime() - backupStartedAt.getTime(),
    restoreStartedAt: restoreStartedAt.toISOString(),
    verificationCompletedAt: verificationCompletedAt.toISOString(),
    restoreVerificationDurationMs: verificationCompletedAt.getTime() - restoreStartedAt.getTime(),
    requiredCollectionChecks,
    restoredManifestSummary: summarizeManifest(restored.manifest),
    rpoMeasurement: 'NOT_MEASURED_BY_THIS_DRILL',
    productionCutoverApproved: false,
    manualAcceptanceRequired: [
      'Run Address, User/token, EventAudit and Order application suites against the restored recovery environment.',
      'Verify historical Order snapshots remain unchanged.',
      'Record the actual recovery point and approve RPO/RTO targets with the service owner.',
      'Obtain explicit owner sign-off before any production cutover.',
    ],
  };
  writeFileSync(config.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return { receipt, receiptPath: config.receiptPath };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (invokedPath && import.meta.url === invokedPath) {
  try {
    const result = await executeAddressProductionRestoreDrill();
    process.stdout.write(JSON.stringify({
      status: result.receipt.status,
      receiptPath: result.receiptPath,
      archiveSha256: result.receipt.archiveSha256,
      restoreVerificationDurationMs: result.receipt.restoreVerificationDurationMs,
      productionCutoverApproved: false,
    }, null, 2) + '\n');
  } catch (error) {
    const code = error instanceof Error ? error.message.split(':')[0] : 'ADDRESS_RESTORE_DRILL_FAILED';
    process.stderr.write(`Address production restore drill failed safely: ${code}\n`);
    process.exitCode = 1;
  }
}
