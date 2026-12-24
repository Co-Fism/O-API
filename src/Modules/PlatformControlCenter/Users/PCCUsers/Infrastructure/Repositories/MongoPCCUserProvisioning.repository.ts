import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PCCUserProvisioningRepository, PCCUserRegistryRecord } from '../../Application/Ports/PCCUserProvisioning.port.js';
import { PCCUserRegistrySchema, PCCUserRegistryDocument } from '../Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';
import { PCCUserCommandIdempotencySchema, PCCUserCommandIdempotencyDocument } from '../Schemas/PCCUserCommandIdempotency.schema.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
import { PCCUserAccessProfileSchema, PCCUserAccessProfileDocument } from '../Schemas/PCCUserAccessProfile.schema.js';
import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { AccountControlStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { AccessScope, ActorContext, AuthorityCeiling, UserId, PermissionGrant, PCC_USER_CAPABILITY_PERMISSION_MAP } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';

const COMMAND_NAME = 'PCC_USER_REGISTER';
const RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function idempotencyConflict(): Error {
  const error = new Error('Idempotency key was already used with a different PCC user registration request.');
  Object.assign(error, { code: 'PCC_USERS_IDEMPOTENCY_CONFLICT' });
  return error;
}

function registryRecord(record: any): PCCUserRegistryRecord {
  return {
    userId: record.userId, schemaVersion: record.schemaVersion, revision: record.revision,
    provisioningState: record.provisioningState, lastEventId: record.lastEventId,
  };
}

@Injectable()
export class MongoPCCUserProvisioningRepository implements PCCUserProvisioningRepository {
  constructor(
    @InjectModel(PCCUserRegistrySchema.name) private readonly registry: Model<PCCUserRegistryDocument>,
    @InjectModel(PCCUserEventSchema.name) private readonly events: Model<PCCUserEventDocument>,
    @InjectModel(PCCUserCommandIdempotencySchema.name) private readonly idempotency: Model<PCCUserCommandIdempotencyDocument>,
    @InjectModel(PCCUserAccessProfileSchema.name) private readonly profiles: Model<PCCUserAccessProfileDocument>,
  ) {}

  async registerUser(userId: string, actorId: string, initialStatus: AccountControlStatus, requestedKey?: string): Promise<PCCUserRegistryRecord> {
    if (this.registry.db !== this.events.db || this.registry.db !== this.idempotency.db || this.registry.db !== this.profiles.db) {
      throw new Error('PCCUsers registry, event and idempotency models must use the same MongoDB connection.');
    }

    const idempotencyKey = requestedKey === undefined ? `register-user:${userId}` : requestedKey.trim();
    if (idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      throw new Error('PCCUsers idempotency key must contain between 8 and 200 characters.');
    }
    const requestFingerprint = createHash('sha256')
      .update(JSON.stringify({ commandName: COMMAND_NAME, userId, actorId, initialStatus }))
      .digest('hex');
    const keyFilter = { commandName: COMMAND_NAME, idempotencyKey };

    const replay = await this.idempotency.findOne({ ...keyFilter, expiresAt: { $gt: new Date() } }).lean().exec();
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) throw idempotencyConflict();
      if (!(await this.profiles.exists({ userId }))) throw new Error('PCC user registration receipt exists without its access profile; reconciliation is required.');
      return registryRecord(replay.result);
    }

    const eventId = `pcc-user:registered:${userId}:v1`;
    const profileActor = new ActorContext(
      UserId.create(actorId),
      AuthorityCeiling.create({ maxRoleRank: 0, maxLevelRank: 0, mayProvisionUserAccessProfile: true, permissionGrants:[PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayProvisionUserAccessProfile.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'})], scopes: [AccessScope.create('PLATFORM', 'users')] }),
      new Date(),
    );
    const accessProfile = UserAccessProfile.create(userId, profileActor, initialStatus);
    const session = await this.registry.db.startSession();
    let result: PCCUserRegistryRecord | undefined;
    try {
      await session.withTransaction(async () => {
        const now = new Date();
        await this.idempotency.deleteOne({ ...keyFilter, expiresAt: { $lte: now } }, { session }).exec();
        const existingReceipt = await this.idempotency.findOne({ ...keyFilter, expiresAt: { $gt: now } }).session(session).lean().exec();
        if (existingReceipt) {
          if (existingReceipt.requestFingerprint !== requestFingerprint) throw idempotencyConflict();
          if (!(await this.profiles.findOne({ userId }).session(session).lean().exec())) throw new Error('PCC user registration receipt exists without its access profile; reconciliation is required.');
          result = registryRecord(existingReceipt.result);
          return;
        }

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

        const record = await this.registry.findOne({ userId }).session(session).lean().exec();
        if (!record) throw new Error('PCC user provisioning record was not persisted.');
        result = registryRecord(record);

        const existingProfile = await this.profiles.findOne({ userId }).session(session).lean().exec();
        if (!existingProfile) {
          const profileSnapshot = accessProfile.toSnapshot();
          const profileInsert = await this.profiles.updateOne(
            { userId },
            { $setOnInsert: PCCUsersMongoMapper.toPersistence(profileSnapshot) },
            { upsert: true, session },
          ).exec();
          if (profileInsert.upsertedCount !== 1) throw new Error('PCC user access profile was not provisioned.');
          await this.events.insertMany(accessProfile.peekDomainEvents().map(event => PCCUsersMongoMapper.toEventRecord({
            eventId: event.eventId,
            aggregateType: 'USER_ACCESS_PROFILE',
            aggregateId: userId,
            eventType: event.eventName,
            eventVersion: event.eventVersion,
            aggregateVersion: event.aggregateVersion,
            actorId,
            occurredAt: event.occurredAt,
            payload: event.payload,
          })), { session, ordered: true });
        }

        await this.idempotency.insertMany([{
          ...keyFilter,
          requestFingerprint,
          result: PCCUsersMongoMapper.toPersistence(result),
          expiresAt: new Date(Date.now() + RECEIPT_RETENTION_MS),
        }], { session, ordered: true });
      }, {
        readPreference: 'primary',
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });
    } catch (error) {
      // A concurrent request may win the unique idempotency-key race. Resolve
      // only from its committed receipt; never treat an absent receipt as success.
      const committedReceipt = await this.idempotency.findOne({ ...keyFilter, expiresAt: { $gt: new Date() } }).lean().exec().catch(() => null);
      if (committedReceipt) {
        if (committedReceipt.requestFingerprint !== requestFingerprint) throw idempotencyConflict();
        return registryRecord(committedReceipt.result);
      }
      throw error;
    } finally {
      await session.endSession();
    }

    if (!result) throw new Error('PCC user registration completed without an idempotency result.');
    return result;
  }

  async findByUserId(userId: string): Promise<PCCUserRegistryRecord | null> {
    const record = await this.registry.findOne({ userId }).lean().exec();
    return record ? registryRecord(record) : null;
  }

  async hasAccessProfile(userId: string): Promise<boolean> {
    return Boolean(await this.profiles.findOne({ userId }).read('primary').select({ _id: 1 }).lean().exec());
  }

  async getAccountControlProfile(userId: string): Promise<{ status: AccountControlStatus; version: number } | null> {
    const profile = await this.profiles.findOne({ userId }).read('primary').select({ status: 1, version: 1 }).maxTimeMS(3000).lean().exec();
    if (!profile) return null;
    if (!Object.values(AccountControlStatus).includes(profile.status as AccountControlStatus) ||
        !Number.isInteger(profile.version) || profile.version < 1) {
      throw new Error('PCC user account-control profile is malformed.');
    }
    return { status: profile.status as AccountControlStatus, version: profile.version };
  }
}
