import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AggregateRoot, DomainEvent, domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';

type Snapshot = Record<string, unknown>;
type Filter = Record<string, unknown>;

function actorFrom(event: DomainEvent): string {
  const payload = event.payload as Record<string, unknown>;
  for (const key of ['actorId', 'requesterId', 'grantorId', 'approverId']) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return 'system:domain';
}

function assertEventSequence(events: readonly DomainEvent[], expectedVersion: number, nextVersion: number): void {
  if (nextVersion === expectedVersion && events.length === 0) return;
  if (events.length === 0) throw new Error('Aggregate version changed without recorded domain events.');
  let version = expectedVersion;
  for (const event of events) {
    version += 1;
    if (event.aggregateVersion !== version) throw new Error('Domain event sequence does not match the aggregate optimistic version.');
  }
  if (version !== nextVersion) throw new Error('Aggregate snapshot version does not match its pending domain events.');
}

@Injectable()
export class MongoPCCUsersAggregateCommitter {
  constructor(@InjectModel(PCCUserEventSchema.name) private readonly events: Model<PCCUserEventDocument>) {}

  async commit<T extends AggregateRoot>(input: {
    stateModel: Model<any>;
    aggregate: T;
    aggregateType: string;
    aggregateId: string;
    snapshot: Snapshot;
    filter: Filter;
    expectedVersion: number;
    conflictCode: string;
    conflictMessage: string;
    upsert?: boolean;
  }): Promise<void> {
    const pending = input.aggregate.peekDomainEvents();
    assertEventSequence(pending, input.expectedVersion, input.aggregate.version);
    if (pending.length === 0) return;
    // State and outbox must participate in the exact same MongoDB transaction.
    if (input.stateModel.db !== this.events.db) {
      throw new Error('PCCUsers state and event models must use the same MongoDB connection.');
    }
    const session = await input.stateModel.db.startSession();
    let committed = false;
    try {
      await session.withTransaction(async () => {
        const result = await input.stateModel.updateOne(
          input.filter, { $set: PCCUsersMongoMapper.toPersistence(input.snapshot) },
          { upsert: input.upsert ?? false, session },
        ).exec();
        if (result.matchedCount === 0 && result.upsertedCount === 0) {
          domainError(input.conflictCode, PCCUsersErrorReason.CONFLICT, input.conflictMessage);
        }
        await this.events.insertMany(pending.map((event) => PCCUsersMongoMapper.toEventRecord({
          eventId: event.eventId,
          aggregateType: input.aggregateType,
          aggregateId: input.aggregateId,
          eventType: event.eventName,
          eventVersion: event.eventVersion,
          aggregateVersion: event.aggregateVersion,
          actorId: actorFrom(event),
          occurredAt: event.occurredAt,
          payload: event.payload,
        }))), { session, ordered: true });
      }, {
        readPreference: 'primary',
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });
      committed = true;
    } finally {
      await session.endSession();
    }
    if (committed) input.aggregate.pullDomainEvents();
  }
}
