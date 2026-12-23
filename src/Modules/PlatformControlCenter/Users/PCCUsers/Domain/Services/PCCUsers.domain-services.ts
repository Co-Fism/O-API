
import { AccessDecision, AccountControlStatus, AssignmentStatus, PermissionEffect, AccessPolicyStatus } from '../Enums/PCCUsers.enums.js';
import { AccessPolicy, DelegationGrant, LevelDefinition, RoleDefinition, UserAccessProfile } from '../Entities/PCCUsers.entities.js';
import { AccessScope, ActorContext, PermissionCode, PermissionGrant } from '../ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';

export interface AccessEvaluationContext {
  userId:string; roleIds:readonly string[]; permissionGrants?:readonly PermissionGrant[];
  /** Legacy unscoped inputs are accepted for migration only and never authorize. */
  rolePermissionCodes?:readonly string[]; directPermissions?:readonly {permissionCode:string;scope:AccessScope}[];
  permissionCode:string; resource:string; scope:AccessScope;
  accountStatus:AccountControlStatus; attributes?:Readonly<Record<string,string|number|boolean>>;
}
export interface AccessEvaluationResult {decision:AccessDecision;reason:string;policyId?:string;}

export class AuthorizationEvaluator {
  evaluate(c:AccessEvaluationContext,policies:readonly AccessPolicy[],at=new Date()):AccessEvaluationResult {
    if(c.accountStatus!==AccountControlStatus.ACTIVE)return {decision:AccessDecision.DENY,reason:'ACCOUNT_NOT_ACTIVE'};
    if(!c.resource||c.scope.resource!==c.resource.trim().toLowerCase())return {decision:AccessDecision.DENY,reason:'RESOURCE_SCOPE_MISMATCH'};
    const evaluationResource=c.resource.trim().toLowerCase();
    const evaluationPermission=PermissionCode.create(c.permissionCode).getValue();
    const ordered=[...policies].filter(p=>p.getStatus()===AccessPolicyStatus.ACTIVE).sort((a,b)=>b.getPriority()-a.getPriority());
    const matches=(rule:ReturnType<AccessPolicy['getRules']>[number]):boolean=>{
      const subject=(!rule.subjectUserIds?.length||rule.subjectUserIds.includes(c.userId))&&(!rule.subjectRoles?.length||rule.subjectRoles.some(x=>c.roleIds.includes(x)));
      return subject&&(rule.permissionGrants??[]).some(grant=>grant.permissionCode===evaluationPermission&&grant.scope.contains(c.scope))&&(rule.resource==='*'||rule.resource===evaluationResource)&&Object.entries(rule.conditions??{}).every(([k,v])=>c.attributes?.[k]===v);
    };
    const matchingGrants=(c.permissionGrants??[]).filter(grant=>grant.appliesTo(evaluationPermission,c.scope,at));
    if(matchingGrants.some(grant=>grant.effect===PermissionEffect.DENY))return {decision:AccessDecision.DENY,reason:'EXPLICIT_GRANT_DENY'};
    for(const policy of ordered)for(const rule of policy.getRules())if(rule.effect===PermissionEffect.DENY&&matches(rule)){
      return {decision:AccessDecision.DENY,reason:'EXPLICIT_POLICY_DENY',policyId:policy.id};
    }
    const policyAllow=ordered.some(policy=>policy.getRules().some(rule=>rule.effect===PermissionEffect.ALLOW&&matches(rule)));
    const grantAllow=matchingGrants.some(grant=>grant.effect===PermissionEffect.ALLOW);
    if(policyAllow||grantAllow)return {decision:AccessDecision.ALLOW,reason:policyAllow?'POLICY_ALLOW':matchingGrants.some(g=>g.source==='ROLE')?'ROLE_PERMISSION':'DIRECT_PERMISSION'};
    return {decision:AccessDecision.DENY,reason:'NO_GRANT_OR_ALLOW_POLICY'};
  }
}

