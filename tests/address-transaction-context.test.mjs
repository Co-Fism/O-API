import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMongoAddressTransactionContext,
  resolveMongoAddressTransactionContext,
} from '../src/Modules/Address/Infrastructure/Transactions/MongoAddressTransactionContext.ts';

test('Mongo transaction context resolves only while its owning session is active', () => {
  let active = true;
  const session = { inTransaction: () => active };
  const context = createMongoAddressTransactionContext(session);
  assert.equal(resolveMongoAddressTransactionContext(context), session);

  active = false;
  assert.throws(
    () => resolveMongoAddressTransactionContext(context),
    /ADDRESS_TRANSACTION_CONTEXT_EXPIRED_OR_INVALID/,
  );
});

test('Mongo transaction context rejects unregistered and inactive contexts', () => {
  assert.throws(
    () => resolveMongoAddressTransactionContext({ transactionId: 'unknown' }),
    /ADDRESS_TRANSACTION_CONTEXT_EXPIRED_OR_INVALID/,
  );
  assert.throws(
    () => createMongoAddressTransactionContext({ inTransaction: () => false }),
    /ADDRESS_TRANSACTION_CONTEXT_REQUIRES_ACTIVE_TRANSACTION/,
  );
});
