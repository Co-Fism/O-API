import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import mongoose from 'mongoose';

const sourceUri = process.env.ADDRESS_TEST_MONGO_URI
  ?? 'mongodb://127.0.0.1:27017/address_stage_b_test?replicaSet=rs0';
const toolsContainer = process.env.ADDRESS_MONGO_TOOLS_CONTAINER ?? 'o-api-ci-mongodb';
const sourceUrl = new URL(sourceUri);
const sourceDatabase = sourceUrl.pathname.split('/').filter(Boolean).join('/');
const fixtureCollection = `address_phase8_oplog_drill_${randomUUID().replaceAll('-', '')}`;
const archivePath = `/tmp/address-phase8-oplog-${randomUUID()}.archive`;
const restoreId = randomUUID().replaceAll('-', '');
const restorePorts = [27117, 27118, 27119];
const restoreSetName = 'address_restore_rs';
const restoreDbPaths = restorePorts.map(port => `/data/db/address-phase8-restore-${port}-${restoreId}`);
const restoreLogPaths = restoreDbPaths.map(path => `${path}.log`);
const restorePidPaths = restoreDbPaths.map(path => `${path}.pid`);
const restoreUri = `mongodb://127.0.0.1:${restorePorts[0]}/${sourceDatabase}?replicaSet=${restoreSetName}`;
const restoreAdminUri = `mongodb://127.0.0.1:${restorePorts[0]}/?replicaSet=${restoreSetName}`;

function dockerExec(...args) {
  return execFileSync('docker', ['exec', toolsContainer, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function startDocker(...args) {
  return spawn('docker', ['exec', toolsContainer, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForExit(child) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr?.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`docker exec failed (code=${code}, signal=${signal}): ${stderr || stdout}`));
    });
  });
}

function checksum(sequence) {
  return createHash('sha256').update(String(sequence)).digest('hex');
}

async function startRestoreReplicaSet() {
  for (let index = 0; index < restorePorts.length; index += 1) {
    dockerExec('mkdir', '-p', restoreDbPaths[index]);
    dockerExec(
      'mongod',
      '--replSet', restoreSetName,
      '--port', String(restorePorts[index]),
      '--bind_ip_all',
      '--dbpath', restoreDbPaths[index],
      '--fork',
      '--logpath', restoreLogPaths[index],
      '--pidfilepath', restorePidPaths[index],
      '--wiredTigerCacheSizeGB', '0.25',
    );
  }

  const members = restorePorts.map((port, index) => ({ _id: index, host: `127.0.0.1:${port}` }));
  dockerExec(
    'mongosh', '--quiet', '--port', String(restorePorts[0]),
    '--eval', `rs.initiate({ _id: '${restoreSetName}', members: ${JSON.stringify(members)} })`,
  );

  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const state = JSON.parse(dockerExec(
        'mongosh', '--quiet', '--port', String(restorePorts[0]),
        '--eval',
        'const s = rs.status(); JSON.stringify({ members: s.members.length, primary: s.members.filter(m => m.stateStr === "PRIMARY").length, secondaries: s.members.filter(m => m.stateStr === "SECONDARY").length })',
      ));
      if (state.members === 3 && state.primary === 1 && state.secondaries === 2) return;
    } catch {
      // The isolated recovery replica set may still be electing and syncing.
    }
    await delay(500);
  }
  throw new Error('Isolated three-member recovery replica set did not elect a primary and two secondaries.');
}

