
import { ValueObject, domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';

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
export class AccessScope extends ValueObject {
  private constructor(readonly type:AccessScopeType,readonly resource:string,readonly resourceId:string|null){super();}
  static create(type:AccessScopeType,resource='*',resourceId:string|null=null):AccessScope{
    const r=resource?.trim().toLowerCase(),id=resourceId?.trim()||null;
    if(!r||r.length>120||(id&&id.length>128)||(type==='RESOURCE'&&!id))domainError('PCC_USERS_INVALID_SCOPE',PCCUsersErrorReason.INVALID_VALUE,'Invalid access scope.');
    return new AccessScope(type,r,id);
  }
  contains(other:AccessScope):boolean{return this.type==='PLATFORM'||(this.type===other.type&&this.resource===other.resource&&(this.resourceId===null||this.resourceId===other.resourceId));}
  protected components():readonly unknown[]{return [this.type,this.resource,this.resourceId];}
}
export class ChangeReason extends ValueObject {
  private constructor(private readonly value:string){super();}
  static create(value:string):ChangeReason{const v=value?.trim();if(!v||v.length<3||v.length>1000)domainError('PCC_USERS_INVALID_REASON',PCCUsersErrorReason.INVALID_VALUE,'A reason between 3 and 1000 characters is required.');return new ChangeReason(v);}
  getValue():string{return this.value;} protected components():readonly unknown[]{return [this.value];}
}
export class AssignmentPeriod extends ValueObject {
  private constructor(readonly startsAt:Date,readonly endsAt:Date|null){super();}
  static create(start=new Date(),end:Date|null=null):AssignmentPeriod{const s=new Date(start),e=end?new Date(end):null;if(!Number.isFinite(s.getTime())||(e&&(!Number.isFinite(e.getTime())||e<=s)))domainError('PCC_USERS_INVALID_PERIOD',PCCUsersErrorReason.INVALID_VALUE,'Invalid assignment period.');return new AssignmentPeriod(s,e);}
  isActive(at=new Date()):boolean{return this.startsAt<=at&&(!this.endsAt||at<this.endsAt);}
  protected components():readonly unknown[]{return [this.startsAt.toISOString(),this.endsAt?.toISOString()??null];}
}
export class AuthorityCeiling extends ValueObject {
  private constructor(readonly maxRoleRank:number,readonly maxLevelRank:number,readonly permissionCodes:readonly string[],readonly scopes:readonly AccessScope[],readonly mayAppointAdmins:boolean,readonly mayManageAdminLevels:boolean){super();}
  static create(p:{maxRoleRank:number;maxLevelRank:number;permissionCodes?:string[];scopes?:AccessScope[];mayAppointAdmins?:boolean;mayManageAdminLevels?:boolean}):AuthorityCeiling{
    if(!Number.isInteger(p.maxRoleRank)||p.maxRoleRank<0||!Number.isInteger(p.maxLevelRank)||p.maxLevelRank<0)domainError('PCC_USERS_INVALID_CEILING',PCCUsersErrorReason.INVALID_VALUE,'Invalid authority ceiling.');
    return new AuthorityCeiling(p.maxRoleRank,p.maxLevelRank,[...new Set((p.permissionCodes??[]).map(x=>PermissionCode.create(x).getValue()))],[...(p.scopes??[])],p.mayAppointAdmins??false,p.mayManageAdminLevels??false);
  }
  canGrant(code:PermissionCode):boolean{return this.permissionCodes.includes(code.getValue());}
  canManage(scope:AccessScope):boolean{return this.scopes.some(s=>s.contains(scope));}
  dominates(other:AuthorityCeiling):boolean{return this.maxRoleRank>=other.maxRoleRank&&this.maxLevelRank>=other.maxLevelRank&&other.permissionCodes.every(p=>this.permissionCodes.includes(p))&&other.scopes.every(s=>this.canManage(s))&&(this.mayAppointAdmins||!other.mayAppointAdmins)&&(this.mayManageAdminLevels||!other.mayManageAdminLevels);}
  protected components():readonly unknown[]{return [this.maxRoleRank,this.maxLevelRank,this.permissionCodes,this.scopes.map(s=>[s.type,s.resource,s.resourceId]),this.mayAppointAdmins,this.mayManageAdminLevels];}
}
export class ActorContext {
  constructor(readonly actorId:UserId,readonly authority:AuthorityCeiling,readonly authenticatedAt:Date,readonly approvalContextId:string|null=null){if(!Number.isFinite(authenticatedAt.getTime()))domainError('PCC_USERS_INVALID_ACTOR_CONTEXT',PCCUsersErrorReason.INVALID_VALUE,'Invalid actor context.');}
  isActingOn(userId:UserId):boolean{return this.actorId.equals(userId);}
}
