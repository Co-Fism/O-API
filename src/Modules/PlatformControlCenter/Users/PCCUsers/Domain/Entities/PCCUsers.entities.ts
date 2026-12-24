
import { randomUUID } from 'node:crypto';
import { SystemClock } from '../../../../../../Shared/Time/Clock.js';
import { AggregateRoot, domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';
import { NPCC_STANDARD_LEVELS, NPCC_STANDARD_ROLES } from '../Catalog/NPCCStandardAccessCatalog.js';
import { AccountControlStatus, RoleKind, LevelKind, PermissionRisk, PermissionEffect, AccessPolicyStatus, DelegationStatus, AccessChangeRequestStatus, AssignmentStatus } from '../Enums/PCCUsers.enums.js';
import { UserId, RoleId, LevelId, PermissionCode, AccessScope, AssignmentPeriod, AuthorityCeiling, ActorContext, ChangeReason } from '../ValueObjects/PCCUsers.value-objects.js';
import { AccountControlStatusChangedEvent, UserRoleAssignedEvent, UserLevelAssignedEvent, UserPermissionGrantedEvent, DelegationGrantedEvent, AccessPolicyActivatedEvent, AccessChangeRequestedEvent, AccessChangeApprovedEvent, UserRoleRevokedEvent, UserLevelRevokedEvent, UserPermissionRevokedEvent, DelegationRevokedEvent, AccessPolicyDisabledEvent, RoleDefinitionChangedEvent, RoleDefinitionDeactivatedEvent, LevelDefinitionChangedEvent, LevelDefinitionDeactivatedEvent, AccessChangeDecisionRecordedEvent, AccessChangeRequestStatusChangedEvent, AssignmentLifecycleChangedEvent, AggregateCreatedEvent, PermissionDefinitionDeactivatedEvent } from '../Events/PCCUsers.events.js';

function assignmentStatus(period:AssignmentPeriod,at:Date):AssignmentStatus { if(period.isActive(at))return AssignmentStatus.ACTIVE; const start=period.startsAt.getTime(),end=period.endsAt?.getTime()??null; return start>at.getTime()?AssignmentStatus.SCHEDULED:(end!==null&&end<=at.getTime()?AssignmentStatus.EXPIRED:AssignmentStatus.SCHEDULED); }

function immutablePayload(value:unknown,seen=new WeakSet<object>()):unknown{
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'){if(!Number.isFinite(value))domainError('PCC_USERS_INVALID_CHANGE_PAYLOAD',PCCUsersErrorReason.INVALID_VALUE,'Payload numbers must be finite.');return value;}
  if(typeof value!=='object')domainError('PCC_USERS_INVALID_CHANGE_PAYLOAD',PCCUsersErrorReason.INVALID_VALUE,'Payloads must contain JSON-compatible values only.');
  if(seen.has(value))domainError('PCC_USERS_INVALID_CHANGE_PAYLOAD',PCCUsersErrorReason.INVALID_VALUE,'Cyclic change payloads are not supported.');
  seen.add(value);
  if(Array.isArray(value)){const copy=value.map(item=>immutablePayload(item,seen));seen.delete(value);return Object.freeze(copy);}
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype&&prototype!==null)domainError('PCC_USERS_INVALID_CHANGE_PAYLOAD',PCCUsersErrorReason.INVALID_VALUE,'Change payloads must contain plain JSON-like objects.');
  const copy:Record<string,unknown>={};
  for(const [key,item] of Object.entries(value))copy[key]=immutablePayload(item,seen);
  seen.delete(value);return Object.freeze(copy);
}

