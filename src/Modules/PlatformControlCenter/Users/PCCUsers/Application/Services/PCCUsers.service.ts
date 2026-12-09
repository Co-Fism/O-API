import { AccountControlStatus, AssignmentStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { UserId, RoleId, LevelId, AccessScope, ActorContext, AuthorityCeiling } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { ProvisionSellerAccessUseCase } from './ProvisionSellerAccess.use-case.js';
import { PCCUserProvisioningRepository, PCCUserRegistryRecord } from '../Ports/PCCUserProvisioning.port.js';
import { UserAccessProfileRepository, RoleDefinitionRepository, LevelDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';

export interface PCCEffectiveAccessProfile {
  readonly userId: string;
  readonly status: AccountControlStatus;
  readonly version: number;
  readonly roles: readonly { id: string; key: string; rank: number }[];
  readonly levels: readonly { roleId: string; roleKey: string; id: string; key: string; rank: number }[];
}

/** Application orchestration only; no NestJS, Mongoose or database model dependency. */
export class PCCUsersService {
  constructor(
    private readonly provisioning: PCCUserProvisioningRepository,
    private readonly profiles: UserAccessProfileRepository,
    private readonly roles: RoleDefinitionRepository,
    private readonly levels: LevelDefinitionRepository,
    private readonly provisionSellerAccess?: ProvisionSellerAccessUseCase,
  ) {}

  registerUser(userId:string,initialStatus:AccountControlStatus,actorId='system:user-provisioning',idempotencyKey?:string):Promise<PCCUserRegistryRecord> {
    return this.provisioning.registerUser(UserId.create(userId).getValue(),UserId.create(actorId).getValue(),initialStatus,idempotencyKey);
  }
  async provisionSellerAccessFromApprovedApplication(input:{userId:string;applicationId:string;approvedBy:string;reason:string;idempotencyKey:string}):Promise<void> {
    if (!this.provisionSellerAccess) throw new Error('Trusted Seller provisioning use case is not configured.');
    const userId=UserId.create(input.userId);
    const profile=await this.profiles.findByUserId(userId);
    if(!profile) throw new Error('Seller applicant PCC access profile is missing.');
    const actor=new ActorContext(
      UserId.create('system:seller-application'),
      AuthorityCeiling.create({
        maxRoleRank:0,maxLevelRank:0,mayProvisionSellerRole:true,
        scopes:[
          AccessScope.create('RESOURCE','users',userId.getValue()),
          AccessScope.create('RESOURCE','roles','pcc.role.seller'),
          AccessScope.create('RESOURCE','levels','pcc.level.seller.new'),
        ],
      }),
      new Date(),
      input.applicationId,
    );
    await this.provisionSellerAccess.execute({
      userId:userId.getValue(),
      applicationId:input.applicationId,
      approvedBy:input.approvedBy,
      reason:input.reason,
      actor,
      idempotencyKey:input.idempotencyKey,
      expectedVersion:profile.version,
    });
  }

  findByUserId(userId:string):Promise<PCCUserRegistryRecord|null> {
    return this.provisioning.findByUserId(UserId.create(userId).getValue());
  }
  hasAccessProfile(userId:string):Promise<boolean> {
    return this.provisioning.hasAccessProfile(UserId.create(userId).getValue());
  }
  getAccountControlProfile(userId:string):Promise<{status:AccountControlStatus;version:number}|null> {
    return this.provisioning.getAccountControlProfile(UserId.create(userId).getValue());
  }

  /**
   * Resolves authorization from PCC assignments and canonical definitions.
   * It never falls back to legacy User/JWT role data. Invalid or dangling
   * assignments fail closed instead of being silently ignored.
   */
  async getEffectiveAccessProfile(userId:string, at=new Date()):Promise<PCCEffectiveAccessProfile|null> {
    if (!Number.isFinite(at.getTime())) throw new Error('PCC authorization evaluation timestamp is invalid.');
    const id=UserId.create(userId);
    const [profile,control]=await Promise.all([
      this.profiles.findByUserId(id),
      this.getAccountControlProfile(id.getValue()),
    ]);
    if (!profile || !control) return null;
    if (profile.version!==control.version || profile.getStatus()!==control.status) {
      throw new Error('PCC access profile and account-control projection are inconsistent.');
    }

    const activeRoles=profile.getRoleAssignments().filter(x =>
      (x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.isActive(at));
    const roleIds=activeRoles.map(x=>x.roleId);
    if (new Set(roleIds).size!==roleIds.length) throw new Error('PCC access profile contains duplicate active Role assignments.');

    const roleDefinitions=await Promise.all(activeRoles.map(x=>this.roles.findById(RoleId.create(x.roleId))));
    const resolvedRoles=roleDefinitions.map(role=>{
      if(!role||!role.isActive()) throw new Error('PCC access profile contains a missing or inactive Role definition.');
      return {id:role.toSnapshot().id,key:role.getKey().toUpperCase(),rank:role.getRank(),roleKey:role.getKey()};
    });

    const activeLevels=profile.getLevelAssignments().filter(x =>
      (x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.isActive(at));
    const resolvedLevels=await Promise.all(activeLevels.map(async assignment=>{
      const [role,level]=await Promise.all([
        this.roles.findById(RoleId.create(assignment.roleId)),
        this.levels.findById(LevelId.create(assignment.levelId)),
      ]);
      if(!role||!role.isActive()||!level||!level.isActive()
        ||level.getRoleKey()!==role.getKey()
        ||!resolvedRoles.some(active=>active.id===assignment.roleId)) {
        throw new Error('PCC access profile contains a dangling or role-mismatched Level assignment.');
      }
      return {roleId:assignment.roleId,roleKey:role.getKey().toUpperCase(),id:level.toSnapshot().id,key:level.getKey().toUpperCase(),rank:level.getRank()};
    }));
    const activeLevelRoleIds=resolvedLevels.map(x=>x.roleId);
    if(new Set(activeLevelRoleIds).size!==activeLevelRoleIds.length) throw new Error('PCC access profile contains multiple active Levels for one Role.');

    return Object.freeze({
      userId:id.getValue(),status:control.status,version:control.version,
      roles:Object.freeze(resolvedRoles.map(({id,key,rank})=>Object.freeze({id,key,rank}))),
      levels:Object.freeze(resolvedLevels.map(x=>Object.freeze(x))),
    });
  }
}
