import type { AddressTransactionContext } from './AddressUnitOfWork.port.js';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';

export interface AddressAggregatePageQuery {
  readonly limit: number;
  readonly before?: { readonly createdAt: Date; readonly aggregateId: string };
}

/** Persistence boundary for the new Address aggregate; legacy ObjectId storage stays separate. */
export interface AddressAggregateRepositoryPort {
  findById(aggregateId: string, ownerUserId: string, context: AddressTransactionContext): Promise<AddressAggregate | null>;
  findActiveByOwner(ownerUserId: string, context: AddressTransactionContext, query?: AddressAggregatePageQuery): Promise<AddressAggregate[]>;
  findDefaultByOwner(ownerUserId: string, context: AddressTransactionContext): Promise<AddressAggregate | null>;
  /** Persists only aggregates with pending domain events; never clears those events. */
  save(aggregate: AddressAggregate, context: AddressTransactionContext): Promise<void>;
}
