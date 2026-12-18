import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { AddressCountryPolicyFileLoader } from '../src/Modules/Address/Infrastructure/Policies/AddressCountryPolicyFileLoader.ts';
import {
  AddressPolicyLifecycleAuditPublisher,
  registerAddressPolicyLifecycleEvent,
} from '../src/Modules/Address/Infrastructure/EventAudit/AddressPolicyLifecycleAuditPublisher.ts';
import { DomainEventSchemaRegistry } from '../src/Shared/EventAudit/Registry/DomainEventSchemaRegistry.ts';
import { TransactionalEventAuditAppender } from '../src/Shared/EventAudit/Operations/TransactionalEventAuditAppender.ts';

function createTransactionalConnection({ failSession = false } = {}) {
  const sessions = [];
  return {
    sessions,
    async startSession() {
      if (failSession) throw new Error('simulated-session-unavailable');
      let active = false;
      const session = {
        inTransaction: () => active,
        async withTransaction(work, options) {
          assert.deepEqual(options, {
            readPreference: 'primary',
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
          });
          active = true;
          try {
            await work();
          } finally {
            active = false;
          }
        },
        async endSession() {},
      };
      sessions.push(session);
      return session;
    },
  };
}

function createRegistry() {
  return AddressCountryPolicyFileLoader.loadFromDirectory(
    resolve(process.cwd(), 'config', 'address-countries'),
    'IR',
  );
}

function createPublisher(registry, { failOutbox = false, failAudit = false, failSession = false } = {}) {
  const eventRegistry = new DomainEventSchemaRegistry();
  registerAddressPolicyLifecycleEvent(eventRegistry);
  const outboxCalls = [];
  const auditCalls = [];
  const outbox = {
    async append(event, retention, session) {
      assert.equal(session.inTransaction(), true);
      if (failOutbox) throw new Error('simulated-outbox-failure');
      outboxCalls.push({ event, retention, session });
    },
  };
  const auditStore = {
    async append(record, streamId, session) {
      assert.equal(session.inTransaction(), true);
      if (failAudit) throw new Error('simulated-audit-failure');
      auditCalls.push({ record, streamId, session });
      return {
        auditId: record.auditId,
        streamId,
        sequence: auditCalls.length,
        record,
        previousHash: '0'.repeat(64),
        recordHash: '1'.repeat(64),
        keyId: 'test-key',
        signature: 'test-signature',
        appendedAt: new Date(),
      };
    },
  };
  const appender = new TransactionalEventAuditAppender(eventRegistry, outbox, auditStore);
  const connection = createTransactionalConnection({ failSession });
  const publisher = new AddressPolicyLifecycleAuditPublisher(registry, connection, appender);
  publisher.onModuleInit();
  return { publisher, connection, outboxCalls, auditCalls };
}

test('country policy lifecycle changes append permanent Outbox and Audit evidence in one majority transaction', async () => {
  const policies = createRegistry();
  const { publisher, connection, outboxCalls, auditCalls } = createPublisher(policies);
  try {
    const germany = policies.getConfiguration('DE');
    assert.ok(germany);
    await policies.registerConfiguration({ ...germany, policyVersion: 2 });
    await policies.setDefaultCountryCode('DE');
    await policies.disableCountryPolicy('IR', 1);

    assert.deepEqual(outboxCalls.map(call => call.event.eventName), [
      'Address.CountryPolicyLifecycleChanged',
      'Address.CountryPolicyLifecycleChanged',
      'Address.CountryPolicyLifecycleChanged',
    ]);
    assert.deepEqual(outboxCalls.map(call => call.event.payload.changeType), [
      'POLICY_REGISTERED',
      'DEFAULT_COUNTRY_CHANGED',
      'POLICY_DISABLED',
    ]);
    assert.equal(connection.sessions.length, 3);
    assert.equal(auditCalls.length, 3);

    for (let index = 0; index < outboxCalls.length; index++) {
      const outbox = outboxCalls[index];
      const audit = auditCalls[index];
      assert.equal(outbox.session, audit.session);
      assert.equal(outbox.retention.mode, 'PERMANENT');
      assert.equal(outbox.event.schemaVersion, 1);
      assert.equal(audit.record.evidenceType, 'COMMITTED');
      assert.equal(audit.record.outcome, 'SUCCEEDED');
      assert.equal(audit.record.action, 'Address.CountryPolicyLifecycleChanged');
      assert.equal(audit.record.details.domainEventId, outbox.event.eventId);
      assert.equal(JSON.stringify(outbox.event.payload).includes('0912'), false);
      assert.equal(JSON.stringify(audit.record).includes('0912'), false);
    }

    assert.equal(policies.getDefaultCountryCode(), 'DE');
    assert.deepEqual(policies.listRegisteredCountryCodes(), ['DE']);
  } finally {
    publisher.onModuleDestroy();
  }
});

