import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';
import { PCCUserStatusHistoryRecord, PCCUserStatusHistoryRepository } from '../../Application/Ports/PCCUserStatusHistory.port.js';

@Injectable()
export class MongoPCCUserStatusHistoryRepository implements PCCUserStatusHistoryRepository {
  constructor(@InjectModel(PCCUserEventSchema.name) private readonly events: Model<PCCUserEventDocument>) {}

  async listByUserId(userId: string, options: { beforeVersion?: number; limit: number }): Promise<readonly PCCUserStatusHistoryRecord[]> {
    const id = UserId.create(userId).getValue();
    if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100) {
      throw new Error('PCCUsers status history limit must be between 1 and 100.');
    }
    if (options.beforeVersion !== undefined && (!Number.isInteger(options.beforeVersion) || options.beforeVersion < 1)) {
      throw new Error('PCCUsers status history cursor must be a positive aggregate version.');
    }
    const filter: Record<string, unknown> = {
      aggregateType: 'USER_ACCESS_PROFILE',
      aggregateId: id,
      eventType: 'pcc.users.account-control-status-changed',
    };
    if (options.beforeVersion !== undefined) filter.aggregateVersion = { $lt: options.beforeVersion };
    const rows = await this.events.find(filter).sort({ aggregateVersion: -1 }).limit(options.limit).lean().exec();
    return rows.map(row => {
      const payload = row.payload as Record<string, unknown>;
      if (
        typeof row.eventId !== 'string' || !Number.isInteger(row.aggregateVersion) ||
        typeof row.actorId !== 'string' || !(row.occurredAt instanceof Date) ||
        typeof payload?.previous !== 'string' || typeof payload?.current !== 'string' ||
        typeof payload?.actorId !== 'string' || typeof payload?.reason !== 'string'
      ) {
        throw new Error('Persisted PCCUsers account-status history event is malformed.');
      }
      return {
        eventId: row.eventId,
        aggregateVersion: row.aggregateVersion,
        actorId: payload.actorId,
        previousStatus: payload.previous,
        currentStatus: payload.current,
        reason: payload.reason,
        occurredAt: new Date(row.occurredAt),
      };
    });
  }
}
