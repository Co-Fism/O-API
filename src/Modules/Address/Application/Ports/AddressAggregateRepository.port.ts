import type { ClientSession } from 'mongoose';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';

/**
 * Persistence boundary for the new Address aggregate.
 * The legacy ObjectId-based Address repository remains separate during cutover.
 */
export interface AddressAggregateRepositoryPort {
  findById(aggregateId: string, ownerUserId: string, session: ClientSession): Promise<AddressAggregate | null>;
  findActiveByOwner(ownerUserId: string, session: ClientSession): Promise<AddressAggregate[]>;
  findDefaultByOwner(ownerUserId: string, session: ClientSession): Promise<AddressAggregate | null>;
  /** Persists only aggregates with pending domain events; never clears those events. */
  save(aggregate: AddressAggregate, session: ClientSession): Promise<void>;
}
