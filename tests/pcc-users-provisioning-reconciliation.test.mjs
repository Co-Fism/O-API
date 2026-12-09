import test from 'node:test';
import assert from 'node:assert/strict';
import { PCCUserProvisioningReconciliationService } from '../src/Modules/User/Application/Services/PCCUserProvisioningReconciliation.service.ts';

test('PCC provisioning failure remains durable and is retried with backoff', async () => {
  let claimCount = 0;
  const retries = [];
  const ready = [];
  const users = {
    findById: async () => ({ getRole: () => ({ getValue: () => 'USER' }) }),
    claimNextPccProvisioning: async () => ({
      userId: '0123456789abcdef01234567',
      status: 'ACTIVE',
      attempts: ++claimCount,
    }),
    markPccProvisioningRetry: async (...args) => { retries.push(args); return true; },
    markPccProvisioningReady: async (...args) => { ready.push(args); return true; },
  };
  let calls = 0;
  const pccUsers = {
    registerNewUser: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('database connection details must not be persisted');
        error.code = 'PCC_DATABASE_UNAVAILABLE';
        throw error;
      }
    },
  };
  const worker = new PCCUserProvisioningReconciliationService(users, pccUsers);

  assert.equal(await worker.runBatch(1), 0);
  assert.equal(retries.length, 1);
  assert.equal(retries[0][0], '0123456789abcdef01234567');
  assert.match(retries[0][3], /^PCC_DATABASE_UNAVAILABLE$/);
  const retryDelay = retries[0][2].getTime() - Date.now();
  assert.ok(retryDelay > 1000 && retryDelay <= 3000, 'first retry must use bounded exponential backoff');
  assert.equal(ready.length, 0);

  assert.equal(await worker.runBatch(1), 1);
  assert.equal(calls, 2);
  assert.equal(ready.length, 1);
  assert.equal(ready[0][0], '0123456789abcdef01234567');
  assert.match(ready[0][1], /^[0-9a-f-]{36}$/i);
});

test('PCC provisioning reconciliation uses a single in-process batch at a time', async () => {
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const blocker = new Promise(resolve => { release = resolve; });
  const users = {
    claimNextPccProvisioning: async () => {
      entered();
      await blocker;
      return null;
    },
  };
  const worker = new PCCUserProvisioningReconciliationService(users, { registerNewUser: async () => {} });
  const first = worker.runBatch(1);
  await started;
  assert.equal(await worker.runBatch(1), 0);
  release();
  assert.equal(await first, 0);
});

test('PCC provisioning reconciliation rejects unsafe batch sizes', async () => {
  const worker = new PCCUserProvisioningReconciliationService({}, {});
  await assert.rejects(() => worker.runBatch(0), /batch size must be between 1 and 100/);
  await assert.rejects(() => worker.runBatch(101), /batch size must be between 1 and 100/);
});
