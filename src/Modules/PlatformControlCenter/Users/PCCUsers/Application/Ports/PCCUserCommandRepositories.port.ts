import {
  UserAccessProfileRepository,
  RoleDefinitionRepository,
  AccessPolicyRepository,
} from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { UserAccessProfile, RoleDefinition, AccessPolicy } from '../../Domain/Entities/PCCUsers.entities.js';
import { UserId, RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserCommandContext, PCCUserCommandCommitResult } from './PCCUserCommandIdempotency.port.js';

export interface PCCUserAccessProfileCommandRepository extends UserAccessProfileRepository {
  saveIdempotent(profile: UserAccessProfile, expectedVersion: number, context: PCCUserCommandContext): Promise<PCCUserCommandCommitResult>;
}

export interface PCCUserRoleDefinitionCommandRepository extends RoleDefinitionRepository {
  saveIdempotent(role: RoleDefinition, expectedVersion: number, context: PCCUserCommandContext): Promise<PCCUserCommandCommitResult>;
}

export interface PCCUserAccessPolicyCommandRepository extends AccessPolicyRepository {
  saveIdempotent(policy: AccessPolicy, expectedVersion: number, context: PCCUserCommandContext): Promise<PCCUserCommandCommitResult>;
}
