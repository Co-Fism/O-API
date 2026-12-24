import { PermissionDefinition } from '../../Domain/Entities/PCCUsers.entities.js';
import { PermissionCatalogRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PermissionRisk } from '../../Domain/Enums/PCCUsers.enums.js';
import { AccessScope, ActorContext, PermissionCode } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { NPCC_STANDARD_PERMISSIONS } from '../../Domain/Catalog/NPCCStandardAccessCatalog.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';

export interface NPCCStandardPermissionSeedResult {
  readonly created:number;
  readonly unchanged:number;
}

/**
 * Seeds immutable NPCC Permission definitions after a separately trusted
 * bootstrap has established the first catalog administrator. This service
 * never fabricates an ActorContext or grants Permissions to any principal.
 */
export class NPCCStandardPermissionCatalogSeeder {
  constructor(private readonly catalog:PermissionCatalogRepository) {}

  async execute(actor:ActorContext):Promise<NPCCStandardPermissionSeedResult> {
    let created=0,unchanged=0;
    for(const entry of NPCC_STANDARD_PERMISSIONS) {
      const code=PermissionCode.create(entry.code);
      const scope=AccessScope.create('RESOURCE','permissions',entry.code);
      if(!actor.authority.hasCapability('mayManagePermissionCatalog',scope)||!actor.authority.canManage(scope)
        ||(entry.systemOwned&&!actor.authority.hasCapability('mayManageSystemPermissions',scope))) {
        domainError('PCC_USERS_STANDARD_PERMISSION_SEED_DENIED',PCCUsersErrorReason.INSUFFICIENT_DELEGATION,
          'Actor is not authorized to seed every canonical NPCC Permission definition.',{permissionCode:entry.code});
      }
      const existing=await this.catalog.findByCode(code);
      if(existing) {
        const snapshot=existing.toSnapshot();
        if(snapshot.resource!==entry.resource||snapshot.action!==entry.action||snapshot.risk!==entry.risk
          ||snapshot.delegable!==entry.delegable||snapshot.systemOwned!==entry.systemOwned||snapshot.active!==true) {
          domainError('PCC_USERS_STANDARD_PERMISSION_CATALOG_DRIFT',PCCUsersErrorReason.CONFLICT,
            'An existing canonical Permission definition conflicts with the NPCC catalog.',{permissionCode:entry.code});
        }
        unchanged++;
        continue;
      }
      const definition=PermissionDefinition.create({
        code:entry.code,resource:entry.resource,action:entry.action,risk:entry.risk as PermissionRisk,
        delegable:entry.delegable,systemOwned:entry.systemOwned,
      },actor);
      await this.catalog.save(definition,0);
      created++;
    }
    return Object.freeze({created,unchanged});
  }
}
