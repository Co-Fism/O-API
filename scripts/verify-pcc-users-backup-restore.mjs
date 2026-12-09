import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { EJSON } from 'bson';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sourceUri = process.env.PCC_USERS_BACKUP_SOURCE_URI;
const targetUri = process.env.PCC_USERS_RESTORE_TARGET_URI;
const sourceDb = process.env.PCC_USERS_BACKUP_SOURCE_DB;
const targetDb = process.env.PCC_USERS_RESTORE_TARGET_DB;
const requiredTargetPrefix = 'pccusers_restore_verify_';
const expectedCollections = [
  'pcc_user_registry', 'pcc_user_events', 'pcc_user_command_idempotency',
  'pcc_user_access_profiles', 'pcc_permission_catalog', 'pcc_user_groups',
  'pcc_role_definitions', 'pcc_level_definitions', 'pcc_delegation_grants',
  'pcc_access_policies', 'pcc_access_change_requests',
];

if (!sourceUri || !targetUri || !sourceDb || !targetDb) {
  throw new Error('Set PCC_USERS_BACKUP_SOURCE_URI, PCC_USERS_BACKUP_SOURCE_DB, PCC_USERS_RESTORE_TARGET_URI and PCC_USERS_RESTORE_TARGET_DB.');
}
if (!targetDb.startsWith(requiredTargetPrefix)) {
  throw new Error(`Restore target DB must start with "${requiredTargetPrefix}" because mongorestore uses --drop.`);
}
if (sourceDb === targetDb) throw new Error('Backup source and restore target databases must be different.');

function runTool(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`Unable to execute ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const safeOutput = (result.stderr || result.stdout || '').replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[REDACTED_MONGODB_URI]');
    throw new Error(`${command} failed with exit code ${result.status}: ${safeOutput.slice(-4000)}`);
  }
}

async function connect(uri, dbName) {
  const connection = await mongoose.createConnection(uri, { dbName, serverSelectionTimeoutMS: 15_000 }).asPromise();
  const hello = await connection.db.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    await connection.close();
    throw new Error('Backup/restore verification requires replica-set or sharded MongoDB endpoints.');
  }
  return connection;
}

function withoutDatabasePath(uri) {
  const parsed = new URL(uri);
  parsed.pathname = '/';
  return parsed.toString();
}

async function documentDigest(collection) {
  const hash = createHash('sha256');
  const cursor = collection.find({}).sort({ _id: 1 });
  for await (const document of cursor) {
    hash.update(EJSON.stringify(document, { relaxed: false }));
    hash.update('\\n');
  }
  return hash.digest('hex');
}

function indexContract(indexes) {
  return indexes
    .filter(index => index.name !== '_id_')
    .map(index => ({
      name: index.name,
      key: Object.entries(index.key ?? {}),
      unique: Boolean(index.unique),
      expireAfterSeconds: index.expireAfterSeconds ?? null,
      sparse: Boolean(index.sparse),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

let source;
let target;
const workDir = await mkdtemp(join(tmpdir(), 'pccusers-backup-restore-'));
const dumpDir = workDir;
try {
  source = await connect(sourceUri, sourceDb);
  target = await connect(targetUri, targetDb);

  const targetCollections = await target.db.listCollections({}, { nameOnly: true }).toArray();
  if (targetCollections.length > 0) {
    throw new Error(`Restore target database ${targetDb} is not empty. Refusing to run mongorestore --drop against an existing target.`);
  }

  const sourceCollections = await source.db.listCollections({}, { nameOnly: true }).toArray();
  const existingNames = new Set(sourceCollections.map(item => item.name));
  const names = expectedCollections.filter(name => existingNames.has(name)).sort();
  const missingNames = expectedCollections.filter(name => !existingNames.has(name));
  if (missingNames.length) {
    throw new Error(`PCCUsers backup source is missing required collections: ${missingNames.join(', ')}. Refusing an incomplete backup rehearsal.`);
  }

  const before = new Map();
  for (const name of names) {
    const collection = source.db.collection(name);
    before.set(name, {
      count: await collection.countDocuments({}),
      digest: await documentDigest(collection),
      indexes: indexContract(await collection.listIndexes().toArray()),
    });
  }

  for (const name of names) {
    runTool('mongodump', [
      `--uri=${sourceUri}`, `--db=${sourceDb}`, `--collection=${name}`,
      `--out=${dumpDir}`,
    ]);
  }

  for (const name of names) {
    const dumpFile = join(dumpDir, sourceDb, `${name}.bson`);
    runTool('mongorestore', [
      `--uri=${withoutDatabasePath(targetUri)}`, `--db=${targetDb}`, `--collection=${name}`,
      '--drop', dumpFile,
    ]);
  }

  for (const name of names) {
    const expected = before.get(name);
    const restored = target.db.collection(name);
    const actualCount = await restored.countDocuments({});
    const actualIndexes = indexContract(await restored.listIndexes().toArray());
    if (actualCount !== expected.count) {
      throw new Error(`Restore verification failed for ${name}: expected ${expected.count} documents, found ${actualCount}.`);
    }
    const actualDigest = await documentDigest(restored);
    if (actualDigest !== expected.digest) {
      throw new Error(`Restore verification failed for ${name}: restored document content digest differs from source.`);
    }
    if (JSON.stringify(actualIndexes) !== JSON.stringify(expected.indexes)) {
      throw new Error(`Restore verification failed for ${name}: restored index contract differs from source.`);
    }
    console.log(`[RESTORE_VERIFIED] ${name}: documents=${actualCount}, content=SHA256:${actualDigest}, indexes=${actualIndexes.length}`);
  }

  console.log('[BACKUP_RESTORE_SUCCESS] PCCUsers backup archive restored and all PCCUsers collection counts/index contracts matched.');
} catch (error) {
  console.error('[BACKUP_RESTORE_FAILED]', error);
  process.exitCode = 1;
} finally {
  if (target) await target.close();
  if (source) await source.close();
  await rm(workDir, { recursive: true, force: true });
}
