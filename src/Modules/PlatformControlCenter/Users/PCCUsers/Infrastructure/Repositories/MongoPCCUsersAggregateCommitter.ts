import { Model, ClientSession } from 'mongoose';
import { AggregateRoot, DomainEvent } from '../../../../../../Shared/Domain/DomainCore.js';
import { PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';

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

/**
 * Persists aggregate state and pending events atomically. MongoDB must run as
 * a replica set or sharded cluster. There is intentionally no unsafe fallback.
 */
export class MongoPCCUsersAggregateCommitter {
  constructor(private readonly events: Model<PCCUserEventDocument>) {}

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

    const session = await input.stateModel.db.startSession();
    let committed = false;
    try {
      await session.withTransaction(async () => {
        const result = await input.stateModel.updateOne(
          input.filter,
          { $set: input.snapshot },
          { upsert: input.upsert ?? false, session },
        ).exec();
        if (result.matchedCount === 0 && result.upsertedCount === 0) {
          const error = new Error(input.conflictMessage) as Error & { code?: string };
          error.code = input.conflictCode;
          throw error;
        }
        await this.events.insertMany(pending.map((event) => ({
          eventId: event.eventId,
          aggregateType: input.aggregateType,
          aggregateId: input.aggregateId,
          eventType: event.eventName,
          eventVersion: event.eventVersion,
          aggregateVersion: event.aggregateVersion,
          actorId: actorFrom(event),
          occurredAt: event.occurredAt,
          payload: event.payload,
        })), { session, ordered: true });
      });
      committed = true;
    } finally {
      await session.endSession();
    }
    if (committed) input.aggregate.pullDomainEvents();
  }
}
