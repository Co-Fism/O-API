import { Injectable } from '@nestjs/common';
import type { ClientSession, Model } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';
import type { AddressAggregateRepositoryPort } from '../../Application/Ports/AddressAggregateRepository.port.js';
import type { AddressTransactionContext } from '../../Application/Ports/AddressUnitOfWork.port.js';
import { resolveMongoAddressTransactionContext } from '../Transactions/MongoAddressTransactionContext.js';
import {
  AddressAggregatePersistenceSchema,
} from '../Schemas/AddressAggregatePersistence.schema.js';
import { AddressAggregatePersistenceMapper } from '../Mappers/AddressAggregatePersistence.mapper.js';
import { AddressAggregateConcurrencyError, AddressDefaultConflictError } from '../../Application/Errors/AddressPersistence.errors.js';
export { AddressAggregateConcurrencyError, AddressDefaultConflictError } from '../../Application/Errors/AddressPersistence.errors.js';

@Injectable()
export class AddressAggregateMongoRepository implements AddressAggregateRepositoryPort {
  constructor(
    @InjectModel(AddressAggregatePersistenceSchema.name)
    private readonly model: Model<AddressAggregatePersistenceSchema>,
  ) {}

  async onModuleInit(): Promise<void> {
    // Do not let a schema rollout silently strand transitional UUID records.
    // Phase 7.3 must reconcile them before this adapter can serve the collection.
    const incompatibleIdentityCount = await this.model.collection.countDocuments({
      $or: [
        { aggregateId: { $exists: false } },
        { aggregateId: { $type: 'string' } },
      ],
    });
    if (incompatibleIdentityCount > 0) {
      throw new Error(`ADDRESS_CANONICAL_ID_MIGRATION_REQUIRED:${incompatibleIdentityCount}`);
    }

    // These indexes enforce identity, owner listing and the single-active-default invariant.
    await this.model.createIndexes();
  }

  async findById(
    aggregateId: string,
    ownerUserId: string,
    context: AddressTransactionContext,
  ): Promise<AddressAggregate | null> {
    const session = resolveMongoAddressTransactionContext(context);
    this.assertActiveTransaction(session);
    const record = await this.model.findOne({ aggregateId, ownerUserId }).session(session).exec();
    return record ? AddressAggregatePersistenceMapper.toDomain(record) : null;
  }

  async findActiveByOwner(
    ownerUserId: string,
    context: AddressTransactionContext,
    query: { limit: number; before?: { createdAt: Date; aggregateId: string } } = { limit: 100 },
  ): Promise<AddressAggregate[]> {
    const session = resolveMongoAddressTransactionContext(context);
    this.assertActiveTransaction(session);
    if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 101) {
      throw new TypeError('ADDRESS_PAGE_LIMIT_INVALID');
    }
    if (query.before &&
        (!(query.before.createdAt instanceof Date) || !Number.isFinite(query.before.createdAt.getTime()) ||
          typeof query.before.aggregateId !== 'string' || !query.before.aggregateId)) {
      throw new TypeError('ADDRESS_PAGE_CURSOR_INVALID');
    }
    const cursorFilter = query.before
      ? {
          $or: [
            { createdAt: { $lt: query.before.createdAt } },
            { createdAt: query.before.createdAt, aggregateId: { $lt: query.before.aggregateId } },
          ],
        }
      : {};
    const records = await this.model.find({
      ownerUserId,
      deletedAt: null,
      ...cursorFilter,
    }).session(session).sort({ createdAt: -1, aggregateId: -1 }).limit(query.limit).exec();
    return records.map(record => AddressAggregatePersistenceMapper.toDomain(record));
  }

  async findDefaultByOwner(ownerUserId: string, context: AddressTransactionContext): Promise<AddressAggregate | null> {
    const session = resolveMongoAddressTransactionContext(context);
    this.assertActiveTransaction(session);
    const record = await this.model.findOne({
      ownerUserId,
      isDefault: true,
      deletedAt: null,
    }).session(session).exec();
    return record ? AddressAggregatePersistenceMapper.toDomain(record) : null;
  }

  private assertActiveTransaction(session: ClientSession): void {
    if (!session || !session.inTransaction()) {
      throw new Error('ADDRESS_AGGREGATE_REPOSITORY_REQUIRES_ACTIVE_TRANSACTION');
    }
  }

  async save(aggregate: AddressAggregate, context: AddressTransactionContext): Promise<void> {
    const session = resolveMongoAddressTransactionContext(context);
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