test('three-member replica-set oplog backup restores consistently into an isolated recovery replica set', {
  timeout: 240000,
}, async () => {
  assert.match(sourceDatabase, /_test$/, 'full deployment backup is allowed only from an isolated test database');
  assert.ok(toolsContainer.length > 0);

  const replicaSetState = dockerExec(
    'mongosh', '--quiet', '--port', '27017',
    '--eval',
    'const s = rs.status(); JSON.stringify({ set: s.set, members: s.members.length, primary: s.members.filter(m => m.stateStr === "PRIMARY").length })',
  );
  const replicaSet = JSON.parse(replicaSetState);
  assert.equal(replicaSet.set, 'rs0');
  assert.equal(replicaSet.members, 3, 'source must be a three-member replica set');
  assert.equal(replicaSet.primary, 1, 'source must have exactly one primary');

  const sourceConnection = await mongoose.createConnection(sourceUri).asPromise();
  const collection = sourceConnection.db.collection(fixtureCollection);
  let restoreStarted = false;

  try {
    await collection.insertMany([
      {
        _id: 'state',
        sequence: 0,
        checksum: checksum(0),
        purpose: 'atomic-oplog-replay-proof',
      },
      ...Array.from({ length: 1200 }, (_, index) => ({
        _id: `payload-${index}`,
        ordinal: index,
        payload: 'address-phase8-oplog-fixture-'.repeat(48),
      })),
    ]);
    await collection.createIndex({ ordinal: 1 }, { name: 'address_oplog_drill_ordinal' });

    restoreStarted = true;
    await startRestoreReplicaSet();

    const dump = startDocker(
      'mongodump',
      '--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0',
      '--oplog',
      `--archive=${archivePath}`,
      '--gzip',
    );

    const writer = (async () => {
      let writes = 0;
      for (let sequence = 1; sequence <= 600; sequence += 1) {
        await collection.updateOne(
          { _id: 'state' },
          { $set: { sequence, checksum: checksum(sequence) } },
        );
        writes += 1;
        await delay(2);
      }
      return writes;
    })();

    const [, writes] = await Promise.all([waitForExit(dump), writer]);
    assert.equal(writes, 600, 'concurrent writer must complete its deterministic update sequence');

    dockerExec(
      'mongorestore',
      `--uri=${restoreAdminUri}`,
      `--archive=${archivePath}`,
      '--gzip',
      '--oplogReplay',
    );

    const recoveryConnection = await mongoose.createConnection(restoreUri).asPromise();
    try {
      const restored = recoveryConnection.db.collection(fixtureCollection);
      assert.equal(await restored.countDocuments({}), 1201, 'full backup must restore every fixture document');
      const state = await restored.findOne({ _id: 'state' });
      assert.ok(state, 'replayed state document must exist');
      assert.ok(Number.isInteger(state.sequence) && state.sequence >= 0 && state.sequence <= 600);
      assert.equal(state.checksum, checksum(state.sequence), 'replayed document must reflect one atomic, valid state');
      assert.equal(state.purpose, 'atomic-oplog-replay-proof');

      const indexes = await restored.listIndexes().toArray();
      assert.ok(
        indexes.some(index => index.name === 'address_oplog_drill_ordinal'),
        'full restore must preserve secondary indexes',
      );
      assert.equal(
        await restored.countDocuments({ ordinal: { $gte: 0, $lt: 1200 } }),
        1200,
        'all bulk fixture records must be present after oplog replay',
      );
    } finally {
      await recoveryConnection.close();
    }

    const recoveryState = JSON.parse(dockerExec(
      'mongosh', '--quiet', '--port', String(restorePorts[0]),
      '--eval',
      'const s = rs.status(); JSON.stringify({ members: s.members.length, primary: s.members.filter(m => m.stateStr === "PRIMARY").length, secondaries: s.members.filter(m => m.stateStr === "SECONDARY").length })',
    ));
    assert.equal(recoveryState.members, 3);
    assert.equal(recoveryState.primary, 1);
    assert.equal(recoveryState.secondaries, 2, 'restored recovery replica set must retain all healthy members');
  } finally {
    await collection.drop().catch(() => undefined);
    await sourceConnection.close().catch(() => undefined);
    if (restoreStarted) {
      for (const port of restorePorts) {
        try {
          dockerExec(
            'mongosh', '--quiet', '--port', String(port),
            '--eval', 'db.adminCommand({ shutdown: 1 })',
          );
        } catch {
          // mongod shutdown closes its own shell connection.
        }
      }
    }
    try {
      dockerExec('rm', '-rf', ...restoreDbPaths, ...restoreLogPaths, ...restorePidPaths, archivePath);
    } catch {
      // The CI container is ephemeral; preserve the primary test failure.
    }
  }
});
