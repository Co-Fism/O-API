import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedAuditLocalCompositionModule } from '../src/Shared/Composition/SharedAuditLocalComposition.module.ts';
import { TransactionalEventAuditAppender } from '../src/Shared/EventAudit/Operations/TransactionalEventAuditAppender.ts';

test('local Shared EventAudit requires a stable 32-byte key and is forbidden in production', () => {
  const key = 'ab'.repeat(32);
  assert.throws(
    () => SharedAuditLocalCompositionModule.registerFromEnvironment({ NODE_ENV: 'development' }),
    /SHARED_AUDIT_HMAC_KEY_MUST_BE_64_HEX_CHARACTERS/,
  );
  assert.throws(
    () => SharedAuditLocalCompositionModule.registerFromEnvironment({ NODE_ENV: 'development', SHARED_AUDIT_HMAC_KEY: 'not-a-key' }),
    /SHARED_AUDIT_HMAC_KEY_MUST_BE_64_HEX_CHARACTERS/,
  );
  const registration = SharedAuditLocalCompositionModule.registerFromEnvironment({
    NODE_ENV: 'development',
    SHARED_AUDIT_HMAC_KEY: key,
  });
  assert.equal(registration.module, SharedAuditLocalCompositionModule);
  assert.ok(registration.providers.some(provider =>
    typeof provider === 'object' && provider !== null && 'provide' in provider &&
    provider.provide === TransactionalEventAuditAppender,
  ));
  assert.throws(
    () => SharedAuditLocalCompositionModule.registerFromEnvironment({ NODE_ENV: 'production', SHARED_AUDIT_HMAC_KEY: key }),
    /SHARED_AUDIT_LOCAL_COMPOSITION_FORBIDDEN_IN_PRODUCTION/,
  );
});
