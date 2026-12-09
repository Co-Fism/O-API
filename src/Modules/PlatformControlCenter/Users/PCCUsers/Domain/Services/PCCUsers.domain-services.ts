
import { AccessDecision, AccountControlStatus, PermissionEffect, AccessPolicyStatus } from '../Enums/PCCUsers.enums.js';
import { AccessPolicy, DelegationGrant, LevelDefinition, RoleDefinition, UserAccessProfile } from '../Entities/PCCUsers.entities.js';
import { AccessScope, ActorContext, PermissionCode } from '../ValueObjects/PCCUsers.value-objects.js';
import { AssignmentStatus } from '../Enums/PCCUsers.enums.js';
import { domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';

export interface DirectPermissionGrant { permissionCode:string; scope:AccessScope; }
export interface AccessEvaluationContext {
  userId:string; roleIds:readonly string[]; rolePermissionCodes:readonly string[];
  directPermissions:readonly DirectPermissionGrant[];
  permissionCode:string; resource:string; scope:AccessScope;
  accountStatus:AccountControlStatus; attributes?:Readonly<Record<string,string|number|boolean>>;
}
export interface AccessEvaluationResult {decision:AccessDecision;reason:string;policyId?:string;}

export class AuthorizationEvaluator {
  evaluate(c:AccessEvaluationContext,policies:readonly AccessPolicy[]):AccessEvaluationResult {
    if(c.accountStatus!==AccountControlStatus.ACTIVE)return {decision:AccessDecision.DENY,reason:'ACCOUNT_NOT_ACTIVE'};
    const ordered=[...policies].filter(p=>p.getStatus()===AccessPolicyStatus.ACTIVE).sort((a,b)=>b.getPriority()-a.getPriority());
    const matches=(rule:ReturnType<AccessPolicy['getRules']>[number]):boolean=>{
      const subject=(!rule.subjectUserIds?.length||rule.subjectUserIds.includes(c.userId))&&(!rule.subjectRoles?.length||rule.subjectRoles.some(x=>c.roleIds.includes(x)));
      return subject&&rule.permissionCodes.includes(c.permissionCode)&&(rule.resource==='*'||rule.resource===c.resource)&&rule.scopes.some(s=>s.contains(c.scope))&&Object.entries(rule.conditions??{}).every(([k,v])=>c.attributes?.[k]===v);
    };
    // Explicit deny always wins, independent of policy ordering.
    for(const policy of ordered)for(const rule of policy.getRules())if(rule.effect===PermissionEffect.DENY&&matches(rule)){
      return {decision:AccessDecision.DENY,reason:'EXPLICIT_POLICY_DENY',policyId:policy.id};
    }
    const policyAllow=ordered.some(policy=>policy.getRules().some(rule=>rule.effect===PermissionEffect.ALLOW&&matches(rule)));
    const roleGrant=c.rolePermissionCodes.includes(c.permissionCode);
    const directGrant=c.directPermissions.some(grant=>grant.permissionCode===c.permissionCode&&grant.scope.contains(c.scope));
    if(policyAllow||roleGrant||directGrant)return {decision:AccessDecision.ALLOW,reason:policyAllow?'POLICY_ALLOW':roleGrant?'ROLE_PERMISSION':'DIRECT_PERMISSION'};
    return {decision:AccessDecision.DENY,reason:'NO_GRANT_OR_ALLOW_POLICY'};
  }
}

export class DelegationValidator {
  assertAllowed(g:DelegationGrant,actorId:string,operation:string,targetClass:string,scope:AccessScope,at=new Date()):void {
    if(!g.allows(actorId,operation,targetClass,scope,at))domainError('PCC_USERS_DELEGATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'No active delegation authorizes this operation.');
  }
}

/** A trusted catalog is the only source allowed to authorize assignable permission codes. */
export interface PermissionCatalogPort { findActive(code:string):Promise<{code:string;delegable:boolean;risk:string}|null>; }
export class PermissionCatalogValidator {
  constructor(private readonly catalog:PermissionCatalogPort) {}
  async assertKnown(code:PermissionCode):Promise<void>{const definition=await this.catalog.findActive(code.getValue());if(!definition||definition.code!==code.getValue())domainError('PCC_USERS_PERMISSION_UNKNOWN',PCCUsersErrorReason.INVALID_VALUE,'Permission is unknown or inactive.');}
  async assertAssignable(code:PermissionCode):Promise<void> {
    const definition=await this.catalog.findActive(code.getValue());
    if(!definition||definition.code!==code.getValue()||!definition.delegable||definition.risk==='CRITICAL')domainError('PCC_USERS_PERMISSION_NOT_ASSIGNABLE',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Permission is unknown, inactive or non-delegable.');
  }
  async assertAllAssignable(codes:readonly PermissionCode[]):Promise<void>{
    const unique=[...new Map(codes.map(code=>[code.getValue(),code])).values()];
    for(const code of unique)await this.assertAssignable(code);
  }
}


/**
 * Enforces strict hierarchical administration over a target's already assigned
 * Role/Level authority. The actor must be strictly above the target's highest
 * active or scheduled authority tuple; equality is intentionally insufficient.
 */
export class AuthorityHierarchyValidator {
  assertCanManageTarget(
    actor: ActorContext,
    profile: UserAccessProfile,
    roleDefinitions: readonly (RoleDefinition | null)[],
    levelDefinitions: readonly (LevelDefinition | null)[],
  ): void {
    const activeRoles = profile.getRoleAssignments().filter(item =>
      item.status === AssignmentStatus.ACTIVE || item.status === AssignmentStatus.SCHEDULED,
    );
    const activeLevels = profile.getLevelAssignments().filter(item =>
      item.status === AssignmentStatus.ACTIVE || item.status === AssignmentStatus.SCHEDULED,
    );
    const rolesById = new Map(roleDefinitions.filter((item): item is RoleDefinition => item !== null).map(item => [item.id.getValue(), item]));
    const levelsById = new Map(levelDefinitions.filter((item): item is LevelDefinition => item !== null).map(item => [item.id.getValue(), item]));

    const roleRanks = new Map<string, { roleRank: number; levelRank: number }>();
    for (const assignment of activeRoles) {
      const role = rolesById.get(assignment.roleId);
      if (!role || !role.isActive()) {
        domainError('PCC_USERS_TARGET_AUTHORITY_UNRESOLVED', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Target Role authority cannot be resolved; hierarchy checks fail closed.');
      }
      const current = roleRanks.get(assignment.roleId) ?? { roleRank: role.getRank(), levelRank: 0 };
      current.roleRank = role.getRank();
      roleRanks.set(assignment.roleId, current);
    }

    for (const assignment of activeLevels) {
      const role = rolesById.get(assignment.roleId);
      const level = levelsById.get(assignment.levelId);
      const roleAssignment = activeRoles.find(item =>
        item.roleId === assignment.roleId && item.period.contains(assignment.period),
      );
      if (!role || !level || !role.isActive() || !level.isActive()
        || level.getRoleKey() !== role.getKey() || !roleAssignment) {
        domainError('PCC_USERS_TARGET_AUTHORITY_UNRESOLVED', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Target Level authority is inconsistent or unresolved; hierarchy checks fail closed.');
      }
      const current = roleRanks.get(assignment.roleId);
      if (!current) {
        domainError('PCC_USERS_TARGET_AUTHORITY_UNRESOLVED', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Target Level has no valid Role authority.');
      }
      current.levelRank = Math.max(current.levelRank, level.getRank());
    }

    let targetRoleRank = 0;
    let targetLevelRank = 0;
    for (const authority of roleRanks.values()) {
      if (authority.roleRank > targetRoleRank
        || (authority.roleRank === targetRoleRank && authority.levelRank > targetLevelRank)) {
        targetRoleRank = authority.roleRank;
        targetLevelRank = authority.levelRank;
      }
    }

    const actorRoleRank = actor.authority.maxRoleRank;
    const actorLevelRank = actor.authority.maxLevelRank;
    const strictlyAbove = actorRoleRank > targetRoleRank
      || (actorRoleRank === targetRoleRank && actorLevelRank > targetLevelRank);
    if (!strictlyAbove) {
      domainError('PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Actor must have strictly higher authority than the target to change the target access profile.');
    }
  }
}
