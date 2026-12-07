import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PCCUserProvisioningRepository, PCCUserRegistryRecord } from '../../Application/Ports/PCCUserProvisioning.port.js';
import { PCCUserRegistrySchema, PCCUserRegistryDocument } from '../Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';

@Injectable()
export class MongoPCCUserProvisioningRepository implements PCCUserProvisioningRepository {
  constructor(
    @InjectModel(PCCUserRegistrySchema.name) private readonly registry: Model<PCCUserRegistryDocument>,
    @InjectModel(PCCUserEventSchema.name) private readonly events: Model<PCCUserEventDocument>,
  ) {}

  async registerUser(userId: string, actorId: string): Promise<PCCUserRegistryRecord> {
    if (this.registry.db !== this.events.db) {
      throw new Error('PCCUsers registry and event models must use the same MongoDB connection.');
    }
    const eventId = `pcc-user:registered:${userId}:v1`;
    const session = await this.registry.db.startSession();
    try {
      await session.withTransaction(async () => {
        await this.events.updateOne({ eventId }, { $setOnInsert: PCCUsersMongoMapper.toEventRecord({
          eventId, aggregateType: 'USER_REGISTRY', aggregateId: userId,
          eventType: 'PCC_USER_REGISTERED', eventVersion: 1, aggregateVersion: 1,
          actorId, occurredAt: new Date(),
          payload: { schemaVersion: 1, provisioningState: 'REGISTERED' },
        }) }, { upsert: true, session }).exec();

        await this.registry.updateOne({ userId }, { $setOnInsert: PCCUsersMongoMapper.toPersistence({
          userId, schemaVersion: 1, revision: 1,
          provisioningState: 'REGISTERED', lastEventId: eventId,
        }) }, { upsert: true, session }).exec();
      }, {
        readPreference: 'primary',
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });
    } finally {
      await session.endSession();
    }

    const record = await this.registry.findOne({ userId }).lean().exec();
    if (!record) throw new Error('PCC user provisioning record was not persisted.');
    return {
      userId: record.userId, schemaVersion: record.schemaVersion, revision: record.revision,
      provisioningState: record.provisioningState, lastEventId: record.lastEventId,
      createdAt: record.createdAt, updatedAt: record.updatedAt,
    };
  }

  async findByUserId(userId: string): Promise<PCCUserRegistryRecord | null> {
    const record = await this.registry.findOne({ userId }).lean().exec();
    if (!record) return null;
    return {
      userId: record.userId, schemaVersion: record.schemaVersion, revision: record.revision,
      provisioningState: record.provisioningState, lastEventId: record.lastEventId,
      createdAt: record.createdAt, updatedAt: record.updatedAt,
    };
  }
}
