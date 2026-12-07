import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function run(script, env = {}) {
  return spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 10_000,
  });
}

test('PCCUsers migration refuses to run without an explicit MongoDB URI', () => {
  const env = { ...process.env };
  delete env.MONGO_URI;
  const result = spawnSync(process.execPath, ['scripts/migrate-pcc-users-aggregate-outbox.mjs'], {
    encoding: 'utf8', env, timeout: 10_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MONGO_URI must be configured/);
});

test('PCCUsers migration apply mode requires an independently verified backup', () => {
  const result = run('scripts/migrate-pcc-users-aggregate-outbox.mjs', {
    MONGO_URI: 'mongodb://127.0.0.1:27017/pccusers_test?replicaSet=rs0',
    PCC_USERS_MIGRATION_APPLY: '1',
    PCC_USERS_BACKUP_VERIFIED: '0',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /verify a restorable backup first/);
});

test('PCCUsers backup restore refuses a target database without the isolated safety prefix', () => {
  const result = run('scripts/verify-pcc-users-backup-restore.mjs', {
    PCC_USERS_BACKUP_SOURCE_URI: 'mongodb://127.0.0.1:27017/source',
    PCC_USERS_BACKUP_SOURCE_DB: 'source',
    PCC_USERS_RESTORE_TARGET_URI: 'mongodb://127.0.0.1:27017/target',
    PCC_USERS_RESTORE_TARGET_DB: 'production',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Restore target DB must start with/);
});

test('PCCUsers backup restore requires all source and target connection details', () => {
  const env = { ...process.env };
  delete env.PCC_USERS_BACKUP_SOURCE_URI;
  delete env.PCC_USERS_BACKUP_SOURCE_DB;
  delete env.PCC_USERS_RESTORE_TARGET_URI;
  delete env.PCC_USERS_RESTORE_TARGET_DB;
  const result = spawnSync(process.execPath, ['scripts/verify-pcc-users-backup-restore.mjs'], {
    encoding: 'utf8', env, timeout: 10_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Set PCC_USERS_BACKUP_SOURCE_URI/);
});