export class DelegationValidator {
  assertAllowed(g:DelegationGrant,actorId:string,operation:string,targetClass:string,scope:AccessScope,at=new Date()):void {
    if(!g.allows(actorId,operation,targetClass,scope,at))domainError('PCC_USERS_DELEGATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'No active delegation authorizes this operation.');
  }
}

/** A trusted catalog is the only source allowed to authorize assignable permission codes. */
export interface PermissionCatalogPort { findActive(code:string):Promise<{code:string;resource:string;delegable:boolean;risk:string}|null>; }
export class PermissionCatalogValidator {
  constructor(private readonly catalog:PermissionCatalogPort) {}
  async assertKnown(code:PermissionCode,scope?:AccessScope,resource?:string):Promise<void>{const definition=await this.catalog.findActive(code.getValue());if(!definition||definition.code!==code.getValue())domainError('PCC_USERS_PERMISSION_UNKNOWN',PCCUsersErrorReason.INVALID_VALUE,'Permission is unknown or inactive.');if(scope)this.assertScopeResource(definition.resource,scope);if(resource)this.assertRuleResource(definition.resource,resource);}
  async assertAssignable(code:PermissionCode,scope:AccessScope,resource?:string):Promise<void> {
    const definition=await this.catalog.findActive(code.getValue());
    if(!definition||definition.code!==code.getValue()||!definition.delegable||definition.risk==='CRITICAL')domainError('PCC_USERS_PERMISSION_NOT_ASSIGNABLE',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Permission is unknown, inactive or non-delegable.');
    if(scope)this.assertScopeResource(definition.resource,scope);
    if(resource)this.assertRuleResource(definition.resource,resource);
  }
  private assertRuleResource(permissionResource:string,resource:string):void {
    if(resource.trim().toLowerCase()!==permissionResource)domainError('PCC_USERS_PERMISSION_SCOPE_RESOURCE_MISMATCH',PCCUsersErrorReason.INVALID_VALUE,'AccessPolicy resource and Permission Catalog resource do not match.');
  }
  private assertScopeResource(permissionResource:string,scope:AccessScope):void {
    if(!(scope instanceof AccessScope))domainError('PCC_USERS_INVALID_SCOPE',PCCUsersErrorReason.INVALID_VALUE,'Permission grants require a validated AccessScope value object.');
    if(scope.resource!==permissionResource)domainError('PCC_USERS_PERMISSION_SCOPE_RESOURCE_MISMATCH',PCCUsersErrorReason.INVALID_VALUE,'Permission resource and Scope resource do not match.');
  }
  async assertAllAssignable(grants:readonly {permissionCode:PermissionCode;scope:AccessScope}[]):Promise<void>{
    const unique=[...new Map(grants.map(grant=>[[grant.permissionCode.getValue(),grant.scope.type,grant.scope.resource,grant.scope.resourceId??''].join('|'),grant])).values()];
    for(const grant of unique)await this.assertAssignable(grant.permissionCode,grant.scope);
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

    let targetRoleRank = 0;
    let targetLevelRank = 0;
    for (const assignment of activeRoles) {
      const role = rolesById.get(assignment.roleId);
      if (!role || !role.isActive()) {
        domainError('PCC_USERS_TARGET_AUTHORITY_UNRESOLVED', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Target Role authority cannot be resolved; hierarchy checks fail closed.');
      }
      targetRoleRank = Math.max(targetRoleRank, role.getRank());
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
      targetLevelRank = Math.max(targetLevelRank, level.getRank());
    }

    // Role and Level ceilings are independent dimensions. The actor must
    // dominate both dimensions and be strictly higher in at least one.
    const actorRoleRank = actor.authority.maxRoleRank;
    const actorLevelRank = actor.authority.maxLevelRank;
    const dominatesTarget = actorRoleRank >= targetRoleRank && actorLevelRank >= targetLevelRank;
    const strictlyHigher = actorRoleRank > targetRoleRank || actorLevelRank > targetLevelRank;
    if (!dominatesTarget || !strictlyHigher) {
      domainError('PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Actor must strictly dominate both target Role and Level authority ceilings to change the target access profile.');
    }
  }
}
