import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { RoleDefinition } from '../../Domain/Entities/PCCUsers.entities.js';
import { RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { RoleKind } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCRoleDefinitionSchema, PCCRoleDefinitionDocument } from '../Schemas/PCCRoleDefinition.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
import { PCCUserCommandContext, PCCUserCommandCommitResult } from '../../Application/Ports/PCCUserCommandIdempotency.port.js';

@Injectable()
export class MongoRoleDefinitionRepository implements RoleDefinitionRepository {
  constructor(
    @InjectModel(PCCRoleDefinitionSchema.name) private readonly model: Model<PCCRoleDefinitionDocument>,
    private readonly committer: MongoPCCUsersAggregateCommitter,
  ) {}

  private restore(raw: any): RoleDefinition {
    const doc = PCCUsersMongoMapper.fromPersistence<any>(raw);
    return RoleDefinition.restore({
      id: doc.id, key: doc.key, name: doc.name, description: doc.description,
      kind: doc.kind as RoleKind, rank: doc.rank, protectedRole: doc.protectedRole,
      adminRole: doc.adminRole, assignable: doc.assignable??true, permissions: doc.permissions, permissionGrants: doc.permissionGrants??[], createdBy: doc.createdBy,
      active: doc.active, version: doc.version,
    });
  }

  async findById(id: RoleId): Promise<RoleDefinition | null> {
    const doc = await this.model.findOne({ id: id.getValue() }).lean().exec();
    return doc ? this.restore(doc) : null;
  }

  async findByKey(key: string): Promise<RoleDefinition | null> {
    const doc = await this.model.findOne({ key: key.trim().toLowerCase() }).lean().exec();
    return doc ? this.restore(doc) : null;
  }

  async listActive(): Promise<readonly RoleDefinition[]> {
    const docs = await this.model.find({ active: true }).lean().exec();
    return docs.map(doc => this.restore(doc));
  }

  async save(role: RoleDefinition, expectedVersion?: number): Promise<void> {
    await this.persist(role, expectedVersion);
  }

  async saveIdempotent(role: RoleDefinition, expectedVersion: number, context: PCCUserCommandContext): Promise<PCCUserCommandCommitResult> {
    return this.persist(role, expectedVersion, context);
  }

  private async persist(role: RoleDefinition, expectedVersion?: number, idempotency?: PCCUserCommandContext): Promise<PCCUserCommandCommitResult> {
    const snapshot = role.toSnapshot();
    const expected = expectedVersion ?? 0;
    return this.committer.commit({
      stateModel: this.model, aggregate: role, aggregateType: 'ROLE_DEFINITION',
      aggregateId: snapshot.id, snapshot: snapshot as Record<string, unknown>,
      filter: expected === 0
        ? { id: snapshot.id, $or: [{ version: 0 }, { version: { $exists: false } }] }
        : { id: snapshot.id, version: expected },
      expectedVersion: expected, upsert: expected === 0,
      conflictCode: 'PCC_USERS_ROLE_CONCURRENCY_CONFLICT',
      conflictMessage: 'Role definition changed concurrently.',
      ...(idempotency ? { idempotency } : {}),
    });
  }
}
