import { AccountControlStatus, AssignmentStatus, PermissionEffect } from '../../Domain/Enums/PCCUsers.enums.js';
import { UserAccessProfileRepository, RoleDefinitionRepository, LevelDefinitionRepository, PermissionCatalogRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PCCUserProvisioningRepository } from '../Ports/PCCUserProvisioning.port.js';
import { AccessScope, ActorContext, AuthorityCeiling, LevelId, PermissionCode, PermissionGrant, RoleId, UserId, PCC_USER_CAPABILITY_PERMISSION_MAP, PCC_SCOPE_MANAGEMENT_PERMISSION_RESOURCES } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import type { AuthorityCapabilities } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';

/**
 * Builds command authority only from active PCC state. Legacy User fields and
 * JWT role claims are intentionally not accepted as authority inputs.
 */
export class PCCActorContextFactory {
  constructor(
    private readonly provisioning: PCCUserProvisioningRepository,
    private readonly profiles: UserAccessProfileRepository,
    private readonly roles: RoleDefinitionRepository,
    private readonly levels: LevelDefinitionRepository,
    private readonly permissions: PermissionCatalogRepository,
  ) {}

  async create(actorId: string, at = new Date()): Promise<ActorContext> {
    if (!Number.isFinite(at.getTime())) throw new Error('PCC actor evaluation time is invalid.');
    const id = UserId.create(actorId);
    const [control, profile] = await Promise.all([
      this.provisioning.getAccountControlProfile(id.getValue()),
      this.profiles.findByUserId(id),
    ]);
    if (!control || !profile || control.status !== AccountControlStatus.ACTIVE) {
      throw new Error('PCC actor is missing an active account-control profile.');
    }
    if (profile.getStatus() !== AccountControlStatus.ACTIVE || profile.version !== control.version) {
      throw new Error('PCC actor profile and account-control projection are inconsistent.');
    }

    const activeRoles = profile.getRoleAssignments().filter(item =>
      (item.status === AssignmentStatus.ACTIVE || item.status === AssignmentStatus.SCHEDULED) && item.period.isActive(at));
    const activeLevels = profile.getLevelAssignments().filter(item =>
      (item.status === AssignmentStatus.ACTIVE || item.status === AssignmentStatus.SCHEDULED) && item.period.isActive(at));
    const activeRoleIds = activeRoles.map(item => item.roleId);
    if (new Set(activeRoleIds).size !== activeRoleIds.length) throw new Error('PCC actor has duplicate active Role assignments.');
    const activeLevelRoleIds = activeLevels.map(item => item.roleId);
    if (new Set(activeLevelRoleIds).size !== activeLevelRoleIds.length) throw new Error('PCC actor has multiple active Levels for one Role.');
    const roleDefinitions = await Promise.all(activeRoles.map(item => this.roles.findById(RoleId.create(item.roleId))));
    if (roleDefinitions.some(role => !role || !role.isActive())) {
      throw new Error('PCC actor has a missing or inactive Role definition.');
    }
    const roles = roleDefinitions.filter((role): role is NonNullable<typeof role> => Boolean(role));
    const levels = await Promise.all(activeLevels.map(async assignment => {
      const [role, level] = await Promise.all([
        this.roles.findById(RoleId.create(assignment.roleId)),
        this.levels.findById(LevelId.create(assignment.levelId)),
      ]);
      if (!role || !role.isActive() || !level || !level.isActive() || level.getRoleKey() !== role.getKey()
        || !activeRoles.some(active => active.roleId === assignment.roleId)) {
        throw new Error('PCC actor has a dangling or mismatched Level assignment.');
      }
      return level;
    }));

    const permissionGrants: PermissionGrant[] = [];
    const add = async (code: string, scope: AccessScope, source: 'ROLE'|'DIRECT', validity: import('../../Domain/ValueObjects/PCCUsers.value-objects.js').AssignmentPeriod) => {
      const normalizedCode=PermissionCode.create(code).getValue();
      const definition = await this.permissions.findActive(normalizedCode);
      if (!definition || definition.code!==normalizedCode || !definition.resource || scope.resource!==definition.resource) throw new Error('PCC actor references a missing or inactive permission definition or a Permission/Scope resource mismatch.');
      permissionGrants.push(PermissionGrant.create({permissionCode:normalizedCode,scope,effect:PermissionEffect.ALLOW,source,validity}));
    };

    for (let index=0; index<roles.length; index++) {
      const role=roles[index]!;
      const assignment=activeRoles[index]!;
      if (role.getUnscopedPermissionCodes().length>0) {
        throw new Error('PCC actor has legacy Role permissions without explicit scopes; authority resolution fails closed.');
      }
      for (const grant of role.getPermissionGrants()) {
        await add(grant.permissionCode.getValue(),grant.scope,'ROLE',assignment.period);
      }
    }
    for (const assignment of profile.getPermissionAssignments()) {
      if ((assignment.status === AssignmentStatus.ACTIVE || assignment.status === AssignmentStatus.SCHEDULED)
        && assignment.period.isActive(at)) {
        await add(assignment.code, assignment.scope, 'DIRECT', assignment.period);
      }
    }

    const permissionCodes = [...new Set(permissionGrants.map(grant=>grant.permissionCode.getValue()))];
    // Scope-management authority is sourced only from dedicated, resource-specific
    // governance permissions. An ordinary permission's execution scope is never
    // promoted into authority to manage that scope.
    const scopeManagementScopes = permissionGrants
      .filter(grant => PCC_SCOPE_MANAGEMENT_PERMISSION_RESOURCES[grant.permissionCode.getValue()] === grant.scope.resource)
      .map(grant => grant.scope);
    const capabilities: AuthorityCapabilities = {
      mayChangeAccountStatus:false,
      mayAssignRoles:false,
      mayAssignLevels:false,
      mayGrantPermissions:false,
      mayRevokeAccess:false,
      mayManageRoleDefinitions:false,
      mayManageLevelDefinitions:false,
      mayAppointAdmins:false,
      mayManageAdminLevels:false,
      mayManageAccessPolicies:false,
      mayManageDelegations:false,
      mayApproveAccessChanges:false,
      mayManageUserGroups:false,
      mayManagePermissionCatalog:false,
      mayCreateCustomRoles:false,
      mayCreateCustomLevels:false,
      mayManageSystemPermissions:false,
      mayProvisionUserAccessProfile:false,
    };
    for(const capability of Object.keys(PCC_USER_CAPABILITY_PERMISSION_MAP) as (keyof AuthorityCapabilities)[]) {
      const required=PCC_USER_CAPABILITY_PERMISSION_MAP[capability];
      capabilities[capability]=permissionGrants.some(grant =>
        grant.permissionCode.getValue()===required.code &&
        grant.scope.resource===required.resource &&
        grant.appliesTo(required.code,grant.scope,at),
      );
    }
    return new ActorContext(
      id,
      AuthorityCeiling.create({
        maxRoleRank: roles.reduce((max, role) => Math.max(max, role.getRank()), 0),
        maxLevelRank: levels.reduce((max, level) => Math.max(max, level.getRank()), 0),
        permissionCodes,
        permissionGrants,
        scopes: scopeManagementScopes,
        ...capabilities,
      }),
      at,
    );
  }
}
