import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import mongoose from 'mongoose';

const sourceUri = process.env.ADDRESS_TEST_MONGO_URI
  ?? 'mongodb://127.0.0.1:27017/address_stage_b_test?replicaSet=rs0';
const toolsContainer = process.env.ADDRESS_MONGO_TOOLS_CONTAINER ?? 'o-api-ci-mongodb';
const sourceUrl = new URL(sourceUri);
const sourceDatabase = sourceUrl.pathname.split('/').filter(Boolean).join('/');
const fixtureId = randomUUID().replaceAll('-', '');
const stateCollectionName = `a_address_phase8_state_${fixtureId}`;
const payloadCollectionName = `z_address_phase8_payload_${fixtureId}`;
const payloadDocumentCount = 16000;
const replayCollectionName = `m_address_phase8_replay_${fixtureId}`;
const replayDocumentCount = 128;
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

function waitForOutput(child, marker) {
  return new Promise((resolve, reject) => {
    let output = '';
    let settled = false;
    const inspect = chunk => {
      output += chunk;
      if (!settled && output.includes(marker)) {
        settled = true;
        resolve(output);
      }
    };
    child.stdout?.setEncoding('utf8').on('data', inspect);
    child.stderr?.setEncoding('utf8').on('data', inspect);
    child.once('error', error => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.once('close', (code, signal) => {
      if (!settled) {
        settled = true;
        reject(new Error(
          `mongodump exited before reaching "${marker}" (code=${code}, signal=${signal}): ${output}`,
        ));
      }
    });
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
  const stateCollection = sourceConnection.db.collection(stateCollectionName);
  const payloadCollection = sourceConnection.db.collection(payloadCollectionName);
  let restoreStarted = false;

  try {
    await stateCollection.insertOne({
      _id: 'state',
      sequence: 0,
      checksum: checksum(0),
      purpose: 'atomic-oplog-replay-proof',
    });
    await payloadCollection.insertMany(Array.from({ length: payloadDocumentCount }, (_, index) => ({
      _id: `payload-${index}`,
      ordinal: index,
      payload: `${index}:${randomBytes(4096).toString('base64')}`,
    })));
    await payloadCollection.createIndex({ ordinal: 1 }, { name: 'address_oplog_drill_ordinal' });

    restoreStarted = true;
    await startRestoreReplicaSet();

    const dump = startDocker(
      'mongodump',
      '--verbose',
      '--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0',
      '--oplog',
      `--archive=${archivePath}`,
      '--gzip',
    );
    const dumpExit = waitForExit(dump);
    await waitForOutput(dump, 'getting most recent oplog timestamp');
    assert.equal(dump.exitCode, null,
      'mongodump must remain active after capturing the starting oplog timestamp');

    // This collection does not exist at the backup's starting timestamp. Its
    // creation and inserts therefore can only appear in the restored result
    // if mongorestore actually replays the captured oplog.
    const replayCollection = sourceConnection.db.collection(replayCollectionName);
    const replayDocuments = Array.from({ length: replayDocumentCount }, (_, index) => ({
      _id: `replayed-${index}`,
      ordinal: index,
      proof: checksum(index + 1),
    }));
    await replayCollection.insertMany(replayDocuments, { ordered: true });
    const expectedReplayedSequence = 1;
    await stateCollection.updateOne(
      { _id: 'state' },
      { $set: { sequence: expectedReplayedSequence, checksum: checksum(expectedReplayedSequence) } },
    );
    assert.equal(dump.exitCode, null,
      'mongodump must remain active until post-snapshot collection creation and writes complete');
    await dumpExit;

    dockerExec(
      'mongorestore',
      `--uri=${restoreAdminUri}`,
      `--archive=${archivePath}`,
      '--gzip',
      '--oplogReplay',
    );

    const recoveryConnection = await mongoose.createConnection(restoreUri).asPromise();
    try {
      const restoredState = recoveryConnection.db.collection(stateCollectionName);
      const restoredPayload = recoveryConnection.db.collection(payloadCollectionName);
      const restoredReplay = recoveryConnection.db.collection(replayCollectionName);
      assert.equal(await restoredState.countDocuments({}), 1, 'state fixture must restore exactly once');
      assert.equal(await restoredPayload.countDocuments({}), payloadDocumentCount,
        'full backup must restore every large payload document');
      const state = await restoredState.findOne({ _id: 'state' });
      assert.ok(state, 'replayed state document must exist');
      assert.equal(state.sequence, expectedReplayedSequence,
        'oplog replay must apply the post-snapshot state mutation');
      assert.equal(state.checksum, checksum(state.sequence), 'replayed document must reflect the exact atomic state');
      assert.equal(state.purpose, 'atomic-oplog-replay-proof');

      assert.equal(await restoredReplay.countDocuments({}), replayDocumentCount,
        'a collection created only after the backup snapshot must be recreated by oplog replay');
      assert.deepEqual(
        await restoredReplay.find({}, { projection: { _id: 1, ordinal: 1, proof: 1 } }).sort({ ordinal: 1 }).toArray(),
        replayDocuments,
        'all post-snapshot inserts must be replayed exactly once and without mutation',
      );

      const indexes = await restoredPayload.listIndexes().toArray();
      assert.ok(
        indexes.some(index => index.name === 'address_oplog_drill_ordinal'),
        'full restore must preserve secondary indexes',
      );
      assert.equal(
        await restoredPayload.countDocuments({ ordinal: { $gte: 0, $lt: payloadDocumentCount } }),
        payloadDocumentCount,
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
    await stateCollection.drop().catch(() => undefined);
    await payloadCollection.drop().catch(() => undefined);
    await sourceConnection.db.collection(replayCollectionName).drop().catch(() => undefined);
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