export class RoleDefinition extends AggregateRoot {
  private constructor(readonly id:RoleId,private key:string,private name:string,private description:string,readonly kind:RoleKind,private rank:number,private readonly protectedRole:boolean,private readonly adminRole:boolean,private readonly assignable:boolean,private permissions:PermissionCode[],private permissionGrants:{permissionCode:PermissionCode;scope:AccessScope}[],readonly createdBy:string,private active:boolean,version=0){super(version);}
  static create(p:{id:string;key:string;name:string;description?:string;kind:RoleKind;rank:number;protected?:boolean;adminRole?:boolean;assignable?:boolean;permissions?:string[];permissionGrants?:readonly {permissionCode:string;scope:AccessScope}[];createdBy:string},actor:ActorContext):RoleDefinition{
    const roleId=RoleId.create(p.id);if(p.rank>actor.authority.maxRoleRank)domainError('PCC_USERS_ROLE_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Role definition rank exceeds actor authority ceiling.');if(actor.actorId.getValue()!==p.createdBy||!actor.authority.hasCapability('mayManageRoleDefinitions',AccessScope.create('RESOURCE','roles',roleId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','roles',roleId.getValue())))domainError('PCC_USERS_ROLE_DEFINITION_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot create this Role definition.');
    if(p.kind===RoleKind.CUSTOM&&(p.protected??false))domainError('PCC_USERS_CUSTOM_ROLE_PROTECTED',PCCUsersErrorReason.PROTECTED_DEFINITION,'Custom roles cannot be marked as protected.');
    if(p.kind===RoleKind.BUILT_IN&&p.protected===false)domainError('PCC_USERS_BUILT_IN_ROLE_MUST_BE_PROTECTED',PCCUsersErrorReason.PROTECTED_DEFINITION,'Built-in Role definitions must remain protected.');
    if((p.permissions??[]).length>0)domainError('PCC_USERS_ROLE_PERMISSION_SCOPE_REQUIRED',PCCUsersErrorReason.INVALID_VALUE,'Role permissions must include an explicit scope for each permission.');
    const permissionGrants=(p.permissionGrants??[]).map(item=>({permissionCode:PermissionCode.create(item.permissionCode),scope:item.scope}));
    if(permissionGrants.some(grant=>!actor.authority.canGrant(grant.permissionCode,grant.scope)||!actor.authority.canManage(grant.scope)||!actor.authority.canManage(AccessScope.create('RESOURCE','permissions',grant.permissionCode.getValue()))))domainError('PCC_USERS_ROLE_PERMISSION_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Role permission grants exceed actor permission/scope authority.');
    if(p.kind===RoleKind.CUSTOM&&!actor.authority.hasCapability('mayCreateCustomRoles',AccessScope.create('RESOURCE','roles',roleId.getValue())))domainError('PCC_USERS_CUSTOM_ROLE_UNAVAILABLE',PCCUsersErrorReason.CUSTOM_DEFINITION_NOT_SUPPORTED,'Custom roles are unavailable in this PCC standard.');
    const key=p.key?.trim().toLowerCase(),name=p.name?.trim();if(!key||!/^[a-z][a-z0-9._-]{1,63}$/.test(key)||!name||name.length>100||!Number.isInteger(p.rank)||p.rank<0||!p.createdBy?.trim())domainError('PCC_USERS_INVALID_ROLE',PCCUsersErrorReason.INVALID_VALUE,'Invalid role definition.');
    if(key==='admin'&&p.kind!==RoleKind.BUILT_IN)domainError('PCC_USERS_INVALID_ADMIN_ROLE_DEFINITION',PCCUsersErrorReason.INVALID_VALUE,'The Admin key is reserved for the canonical built-in Admin Role.');
    const standardByKey=NPCC_STANDARD_ROLES.find(item=>item.key===key);
    const standardById=NPCC_STANDARD_ROLES.find(item=>item.id===p.id);
    if((standardByKey||standardById)&&(!standardByKey||standardByKey.id!==p.id||p.kind!==RoleKind.BUILT_IN))domainError('PCC_USERS_INVALID_STANDARD_ROLE_IDENTITY',PCCUsersErrorReason.INVALID_VALUE,'A standard Role key and identifier must match the immutable NPCC catalog.');
    if(standardByKey&&(p.rank!==standardByKey.rank||(p.permissions??[]).length>0||permissionGrants.length>0))domainError('PCC_USERS_INVALID_STANDARD_ROLE_IDENTITY',PCCUsersErrorReason.INVALID_VALUE,'A standard Role rank and permission set must match the immutable NPCC catalog.');
    const canonicalAdminRole=standardByKey?.adminRole??false;
    const adminRole=p.adminRole??canonicalAdminRole;
    if(adminRole!==canonicalAdminRole||(key==='admin'&&!canonicalAdminRole))domainError('PCC_USERS_INVALID_ADMIN_ROLE_DEFINITION',PCCUsersErrorReason.INVALID_VALUE,'Only the canonical built-in Admin Role may carry administrator appointment authority.');
    const assignable=standardByKey?.assignable??(p.assignable??true);
    const role=new RoleDefinition(roleId,key,name,p.description?.trim()??'',p.kind,p.rank,p.protected??p.kind===RoleKind.BUILT_IN,adminRole,assignable,[],permissionGrants,p.createdBy,true);role.recordEvent(v=>new AggregateCreatedEvent(role.id.getValue(),v,'ROLE_DEFINITION',actor.actorId.getValue()));return role;
  }
  static restore(p:{id:string;key:string;name:string;description?:string;kind:RoleKind;rank:number;protectedRole:boolean;adminRole:boolean;assignable?:boolean;permissions:string[];permissionGrants?:readonly {permissionCode:string;scope:{type:'PLATFORM'|'TENANT'|'RESOURCE'|'SELF'|'OWNED_RESOURCES';resource:string;resourceId:string|null}|AccessScope}[];createdBy:string;active:boolean;version:number}):RoleDefinition{
    if(!/^[a-z][a-z0-9._-]{1,63}$/.test(p.key)||!p.name?.trim()||!Number.isInteger(p.rank)||p.rank<0||!Number.isInteger(p.version)||p.version<1)domainError('PCC_USERS_INVALID_ROLE_SNAPSHOT',PCCUsersErrorReason.INVALID_VALUE,'Invalid persisted Role definition.');
    const standardByKey=NPCC_STANDARD_ROLES.find(item=>item.key===p.key);
    const standardById=NPCC_STANDARD_ROLES.find(item=>item.id===p.id);
    if((standardByKey||standardById)&&(!standardByKey||standardByKey.id!==p.id||p.kind!==RoleKind.BUILT_IN))domainError('PCC_USERS_INVALID_STANDARD_ROLE_SNAPSHOT',PCCUsersErrorReason.INVALID_VALUE,'Persisted standard Role identity does not match the immutable NPCC catalog.');
    const canonicalAdminRole=standardByKey?.adminRole??false;
    if((p.adminRole&&!canonicalAdminRole)||(p.key==='admin'&&!canonicalAdminRole))domainError('PCC_USERS_INVALID_ADMIN_ROLE_SNAPSHOT',PCCUsersErrorReason.INVALID_VALUE,'Persisted administrator authority must belong only to the canonical built-in Admin Role.');
    const assignable=p.assignable??true;
    const permissionGrants=(p.permissionGrants??[]).map(item=>({permissionCode:PermissionCode.create(item.permissionCode),scope:item.scope instanceof AccessScope?item.scope:AccessScope.create(item.scope.type,item.scope.resource,item.scope.resourceId)}));
    if(standardByKey&&(assignable!==standardByKey.assignable||p.rank!==standardByKey.rank||p.permissions.length>0||permissionGrants.length>0))domainError('PCC_USERS_INVALID_STANDARD_ROLE_SNAPSHOT',PCCUsersErrorReason.INVALID_VALUE,'Persisted standard Role rank, assignability or permission set differs from the immutable NPCC catalog.');
    const grantCodes=new Set(permissionGrants.map(grant=>grant.permissionCode.getValue()));
    const legacyPermissionCodes=p.permissions.filter(code=>!grantCodes.has(PermissionCode.create(code).getValue())).map(PermissionCode.create);
    return new RoleDefinition(RoleId.create(p.id),p.key,p.name,p.description??'',p.kind,p.rank,p.kind===RoleKind.BUILT_IN||p.protectedRole,canonicalAdminRole||p.adminRole,assignable,legacyPermissionCodes,permissionGrants,UserId.create(p.createdBy).getValue(),p.active,p.version);
  }
  toSnapshot():{id:string;key:string;name:string;description:string;kind:RoleKind;rank:number;protectedRole:boolean;adminRole:boolean;assignable:boolean;permissions:string[];permissionGrants:{permissionCode:string;scope:{type:'PLATFORM'|'TENANT'|'RESOURCE'|'SELF'|'OWNED_RESOURCES';resource:string;resourceId:string|null}}[];createdBy:string;active:boolean;version:number}{
    return {id:this.id.getValue(),key:this.key,name:this.name,description:this.description,kind:this.kind,rank:this.rank,protectedRole:this.protectedRole,adminRole:this.adminRole,assignable:this.assignable,permissions:this.getPermissionCodes(),permissionGrants:this.getPermissionGrants().map(g=>({permissionCode:g.permissionCode.getValue(),scope:{type:g.scope.type,resource:g.scope.resource,resourceId:g.scope.resourceId}})),createdBy:this.createdBy,active:this.active,version:this.version};
  }
  replacePermissions(codes:string[],actor:ActorContext):void{
    if(codes.length>0)domainError('PCC_USERS_ROLE_PERMISSION_SCOPE_REQUIRED',PCCUsersErrorReason.INVALID_VALUE,'Unscoped Role permissions are not accepted.');
    this.replacePermissionGrants([],actor);
  }
  replacePermissionGrants(grants:readonly {permissionCode:string;scope:AccessScope}[],actor:ActorContext):void{
    this.ensureMutable(actor);
    const next=grants.map(item=>({permissionCode:PermissionCode.create(item.permissionCode),scope:item.scope}));
    if(next.some(g=>!actor.authority.canGrant(g.permissionCode,g.scope)||!actor.authority.canManage(g.scope)||!actor.authority.canManage(AccessScope.create('RESOURCE','permissions',g.permissionCode.getValue()))))domainError('PCC_USERS_ROLE_PERMISSION_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Role permission grants exceed actor permission/scope authority.');
    const key=(g:{permissionCode:PermissionCode;scope:AccessScope})=>g.permissionCode.getValue()+'|'+g.scope.type+'|'+g.scope.resource+'|'+(g.scope.resourceId??'');
    const unique=[...new Map(next.map(g=>[key(g),g])).values()];
    if(unique.length===this.permissionGrants.length&&unique.every(g=>this.permissionGrants.some(old=>key(old)===key(g)))&&this.permissions.length===0)return;
    this.permissionGrants=unique;this.permissions=[];
    this.recordEvent(v=>new RoleDefinitionChangedEvent(this.id.getValue(),v,actor.actorId.getValue(),['permissionGrants']));
  }
  rename(name:string,actor:ActorContext):void{
    this.ensureMutable(actor);const n=name?.trim();if(!n||n.length>100)domainError('PCC_USERS_INVALID_ROLE_NAME',PCCUsersErrorReason.INVALID_VALUE,'Invalid role name.');
    if(n===this.name)return;this.name=n;this.recordEvent(v=>new RoleDefinitionChangedEvent(this.id.getValue(),v,actor.actorId.getValue(),['name']));
  }
  deactivate(actor:ActorContext):void{this.ensureMutable(actor);if(!this.active)return;this.active=false;this.recordEvent(v=>new RoleDefinitionDeactivatedEvent(this.id.getValue(),v,actor.actorId.getValue()));}
  getRank():number{return this.rank;} getKey():string{return this.key;} getName():string{return this.name;} getDescription():string{return this.description;} getPermissionCodes():string[]{return [...this.permissions.map(p=>p.getValue()),...this.permissionGrants.map(g=>g.permissionCode.getValue())];} getPermissionGrants():readonly {permissionCode:PermissionCode;scope:AccessScope}[]{return this.permissionGrants.map(g=>Object.freeze({...g}));} getUnscopedPermissionCodes():string[]{return this.permissions.map(p=>p.getValue());} isActive():boolean{return this.active;} isAdminRole():boolean{return this.adminRole;} isAssignable():boolean{return this.assignable&&!['seller','bot','developer'].includes(this.key);}
  private ensureMutable(actor:ActorContext):void{if(!actor.authority.hasCapability('mayManageRoleDefinitions',AccessScope.create('RESOURCE','roles',this.id.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','roles',this.id.getValue())))domainError('PCC_USERS_ROLE_DEFINITION_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot manage this Role definition or its resource scope.');if(this.protectedRole)domainError('PCC_USERS_PROTECTED_ROLE',PCCUsersErrorReason.PROTECTED_DEFINITION,'Protected role definitions cannot be modified.');if(!this.active)domainError('PCC_USERS_INACTIVE_ROLE',PCCUsersErrorReason.CONFLICT,'Inactive role definitions cannot be modified.');}
}

export class LevelDefinition extends AggregateRoot {
  private constructor(readonly id:LevelId,private key:string,private name:string,readonly kind:LevelKind,private rank:number,private readonly protectedLevel:boolean,private readonly roleKey:string|null,private active:boolean,version=0){super(version);}
  static create(p:{id:string;key:string;name:string;kind:LevelKind;rank:number;roleKey:string;protected?:boolean},actor:ActorContext):LevelDefinition{
    const levelId=LevelId.create(p.id);if(p.rank>actor.authority.maxLevelRank)domainError('PCC_USERS_LEVEL_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Level definition rank exceeds actor authority ceiling.');if(!actor.authority.hasCapability('mayManageLevelDefinitions',AccessScope.create('RESOURCE','levels',levelId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','levels',levelId.getValue())))domainError('PCC_USERS_LEVEL_DEFINITION_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot create this Level definition.');
    if(p.kind===LevelKind.CUSTOM&&(p.protected??false))domainError('PCC_USERS_CUSTOM_LEVEL_PROTECTED',PCCUsersErrorReason.PROTECTED_DEFINITION,'Custom levels cannot be marked as protected.');
    if(p.kind===LevelKind.BUILT_IN&&p.protected===false)domainError('PCC_USERS_BUILT_IN_LEVEL_MUST_BE_PROTECTED',PCCUsersErrorReason.PROTECTED_DEFINITION,'Built-in Level definitions must remain protected.');
    if(p.kind===LevelKind.CUSTOM&&!actor.authority.hasCapability('mayCreateCustomLevels',AccessScope.create('RESOURCE','levels',levelId.getValue())))domainError('PCC_USERS_CUSTOM_LEVEL_UNAVAILABLE',PCCUsersErrorReason.CUSTOM_DEFINITION_NOT_SUPPORTED,'Custom levels are unavailable in this PCC standard.');
    const key=p.key?.trim().toLowerCase(),name=p.name?.trim(),roleKey=p.roleKey?.trim().toLowerCase()??null;if(!key||!/^[a-z][a-z0-9._-]{1,63}$/.test(key)||!name||name.length>100||!Number.isInteger(p.rank)||p.rank<0||(!roleKey||!/^[a-z][a-z0-9._-]{1,63}$/.test(roleKey)))domainError('PCC_USERS_INVALID_LEVEL',PCCUsersErrorReason.INVALID_VALUE,'Invalid level definition.');
    const standardByKey=NPCC_STANDARD_LEVELS.find(item=>item.key===key);
    const standardById=NPCC_STANDARD_LEVELS.find(item=>item.id===p.id);
    if((standardByKey||standardById)&&(!standardByKey||standardByKey.id!==p.id||p.kind!==LevelKind.BUILT_IN||standardByKey.roleKey!==roleKey||standardByKey.authorityRank!==p.rank))domainError('PCC_USERS_INVALID_STANDARD_LEVEL_IDENTITY',PCCUsersErrorReason.INVALID_VALUE,'A standard Level identity, owning Role and rank must match the immutable NPCC catalog.');
    const level=new LevelDefinition(levelId,key,name,p.kind,p.rank,p.protected??p.kind===LevelKind.BUILT_IN,roleKey,true);level.recordEvent(v=>new AggregateCreatedEvent(level.id.getValue(),v,'LEVEL_DEFINITION',actor.actorId.getValue()));return level;
  }
  static restore(p:{id:string;key:string;name:string;kind:LevelKind;rank:number;roleKey?:string|null;protectedLevel:boolean;active:boolean;version:number}):LevelDefinition{
    if(!/^[a-z][a-z0-9._-]{1,63}$/.test(p.key)||!p.name?.trim()||!Number.isInteger(p.rank)||p.rank<0||!Number.isInteger(p.version)||p.version<1||(p.roleKey!==undefined&&p.roleKey!==null&&!/^[a-z][a-z0-9._-]{1,63}$/.test(p.roleKey)))domainError('PCC_USERS_INVALID_LEVEL_SNAPSHOT',PCCUsersErrorReason.INVALID_VALUE,'Invalid persisted Level definition.');
    const roleKey=p.roleKey??null;
    const standardByKey=NPCC_STANDARD_LEVELS.find(item=>item.key===p.key);
    const standardById=NPCC_STANDARD_LEVELS.find(item=>item.id===p.id);
    if((standardByKey||standardById)&&(!standardByKey||standardByKey.id!==p.id||p.kind!==LevelKind.BUILT_IN||standardByKey.roleKey!==roleKey||standardByKey.authorityRank!==p.rank))domainError('PCC_USERS_INVALID_STANDARD_LEVEL_SNAPSHOT',PCCUsersErrorReason.INVALID_VALUE,'Persisted standard Level identity, owning Role or rank does not match the immutable NPCC catalog.');
    return new LevelDefinition(LevelId.create(p.id),p.key,p.name,p.kind,p.rank,p.kind===LevelKind.BUILT_IN||p.protectedLevel,roleKey,p.active,p.version);
  }
  toSnapshot():{id:string;key:string;name:string;kind:LevelKind;rank:number;roleKey:string|null;protectedLevel:boolean;active:boolean;version:number}{
    return {id:this.id.getValue(),key:this.key,name:this.name,kind:this.kind,rank:this.rank,roleKey:this.roleKey,protectedLevel:this.protectedLevel,active:this.active,version:this.version};
  }
  changeRank(rank:number,actor:ActorContext):void{
    this.ensureMutable(actor);if(!Number.isInteger(rank)||rank<0||rank>actor.authority.maxLevelRank)domainError('PCC_USERS_LEVEL_RANK_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Level rank exceeds actor authority ceiling.');
    if(rank===this.rank)return;const previous=this.rank;this.rank=rank;this.recordEvent(v=>new LevelDefinitionChangedEvent(this.id.getValue(),v,actor.actorId.getValue(),previous,rank));
  }
  deactivate(actor:ActorContext):void{this.ensureMutable(actor);if(!this.active)return;this.active=false;this.recordEvent(v=>new LevelDefinitionDeactivatedEvent(this.id.getValue(),v,actor.actorId.getValue()));}
  getName():string{return this.name;} getRoleKey():string|null{return this.roleKey;} isBuiltIn():boolean{return this.kind===LevelKind.BUILT_IN;}
  private ensureMutable(actor:ActorContext):void{if(!actor.authority.hasCapability('mayManageLevelDefinitions',AccessScope.create('RESOURCE','levels',this.id.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','levels',this.id.getValue())))domainError('PCC_USERS_LEVEL_DEFINITION_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot manage this Level definition or its resource scope.');if(this.protectedLevel)domainError('PCC_USERS_PROTECTED_LEVEL',PCCUsersErrorReason.PROTECTED_DEFINITION,'Protected level cannot be modified.');if(!this.active)domainError('PCC_USERS_INACTIVE_LEVEL',PCCUsersErrorReason.CONFLICT,'Inactive level definitions cannot be modified.');}
  getRank():number{return this.rank;} getKey():string{return this.key;} isActive():boolean{return this.active;}
}

export class PermissionDefinition extends AggregateRoot {
  private constructor(readonly code:PermissionCode,readonly resource:string,readonly action:string,readonly risk:PermissionRisk,readonly delegable:boolean,readonly systemOwned:boolean,private active:boolean,version=0){super(version);}
  static create(p:{code:string;resource:string;action:string;risk:PermissionRisk;delegable:boolean;systemOwned?:boolean},actor:ActorContext):PermissionDefinition{
    const code=PermissionCode.create(p.code);if(!actor.authority.hasCapability('mayManagePermissionCatalog',AccessScope.create('RESOURCE','permissions',code.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','permissions',code.getValue()))||(p.systemOwned&&!actor.authority.hasCapability('mayManageSystemPermissions',AccessScope.create('RESOURCE','permissions',code.getValue()))))domainError('PCC_USERS_PERMISSION_CATALOG_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot create this permission catalog entry.');
    const resource=p.resource?.trim().toLowerCase(),action=p.action?.trim().toLowerCase();if(!resource||!action||p.delegable&&(p.risk===PermissionRisk.CRITICAL||p.systemOwned))domainError('PCC_USERS_INVALID_PERMISSION',PCCUsersErrorReason.INVALID_VALUE,'Invalid or non-delegable permission definition.');
    const definition=new PermissionDefinition(code,resource,action,p.risk,p.delegable,p.systemOwned??false,true);definition.recordEvent(v=>new AggregateCreatedEvent(definition.code.getValue(),v,'PERMISSION_DEFINITION',actor.actorId.getValue()));return definition;
  }
  static restore(p:{code:string;resource:string;action:string;risk:PermissionRisk;delegable:boolean;systemOwned:boolean;active:boolean;version:number}):PermissionDefinition{return new PermissionDefinition(PermissionCode.create(p.code),p.resource,p.action,p.risk,p.delegable,p.systemOwned,p.active,p.version);}
  toSnapshot():{code:string;resource:string;action:string;risk:PermissionRisk;delegable:boolean;systemOwned:boolean;active:boolean;version:number}{return {code:this.code.getValue(),resource:this.resource,action:this.action,risk:this.risk,delegable:this.delegable,systemOwned:this.systemOwned,active:this.active,version:this.version};}
  deactivate(actor:ActorContext):void{if(!actor.authority.hasCapability('mayManagePermissionCatalog',AccessScope.create('RESOURCE','permissions',this.code.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','permissions',this.code.getValue())))domainError('PCC_USERS_PERMISSION_CATALOG_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot manage this permission catalog entry.');if(this.systemOwned)domainError('PCC_USERS_SYSTEM_PERMISSION',PCCUsersErrorReason.PROTECTED_DEFINITION,'System permission cannot be deactivated.');if(!this.active)return;this.active=false;this.recordEvent(v=>new PermissionDefinitionDeactivatedEvent(this.code.getValue(),v,actor.actorId.getValue()));}
  isActive():boolean{return this.active;}
}

export interface RoleAssignment {roleId:string;assignedBy:string;period:AssignmentPeriod;status:AssignmentStatus;}
export interface LevelAssignment {roleId:string;levelId:string;assignedBy:string;period:AssignmentPeriod;status:AssignmentStatus;}
export interface PermissionAssignment {code:string;scope:AccessScope;assignedBy:string;period:AssignmentPeriod;status:AssignmentStatus;}
export class UserAccessProfile extends AggregateRoot {
  private constructor(readonly userId:UserId,private status:AccountControlStatus,private roles:RoleAssignment[],private levels:LevelAssignment[],private permissions:PermissionAssignment[],version=0){super(version);this.roles=roles.map(x=>({...x}));this.levels=levels.map(x=>({...x}));this.permissions=permissions.map(x=>({...x}));}
  static create(userId:string,actor:ActorContext,initialStatus:AccountControlStatus):UserAccessProfile{if(!Object.values(AccountControlStatus).includes(initialStatus))domainError('PCC_USERS_INVALID_INITIAL_STATUS',PCCUsersErrorReason.INVALID_VALUE,'An explicit valid initial account-control status is required.');if(!actor.authority.hasCapability('mayProvisionUserAccessProfile',AccessScope.create('RESOURCE','users',userId)))domainError('PCC_USERS_PROFILE_PROVISIONING_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot provision a user access profile.');const profile=new UserAccessProfile(UserId.create(userId),initialStatus,[],[],[]);profile.recordEvent(v=>new AggregateCreatedEvent(profile.userId.getValue(),v,'USER_ACCESS_PROFILE',actor.actorId.getValue()));return profile;}
  static restore(p:{userId:string;status:AccountControlStatus;roles:readonly any[];levels:readonly any[];permissions:readonly any[];version:number}):UserAccessProfile{
    const period=(value:any):AssignmentPeriod=>value instanceof AssignmentPeriod?value:AssignmentPeriod.create(new Date(value.startsAt),value.endsAt?new Date(value.endsAt):null);
    const scope=(value:any):AccessScope=>value instanceof AccessScope?value:AccessScope.create(value.type,value.resource,value.resourceId??null);
    return new UserAccessProfile(UserId.create(p.userId),p.status,
      p.roles.map(x=>({roleId:x.roleId,assignedBy:x.assignedBy,period:period(x.period),status:x.status})),
      p.levels.map(x=>({roleId:x.roleId,levelId:x.levelId,assignedBy:x.assignedBy,period:period(x.period),status:x.status})),
      p.permissions.map(x=>({code:x.code,scope:scope(x.scope),assignedBy:x.assignedBy,period:period(x.period),status:x.status})),p.version);
  }
  toSnapshot():{userId:string;status:AccountControlStatus;roles:unknown[];levels:unknown[];permissions:unknown[];version:number}{
    const period=(p:AssignmentPeriod)=>({startsAt:p.startsAt,endsAt:p.endsAt});
    const scope=(s:AccessScope)=>({type:s.type,resource:s.resource,resourceId:s.resourceId});
    return {userId:this.userId.getValue(),status:this.status,version:this.version,
      roles:this.roles.map(x=>({...x,period:period(x.period)})),
      levels:this.levels.map(x=>({...x,period:period(x.period)})),
      permissions:this.permissions.map(x=>({...x,scope:scope(x.scope),period:period(x.period)}))};
  }
  changeStatus(next:AccountControlStatus,actor:ActorContext,reason:string):void{
    this.ensureNotSelf(actor);const statusScope=AccessScope.create('RESOURCE','users',this.userId.getValue());if(!actor.authority.hasCapability('mayChangeAccountStatus',statusScope)||!actor.authority.canGrant(PermissionCode.create('pcc.users.account-status.change'),statusScope,actor.authenticatedAt))domainError('PCC_USERS_STATUS_CHANGE_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor lacks the account-status permission in this target-user scope.');if(this.status===AccountControlStatus.DELETED||this.status===next||!this.canTransitionStatus(next))domainError('PCC_USERS_INVALID_STATUS_TRANSITION',PCCUsersErrorReason.INVALID_STATUS_TRANSITION,'Invalid account status transition.');
    const validatedReason=ChangeReason.create(reason).getValue();this.ensureTargetScope(actor);const previous=this.status;this.status=next;this.recordEvent(v=>new AccountControlStatusChangedEvent(this.userId.getValue(),v,previous,next,actor.actorId.getValue(),validatedReason));
  }
  assignRole(role:RoleDefinition,actor:ActorContext,reason:string,period=AssignmentPeriod.create(),at=new SystemClock().now()):void{
    this.ensureNotSelf(actor);this.ensureTargetScope(actor);if(!actor.authority.hasCapability('mayAssignRoles',AccessScope.create('RESOURCE','users',this.userId.getValue())))domainError('PCC_USERS_ROLE_ASSIGNMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot assign Roles.');if(!actor.authority.canManage(AccessScope.create('RESOURCE','roles',role.id.getValue())))domainError('PCC_USERS_ROLE_SCOPE_DENIED',PCCUsersErrorReason.SCOPE_VIOLATION,'Actor cannot assign this Role definition.');if(!role.isAssignable())domainError('PCC_USERS_ROLE_PROVISIONING_REQUIRED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'This Role requires a trusted provisioning path.');if(!role.isActive())domainError('PCC_USERS_ROLE_INACTIVE',PCCUsersErrorReason.CONFLICT,'Inactive role definitions cannot be assigned.');if(role.isAdminRole()&&!actor.authority.hasCapability('mayAppointAdmins',AccessScope.create('RESOURCE','users',this.userId.getValue())))domainError('PCC_USERS_ADMIN_APPOINTMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor is not authorized to appoint administrators.');if(role.getRank()>actor.authority.maxRoleRank)domainError('PCC_USERS_ROLE_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Role exceeds actor authority ceiling.');
    const validatedReason=ChangeReason.create(reason).getValue();
    if(this.roles.some(x=>x.roleId===role.id.getValue()&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.overlaps(period)))domainError('PCC_USERS_ROLE_ALREADY_ASSIGNED',PCCUsersErrorReason.DUPLICATE_ASSIGNMENT,'Role already assigned.');
    this.roles.push({roleId:role.id.getValue(),assignedBy:actor.actorId.getValue(),period,status:assignmentStatus(period,at)});this.recordEvent(v=>new UserRoleAssignedEvent(this.userId.getValue(),v,role.id.getValue(),actor.actorId.getValue(),validatedReason));
  }
  assignLevel(role:RoleDefinition,level:LevelDefinition,actor:ActorContext,period=AssignmentPeriod.create(),at=new SystemClock().now(),reason='Level assignment'):void{
    this.ensureNotSelf(actor);this.ensureTargetScope(actor);if(!actor.authority.hasCapability('mayAssignLevels',AccessScope.create('RESOURCE','users',this.userId.getValue())))domainError('PCC_USERS_LEVEL_ASSIGNMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot assign Levels.');if(!actor.authority.canManage(AccessScope.create('RESOURCE','roles',role.id.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','levels',level.id.getValue())))domainError('PCC_USERS_DEFINITION_SCOPE_DENIED',PCCUsersErrorReason.SCOPE_VIOLATION,'Actor cannot assign this Role or Level definition.');if(level.getRoleKey()!==role.getKey())domainError('PCC_USERS_ROLE_LEVEL_MISMATCH',PCCUsersErrorReason.INVALID_ROLE_LEVEL,'Level definition does not belong to the assigned Role.');if(!role.isAssignable())domainError('PCC_USERS_ROLE_PROVISIONING_REQUIRED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'This Role requires a trusted provisioning path before a Level can be assigned.');if(!role.isActive()||!level.isActive())domainError('PCC_USERS_INACTIVE_DEFINITION',PCCUsersErrorReason.CONFLICT,'Inactive Role or Level definitions cannot be assigned.');if(role.isAdminRole()&&!actor.authority.hasCapability('mayManageAdminLevels',AccessScope.create('RESOURCE','levels',level.id.getValue())))domainError('PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor is not authorized to manage administrator levels.');if(level.getRank()>actor.authority.maxLevelRank)domainError('PCC_USERS_LEVEL_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Level exceeds actor authority ceiling.');
    if(!this.roles.some(x=>x.roleId===role.id.getValue()&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.contains(period)))domainError('PCC_USERS_LEVEL_REQUIRES_ROLE',PCCUsersErrorReason.INVALID_ROLE_LEVEL,'The corresponding active role assignment must exist first.');
    if(this.levels.some(x=>x.roleId===role.id.getValue()&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.overlaps(period)))domainError('PCC_USERS_LEVEL_ALREADY_ASSIGNED',PCCUsersErrorReason.DUPLICATE_ASSIGNMENT,'A Role may have only one active or scheduled Level at a time; revoke the existing Level before assigning another.');
    const validatedReason=ChangeReason.create(reason).getValue();
    this.levels.push({roleId:role.id.getValue(),levelId:level.id.getValue(),assignedBy:actor.actorId.getValue(),period,status:assignmentStatus(period,at)});this.recordEvent(v=>new UserLevelAssignedEvent(this.userId.getValue(),v,role.id.getValue(),level.id.getValue(),actor.actorId.getValue(),validatedReason));
  }
  grantPermission(code:PermissionCode,scope:AccessScope,actor:ActorContext,period=AssignmentPeriod.create(),at=new SystemClock().now()):void{
    this.ensureNotSelf(actor);this.ensureTargetScope(actor);if(!actor.authority.hasCapability('mayGrantPermissions',AccessScope.create('RESOURCE','users',this.userId.getValue()))||!actor.authority.canGrant(code,scope,actor.authenticatedAt)||!actor.authority.canManage(scope)||!actor.authority.canManage(AccessScope.create('RESOURCE','permissions',code.getValue())))domainError('PCC_USERS_PERMISSION_CEILING',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Permission or scope exceeds actor delegation ceiling.');
    if(this.permissions.some(x=>x.code===code.getValue()&&x.scope.equals(scope)&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.overlaps(period)))domainError('PCC_USERS_PERMISSION_ALREADY_GRANTED',PCCUsersErrorReason.DUPLICATE_ASSIGNMENT,'Permission already granted for this scope.');
    this.permissions.push({code:code.getValue(),scope,assignedBy:actor.actorId.getValue(),period,status:assignmentStatus(period,at)});this.recordEvent(v=>new UserPermissionGrantedEvent(this.userId.getValue(),v,code.getValue(),scope,actor.actorId.getValue()));
  }
  revokeRole(role:RoleDefinition,actor:ActorContext,reason:string):void {
    this.ensureNotSelf(actor);this.ensureTargetScope(actor);
    const roleId=role.id.getValue();
    if(!actor.authority.hasCapability('mayRevokeAccess',AccessScope.create('RESOURCE','users',this.userId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','roles',roleId))||this.levels.some(x=>x.roleId===roleId&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&!actor.authority.canManage(AccessScope.create('RESOURCE','levels',x.levelId))))domainError('PCC_USERS_ACCESS_REVOCATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot revoke this Role and its dependent Level assignments.');
    const assignments=this.roles.filter(x=>x.roleId===roleId&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED));
    if(assignments.length===0)domainError('PCC_USERS_ROLE_ASSIGNMENT_NOT_FOUND',PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND,'Active role assignment not found.');
    const dependentLevels=this.levels.filter(x=>x.roleId===roleId&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED));
    if(role.isAdminRole()&&!actor.authority.hasCapability('mayAppointAdmins',AccessScope.create('RESOURCE','users',this.userId.getValue())))domainError('PCC_USERS_ADMIN_APPOINTMENT_REVOCATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor is not authorized to remove administrator appointments.');
    if(role.isAdminRole()&&dependentLevels.some(level=>!actor.authority.hasCapability('mayManageAdminLevels',AccessScope.create('RESOURCE','levels',level.levelId))))domainError('PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Removing this administrator also revokes Admin Levels and requires scoped Admin Level management authority for every affected Level.');
    const validatedReason=ChangeReason.create(reason).getValue();
    assignments.forEach(assignment=>assignment.status=AssignmentStatus.REVOKED);
    for(const level of dependentLevels){
      level.status=AssignmentStatus.REVOKED;
      this.recordEvent(v=>new UserLevelRevokedEvent(this.userId.getValue(),v,roleId,level.levelId,actor.actorId.getValue(),validatedReason));
    }
    this.recordEvent(v=>new UserRoleRevokedEvent(this.userId.getValue(),v,roleId,actor.actorId.getValue(),validatedReason));
  }
  revokeLevel(role:RoleDefinition,level:LevelDefinition,actor:ActorContext,reason:string):void {
    this.ensureNotSelf(actor);this.ensureTargetScope(actor);
    if(!actor.authority.hasCapability('mayRevokeAccess',AccessScope.create('RESOURCE','users',this.userId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','roles',role.id.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','levels',level.id.getValue())))domainError('PCC_USERS_ACCESS_REVOCATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot revoke this Level assignment.');
    if(level.getRoleKey()!==role.getKey())domainError('PCC_USERS_ROLE_LEVEL_MISMATCH',PCCUsersErrorReason.INVALID_ROLE_LEVEL,'Level definition does not belong to the supplied Role.');
    if(role.isAdminRole()&&!actor.authority.hasCapability('mayManageAdminLevels',AccessScope.create('RESOURCE','levels',level.id.getValue())))domainError('PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor is not authorized to revoke administrator Levels.');
    const validatedReason=ChangeReason.create(reason).getValue();
    const assignment=this.levels.find(x=>x.roleId===role.id.getValue()&&x.levelId===level.id.getValue()&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED));
    if(!assignment)domainError('PCC_USERS_LEVEL_ASSIGNMENT_NOT_FOUND',PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND,'Active or scheduled Level assignment not found.');
    assignment.status=AssignmentStatus.REVOKED;
    this.recordEvent(v=>new UserLevelRevokedEvent(this.userId.getValue(),v,role.id.getValue(),level.id.getValue(),actor.actorId.getValue(),validatedReason));
  }
  revokePermission(code:PermissionCode,scope:AccessScope,actor:ActorContext):void {
    this.ensureNotSelf(actor);this.ensureTargetScope(actor);if(!actor.authority.hasCapability('mayRevokeAccess',AccessScope.create('RESOURCE','users',this.userId.getValue()))||!actor.authority.canManage(scope)||!actor.authority.canManage(AccessScope.create('RESOURCE','permissions',code.getValue())))domainError('PCC_USERS_ACCESS_REVOCATION_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot revoke access assignments in this scope.');
    const assignment=this.permissions.find(x=>x.code===code.getValue()&&x.scope.equals(scope)&&(x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED));
    if(!assignment)domainError('PCC_USERS_PERMISSION_ASSIGNMENT_NOT_FOUND',PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND,'Active permission assignment not found.');
    assignment.status=AssignmentStatus.REVOKED;
    this.recordEvent(v=>new UserPermissionRevokedEvent(this.userId.getValue(),v,code.getValue(),actor.actorId.getValue()));
  }
  /** Reconcile scheduled and expired assignments using an injected clock value. */
  refreshAssignmentLifecycle(at=new SystemClock().now(),actorId='system:assignment-lifecycle'):number {
    if(!Number.isFinite(at.getTime()))domainError('PCC_USERS_INVALID_TIME',PCCUsersErrorReason.INVALID_VALUE,'Invalid lifecycle timestamp.');
    let changed=0;
    const reconcile=(items:Array<{period:AssignmentPeriod;status:AssignmentStatus}>,type:'ROLE'|'LEVEL'|'PERMISSION',key:(item:any)=>string):void=>{
      for(const item of items){
        if(item.status===AssignmentStatus.REVOKED||item.status===AssignmentStatus.EXPIRED)continue;
        const next=assignmentStatus(item.period,at);
        if(next!==item.status){const previous=item.status;item.status=next;changed++;this.recordEvent(v=>new AssignmentLifecycleChangedEvent(this.userId.getValue(),v,type,key(item),previous,next,actorId));}
      }
    };
    reconcile(this.roles,'ROLE',x=>x.roleId);
    reconcile(this.levels,'LEVEL',x=>x.roleId+':'+x.levelId);
    reconcile(this.permissions,'PERMISSION',x=>x.code+':'+x.scope.type+':'+x.scope.resource+':'+(x.scope.resourceId??''));
    return changed;
  }
  getStatus():AccountControlStatus{return this.status;}
  getRoleAssignments():readonly RoleAssignment[]{return this.roles.map(x=>Object.freeze({...x}));}
  getLevelAssignments():readonly LevelAssignment[]{return this.levels.map(x=>Object.freeze({...x}));}
  getPermissionAssignments():readonly PermissionAssignment[]{return this.permissions.map(x=>Object.freeze({...x}));}
  private canTransitionStatus(next:AccountControlStatus):boolean {
    const allowed:Record<AccountControlStatus,readonly AccountControlStatus[]> = {
      [AccountControlStatus.ACTIVE]:[AccountControlStatus.LOCKED,AccountControlStatus.SUSPENDED,AccountControlStatus.RESTRICTED,AccountControlStatus.DISABLED,AccountControlStatus.DELETION_PENDING],
      [AccountControlStatus.LOCKED]:[AccountControlStatus.ACTIVE,AccountControlStatus.SUSPENDED,AccountControlStatus.DISABLED],
      [AccountControlStatus.SUSPENDED]:[AccountControlStatus.ACTIVE,AccountControlStatus.LOCKED,AccountControlStatus.DISABLED],
      [AccountControlStatus.RESTRICTED]:[AccountControlStatus.ACTIVE,AccountControlStatus.LOCKED,AccountControlStatus.SUSPENDED,AccountControlStatus.DISABLED],
      [AccountControlStatus.DISABLED]:[AccountControlStatus.ACTIVE,AccountControlStatus.DELETION_PENDING],
      [AccountControlStatus.DELETION_PENDING]:[AccountControlStatus.DISABLED,AccountControlStatus.DELETED],
      [AccountControlStatus.DELETED]:[],
    };
    return allowed[this.status].includes(next);
  }
  private ensureNotSelf(actor:ActorContext):void{if(actor.isActingOn(this.userId))domainError('PCC_USERS_SELF_ESCALATION',PCCUsersErrorReason.SELF_ESCALATION,'Self-escalation is forbidden.');}
  private ensureTargetScope(actor:ActorContext):void{const target=AccessScope.create('RESOURCE','users',this.userId.getValue());if(!actor.authority.canManage(target))domainError('PCC_USERS_TARGET_SCOPE_DENIED',PCCUsersErrorReason.SCOPE_VIOLATION,'Actor scope does not include this user.');}
}

export class DelegationGrant extends AggregateRoot {
  private constructor(readonly id:string,readonly grantorId:UserId,readonly granteeId:UserId,readonly operations:readonly string[],readonly targetClasses:readonly string[],readonly ceiling:AuthorityCeiling,readonly scopes:readonly AccessScope[],readonly period:AssignmentPeriod,private status:DelegationStatus,version=0){super(version);Object.freeze(this.operations);Object.freeze(this.targetClasses);Object.freeze(this.scopes);}
  static create(p:{id?:string;grantorId:string;granteeId:string;operations:string[];targetClasses:string[];ceiling:AuthorityCeiling;scopes:AccessScope[];period:AssignmentPeriod},grantor:ActorContext):DelegationGrant{
    const grantorId=UserId.create(p.grantorId),grantee=UserId.create(p.granteeId);
    if(!grantor.actorId.equals(grantorId)||!grantor.authority.hasCapability('mayManageDelegations',AccessScope.create('PLATFORM','delegations'))||grantorId.equals(grantee)||!p.operations.length||!p.targetClasses.length||!p.scopes.length||!p.period.isActive()||!grantor.authority.dominates(p.ceiling)||p.scopes.some(s=>!grantor.authority.canManage(s)))domainError('PCC_USERS_INVALID_DELEGATION',PCCUsersErrorReason.INVALID_DELEGATION,'Delegation is invalid or exceeds grantor authority.');
    const grant=new DelegationGrant(p.id??randomUUID(),grantorId,grantee,[...new Set(p.operations)],[...new Set(p.targetClasses)],p.ceiling,[...p.scopes],p.period,DelegationStatus.ACTIVE);
    grant.recordEvent(v=>new DelegationGrantedEvent(grant.id,v,grantorId.getValue(),grantee.getValue(),grant.operations));return grant;
  }
  revoke(actor:ActorContext):void{const actorId=actor.actorId.getValue();if(!actor.actorId.equals(this.grantorId)||!actor.authority.hasCapability('mayManageDelegations',AccessScope.create('PLATFORM','delegations'))||this.scopes.some(scope=>!actor.authority.canManage(scope))||this.status!==DelegationStatus.ACTIVE)domainError('PCC_USERS_DELEGATION_REVOKE_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Only an authorized grantor may revoke an active delegation.');this.status=DelegationStatus.REVOKED;this.recordEvent(v=>new DelegationRevokedEvent(this.id,v,this.grantorId.getValue(),actorId));}
  static restore(p:{id:string;grantorId:string;granteeId:string;operations:string[];targetClasses:string[];ceiling:ReturnType<AuthorityCeiling['toSnapshot']>;scopes:{type:'PLATFORM'|'TENANT'|'RESOURCE'|'SELF'|'OWNED_RESOURCES';resource:string;resourceId:string|null}[];startsAt:Date|string;endsAt:Date|string|null;status:DelegationStatus;version:number}):DelegationGrant{return new DelegationGrant(p.id,UserId.create(p.grantorId),UserId.create(p.granteeId),Object.freeze([...p.operations]),Object.freeze([...p.targetClasses]),AuthorityCeiling.restore(p.ceiling),Object.freeze(p.scopes.map(s=>AccessScope.create(s.type,s.resource,s.resourceId))),AssignmentPeriod.create(new Date(p.startsAt),p.endsAt?new Date(p.endsAt):null),p.status,p.version);}
  toSnapshot():{id:string;grantorId:string;granteeId:string;operations:string[];targetClasses:string[];ceiling:ReturnType<AuthorityCeiling['toSnapshot']>;scopes:unknown[];startsAt:Date;endsAt:Date|null;status:DelegationStatus;version:number}{return {id:this.id,grantorId:this.grantorId.getValue(),granteeId:this.granteeId.getValue(),operations:[...this.operations],targetClasses:[...this.targetClasses],ceiling:this.ceiling.toSnapshot(),scopes:this.scopes.map(s=>({type:s.type,resource:s.resource,resourceId:s.resourceId})),startsAt:this.period.startsAt,endsAt:this.period.endsAt,status:this.status,version:this.version};}
  allows(actor:string,operation:string,targetClass:string,scope:AccessScope,at=new SystemClock().now()):boolean{return this.status===DelegationStatus.ACTIVE&&this.period.isActive(at)&&this.granteeId.getValue()===actor&&this.operations.includes(operation)&&this.targetClasses.includes(targetClass)&&this.scopes.some(s=>s.contains(scope));}
}

export interface AccessPolicyRule {readonly subjectRoles?:readonly string[];readonly subjectUserIds?:readonly string[];readonly permissionCodes:readonly string[];readonly permissionGrants?:readonly {permissionCode:string;scope:AccessScope}[];readonly resource:string;readonly effect:PermissionEffect;readonly scopes:readonly AccessScope[];readonly conditions?:Readonly<Record<string,string|number|boolean>>;}
export class AccessPolicy extends AggregateRoot {
  private constructor(readonly id:string,private name:string,private priority:number,private rules:readonly AccessPolicyRule[],private status:AccessPolicyStatus,readonly createdBy:string,version=0){super(version);}
  static create(p:{id?:string;name:string;priority:number;rules:readonly AccessPolicyRule[];createdBy:string;now?:Date},actor:ActorContext):AccessPolicy{
    const policyId=p.id??randomUUID();
    const normalizedRules=p.rules.map(rule=>{
      // Never infer a Permission/Scope pairing from two independent legacy lists.
      // New policies must provide explicit atomic grants; legacy snapshots remain readable but inert.
      const grants=(rule.permissionGrants??[]).map(grant=>{if(!(grant.scope instanceof AccessScope))domainError('PCC_USERS_INVALID_POLICY_RULE',PCCUsersErrorReason.INVALID_POLICY,'Each policy Permission must be paired with a validated AccessScope.');return {permissionCode:PermissionCode.create(grant.permissionCode).getValue(),scope:grant.scope};});
      const unique=[...new Map(grants.map(grant=>[[grant.permissionCode,grant.scope.type,grant.scope.resource,grant.scope.resourceId??''].join('|'),grant])).values()];
      return {...rule,resource:rule.resource?.trim().toLowerCase(),permissionGrants:unique,permissionCodes:[...new Set(unique.map(grant=>grant.permissionCode))],scopes:[...new Map(unique.map(grant=>[[grant.scope.type,grant.scope.resource,grant.scope.resourceId??''].join('|'),grant.scope])).values()]};
    });
    if(actor.actorId.getValue()!==p.createdBy||!actor.authority.hasCapability('mayManageAccessPolicies',AccessScope.create('RESOURCE','access-policies',policyId))||!actor.authority.canManage(AccessScope.create('RESOURCE','access-policies',policyId))||normalizedRules.some(rule=>rule.permissionGrants.some(grant=>!actor.authority.canGrant(PermissionCode.create(grant.permissionCode),grant.scope))||rule.permissionGrants.some(grant=>!actor.authority.canManage(grant.scope))))domainError('PCC_USERS_POLICY_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot create this access policy.');
    const name=p.name?.trim();if(!name||!normalizedRules.length||!Number.isInteger(p.priority)||p.priority<0||!p.createdBy?.trim())domainError('PCC_USERS_INVALID_POLICY',PCCUsersErrorReason.INVALID_POLICY,'Invalid access policy.');
    for(const rule of normalizedRules)if(!rule.permissionGrants.length||!rule.resource?.trim()||!Object.values(PermissionEffect).includes(rule.effect))domainError('PCC_USERS_INVALID_POLICY_RULE',PCCUsersErrorReason.INVALID_POLICY,'Each rule requires scoped permission grants, a resource and a valid effect.');
    const rules=normalizedRules.map(rule=>Object.freeze({...(rule.subjectRoles?.length?{subjectRoles:Object.freeze([...rule.subjectRoles])}:{}),...(rule.subjectUserIds?.length?{subjectUserIds:Object.freeze([...rule.subjectUserIds])}:{}),permissionCodes:Object.freeze([...rule.permissionCodes]),permissionGrants:Object.freeze(rule.permissionGrants.map(grant=>Object.freeze({...grant}))),resource:rule.resource,effect:rule.effect,scopes:Object.freeze([...rule.scopes]),...(rule.conditions?{conditions:Object.freeze({...rule.conditions})}:{})}));
    const policy=new AccessPolicy(policyId,name,p.priority,rules,AccessPolicyStatus.DRAFT,p.createdBy);policy.recordEvent(v=>new AggregateCreatedEvent(policy.id,v,'ACCESS_POLICY',actor.actorId.getValue()));return policy;
  }
  activate(actor:ActorContext):void{if(!actor.authority.hasCapability('mayManageAccessPolicies',AccessScope.create('RESOURCE','access-policies',this.id))||!actor.authority.canManage(AccessScope.create('RESOURCE','access-policies',this.id)))domainError('PCC_USERS_POLICY_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot activate access policies.');if(this.status===AccessPolicyStatus.ARCHIVED)domainError('PCC_USERS_POLICY_ARCHIVED',PCCUsersErrorReason.INVALID_POLICY,'Archived policy cannot be activated.');if(this.status===AccessPolicyStatus.ACTIVE)return;this.status=AccessPolicyStatus.ACTIVE;this.recordEvent(v=>new AccessPolicyActivatedEvent(this.id,v,this.id,actor.actorId.getValue()));}
  disable(actor:ActorContext):void{if(!actor.authority.hasCapability('mayManageAccessPolicies',AccessScope.create('RESOURCE','access-policies',this.id))||!actor.authority.canManage(AccessScope.create('RESOURCE','access-policies',this.id)))domainError('PCC_USERS_POLICY_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot disable access policies.');if(this.status!==AccessPolicyStatus.ACTIVE)domainError('PCC_USERS_POLICY_NOT_ACTIVE',PCCUsersErrorReason.CONFLICT,'Only active policies can be disabled.');this.status=AccessPolicyStatus.DISABLED;this.recordEvent(v=>new AccessPolicyDisabledEvent(this.id,v,this.id,actor.actorId.getValue()));}
  static restore(p:{id:string;name:string;priority:number;rules:readonly {subjectRoles?:readonly string[];subjectUserIds?:readonly string[];permissionCodes:readonly string[];permissionGrants?:readonly {permissionCode:string;scope:AccessScope|{type:'PLATFORM'|'TENANT'|'RESOURCE'|'SELF'|'OWNED_RESOURCES';resource:string;resourceId:string|null}}[];resource:string;effect:PermissionEffect;scopes:readonly (AccessScope|{type:'PLATFORM'|'TENANT'|'RESOURCE'|'SELF'|'OWNED_RESOURCES';resource:string;resourceId:string|null})[];conditions?:Readonly<Record<string,string|number|boolean>>}[];status:AccessPolicyStatus;createdBy:string;version:number}):AccessPolicy{
    const rules:AccessPolicyRule[]=p.rules.map(rule=>{
      const scopes=rule.scopes.map(scope=>scope instanceof AccessScope?scope:AccessScope.create(scope.type,scope.resource,scope.resourceId));
      // Old snapshots with detached Permission and Scope arrays are retained for audit/read compatibility.
      // They do not become executable grants until explicitly migrated with an authorized pairing.
      const grants=(rule.permissionGrants??[]).map(grant=>({permissionCode:PermissionCode.create(grant.permissionCode).getValue(),scope:grant.scope instanceof AccessScope?grant.scope:AccessScope.create(grant.scope.type,grant.scope.resource,grant.scope.resourceId)}));
      const unique=[...new Map(grants.map(grant=>[[grant.permissionCode,grant.scope.type,grant.scope.resource,grant.scope.resourceId??''].join('|'),grant])).values()];
      return {...(rule.subjectRoles?.length?{subjectRoles:Object.freeze([...rule.subjectRoles])}:{}),...(rule.subjectUserIds?.length?{subjectUserIds:Object.freeze([...rule.subjectUserIds])}:{}),permissionCodes:Object.freeze(unique.length?[...new Set(unique.map(grant=>grant.permissionCode))]:[...rule.permissionCodes]),permissionGrants:Object.freeze(unique.map(grant=>Object.freeze(grant))),resource:rule.resource,effect:rule.effect,scopes:Object.freeze(unique.length?[...new Map(unique.map(grant=>[[grant.scope.type,grant.scope.resource,grant.scope.resourceId??''].join('|'),grant.scope])).values()]:scopes),...(rule.conditions?{conditions:Object.freeze({...rule.conditions})}:{})};
    });
    return new AccessPolicy(p.id,p.name,p.priority,Object.freeze(rules),p.status,UserId.create(p.createdBy).getValue(),p.version);
  }
  toSnapshot():{id:string;name:string;priority:number;rules:readonly unknown[];status:AccessPolicyStatus;createdBy:string;version:number}{return {id:this.id,name:this.name,priority:this.priority,rules:this.getRules().map(rule=>({...rule,permissionGrants:rule.permissionGrants?.map(grant=>({permissionCode:grant.permissionCode,scope:{type:grant.scope.type,resource:grant.scope.resource,resourceId:grant.scope.resourceId}})),scopes:rule.scopes.map(scope=>({type:scope.type,resource:scope.resource,resourceId:scope.resourceId}))})),status:this.status,createdBy:this.createdBy,version:this.version};}
  getName():string{return this.name;}getStatus():AccessPolicyStatus{return this.status;}getPriority():number{return this.priority;}
  getRules():readonly AccessPolicyRule[]{return this.rules.map(rule=>({...rule,...(rule.subjectRoles?.length?{subjectRoles:[...rule.subjectRoles]}:{}),...(rule.subjectUserIds?.length?{subjectUserIds:[...rule.subjectUserIds]}:{}),permissionCodes:[...rule.permissionCodes],...(rule.permissionGrants?{permissionGrants:rule.permissionGrants.map(grant=>({...grant}))}:{}),scopes:[...rule.scopes],...(rule.conditions?{conditions:{...rule.conditions}}:{})}));}
}

export interface ApprovalRecord {approverId:string;decision:'APPROVE'|'REJECT';reason:string;decidedAt:Date;}
export class AccessChangeRequest extends AggregateRoot {
  private approvals:ApprovalRecord[]=[];private status=AccessChangeRequestStatus.PENDING;
  private constructor(readonly id:string,readonly requesterId:UserId,readonly targetUserId:UserId,readonly changeType:string,readonly payload:Readonly<Record<string,unknown>>,readonly reason:ChangeReason,private readonly requiredApprovals:number,expiresAt:Date,version=0){super(version);this.expiresAtTimestamp=expiresAt.getTime();}
  private readonly expiresAtTimestamp:number;
  private get expiresAt():Date{return new Date(this.expiresAtTimestamp);}
  static create(p:{id?:string;requesterId:string;targetUserId:string;changeType:string;payload:Record<string,unknown>;reason:string;requiredApprovals:number;expiresAt:Date;now?:Date},requesterActor:ActorContext):AccessChangeRequest{
    const requester=UserId.create(p.requesterId),target=UserId.create(p.targetUserId),expiresAt=new Date(p.expiresAt);
    if(!requesterActor.actorId.equals(requester)||requester.equals(target)||!p.changeType?.trim()||!Number.isInteger(p.requiredApprovals)||p.requiredApprovals<1||!Number.isFinite(expiresAt.getTime())||expiresAt<=(p.now??new SystemClock().now()))domainError('PCC_USERS_INVALID_CHANGE_REQUEST',PCCUsersErrorReason.INVALID_VALUE,'Invalid access change request.');
    const payload=immutablePayload(p.payload) as Readonly<Record<string,unknown>>;
    const request=new AccessChangeRequest(p.id??randomUUID(),requester,target,p.changeType,payload,ChangeReason.create(p.reason),p.requiredApprovals,expiresAt);
    request.recordEvent(v=>new AccessChangeRequestedEvent(request.id,v,requester.getValue(),target.getValue(),request.changeType));return request;
  }
  static restore(p:{id:string;requesterId:string;targetUserId:string;changeType:string;payload:Record<string,unknown>;reason:string;requiredApprovals:number;expiresAt:Date|string;approvals:readonly {approverId:string;decision:'APPROVE'|'REJECT';reason:string;decidedAt:Date|string}[];status:AccessChangeRequestStatus;version:number}):AccessChangeRequest{
    const request=new AccessChangeRequest(p.id,UserId.create(p.requesterId),UserId.create(p.targetUserId),p.changeType,immutablePayload(p.payload) as Readonly<Record<string,unknown>>,ChangeReason.create(p.reason),p.requiredApprovals,new Date(p.expiresAt),p.version);
    request.approvals=p.approvals.map(a=>({approverId:UserId.create(a.approverId).getValue(),decision:a.decision,reason:ChangeReason.create(a.reason).getValue(),decidedAt:new Date(a.decidedAt)}));request.status=p.status;return request;
  }
  toSnapshot():{id:string;requesterId:string;targetUserId:string;changeType:string;payload:Readonly<Record<string,unknown>>;reason:string;requiredApprovals:number;expiresAt:Date;approvals:readonly ApprovalRecord[];status:AccessChangeRequestStatus;version:number}{return {id:this.id,requesterId:this.requesterId.getValue(),targetUserId:this.targetUserId.getValue(),changeType:this.changeType,payload:this.payload,reason:this.reason.getValue(),requiredApprovals:this.requiredApprovals,expiresAt:this.expiresAt,approvals:this.getApprovals(),status:this.status,version:this.version};}
  approve(actor:ActorContext,reason:string,at=new SystemClock().now()):void{
    this.ensurePending(at);if(!actor.authority.hasCapability('mayApproveAccessChanges',AccessScope.create('RESOURCE','users',this.targetUserId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','users',this.targetUserId.getValue())))domainError('PCC_USERS_APPROVAL_AUTHORITY_REQUIRED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot approve access changes.');const approverId=actor.actorId.getValue();const id=actor.actorId;if(id.equals(this.requesterId)||id.equals(this.targetUserId))domainError('PCC_USERS_SELF_APPROVAL',PCCUsersErrorReason.SELF_APPROVAL,'Requester and target cannot approve.');if(this.approvals.some(a=>a.approverId===approverId)||!reason?.trim())domainError('PCC_USERS_INVALID_APPROVAL',PCCUsersErrorReason.CONFLICT,'Duplicate approval or missing reason.');
    const decisionReason=reason.trim();this.approvals.push({approverId,decision:'APPROVE',reason:decisionReason,decidedAt:new Date(at)});
    this.recordEvent(v=>new AccessChangeDecisionRecordedEvent(this.id,v,approverId,'APPROVE',this.approvals.length,decisionReason));
    if(this.approvals.filter(a=>a.decision==='APPROVE').length>=this.requiredApprovals){const previous=this.status;this.status=AccessChangeRequestStatus.APPROVED;this.recordEvent(v=>new AccessChangeApprovedEvent(this.id,v,approverId,this.approvals.length));this.recordEvent(v=>new AccessChangeRequestStatusChangedEvent(this.id,v,previous,this.status,approverId));}
  }
  reject(actor:ActorContext,reason:string,at=new SystemClock().now()):void{
    this.ensurePending(at);if(!actor.authority.hasCapability('mayApproveAccessChanges',AccessScope.create('RESOURCE','users',this.targetUserId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','users',this.targetUserId.getValue())))domainError('PCC_USERS_APPROVAL_AUTHORITY_REQUIRED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot reject access changes.');const approverId=actor.actorId.getValue();const id=actor.actorId;if(id.equals(this.requesterId)||id.equals(this.targetUserId)||this.approvals.some(a=>a.approverId===approverId)||!reason?.trim())domainError('PCC_USERS_REJECTION_DENIED',PCCUsersErrorReason.SELF_APPROVAL,'Invalid rejection actor or reason.');
    const decisionReason=reason.trim();this.approvals.push({approverId,decision:'REJECT',reason:decisionReason,decidedAt:new Date(at)});this.recordEvent(v=>new AccessChangeDecisionRecordedEvent(this.id,v,approverId,'REJECT',this.approvals.length,decisionReason));
    const previous=this.status;this.status=AccessChangeRequestStatus.REJECTED;this.recordEvent(v=>new AccessChangeRequestStatusChangedEvent(this.id,v,previous,this.status,approverId));
  }
  markApplied(actor:ActorContext):void{const actorId=actor.actorId.getValue();if(!actor.authority.hasCapability('mayApproveAccessChanges',AccessScope.create('RESOURCE','users',this.targetUserId.getValue()))||!actor.authority.canManage(AccessScope.create('RESOURCE','users',this.targetUserId.getValue()))||actor.actorId.equals(this.requesterId)||actor.actorId.equals(this.targetUserId))domainError('PCC_USERS_APPLICATION_AUTHORITY_REQUIRED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot mark access changes as applied.');if(this.status!==AccessChangeRequestStatus.APPROVED)domainError('PCC_USERS_REQUEST_NOT_APPROVED',PCCUsersErrorReason.APPROVAL_REQUIRED,'Only approved requests can be applied.');const previous=this.status;this.status=AccessChangeRequestStatus.APPLIED;this.recordEvent(v=>new AccessChangeRequestStatusChangedEvent(this.id,v,previous,this.status,actorId));}
  expire(at=new SystemClock().now(),actorId='system:expiry'):void{
    if(this.status!==AccessChangeRequestStatus.PENDING)domainError('PCC_USERS_REQUEST_NOT_PENDING',PCCUsersErrorReason.CONFLICT,'Only pending requests can expire.');
    if(at<this.expiresAt)domainError('PCC_USERS_REQUEST_NOT_EXPIRED',PCCUsersErrorReason.CONFLICT,'The request expiry time has not been reached.');
    const previous=this.status;this.status=AccessChangeRequestStatus.EXPIRED;this.recordEvent(v=>new AccessChangeRequestStatusChangedEvent(this.id,v,previous,this.status,actorId));
  }
  getStatus():AccessChangeRequestStatus{return this.status;}getApprovals():readonly ApprovalRecord[]{return this.approvals.map(a=>({...a,decidedAt:new Date(a.decidedAt)}));}
  private ensurePending(at=new SystemClock().now()):void{if(!Number.isFinite(at.getTime()))domainError('PCC_USERS_INVALID_TIME',PCCUsersErrorReason.INVALID_VALUE,'Invalid decision timestamp.');if(this.status!==AccessChangeRequestStatus.PENDING)domainError('PCC_USERS_REQUEST_NOT_PENDING',PCCUsersErrorReason.CONFLICT,'Request is not pending.');if(at>=this.expiresAt)domainError('PCC_USERS_REQUEST_EXPIRED',PCCUsersErrorReason.EXPIRED,'Access change request expired.');}
}
