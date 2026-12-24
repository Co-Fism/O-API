import {
  LevelDefinition,
  RoleDefinition,
} from '../../Domain/Entities/PCCUsers.entities.js';
import {
  LevelDefinitionRepository,
  RoleDefinitionRepository,
} from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { LevelKind, RoleKind } from '../../Domain/Enums/PCCUsers.enums.js';
import { AccessScope, ActorContext, LevelId, RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import {
  NPCC_STANDARD_LEVELS,
  NPCC_STANDARD_ROLES,
} from '../../Domain/Catalog/NPCCStandardAccessCatalog.js';

export interface NPCCStandardCatalogSeedResult {
  readonly createdRoles: number;
  readonly unchangedRoles: number;
  readonly createdLevels: number;
  readonly unchangedLevels: number;
}

/**
 * Internal bootstrap operation. It is intentionally not exposed by an HTTP
 * controller and never fabricates a system actor. The caller must provide an
 * authenticated, explicitly authorized bootstrap ActorContext.
 *
 * Seeding is resumable: existing matching definitions are left untouched;
 * conflicting definitions stop the run rather than being silently overwritten.
 */
export class NPCCStandardCatalogSeeder {
  constructor(
    private readonly roles: RoleDefinitionRepository,
    private readonly levels: LevelDefinitionRepository,
  ) {}

  async execute(actor: ActorContext): Promise<NPCCStandardCatalogSeedResult> {
    if (
      NPCC_STANDARD_ROLES.some((role) =>
        !actor.authority.hasCapability('mayManageRoleDefinitions',AccessScope.create('RESOURCE','roles',role.id)) ||
        role.rank > actor.authority.maxRoleRank ||
        !actor.authority.canManage(AccessScope.create('RESOURCE', 'roles', role.id)),
      ) ||
      NPCC_STANDARD_LEVELS.some((level) =>
        !actor.authority.hasCapability('mayManageLevelDefinitions',AccessScope.create('RESOURCE','levels',level.id)) ||
        level.authorityRank > actor.authority.maxLevelRank ||
        !actor.authority.canManage(AccessScope.create('RESOURCE', 'levels', level.id)),
      )
    ) {
      domainError(
        'PCC_USERS_NPCC_CATALOG_SEED_DENIED',
        PCCUsersErrorReason.INSUFFICIENT_DELEGATION,
        'Actor is not authorized to seed the complete NPCC standard catalog.',
      );
    }

    let createdRoles = 0;
    let unchangedRoles = 0;
    let createdLevels = 0;
    let unchangedLevels = 0;

    for (const definition of NPCC_STANDARD_ROLES) {
      const existing = await this.roles.findByKey(definition.key);
      if (!existing && await this.roles.findById(RoleId.create(definition.id))) {
        domainError('PCC_USERS_NPCC_CATALOG_DRIFT', PCCUsersErrorReason.CONFLICT, `Existing Role identifier for "${definition.key}" is owned by another definition.`, { definitionKey: definition.key });
      }
      if (existing) {
        const snapshot = existing.toSnapshot();
        const matches =
          snapshot.id === definition.id &&
          snapshot.key === definition.key &&
          snapshot.name === definition.name &&
          snapshot.kind === RoleKind.BUILT_IN &&
          snapshot.rank === definition.rank &&
          snapshot.protectedRole === true &&
          snapshot.adminRole === definition.adminRole &&
          snapshot.assignable === definition.assignable &&
          snapshot.active === true &&
          snapshot.permissions.length === 0;
        if (!matches) {
          domainError(
            'PCC_USERS_NPCC_CATALOG_DRIFT',
            PCCUsersErrorReason.CONFLICT,
            `Existing Role definition "${definition.key}" conflicts with the NPCC standard catalog.`,
            { definitionKey: definition.key },
          );
        }
        unchangedRoles++;
        continue;
      }

      const role = RoleDefinition.create({
        id: definition.id,
        key: definition.key,
        name: definition.name,
        kind: RoleKind.BUILT_IN,
        rank: definition.rank,
        protected: true,
        adminRole: definition.adminRole,
        assignable: definition.assignable,
        permissions: [],
        createdBy: actor.actorId.getValue(),
      }, actor);
      await this.roles.save(role, 0);
      createdRoles++;
    }

    for (const definition of NPCC_STANDARD_LEVELS) {
      const existing = await this.levels.findByKey(definition.key);
      if (!existing && await this.levels.findById(LevelId.create(definition.id))) {
        domainError('PCC_USERS_NPCC_CATALOG_DRIFT', PCCUsersErrorReason.CONFLICT, `Existing Level identifier for "${definition.key}" is owned by another definition.`, { definitionKey: definition.key });
      }
      if (existing) {
        const snapshot = existing.toSnapshot();
        const matches =
          snapshot.id === definition.id &&
          snapshot.key === definition.key &&
          snapshot.name === definition.name &&
          snapshot.kind === LevelKind.BUILT_IN &&
          snapshot.rank === definition.authorityRank &&
          snapshot.roleKey === definition.roleKey &&
          snapshot.protectedLevel === true &&
          snapshot.active === true;
        if (!matches) {
          domainError(
            'PCC_USERS_NPCC_CATALOG_DRIFT',
            PCCUsersErrorReason.CONFLICT,
            `Existing Level definition "${definition.key}" conflicts with the NPCC standard catalog.`,
            { definitionKey: definition.key },
          );
        }
        unchangedLevels++;
        continue;
      }

      const level = LevelDefinition.create({
        id: definition.id,
        key: definition.key,
        name: definition.name,
        kind: LevelKind.BUILT_IN,
        rank: definition.authorityRank,
        roleKey: definition.roleKey,
        protected: true,
      }, actor);
      await this.levels.save(level, 0);
      createdLevels++;
    }

    return Object.freeze({ createdRoles, unchangedRoles, createdLevels, unchangedLevels });
  }
}
