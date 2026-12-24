import { randomUUID } from 'node:crypto';
import { SystemClock } from '../../../../../../Shared/Time/Clock.js';
import { AggregateRoot, domainError, PCCUsersErrorReason } from '../Shared/DomainCore.js';
import { AccessScope, ActorContext, AssignmentPeriod, UserId } from '../ValueObjects/PCCUsers.value-objects.js';
import { UserGroupMembershipChangedEvent, AggregateCreatedEvent } from '../Events/PCCUsers.events.js';

export interface UserGroupMember { readonly userId:string; readonly addedBy:string; readonly period:AssignmentPeriod; readonly active:boolean; }

/** Domain ownership for groups remains here; Tags are intentionally not modeled as groups. */
export class UserGroup extends AggregateRoot {
  private readonly members = new Map<string,UserGroupMember>();
  private constructor(readonly id:string,private name:string,readonly createdBy:string,version=0){super(version);}
  static create(input:{id?:string;name:string;createdBy:string},actor:ActorContext):UserGroup {
    const name=input.name?.trim(),createdBy=UserId.create(input.createdBy).getValue();
    const id=input.id??randomUUID();if(!name||name.length>100)domainError('PCC_USERS_INVALID_GROUP',PCCUsersErrorReason.INVALID_VALUE,'Invalid user group name.');
    if(actor.actorId.getValue()!==createdBy||!actor.authority.hasCapability('mayManageUserGroups',AccessScope.create('RESOURCE','user-groups',id))||!actor.authority.canManage(AccessScope.create('RESOURCE','user-groups',id)))domainError('PCC_USERS_GROUP_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot create this user group.');
    const group=new UserGroup(id,name,createdBy);group.recordEvent(v=>new AggregateCreatedEvent(group.id,v,'USER_GROUP',actor.actorId.getValue()));return group;
  }
  static restore(p:{id:string;name:string;createdBy:string;version:number;members:readonly {userId:string;addedBy:string;startsAt:Date|string;endsAt:Date|string|null;active:boolean}[]}):UserGroup {
    const group=new UserGroup(p.id,p.name,UserId.create(p.createdBy).getValue(),p.version);
    for(const member of p.members)group.members.set(UserId.create(member.userId).getValue(),Object.freeze({
      userId:UserId.create(member.userId).getValue(),addedBy:UserId.create(member.addedBy).getValue(),
      period:AssignmentPeriod.create(new Date(member.startsAt),member.endsAt?new Date(member.endsAt):null),active:member.active,
    }));
    return group;
  }
  toSnapshot():{id:string;name:string;createdBy:string;version:number;members:readonly unknown[]} {
    return {id:this.id,name:this.name,createdBy:this.createdBy,version:this.version,members:[...this.members.values()].map(m=>({
      userId:m.userId,addedBy:m.addedBy,startsAt:m.period.startsAt,endsAt:m.period.endsAt,active:m.active,
    }))};
  }
  addMember(userId:string,actor:ActorContext,period=AssignmentPeriod.create()):void {
    const target=UserId.create(userId).getValue();
    if(!actor.authority.hasCapability('mayManageUserGroups',AccessScope.create('RESOURCE','user-groups',this.id))||!actor.authority.canManage(AccessScope.create('RESOURCE','user-groups',this.id))||!actor.authority.canManage(AccessScope.create('RESOURCE','users',target)))domainError('PCC_USERS_GROUP_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot manage user groups.');
    if(actor.actorId.getValue()===target)domainError('PCC_USERS_SELF_ESCALATION',PCCUsersErrorReason.SELF_ESCALATION,'Self-membership changes are forbidden.');
    if(this.members.has(target))domainError('PCC_USERS_GROUP_MEMBER_EXISTS',PCCUsersErrorReason.DUPLICATE_ASSIGNMENT,'User is already a group member.');
    this.members.set(target,Object.freeze({userId:target,addedBy:actor.actorId.getValue(),period,active:true}));
    this.recordEvent(v=>new UserGroupMembershipChangedEvent(this.id,v,target,'ADDED',actor.actorId.getValue()));
  }
  removeMember(userId:string,actor:ActorContext):void {
    const target=UserId.create(userId).getValue();
    if(!actor.authority.hasCapability('mayManageUserGroups',AccessScope.create('RESOURCE','user-groups',this.id))||!actor.authority.canManage(AccessScope.create('RESOURCE','user-groups',this.id))||!actor.authority.canManage(AccessScope.create('RESOURCE','users',target)))domainError('PCC_USERS_GROUP_MANAGEMENT_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,'Actor cannot manage user groups.');
    if(actor.actorId.getValue()===target)domainError('PCC_USERS_SELF_ESCALATION',PCCUsersErrorReason.SELF_ESCALATION,'Self-membership changes are forbidden.');
    if(!this.members.delete(target))domainError('PCC_USERS_GROUP_MEMBER_NOT_FOUND',PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND,'Group member not found.');
    this.recordEvent(v=>new UserGroupMembershipChangedEvent(this.id,v,target,'REMOVED',actor.actorId.getValue()));
  }
  getName():string{return this.name;}
  getMembers(at=new SystemClock().now()):readonly UserGroupMember[]{return [...this.members.values()].filter(m=>m.active&&m.period.isActive(at)).map(m=>Object.freeze({...m}));}
}
