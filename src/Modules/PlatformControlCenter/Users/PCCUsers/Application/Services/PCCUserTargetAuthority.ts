import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { AuthorityHierarchyValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { LevelDefinitionRepository, RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { ActorContext, LevelId, RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { AssignmentStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';

/** Resolves every active/scheduled target authority definition before mutation. Missing definitions fail closed in the domain validator. */
export async function assertTargetAuthorityHierarchy(
  actor: ActorContext,
  profile: UserAccessProfile,
  roles: RoleDefinitionRepository,
  levels: LevelDefinitionRepository,
): Promise<void> {
  if (actor.isActingOn(profile.userId)) {
    domainError('PCC_USERS_SELF_ESCALATION', PCCUsersErrorReason.SELF_ESCALATION, 'Self-escalation is forbidden.');
  }
  const roleAssignments = profile.getRoleAssignments().filter(item =>
    item.status === AssignmentStatus.ACTIVE || item.status === AssignmentStatus.SCHEDULED,
  );
  const levelAssignments = profile.getLevelAssignments().filter(item =>
    item.status === AssignmentStatus.ACTIVE || item.status === AssignmentStatus.SCHEDULED,
  );
  const roleIds = [...new Set([
    ...roleAssignments.map(item => item.roleId),
    ...levelAssignments.map(item => item.roleId),
  ])];
  const levelIds = [...new Set(levelAssignments.map(item => item.levelId))];
  const [roleDefinitions, levelDefinitions] = await Promise.all([
    Promise.all(roleIds.map(id => roles.findById(RoleId.create(id)))),
    Promise.all(levelIds.map(id => levels.findById(LevelId.create(id)))),
  ]);
  new AuthorityHierarchyValidator().assertCanManageTarget(actor, profile, roleDefinitions, levelDefinitions);
}
