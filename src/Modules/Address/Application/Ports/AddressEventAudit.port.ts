import type { ClientSession } from 'mongoose';
import type { AddressDomainEvent } from '../../Domain/Events/AddressDomainEvent.js';

export interface AddressAuditContext {
  readonly operationId: string;
  readonly correlationId: string;
  readonly actorId?: string;
}

/** Application boundary: implementations must append event and audit evidence atomically. */
export interface AddressEventAuditPort {
  append(
    events: readonly AddressDomainEvent[],
    context: AddressAuditContext,
    session: ClientSession,
  ): Promise<readonly { eventId: string; auditId: string; streamId: string }[]>;
}
