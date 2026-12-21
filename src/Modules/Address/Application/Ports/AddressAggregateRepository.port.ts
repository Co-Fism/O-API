import type { AddressTransactionContext } from './AddressUnitOfWork.port.js';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';

export interface AddressCreationRequestReceipt {
  readonly aggregate: AddressAggregate;
  readonly requestFingerprint: string;
}

export interface AddressCreationRequestMetadata {
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
}

export interface AddressAggregatePageQuery {
  readonly limit: number;
  readonly before?: { readonly createdAt: Date; readonly aggregateId: string };
}

/** Persistence boundary for the new Address aggregate; legacy ObjectId storage stays separate. */
export interface AddressAggregateRepositoryPort {
  findById(aggregateId: string, ownerUserId: string, context: AddressTransactionContext): Promise<AddressAggregate | null>;
  findByCreationRequestId(
    ownerUserId: string,
    idempotencyKey: string,
    context: AddressTransactionContext,
  ): Promise<AddressCreationRequestReceipt | null>;
  findActiveByOwner(ownerUserId: string, context: AddressTransactionContext, query?: AddressAggregatePageQuery): Promise<AddressAggregate[]>;
  findDefaultByOwner(ownerUserId: string, context: AddressTransactionContext): Promise<AddressAggregate | null>;
  /** Persists only aggregates with pending domain events; never clears those events. */
  save(aggregate: AddressAggregate, context: AddressTransactionContext, creationRequest?: AddressCreationRequestMetadata): Promise<void>;
}
