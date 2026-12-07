import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserAccessProfileRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserAccessProfileSchema, PCCUserAccessProfileDocument } from '../Schemas/PCCUserAccessProfile.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
import { PCCUserCommandContext, PCCUserCommandCommitResult } from '../../Application/Ports/PCCUserCommandIdempotency.port.js';

@Injectable()
export class MongoUserAccessProfileRepository implements UserAccessProfileRepository {
  constructor(
    @InjectModel(PCCUserAccessProfileSchema.name) private readonly model: Model<PCCUserAccessProfileDocument>,
    private readonly committer: MongoPCCUsersAggregateCommitter,
  ) {}

  async findByUserId(id: UserId): Promise<UserAccessProfile | null> {
    const doc = await this.model.findOne({ userId: id.getValue() }).lean().exec();
    if (!doc) return null;
    const mapped = PCCUsersMongoMapper.fromPersistence<any>(doc);
    return UserAccessProfile.restore({
      userId: mapped.userId, status: mapped.status as never, roles: mapped.roles as never,
      levels: mapped.levels as never, permissions: mapped.permissions as never, version: mapped.version,
    });
  }

  async save(profile: UserAccessProfile, expectedVersion?: number): Promise<void> {
    await this.persist(profile, expectedVersion);
  }

  async saveIdempotent(profile: UserAccessProfile, expectedVersion: number, context: PCCUserCommandContext): Promise<PCCUserCommandCommitResult> {
    return this.persist(profile, expectedVersion, context);
  }

  private async persist(profile: UserAccessProfile, expectedVersion?: number, idempotency?: PCCUserCommandContext): Promise<PCCUserCommandCommitResult> {
    const snapshot = profile.toSnapshot();
    const expected = expectedVersion ?? 0;
    return this.committer.commit({
      stateModel: this.model, aggregate: profile, aggregateType: 'USER_ACCESS_PROFILE',
      aggregateId: snapshot.userId, snapshot: snapshot as Record<string, unknown>,
      filter: expected === 0
        ? { userId: snapshot.userId, $or: [{ version: 0 }, { version: { $exists: false } }] }
        : { userId: snapshot.userId, version: expected },
      expectedVersion: expected, upsert: expected === 0,
      conflictCode: 'PCC_USERS_CONCURRENCY_CONFLICT',
      conflictMessage: 'User access profile changed concurrently; reload before retrying.',
      ...(idempotency ? { idempotency } : {}),
    });
  }
}
