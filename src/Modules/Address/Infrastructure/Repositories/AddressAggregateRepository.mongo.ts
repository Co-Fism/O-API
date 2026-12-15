import { Injectable } from '@nestjs/common';
import type { ClientSession, Model } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';
import type { AddressAggregateRepositoryPort } from '../../Application/Ports/AddressAggregateRepository.port.js';
import {
  AddressAggregatePersistenceSchema,
} from '../Schemas/AddressAggregatePersistence.schema.js';
import { AddressAggregatePersistenceMapper } from '../Mappers/AddressAggregatePersistence.mapper.js';

export class AddressAggregateConcurrencyError extends Error {
  constructor(readonly aggregateId: string) {
    super('ADDRESS_AGGREGATE_CONCURRENCY_CONFLICT');
    this.name = 'AddressAggregateConcurrencyError';
  }
}

export class AddressDefaultConflictError extends Error {
  constructor(readonly ownerUserId: string) {
    super('ADDRESS_DEFAULT_ADDRESS_CONFLICT');
    this.name = 'AddressDefaultConflictError';
  }
}

@Injectable()
export class AddressAggregateMongoRepository implements AddressAggregateRepositoryPort {
  constructor(
    @InjectModel(AddressAggregatePersistenceSchema.name)
    private readonly model: Model<AddressAggregatePersistenceSchema>,
  ) {}

  async onModuleInit(): Promise<void> {
    // These indexes enforce identity, owner listing and the single-active-default invariant.
    await this.model.createIndexes();
  }

  async findById(
    aggregateId: string,
    ownerUserId: string,
    session: ClientSession,
  ): Promise<AddressAggregate | null> {
    this.assertActiveTransaction(session);
    const record = await this.model.findOne({ aggregateId, ownerUserId }).session(session).exec();
    return record ? AddressAggregatePersistenceMapper.toDomain(record) : null;
  }

  async findActiveByOwner(ownerUserId: string, session: ClientSession): Promise<AddressAggregate[]> {
    this.assertActiveTransaction(session);
    const records = await this.model.find({
      ownerUserId,
      deletedAt: { $exists: false },
    }).session(session).sort({ createdAt: -1, aggregateId: 1 }).exec();
    return records.map(record => AddressAggregatePersistenceMapper.toDomain(record));
  }

  async findDefaultByOwner(ownerUserId: string, session: ClientSession): Promise<AddressAggregate | null> {
    this.assertActiveTransaction(session);
    const record = await this.model.findOne({
      ownerUserId,
      isDefault: true,
      deletedAt: { $exists: false },
    }).session(session).exec();
    return record ? AddressAggregatePersistenceMapper.toDomain(record) : null;
  }

  private assertActiveTransaction(session: ClientSession): void {
    if (!session || !session.inTransaction()) {
      throw new Error('ADDRESS_AGGREGATE_REPOSITORY_REQUIRES_ACTIVE_TRANSACTION');
    }
  }

  async save(aggregate: AddressAggregate, session: ClientSession): Promise<void> {
    this.assertActiveTransaction(session);

    const events = aggregate.getAddressEvents();
    if (events.length === 0) return;

    const expectedVersion = aggregate.getVersion() - events.length;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        events.some((event, index) =>
          event.aggregateId !== aggregate.getId() ||
          event.aggregateVersion !== expectedVersion + index + 1) ||
        events.at(-1)?.aggregateVersion !== aggregate.getVersion()) {
      throw new TypeError('ADDRESS_AGGREGATE_PENDING_EVENT_SEQUENCE_INVALID');
    }

    const persistence = AddressAggregatePersistenceMapper.toPersistence(aggregate);
    try {
      if (expectedVersion === 0) {
        await this.model.create([persistence], { session });
        return;
      }

      const result = await this.model.updateOne(
        {
          aggregateId: aggregate.getId(),
          ownerUserId: aggregate.getOwnerUserId(),
          version: expectedVersion,
        },
        { $set: persistence },
        { session, runValidators: true },
      ).exec();

      if (result.matchedCount !== 1) {
        throw new AddressAggregateConcurrencyError(aggregate.getId());
      }
    } catch (error) {
      if (error instanceof AddressAggregateConcurrencyError) throw error;
      const code = typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
      if (code === 11000) {
        const keyPattern = typeof error === 'object' && error !== null && 'keyPattern' in error
          ? (error as { keyPattern?: Record<string, unknown> }).keyPattern
          : undefined;
        if (keyPattern?.ownerUserId) {
          throw new AddressDefaultConflictError(aggregate.getOwnerUserId());
        }
        throw new AddressAggregateConcurrencyError(aggregate.getId());
      }
      throw error;
    }
  }
}
