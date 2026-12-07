import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AggregateRoot, DomainEvent, domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';
import { PCCUserCommandIdempotencySchema, PCCUserCommandIdempotencyDocument } from '../Schemas/PCCUserCommandIdempotency.schema.js';
import { PCCUserCommandContext, PCCUserCommandCommitResult } from '../../Application/Ports/PCCUserCommandIdempotency.port.js';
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

function idempotencyConflict(): Error {
  const error = new Error('Idempotency key was already used with a different PCCUsers command request.');
  Object.assign(error, { code: 'PCC_USERS_IDEMPOTENCY_CONFLICT' });
  return error;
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
    idempotency?: PCCUserCommandContext;
  }): Promise<PCCUserCommandCommitResult> {
    const pending = input.aggregate.peekDomainEvents();
    assertEventSequence(pending, input.expectedVersion, input.aggregate.version);
    if (pending.length === 0 && !input.idempotency) {
      return { replayed: false, result: { aggregateType: input.aggregateType, aggregateId: input.aggregateId, snapshot: input.snapshot } };
    }

    if (input.stateModel.db !== this.events.db) {
      throw new Error('PCCUsers state and event models must use the same MongoDB connection.');
    }
    const idempotencyModel = input.idempotency
      ? this.events.db.models[PCCUserCommandIdempotencySchema.name] as Model<PCCUserCommandIdempotencyDocument> | undefined
      : undefined;
    if (input.idempotency) {
      if (!idempotencyModel) throw new Error('PCCUsers command idempotency model is not registered on the outbox connection.');
      if (idempotencyModel.db !== this.events.db) throw new Error('PCCUsers state, event and idempotency models must use the same MongoDB connection.');
    }

    const session = await input.stateModel.db.startSession();
    const keyFilter = input.idempotency
      ? { commandName: input.idempotency.commandName, idempotencyKey: input.idempotency.idempotencyKey }
      : undefined;
    let committedResult: PCCUserCommandCommitResult | undefined;
    try {
      try {
        committedResult = await session.withTransaction(async () => {
          if (input.idempotency && idempotencyModel && keyFilter) {
            const now = new Date();
            await idempotencyModel.deleteOne({ ...keyFilter, expiresAt: { $lte: now } }, { session }).exec();
            const receipt = await idempotencyModel.findOne({ ...keyFilter, expiresAt: { $gt: now } }).session(session).lean().exec();
            if (receipt) {
              if (receipt.requestFingerprint !== input.idempotency.requestFingerprint) throw idempotencyConflict();
              return { replayed: true, result: receipt.result as Record<string, unknown> };
            }
          }

          if (pending.length > 0) {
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
            })), { session, ordered: true });
          }

          const result = {
            aggregateType: input.aggregateType,
            aggregateId: input.aggregateId,
            snapshot: PCCUsersMongoMapper.toPersistence(input.snapshot),
          };
          if (input.idempotency && idempotencyModel) {
            await idempotencyModel.insertMany([{
              ...keyFilter,
              requestFingerprint: input.idempotency.requestFingerprint,
              result,
              expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            }], { session, ordered: true });
          }
          return { replayed: false, result };
        }, {
          readPreference: 'primary',
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        });
      } catch (error) {
        if (!input.idempotency || !idempotencyModel || !keyFilter) throw error;
        const receipt = await idempotencyModel.findOne({ ...keyFilter, expiresAt: { $gt: new Date() } }).lean().exec().catch(() => null);
        if (!receipt) throw error;
        if (receipt.requestFingerprint !== input.idempotency.requestFingerprint) throw idempotencyConflict();
        committedResult = { replayed: true, result: receipt.result as Record<string, unknown> };
      }
    } finally {
      await session.endSession();
    }

    if (!committedResult && !input.idempotency) {
      committedResult = { replayed: false, result: { aggregateType: input.aggregateType, aggregateId: input.aggregateId, snapshot: input.snapshot } };
    }
    if (!committedResult) throw new Error('PCCUsers aggregate commit completed without a durable result.');
    if (!committedResult.replayed && pending.length > 0) input.aggregate.pullDomainEvents();
    return committedResult;
  }
}