test('policy registration and default changes roll back in memory when durable audit append fails', async () => {
  const policies = createRegistry();
  const { publisher } = createPublisher(policies, { failOutbox: true });
  try {
    const germany = policies.getConfiguration('DE');
    assert.ok(germany);
    await assert.rejects(
      policies.registerConfiguration({ ...germany, policyVersion: 2 }),
      /ADDRESS_POLICY_LIFECYCLE_AUDIT_APPEND_FAILED/,
    );
    assert.deepEqual(policies.listRegisteredCountryCodes(), ['IR', 'DE']);
    assert.equal(policies.getDefaultCountryCode(), 'IR');

    await assert.rejects(
      policies.setDefaultCountryCode('DE'),
      /ADDRESS_POLICY_LIFECYCLE_AUDIT_APPEND_FAILED/,
    );
    assert.equal(policies.getDefaultCountryCode(), 'IR');
  } finally {
    publisher.onModuleDestroy();
  }
});

test('policy disable rolls back when the append-only audit store fails', async () => {
  const policies = createRegistry();
  const { publisher } = createPublisher(policies, { failAudit: true });
  try {
    await assert.rejects(
      policies.disableCountryPolicy('DE', 1),
      /ADDRESS_POLICY_LIFECYCLE_AUDIT_APPEND_FAILED/,
    );
    assert.deepEqual(policies.listRegisteredCountryCodes(), ['DE', 'IR']);
    assert.equal(policies.resolve('DE').countryCode, 'DE');
  } finally {
    publisher.onModuleDestroy();
  }
});

test('policy mutation fails closed when MongoDB cannot create an audit transaction', async () => {
  const policies = createRegistry();
  const { publisher } = createPublisher(policies, { failSession: true });
  try {
    await assert.rejects(
      policies.setDefaultCountryCode('DE'),
      /ADDRESS_POLICY_LIFECYCLE_AUDIT_SESSION_START_FAILED/,
    );
    assert.equal(policies.getDefaultCountryCode(), 'IR');
  } finally {
    publisher.onModuleDestroy();
  }
});


test('concurrent policy replacements are serialized across the durable audit boundary', async () => {
  const policies = createRegistry();
  const configuration = policies.getConfiguration('DE');
  assert.ok(configuration);
  let enteredResolve;
  let releaseFirst;
  const firstEntered = new Promise(resolve => { enteredResolve = resolve; });
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let observed = 0;
  policies.onPolicyEvent(async event => {
    observed++;
    if (observed === 1) {
      assert.equal(event.policyVersion, 2);
      enteredResolve();
      await firstGate;
    }
  });

  const first = policies.registerConfiguration({ ...configuration, policyVersion: 2 });
  await firstEntered;
  const second = policies.registerConfiguration({ ...configuration, policyVersion: 3 });
  assert.equal(policies.resolve('DE').policyVersion, 2, 'the second mutation must not overtake the first audit append');
  releaseFirst();
  await Promise.all([first, second]);

  assert.equal(observed, 2);
  assert.equal(policies.resolve('DE').policyVersion, 3);
});
