
import { DomainEvent } from '../Shared/DomainCore.js';
import { AccountControlStatus } from '../Enums/PCCUsers.enums.js';
import { AccessScope } from '../ValueObjects/PCCUsers.value-objects.js';

export class AccountControlStatusChangedEvent extends DomainEvent {
  readonly eventName='pcc.users.account-control-status-changed'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly previous:AccountControlStatus,readonly current:AccountControlStatus,readonly actorId:string,readonly reason:string){super(id,v,{previous,current,actorId,reason});}
}
export class UserRoleAssignedEvent extends DomainEvent {
  readonly eventName='pcc.users.role-assigned'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly roleId:string,readonly actorId:string){super(id,v,{roleId,actorId});}
}
export class UserLevelAssignedEvent extends DomainEvent {
  readonly eventName='pcc.users.level-assigned'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly roleId:string,readonly levelId:string,readonly actorId:string){super(id,v,{roleId,levelId,actorId});}
}
export class UserPermissionGrantedEvent extends DomainEvent {
  readonly eventName='pcc.users.permission-granted'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly permissionCode:string,readonly scope:AccessScope,readonly actorId:string){super(id,v,{permissionCode,scope:{type:scope.type,resource:scope.resource,resourceId:scope.resourceId},actorId});}
}
export class UserRoleRevokedEvent extends DomainEvent {
  readonly eventName='pcc.users.role-revoked'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly roleId:string,readonly actorId:string){super(id,v,{roleId,actorId});}
}
export class UserLevelRevokedEvent extends DomainEvent {
  readonly eventName='pcc.users.level-revoked'; readonly eventVersion=1;
  constructor(id:string,v:number,readonly roleId:string,readonly levelId:string,readonly actorId:string){super(id,v,{roleId,levelId,actorId});}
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
  constructor(id:string,v:number,readonly policyId:string){super(id,v,{policyId});}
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
