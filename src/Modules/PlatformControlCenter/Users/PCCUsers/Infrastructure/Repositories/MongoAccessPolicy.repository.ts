import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AccessPolicyRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { AccessPolicy } from '../../Domain/Entities/PCCUsers.entities.js';
import { AccessPolicyStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCAccessPolicySchema, PCCAccessPolicyDocument } from '../Schemas/PCCAccessPolicy.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
import { PCCUserCommandContext, PCCUserCommandCommitResult } from '../../Application/Ports/PCCUserCommandIdempotency.port.js';

@Injectable()
export class MongoAccessPolicyRepository implements AccessPolicyRepository {
  constructor(
    @InjectModel(PCCAccessPolicySchema.name) private readonly model: Model<PCCAccessPolicyDocument>,
    private readonly committer: MongoPCCUsersAggregateCommitter,
  ) {}

  private restore(raw: any): AccessPolicy {
    const doc = PCCUsersMongoMapper.fromPersistence<any>(raw);
    return AccessPolicy.restore({
      id: doc.id, name: doc.name, priority: doc.priority, rules: doc.rules,
      status: doc.status as AccessPolicyStatus, createdBy: doc.createdBy, version: doc.version,
    });
  }

  async findById(id: string): Promise<AccessPolicy | null> {
    const doc = await this.model.findOne({ id }).lean().exec();
    return doc ? this.restore(doc) : null;
  }

  async findActive(): Promise<readonly AccessPolicy[]> {
    const docs = await this.model.find({ status: AccessPolicyStatus.ACTIVE }).sort({ priority: -1 }).lean().exec();
    return docs.map(doc => this.restore(doc));
  }

  async save(policy: AccessPolicy, expectedVersion?: number): Promise<void> {
    await this.persist(policy, expectedVersion);
  }

  async saveIdempotent(policy: AccessPolicy, expectedVersion: number, context: PCCUserCommandContext): Promise<PCCUserCommandCommitResult> {
    return this.persist(policy, expectedVersion, context);
  }

  private async persist(policy: AccessPolicy, expectedVersion?: number, idempotency?: PCCUserCommandContext): Promise<PCCUserCommandCommitResult> {
    const snapshot = policy.toSnapshot();
    const expected = expectedVersion ?? 0;
    return this.committer.commit({
      stateModel: this.model, aggregate: policy, aggregateType: 'ACCESS_POLICY',
      aggregateId: snapshot.id, snapshot: snapshot as Record<string, unknown>,
      filter: expected === 0
        ? { id: snapshot.id, $or: [{ version: 0 }, { version: { $exists: false } }] }
        : { id: snapshot.id, version: expected },
      expectedVersion: expected, upsert: expected === 0,
      conflictCode: 'PCC_USERS_POLICY_CONFLICT',
      conflictMessage: 'Access policy changed concurrently.',
      ...(idempotency ? { idempotency } : {}),
    });
  }
}
