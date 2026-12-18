import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { AddressTransactionContext } from '../../Application/Ports/AddressUnitOfWork.port.js';

/**
 * Mongo-only bridge between the technology-neutral Application transaction
 * context and the native session. WeakMap prevents the native session from
 * becoming part of any Application contract and releases it with the context.
 */
const sessions = new WeakMap<AddressTransactionContext, ClientSession>();

export function createMongoAddressTransactionContext(session: ClientSession): AddressTransactionContext {
  if (!session || !session.inTransaction()) {
    throw new Error('ADDRESS_TRANSACTION_CONTEXT_REQUIRES_ACTIVE_TRANSACTION');
  }
  const context = Object.freeze({ transactionId: randomUUID() });
  sessions.set(context, session);
  return context;
}

export function resolveMongoAddressTransactionContext(context: AddressTransactionContext): ClientSession {
  const session = sessions.get(context);
  if (!session || !session.inTransaction()) {
    throw new Error('ADDRESS_TRANSACTION_CONTEXT_EXPIRED_OR_INVALID');
  }
  return session;
}
