import type { AddressTransactionContext } from './AddressUnitOfWork.port.js';
import type { AddressDomainEvent } from '../../Domain/Events/AddressDomainEvent.js';

export interface AddressAuditContext {
  readonly operationId: string;
  readonly correlationId: string;
  readonly actorId?: string;
  /** Client-generated UUID used only to reconcile repeated Address create requests. */
  readonly idempotencyKey?: string;
}

/** Application boundary: implementations must append event and audit evidence atomically. */
export interface AddressEventAuditPort {
  append(
    events: readonly AddressDomainEvent[],
    context: AddressAuditContext,
    transaction: AddressTransactionContext,
  ): Promise<readonly { eventId: string; auditId: string; streamId: string }[]>;
}
