import { ValueObject, domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';
import { SystemClock } from '../../../../../../Shared/Time/Clock.js';
import { PermissionEffect } from '../Enums/PCCUsers.enums.js';

export class UserId extends ValueObject {
  private constructor(private readonly value:string){super();}
  static create(value:string):UserId{const v=value?.trim();if(!v||v.length>128)domainError('PCC_USERS_INVALID_USER_ID',PCCUsersErrorReason.INVALID_IDENTIFIER,'Invalid user identifier.');return new UserId(v);}
  getValue():string{return this.value;} protected components():readonly unknown[]{return [this.value];}
}
export class RoleId extends ValueObject {
  private constructor(private readonly value:string){super();}
  static create(value:string):RoleId{const v=value?.trim();if(!v||v.length>128)domainError('PCC_USERS_INVALID_ROLE_ID',PCCUsersErrorReason.INVALID_IDENTIFIER,'Invalid role identifier.');return new RoleId(v);}
  getValue():string{return this.value;} protected components():readonly unknown[]{return [this.value];}
}
export class LevelId extends ValueObject {
  private constructor(private readonly value:string){super();}
  static create(value:string):LevelId{const v=value?.trim();if(!v||v.length>128)domainError('PCC_USERS_INVALID_LEVEL_ID',PCCUsersErrorReason.INVALID_IDENTIFIER,'Invalid level identifier.');return new LevelId(v);}
  getValue():string{return this.value;} protected components():readonly unknown[]{return [this.value];}
}
export class PermissionCode extends ValueObject {
  private constructor(private readonly value:string){super();}
  static create(value:string):PermissionCode{const v=value?.trim().toLowerCase();if(!v||v.length>160||!/^[a-z0-9][a-z0-9._:-]*$/.test(v))domainError('PCC_USERS_INVALID_PERMISSION_CODE',PCCUsersErrorReason.INVALID_VALUE,'Invalid permission code.');return new PermissionCode(v);}
  getValue():string{return this.value;} protected components():readonly unknown[]{return [this.value];}
}

export type AccessScopeType='PLATFORM'|'TENANT'|'RESOURCE'|'SELF'|'OWNED_RESOURCES';

/**
 * A scope is a bounded resource boundary, not a permission by itself.
 * PLATFORM scopes may be global or restricted to one resource family.
 * Non-platform scopes never widen across scope types.
 */
export class AccessScope extends ValueObject {
  private constructor(readonly type:AccessScopeType,readonly resource:string,readonly resourceId:string|null){super();}
  static create(type:AccessScopeType,resource='*',resourceId:string|null=null):AccessScope{
    if(!['PLATFORM','TENANT','RESOURCE','SELF','OWNED_RESOURCES'].includes(type))domainError('PCC_USERS_INVALID_SCOPE',PCCUsersErrorReason.INVALID_VALUE,'Unsupported access scope type.');
    const r=resource?.trim().toLowerCase(),id=resourceId?.trim()||null;
    if(!r||r.length>120||(id&&id.length>128))domainError('PCC_USERS_INVALID_SCOPE',PCCUsersErrorReason.INVALID_VALUE,'Invalid access scope.');
    if((type==='TENANT'||type==='RESOURCE')&&!id)domainError('PCC_USERS_INVALID_SCOPE',PCCUsersErrorReason.INVALID_VALUE,'Tenant and resource scopes require a resource identifier.');
    if((type==='PLATFORM'||type==='SELF'||type==='OWNED_RESOURCES')&&id)domainError('PCC_USERS_INVALID_SCOPE',PCCUsersErrorReason.INVALID_VALUE,'This scope type cannot carry a resource identifier.');
    return new AccessScope(type,r,id);
  }
  contains(other:AccessScope):boolean{
    if(this.type==='PLATFORM')return (this.resource==='*'||this.resource===other.resource);
    if(this.type!==other.type)return false;
    const resourceMatches=this.resource==='*'||this.resource===other.resource;
    const idMatches=this.resourceId===null||this.resourceId===other.resourceId;
    return resourceMatches&&idMatches;
  }
  protected components():readonly unknown[]{return [this.type,this.resource,this.resourceId];}
}
export class ChangeReason extends ValueObject {
  private constructor(private readonly value:string){super();}
  static create(value:string):ChangeReason{const v=value?.trim();if(!v||v.length<3||v.length>1000)domainError('PCC_USERS_INVALID_REASON',PCCUsersErrorReason.INVALID_VALUE,'A reason between 3 and 1000 characters is required.');return new ChangeReason(v);}
  getValue():string{return this.value;} protected components():readonly unknown[]{return [this.value];}
}
export class AssignmentPeriod extends ValueObject {
  private readonly startTimestamp:number;
  private readonly endTimestamp:number|null;
  private constructor(startTimestamp:number,endTimestamp:number|null){super();this.startTimestamp=startTimestamp;this.endTimestamp=endTimestamp;}
  static create(start=new SystemClock().now(),end:Date|null=null):AssignmentPeriod{
    const s=new Date(start).getTime(),e=end?new Date(end).getTime():null;
    if(!Number.isFinite(s)||(e!==null&&(!Number.isFinite(e)||e<=s)))domainError('PCC_USERS_INVALID_PERIOD',PCCUsersErrorReason.INVALID_VALUE,'Invalid assignment period.');
    return new AssignmentPeriod(s,e);
  }
  get startsAt():Date{return new Date(this.startTimestamp);}
  get endsAt():Date|null{return this.endTimestamp===null?null:new Date(this.endTimestamp);}
  isActive(at=new SystemClock().now()):boolean{const timestamp=at.getTime();return Number.isFinite(timestamp)&&this.startTimestamp<=timestamp&&(this.endTimestamp===null||timestamp<this.endTimestamp);}
  overlaps(other:AssignmentPeriod):boolean{const thisEnd=this.endTimestamp??Number.POSITIVE_INFINITY,otherEnd=other.endTimestamp??Number.POSITIVE_INFINITY;return this.startTimestamp<otherEnd&&other.startTimestamp<thisEnd;}
  contains(other:AssignmentPeriod):boolean{return this.startTimestamp<=other.startTimestamp&&(this.endTimestamp===null||(other.endTimestamp!==null&&other.endTimestamp<=this.endTimestamp));}
  protected components():readonly unknown[]{return [this.startTimestamp,this.endTimestamp];}
}
export type PermissionGrantSource='ROLE'|'DIRECT'|'DELEGATION'|'GROUP'|'POLICY';

/** A permission is executable only as an explicit permission/scope pair. */
export class PermissionGrant extends ValueObject {
  private constructor(
    readonly permissionCode:PermissionCode,
    readonly scope:AccessScope,
    readonly effect:PermissionEffect,
    readonly source:PermissionGrantSource,
    readonly validity:AssignmentPeriod|null,
  ){super();}
  static create(p:{permissionCode:string|PermissionCode;scope:AccessScope;effect?:PermissionEffect;source:PermissionGrantSource;validity?:AssignmentPeriod|null}):PermissionGrant {
    const code=p.permissionCode instanceof PermissionCode?p.permissionCode:PermissionCode.create(p.permissionCode);
    if(!(p.scope instanceof AccessScope)||!['ROLE','DIRECT','DELEGATION','GROUP','POLICY'].includes(p.source)||(p.validity!==undefined&&p.validity!==null&&!(p.validity instanceof AssignmentPeriod)))domainError('PCC_USERS_INVALID_PERMISSION_GRANT',PCCUsersErrorReason.INVALID_VALUE,'Permission grants require a valid AccessScope, source and assignment period.');
    const effect=p.effect??PermissionEffect.ALLOW;
    if(!Object.values(PermissionEffect).includes(effect))domainError('PCC_USERS_INVALID_PERMISSION_GRANT',PCCUsersErrorReason.INVALID_VALUE,'Permission grant effect is invalid.');
    return new PermissionGrant(code,p.scope,effect,p.source,p.validity??null);
  }
  appliesTo(code:string,scope:AccessScope,at=new SystemClock().now()):boolean {
    return this.permissionCode.getValue()===PermissionCode.create(code).getValue()
      &&this.scope.contains(scope)&&(!this.validity||this.validity.isActive(at));
  }
  toSnapshot():{permissionCode:string;scope:{type:AccessScopeType;resource:string;resourceId:string|null};effect:PermissionEffect;source:PermissionGrantSource;validity:{startsAt:Date;endsAt:Date|null}|null} {
    return {permissionCode:this.permissionCode.getValue(),scope:{type:this.scope.type,resource:this.scope.resource,resourceId:this.scope.resourceId},effect:this.effect,source:this.source,validity:this.validity?{startsAt:this.validity.startsAt,endsAt:this.validity.endsAt}:null};
  }
  protected components():readonly unknown[]{return [this.permissionCode.getValue(),this.scope.type,this.scope.resource,this.scope.resourceId,this.effect,this.source,this.validity?.startsAt.getTime()??null,this.validity?.endsAt?.getTime()??null];}
}

export const PCC_USER_CAPABILITY_PERMISSION_MAP:Readonly<Record<keyof AuthorityCapabilities,{code:string;resource:string}>>=Object.freeze({
  mayChangeAccountStatus:{code:'pcc.users.account-status.change',resource:'users'},
  mayAssignRoles:{code:'pcc.users.roles.assign',resource:'users'},
  mayAssignLevels:{code:'pcc.users.levels.assign',resource:'users'},
  mayGrantPermissions:{code:'pcc.users.permissions.grant',resource:'users'},
  mayRevokeAccess:{code:'pcc.users.access.revoke',resource:'users'},
  mayManageRoleDefinitions:{code:'pcc.users.role-definitions.manage',resource:'roles'},
  mayManageLevelDefinitions:{code:'pcc.users.level-definitions.manage',resource:'levels'},
  mayAppointAdmins:{code:'pcc.users.admin.appoint',resource:'users'},
  mayManageAdminLevels:{code:'pcc.users.admin-levels.manage',resource:'levels'},
  mayManageAccessPolicies:{code:'pcc.users.access-policies.manage',resource:'access-policies'},
  mayManageDelegations:{code:'pcc.users.delegations.manage',resource:'delegations'},
  mayApproveAccessChanges:{code:'pcc.users.access-changes.approve',resource:'users'},
  mayManageUserGroups:{code:'pcc.users.groups.manage',resource:'user-groups'},
  mayManagePermissionCatalog:{code:'pcc.users.permission-catalog.manage',resource:'permissions'},
  mayCreateCustomRoles:{code:'pcc.users.custom-roles.create',resource:'roles'},
  mayCreateCustomLevels:{code:'pcc.users.custom-levels.create',resource:'levels'},
  mayManageSystemPermissions:{code:'pcc.users.system-permissions.manage',resource:'permissions'},
  mayProvisionUserAccessProfile:{code:'pcc.users.access-profiles.provision',resource:'users'},
});
export const PCC_SCOPE_MANAGEMENT_PERMISSION_RESOURCES:Readonly<Record<string,string>>=Object.freeze({
  'pcc.users.scope.manage.users':'users',
  'pcc.users.scope.manage.roles':'roles',
  'pcc.users.scope.manage.levels':'levels',
  'pcc.users.scope.manage.permissions':'permissions',
  'pcc.users.scope.manage.access-policies':'access-policies',
  'pcc.users.scope.manage.delegations':'delegations',
  'pcc.users.scope.manage.user-groups':'user-groups',
});

export interface AuthorityCapabilities {
  mayChangeAccountStatus:boolean;
  mayAssignRoles:boolean;
  mayAssignLevels:boolean;
  mayGrantPermissions:boolean;
  mayRevokeAccess:boolean;
  mayManageRoleDefinitions:boolean;
  mayManageLevelDefinitions:boolean;
  mayAppointAdmins:boolean;
  mayManageAdminLevels:boolean;
  mayManageAccessPolicies:boolean;
  mayManageDelegations:boolean;
  mayApproveAccessChanges:boolean;
  mayManageUserGroups:boolean;
  mayManagePermissionCatalog:boolean;
  mayCreateCustomRoles:boolean;
  mayCreateCustomLevels:boolean;
  mayManageSystemPermissions:boolean;
  mayProvisionUserAccessProfile:boolean;
}
export class AuthorityCeiling extends ValueObject {
  private constructor(
    readonly maxRoleRank:number,
    readonly maxLevelRank:number,
    readonly permissionCodes:readonly string[],
    readonly permissionGrants:readonly PermissionGrant[],
    readonly scopes:readonly AccessScope[],
    readonly capabilities:Readonly<AuthorityCapabilities>,
  ){super();}
  static create(p:{
    maxRoleRank:number;maxLevelRank:number;permissionCodes?:string[];permissionGrants?:readonly PermissionGrant[];scopes?:AccessScope[];
    mayChangeAccountStatus?:boolean;mayAssignRoles?:boolean;mayAssignLevels?:boolean;
    mayGrantPermissions?:boolean;mayRevokeAccess?:boolean;mayManageRoleDefinitions?:boolean;
    mayManageLevelDefinitions?:boolean;mayAppointAdmins?:boolean;mayManageAdminLevels?:boolean;
    mayManageAccessPolicies?:boolean;mayManageDelegations?:boolean;mayApproveAccessChanges?:boolean;mayManageUserGroups?:boolean;mayManagePermissionCatalog?:boolean;mayCreateCustomRoles?:boolean;mayCreateCustomLevels?:boolean;mayManageSystemPermissions?:boolean;mayProvisionUserAccessProfile?:boolean;
  }):AuthorityCeiling{
    if(!Number.isInteger(p.maxRoleRank)||p.maxRoleRank<0||!Number.isInteger(p.maxLevelRank)||p.maxLevelRank<0)domainError('PCC_USERS_INVALID_CEILING',PCCUsersErrorReason.INVALID_VALUE,'Invalid authority ceiling.');
    const permissionGrants=Object.freeze([...(p.permissionGrants??[])]);
    if(permissionGrants.some(grant=>!(grant instanceof PermissionGrant)))domainError('PCC_USERS_INVALID_AUTHORITY_GRANT',PCCUsersErrorReason.INVALID_VALUE,'Authority ceilings require validated PermissionGrant value objects.');
    if((p.scopes??[]).some(scope=>!(scope instanceof AccessScope)))domainError('PCC_USERS_INVALID_CEILING',PCCUsersErrorReason.INVALID_VALUE,'Authority ceilings require validated AccessScope value objects.');
    if(permissionGrants.some(grant=>grant.effect!==PermissionEffect.ALLOW))domainError('PCC_USERS_INVALID_AUTHORITY_GRANT',PCCUsersErrorReason.INVALID_VALUE,'Authority ceilings may contain only positive, explicitly scoped grants.');
    const permissionCodes=Object.freeze([...new Set([...(p.permissionCodes??[]).map(x=>PermissionCode.create(x).getValue()),...permissionGrants.map(x=>x.permissionCode.getValue())])]);
    // `scopes` is the explicit Scope Management Authority set. Ordinary Permission Grants never populate it.
    const scopes=Object.freeze([...(p.scopes??[])]);
    const capabilities=Object.freeze({
      mayChangeAccountStatus:p.mayChangeAccountStatus??false,
      mayAssignRoles:p.mayAssignRoles??false,
      mayAssignLevels:p.mayAssignLevels??false,
      mayGrantPermissions:p.mayGrantPermissions??false,
      mayRevokeAccess:p.mayRevokeAccess??false,
      mayManageRoleDefinitions:p.mayManageRoleDefinitions??false,
      mayManageLevelDefinitions:p.mayManageLevelDefinitions??false,
      mayAppointAdmins:p.mayAppointAdmins??false,
      mayManageAdminLevels:p.mayManageAdminLevels??false,
      mayManageAccessPolicies:p.mayManageAccessPolicies??false,
      mayManageDelegations:p.mayManageDelegations??false,
      mayApproveAccessChanges:p.mayApproveAccessChanges??false,
      mayManageUserGroups:p.mayManageUserGroups??false,
      mayManagePermissionCatalog:p.mayManagePermissionCatalog??false,
      mayCreateCustomRoles:p.mayCreateCustomRoles??false,
      mayCreateCustomLevels:p.mayCreateCustomLevels??false,
      mayManageSystemPermissions:p.mayManageSystemPermissions??false,
      mayProvisionUserAccessProfile:p.mayProvisionUserAccessProfile??false,
    });
    return new AuthorityCeiling(p.maxRoleRank,p.maxLevelRank,permissionCodes,permissionGrants,scopes,capabilities);
  }
  toSnapshot():{maxRoleRank:number;maxLevelRank:number;permissionCodes:string[];permissionGrants:ReturnType<PermissionGrant['toSnapshot']>[];scopes:{type:AccessScopeType;resource:string;resourceId:string|null}[];capabilities:AuthorityCapabilities}{return {maxRoleRank:this.maxRoleRank,maxLevelRank:this.maxLevelRank,permissionCodes:[...this.permissionCodes],permissionGrants:this.permissionGrants.map(g=>g.toSnapshot()),scopes:this.scopes.map(s=>({type:s.type,resource:s.resource,resourceId:s.resourceId})),capabilities:{...this.capabilities}};}
  static restore(p:{maxRoleRank:number;maxLevelRank:number;permissionCodes:string[];permissionGrants?:readonly {permissionCode:string;scope:{type:AccessScopeType;resource:string;resourceId:string|null};effect:PermissionEffect;source:PermissionGrantSource;validity:{startsAt:Date|string;endsAt:Date|string|null}|null}[];scopes:{type:AccessScopeType;resource:string;resourceId:string|null}[];capabilities:AuthorityCapabilities}):AuthorityCeiling{return AuthorityCeiling.create({maxRoleRank:p.maxRoleRank,maxLevelRank:p.maxLevelRank,permissionCodes:p.permissionCodes,permissionGrants:(p.permissionGrants??[]).map(g=>PermissionGrant.create({permissionCode:g.permissionCode,scope:AccessScope.create(g.scope.type,g.scope.resource,g.scope.resourceId),effect:g.effect,source:g.source,validity:g.validity?AssignmentPeriod.create(new Date(g.validity.startsAt),g.validity.endsAt?new Date(g.validity.endsAt):null):null})),scopes:p.scopes.map(s=>AccessScope.create(s.type,s.resource,s.resourceId)),...p.capabilities});}
  get mayAppointAdmins():boolean{return this.capabilities.mayAppointAdmins;}
  get mayManageAdminLevels():boolean{return this.capabilities.mayManageAdminLevels;}
  canGrant(code:PermissionCode,scope?:AccessScope,at=new SystemClock().now()):boolean {
    if(!scope)return false; // Code-only legacy permission lists are descriptive, never executable authority.
    return this.permissionGrants.some(grant=>grant.effect===PermissionEffect.ALLOW&&grant.appliesTo(code.getValue(),scope,at));
  }
  canManage(scope:AccessScope):boolean{return this.scopes.some(s=>s.contains(scope));}
  hasCapability(capability:keyof AuthorityCapabilities,scope?:AccessScope,at=new SystemClock().now()):boolean{
    if(!this.capabilities[capability])return false;
    if(!scope)return true;
    const required=PCC_USER_CAPABILITY_PERMISSION_MAP[capability];
    return this.permissionGrants.some(grant=>grant.effect===PermissionEffect.ALLOW
      &&grant.permissionCode.getValue()===required.code
      &&grant.scope.resource===required.resource
      &&grant.appliesTo(required.code,scope,at));
  }
  dominates(other:AuthorityCeiling):boolean{
    const capabilityNames=Object.keys(this.capabilities) as (keyof AuthorityCapabilities)[];
    return this.maxRoleRank>=other.maxRoleRank&&this.maxLevelRank>=other.maxLevelRank
      &&other.permissionCodes.every(p=>other.permissionGrants.some(g=>g.permissionCode.getValue()===p)&&other.permissionGrants.filter(g=>g.permissionCode.getValue()===p).every(g=>this.canGrant(g.permissionCode,g.scope)))
      &&other.permissionGrants.every(g=>this.canGrant(g.permissionCode,g.scope))
      &&other.scopes.every(s=>this.canManage(s))
      &&capabilityNames.every(name=>this.capabilities[name]||!other.capabilities[name]);
  }
  protected components():readonly unknown[]{return [this.maxRoleRank,this.maxLevelRank,this.permissionCodes,this.permissionGrants.map(g=>g.toSnapshot()),this.scopes.map(s=>[s.type,s.resource,s.resourceId]),this.capabilities];}
}
export class ActorContext {
  private readonly authenticatedAtTimestamp:number;
  constructor(readonly actorId:UserId,readonly authority:AuthorityCeiling,authenticatedAt:Date,readonly approvalContextId:string|null=null){
    this.authenticatedAtTimestamp=authenticatedAt.getTime();
    if(!Number.isFinite(this.authenticatedAtTimestamp))domainError('PCC_USERS_INVALID_ACTOR_CONTEXT',PCCUsersErrorReason.INVALID_VALUE,'Invalid actor context.');
  }
  get authenticatedAt():Date{return new Date(this.authenticatedAtTimestamp);}
  isActingOn(userId:UserId):boolean{return this.actorId.equals(userId);}
}
