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
const sourceDatabase = sourceUrl.pathname.replace(/^\\/+|\\/+$/g, '');
const fixtureCollection = `address_phase8_oplog_drill_${randomUUID().replaceAll('-', '')}`;
const archivePath = `/tmp/address-phase8-oplog-${randomUUID()}.archive`;
const restoreDbPath = `/data/db/address-phase8-restore-${randomUUID().replaceAll('-', '')}`;
const restoreLogPath = `${restoreDbPath}.log`;
const restorePidPath = `${restoreDbPath}.pid`;
const standalonePort = 27117;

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

async function waitForStandalone() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if (dockerExec('mongosh', '--quiet', '--port', String(standalonePort),
        '--eval', 'db.adminCommand({ ping: 1 }).ok').trim() === '1') return;
    } catch {
      // The isolated restore mongod may still be starting.
    }
    await delay(500);
  }
  throw new Error('Isolated restore mongod did not become ready.');
}

test('three-member replica-set oplog backup restores consistently into an isolated recovery node', {
  timeout: 180000,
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
  const restoreUri = `mongodb://127.0.0.1:${standalonePort}/${sourceDatabase}?directConnection=true`;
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

    dockerExec('mkdir', '-p', restoreDbPath);
    dockerExec(
      'mongod',
      '--port', String(standalonePort),
      '--bind_ip_all',
      '--dbpath', restoreDbPath,
      '--fork',
      '--logpath', restoreLogPath,
      '--pidfilepath', restorePidPath,
      '--wiredTigerCacheSizeGB', '0.25',
    );
    restoreStarted = true;
    await waitForStandalone();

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
      `--uri=${restoreUri}`,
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
  } finally {
    await collection.drop().catch(() => undefined);
    await sourceConnection.close().catch(() => undefined);
    if (restoreStarted) {
      try {
        dockerExec(
          'mongosh', '--quiet', '--port', String(standalonePort),
          '--eval', 'db.adminCommand({ shutdown: 1 })',
        );
      } catch {
        // mongod shutdown closes its own shell connection.
      }
    }
    try {
      dockerExec('rm', '-rf', restoreDbPath, restoreLogPath, restorePidPath, archivePath);
    } catch {
      // The CI container is ephemeral; preserve the primary test failure.
    }
  }
});
