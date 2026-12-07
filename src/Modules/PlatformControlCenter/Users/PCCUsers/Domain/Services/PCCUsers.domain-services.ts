
import { AccessDecision, AccountControlStatus, PermissionEffect, AccessPolicyStatus } from '../Enums/PCCUsers.enums.js';
import { AccessPolicy, DelegationGrant } from '../Entities/PCCUsers.entities.js';
import { AccessScope } from '../ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';

export interface AccessEvaluationContext {
  userId:string;roleIds:readonly string[];permissionCode:string;resource:string;scope:AccessScope;
  accountStatus:AccountControlStatus;attributes?:Readonly<Record<string,string|number|boolean>>;
}
export interface AccessEvaluationResult {decision:AccessDecision;reason:string;policyId?:string;}
export class AuthorizationEvaluator {
  evaluate(c:AccessEvaluationContext,policies:readonly AccessPolicy[]):AccessEvaluationResult {
    if(c.accountStatus!==AccountControlStatus.ACTIVE)return {decision:AccessDecision.DENY,reason:'ACCOUNT_NOT_ACTIVE'};
    const ordered=[...policies].filter(p=>p.getStatus()===AccessPolicyStatus.ACTIVE).sort((a,b)=>b.getPriority()-a.getPriority());
    for(const p of ordered)for(const r of p.getRules()){
      const subject=(!r.subjectUserIds?.length||r.subjectUserIds.includes(c.userId))&&(!r.subjectRoles?.length||r.subjectRoles.some(x=>c.roleIds.includes(x)));
      const match=subject&&r.permissionCodes.includes(c.permissionCode)&&(r.resource==='*'||r.resource===c.resource)&&r.scopes.some(s=>s.contains(c.scope))&&Object.entries(r.conditions??{}).every(([k,v])=>c.attributes?.[k]===v);
      if(match)return {decision:r.effect===PermissionEffect.DENY?AccessDecision.DENY:AccessDecision.ALLOW,reason:'POLICY_MATCH',policyId:p.id};
    }
    return {decision:AccessDecision.DENY,reason:'NO_MATCHING_ALLOW_POLICY'};
  }
}
export class DelegationValidator {
  assertAllowed(g:DelegationGrant,actorId:string,operation:string,targetClass:string,scope:AccessScope,at=new Date()):void {
    if(!g.allows(actorId,operation,targetClass,scope,at))domainError('PCC_USERS_DELEGATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'No active delegation authorizes this operation.');
  }
}
