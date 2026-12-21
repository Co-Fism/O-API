
import { DomainEvent } from '../Shared/DomainCore.js';
import { AccountControlStatus } from '../Enums/PCCUsers.enums.js';
import { AccessScope } from '../ValueObjects/PCCUsers.value-objects.js';

export class AccountControlStatusChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.account-control-status-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly previous:AccountControlStatus,readonly current:AccountControlStatus,readonly actorId:string,readonly reason:string){super(id,v,{previous,current,actorId,reason});}
}
export class UserRoleAssignedEvent extends DomainEvent {
  readonly eventName='pcc.users.role-assigned'; readonly eventVersion=2;
  constructor(id:string,v:number,readonly roleId:string,readonly actorId:string,readonly reason:string){super(id,v,{roleId,actorId,reason});}
}
export class UserLevelAssignedEvent extends DomainEvent {
  readonly eventName='pcc.users.level-assigned'; readonly eventVersion=2;
  constructor(id:string,v:number,readonly roleId:string,readonly levelId:string,readonly actorId:string,readonly reason:string){super(id,v,{roleId,levelId,actorId,reason});}
}
export class UserPermissionGrantedEvent extends DomainEvent {
  readonly eventName='pcc.users.permission-granted'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly permissionCode:string,readonly scope:AccessScope,readonly actorId:string){super(id,v,{permissionCode,scope:{type:scope.type,resource:scope.resource,resourceId:scope.resourceId},actorId});}
}
export class UserRoleRevokedEvent extends DomainEvent {
  readonly eventName='pcc.users.role-revoked'; readonly eventVersion=2;
  constructor(id:string,v:number,readonly roleId:string,readonly actorId:string,readonly reason:string){super(id,v,{roleId,actorId,reason});}
}
export class UserLevelRevokedEvent extends DomainEvent {
  readonly eventName='pcc.users.level-revoked'; readonly eventVersion=2;
  constructor(id:string,v:number,readonly roleId:string,readonly levelId:string,readonly actorId:string,readonly reason:string){super(id,v,{roleId,levelId,actorId,reason});}
}
export class UserPermissionRevokedEvent extends DomainEvent {
  readonly eventName='pcc.users.permission-revoked'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly permissionCode:string,readonly actorId:string){super(id,v,{permissionCode,actorId});}
}
export class DelegationRevokedEvent extends DomainEvent {
  readonly eventName='pcc.users.delegation-revoked'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly grantorId:string,readonly actorId:string){super(id,v,{grantorId,actorId});}
}
export class AccessPolicyDisabledEvent extends DomainEvent {
  readonly eventName='pcc.users.access-policy-disabled'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly policyId:string,readonly actorId:string){super(id,v,{policyId,actorId});}
}
export class DelegationGrantedEvent extends DomainEvent {
  readonly eventName='pcc.users.delegation-granted'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly grantorId:string,readonly granteeId:string,readonly operations:readonly string[]){super(id,v,{grantorId,granteeId,operations:[...operations]});}
}
export class AccessPolicyActivatedEvent extends DomainEvent {
  readonly eventName='pcc.users.access-policy-activated'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly policyId:string,readonly actorId:string){super(id,v,{policyId,actorId});}
}
export class AccessChangeRequestedEvent extends DomainEvent {
  readonly eventName='pcc.users.access-change-requested'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly requesterId:string,readonly targetId:string,readonly changeType:string){super(id,v,{requesterId,targetId,changeType});}
}
export class AccessChangeApprovedEvent extends DomainEvent {
  readonly eventName='pcc.users.access-change-approved'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly approverId:string,readonly approvalCount:number){super(id,v,{approverId,approvalCount});}
}

export class RoleDefinitionChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.role-definition-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly actorId:string,readonly changedFields:readonly string[]){super(id,v,{actorId,changedFields:[...changedFields]});}
}
export class RoleDefinitionDeactivatedEvent extends DomainEvent {
  readonly eventName='pcc.users.role-definition-deactivated'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly actorId:string){super(id,v,{actorId});}
}
export class LevelDefinitionChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.level-definition-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly actorId:string,readonly previousRank:number,readonly currentRank:number){super(id,v,{actorId,previousRank,currentRank});}
}
export class LevelDefinitionDeactivatedEvent extends DomainEvent {
  readonly eventName='pcc.users.level-definition-deactivated'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly actorId:string){super(id,v,{actorId});}
}
export class AccessChangeDecisionRecordedEvent extends DomainEvent {
  readonly eventName='pcc.users.access-change-decision-recorded'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly approverId:string,readonly decision:'APPROVE'|'REJECT',readonly approvalCount:number,readonly reason:string){super(id,v,{approverId,decision,approvalCount,reason});}
}
export class AccessChangeRequestStatusChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.access-change-status-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly previous:string,readonly current:string,readonly actorId:string){super(id,v,{previous,current,actorId});}
}

export class AssignmentLifecycleChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.assignment-lifecycle-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly assignmentType:'ROLE'|'LEVEL'|'PERMISSION',readonly assignmentKey:string,readonly previous:string,readonly current:string,readonly actorId:string){super(id,v,{assignmentType,assignmentKey,previous,current,actorId});}
}
export class UserGroupMembershipChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.group-membership-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly userId:string,readonly action:'ADDED'|'REMOVED',readonly actorId:string){super(id,v,{userId,action,actorId});}
}

export class AggregateCreatedEvent extends DomainEvent {
  readonly eventVersion=1;
  readonly eventName:string;
  constructor(id:string,v:number,readonly aggregateType:'ROLE_DEFINITION'|'LEVEL_DEFINITION'|'PERMISSION_DEFINITION'|'USER_ACCESS_PROFILE'|'ACCESS_POLICY'|'USER_GROUP',readonly actorId='system:provisioning'){super(id,v,{aggregateType,actorId});this.eventName='pcc.users.'+aggregateType.toLowerCase().replace(/_/g,'-')+'.created';}
}

export class PermissionDefinitionDeactivatedEvent extends DomainEvent {
  readonly eventName='pcc.users.permission-definition-deactivated'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly actorId:string){super(id,v,{actorId});}
}
