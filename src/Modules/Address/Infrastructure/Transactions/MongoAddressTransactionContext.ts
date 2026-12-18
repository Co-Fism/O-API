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

function isNativeSession(value: unknown): value is ClientSession {
  return typeof value === 'object' && value !== null &&
    'inTransaction' in value && typeof value.inTransaction === 'function';
}

export function revokeMongoAddressTransactionContext(context: AddressTransactionContext): void {
  sessions.delete(context);
}

export function resolveMongoAddressTransactionContext(context: AddressTransactionContext): ClientSession {
  // Native sessions remain accepted only inside this Infrastructure adapter boundary;
  // Application ports expose only AddressTransactionContext.
  const registeredSession = sessions.get(context);
  if (!registeredSession && isNativeSession(context)) return context;
  if (!registeredSession || !registeredSession.inTransaction()) {
    throw new Error('ADDRESS_TRANSACTION_CONTEXT_EXPIRED_OR_INVALID');
  }
  return registeredSession;
}
