import { AccountControlStatus, AssignmentStatus, PermissionEffect } from '../../Domain/Enums/PCCUsers.enums.js';
import { UserId, RoleId, LevelId, AccessScope, ActorContext, AuthorityCeiling, PermissionCode, PermissionGrant, PCC_USER_CAPABILITY_PERMISSION_MAP } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { AssignUserRoleUseCase } from './AssignUserRole.use-case.js';
import { AssignUserLevelUseCase } from './AssignUserLevel.use-case.js';
import { PCCUserProvisioningRepository, PCCUserRegistryRecord } from '../Ports/PCCUserProvisioning.port.js';
import { UserAccessProfileRepository, RoleDefinitionRepository, LevelDefinitionRepository, PermissionCatalogRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';

export interface PCCEffectiveAccessProfile {
  readonly userId: string;
  readonly status: AccountControlStatus;
  readonly version: number;
  readonly roles: readonly { id: string; key: string; rank: number }[];
  readonly levels: readonly { roleId: string; roleKey: string; id: string; key: string; rank: number }[];
  readonly permissionGrants: readonly ReturnType<PermissionGrant['toSnapshot']>[];
}

/** Application orchestration only; no NestJS, Mongoose or database model dependency. */
export class PCCUsersService {
  constructor(
    private readonly provisioning: PCCUserProvisioningRepository,
    private readonly profiles: UserAccessProfileRepository,
    private readonly roles: RoleDefinitionRepository,
    private readonly levels: LevelDefinitionRepository,
    private readonly assignUserRole?: AssignUserRoleUseCase,
    private readonly assignUserLevel?: AssignUserLevelUseCase,
    private readonly permissionCatalog?: PermissionCatalogRepository,
  ) {}

  registerUser(userId:string,initialStatus:AccountControlStatus,actorId='system:user-provisioning',idempotencyKey?:string):Promise<PCCUserRegistryRecord> {
    return this.provisioning.registerUser(UserId.create(userId).getValue(),UserId.create(actorId).getValue(),initialStatus,idempotencyKey);
  }
  async assertInitialUserRoleProvisioningReady(initialRole:'USER'|'CUSTOMER'='USER'):Promise<void> {
    if (!this.assignUserRole || (initialRole==='CUSTOMER'&&!this.assignUserLevel)) {
      throw new Error('Initial User Role/Level provisioning use cases are not configured.');
    }
    const roleKey=initialRole.toLowerCase();
    const role=await this.roles.findByKey(roleKey);
    if(!role||!role.isActive()||!role.isAssignable()||role.id.getValue()!=='pcc.role.'+roleKey) {
      throw new Error('Canonical assignable '+initialRole+' Role definition is unavailable; new account registration is not ready.');
    }
    if(initialRole==='CUSTOMER'){
      const level=await this.levels.findByKey('customer.new');
      if(!level||!level.isActive()||level.getRoleKey()!=='customer'||level.id.getValue()!=='pcc.level.customer.new'){
        throw new Error('Canonical CUSTOMER.NEW Level definition is unavailable; new account registration is not ready.');
      }
    }
  }

  async registerNewUser(userId:string,initialStatus:AccountControlStatus,initialRole:'USER'|'CUSTOMER'='USER'):Promise<PCCUserRegistryRecord> {
    if (!this.assignUserRole) throw new Error('Initial USER Role provisioning use case is not configured.');
    const id=UserId.create(userId);
    const record=await this.registerUser(id.getValue(),initialStatus,'system:user-registration');
    const profile=await this.profiles.findByUserId(id);
    if(!profile) throw new Error('New user PCC access profile was not provisioned.');
    await this.assertInitialUserRoleProvisioningReady(initialRole);
    const now=new Date();
    const roleKey=initialRole.toLowerCase();
    const role=await this.roles.findByKey(roleKey);
    if(!role||!role.isActive()||!role.isAssignable()||role.id.getValue()!=='pcc.role.'+roleKey) {
      throw new Error('Canonical '+initialRole+' Role definition is unavailable; registration cannot complete.');
    }
    const assignedRoles=profile.getRoleAssignments().filter(item =>
      item.status===AssignmentStatus.ACTIVE||item.status===AssignmentStatus.SCHEDULED);
    const existingPermissions=profile.getPermissionAssignments().filter(item =>
      item.status===AssignmentStatus.ACTIVE||item.status===AssignmentStatus.SCHEDULED);
    if(existingPermissions.length>0) throw new Error('New identity already has Permission assignments; automatic correction is denied.');
    const existingLevels=profile.getLevelAssignments().filter(item =>
      item.status===AssignmentStatus.ACTIVE||item.status===AssignmentStatus.SCHEDULED);
    if(initialRole==='USER'&&existingLevels.length>0) throw new Error('Initial USER identity cannot carry a Level assignment.');
    if(assignedRoles.length===1&&assignedRoles[0]?.roleId===role.id.getValue()){
      if(initialRole==='CUSTOMER') await this.ensureInitialCustomerLevel(id.getValue(),role.id.getValue());
      return record;
    }
    if(assignedRoles.length>0) throw new Error('New identity already has a conflicting PCC Role assignment; automatic correction is denied.');
    const actor=new ActorContext(
      UserId.create('system:user-registration'),
      AuthorityCeiling.create({
        maxRoleRank:1,maxLevelRank:0,mayAssignRoles:true,
        permissionGrants:[PermissionGrant.create({
          permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayAssignRoles.code,
          scope:AccessScope.create('RESOURCE','users',id.getValue()),source:'DIRECT',
        })],
        scopes:[
          AccessScope.create('RESOURCE','users',id.getValue()),
          AccessScope.create('RESOURCE','roles',role.id.getValue()),
        ],
      }),
      now,
    );
    await this.assignUserRole.execute({
      userId:id.getValue(),
      roleId:role.id.getValue(),
      reason:'Initial '+initialRole+' Role for a newly registered identity.',
      actor,
      idempotencyKey:'pcc-initial-'+roleKey+'-role:'+id.getValue(),
      expectedVersion:profile.version,
    });
    if(initialRole==='CUSTOMER') await this.ensureInitialCustomerLevel(id.getValue(),role.id.getValue());
    return record;
  }

  private async ensureInitialCustomerLevel(userId:string,roleId:string):Promise<void> {
    if(!this.assignUserLevel) throw new Error('Initial CUSTOMER Level provisioning use case is not configured.');
    const level=await this.levels.findByKey('customer.new');
    if(!level||!level.isActive()||level.getRoleKey()!=='customer'||level.id.getValue()!=='pcc.level.customer.new'){
      throw new Error('Canonical CUSTOMER.NEW Level definition is unavailable.');
    }
    const id=UserId.create(userId);
    const profile=await this.profiles.findByUserId(id);
    if(!profile) throw new Error('CUSTOMER PCC access profile is missing.');
    const allAssignments=profile.getLevelAssignments().filter(item =>
      item.status===AssignmentStatus.ACTIVE||item.status===AssignmentStatus.SCHEDULED);
    if(allAssignments.some(item=>item.roleId!==roleId)) throw new Error('Initial CUSTOMER identity contains a Level for an unexpected Role.');
    const assignments=allAssignments.filter(item => item.roleId===roleId);
    if(assignments.length===1&&assignments[0]?.levelId===level.id.getValue()) return;
    if(assignments.length>0) throw new Error('New CUSTOMER identity already has a conflicting Level assignment.');
    const actor=new ActorContext(
      UserId.create('system:user-registration'),
      AuthorityCeiling.create({
        maxRoleRank:1,maxLevelRank:0,mayAssignLevels:true,
        permissionGrants:[PermissionGrant.create({
          permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayAssignLevels.code,
          scope:AccessScope.create('RESOURCE','users',userId),source:'DIRECT',
        })],
        scopes:[
          AccessScope.create('RESOURCE','users',userId),
          AccessScope.create('RESOURCE','roles',roleId),
          AccessScope.create('RESOURCE','levels',level.id.getValue()),
        ],
      }),
      new Date(),
    );
    await this.assignUserLevel.execute({
      userId,roleId,levelId:level.id.getValue(),
      reason:'Initial CUSTOMER.NEW Level for a newly registered identity.',
      actor,idempotencyKey:'pcc-initial-customer-level:'+userId,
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
    const resolvedRoleDefinitions=roleDefinitions.map(role=>{
      if(!role||!role.isActive()) throw new Error('PCC access profile contains a missing or inactive Role definition.');
      if(role.getUnscopedPermissionCodes().length>0) throw new Error('PCC access profile contains legacy Role permissions without explicit scopes.');
      return role;
    });
    const resolvedRoles=resolvedRoleDefinitions.map(role=>({id:role.toSnapshot().id,key:role.getKey().toUpperCase(),rank:role.getRank(),roleKey:role.getKey()}));

    const permissionGrants:PermissionGrant[]=[];
    const addGrant=async(code:string,scope:AccessScope,source:'ROLE'|'DIRECT',validity:import('../../Domain/ValueObjects/PCCUsers.value-objects.js').AssignmentPeriod)=>{
      if(!this.permissionCatalog) throw new Error('Permission catalog is required to resolve effective Permission grants.');
      const normalizedCode=PermissionCode.create(code).getValue();
      const definition=await this.permissionCatalog.findActive(normalizedCode);
      if(!definition||definition.code!==normalizedCode||!definition.resource||scope.resource!==definition.resource) throw new Error('PCC access profile contains a missing or inactive Permission definition or Permission/Scope resource mismatch.');
      permissionGrants.push(PermissionGrant.create({permissionCode:normalizedCode,scope,effect:PermissionEffect.ALLOW,source,validity}));
    };
    for(let index=0;index<resolvedRoleDefinitions.length;index++){
      const role=resolvedRoleDefinitions[index]!;
      const assignment=activeRoles[index]!;
      for(const grant of role.getPermissionGrants()) await addGrant(grant.permissionCode.getValue(),grant.scope,'ROLE',assignment.period);
    }
    const activePermissionAssignments=profile.getPermissionAssignments().filter(x=>
      (x.status===AssignmentStatus.ACTIVE||x.status===AssignmentStatus.SCHEDULED)&&x.period.isActive(at));
    for(const assignment of activePermissionAssignments) await addGrant(assignment.code,assignment.scope,'DIRECT',assignment.period);
    const grantSnapshots=permissionGrants.map(grant=>grant.toSnapshot());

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
      permissionGrants:Object.freeze(grantSnapshots.map(x=>Object.freeze(x))),
    });
  }
}
