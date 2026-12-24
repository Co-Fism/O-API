/**
 * Immutable NPCC built-in access catalog.
 *
 * These entries define identity and compatibility keys only. They do not
 * grant permissions, create user assignments, or authorize administrator
 * appointments. Those operations remain governed by PCC use cases and
 * ActorContext authority.
 */
export interface NPCCStandardRole {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly rank: number;
  readonly adminRole: boolean;
  readonly assignable: boolean;
  readonly legacyRole: string;
}

export interface NPCCStandardLevel {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly roleKey: string;
  /** Only ADMIN levels carry administrative authority rank. */
  readonly authorityRank: number;
  readonly legacyLevel: string;
}

const standardRoles: NPCCStandardRole[] = [
  { id: 'pcc.role.user', key: 'user', name: 'User', rank: 0, adminRole: false, assignable: true, legacyRole: 'USER' },
  { id: 'pcc.role.customer', key: 'customer', name: 'Customer', rank: 0, adminRole: false, assignable: true, legacyRole: 'CUSTOMER' },
  { id: 'pcc.role.seller', key: 'seller', name: 'Seller', rank: 0, adminRole: false, assignable: false, legacyRole: 'SELLER' },
  { id: 'pcc.role.admin', key: 'admin', name: 'Administrator', rank: 100, adminRole: true, assignable: true, legacyRole: 'ADMIN' },
  { id: 'pcc.role.support', key: 'support', name: 'Support', rank: 0, adminRole: false, assignable: true, legacyRole: 'SUPPORT' },
  { id: 'pcc.role.bot', key: 'bot', name: 'Bot', rank: 0, adminRole: false, assignable: false, legacyRole: 'BOT' },
  { id: 'pcc.role.developer', key: 'developer', name: 'Developer', rank: 0, adminRole: false, assignable: false, legacyRole: 'DEVELOPER' },
];

export const NPCC_STANDARD_ROLES: readonly NPCCStandardRole[] = Object.freeze(
  standardRoles.map((role) => Object.freeze(role)),
);

const levels: NPCCStandardLevel[] = [
  ...['NEW', 'NORMAL', 'DEMANDING', 'REGULAR', 'LOYAL', 'INSTANT', 'ACTIVE'].map((level) => ({
    id: `pcc.level.customer.${level.toLowerCase()}`,
    key: `customer.${level.toLowerCase()}`,
    name: level,
    roleKey: 'customer',
    authorityRank: 0,
    legacyLevel: level,
  })),
  ...['NEW', 'ACTIVE', 'EXPERIENCED', 'TOP', 'SUSPICIOUS'].map((level) => ({
    id: `pcc.level.seller.${level.toLowerCase()}`,
    key: `seller.${level.toLowerCase()}`,
    name: level,
    roleKey: 'seller',
    authorityRank: 0,
    legacyLevel: level,
  })),
  ...['TRAINEE', 'STANDARD', 'HIGH_ACCESS', 'OWNER'].map((level, index) => ({
    id: `pcc.level.admin.${level.toLowerCase()}`,
    key: `admin.${level.toLowerCase()}`,
    name: level,
    roleKey: 'admin',
    authorityRank: (index + 1) * 10,
    legacyLevel: level,
  })),
  ...['LEAD', 'DEBUGGER'].map((level) => ({
    id: `pcc.level.developer.${level.toLowerCase()}`,
    key: `developer.${level.toLowerCase()}`,
    name: level,
    roleKey: 'developer',
    authorityRank: 0,
    legacyLevel: level,
  })),
];

export const NPCC_STANDARD_LEVELS: readonly NPCCStandardLevel[] = Object.freeze(
  levels.map((level) => Object.freeze(level)),
);


export interface NPCCStandardPermission {
  readonly code:string;
  readonly resource:string;
  readonly action:string;
  readonly risk:'LOW'|'NORMAL'|'HIGH'|'CRITICAL';
  readonly delegable:boolean;
  readonly systemOwned:boolean;
}

/**
 * Canonical NPCC Permission definitions. These definitions describe governed
 * operations; they do not assign them to Roles or Users. Scope-management
 * operations are separate, resource-family-specific permissions.
 */
const standardPermissions:NPCCStandardPermission[]=[
  {code:'pcc.users.account-status.change',resource:'users',action:'account-status.change',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.roles.assign',resource:'users',action:'roles.assign',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.levels.assign',resource:'users',action:'levels.assign',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.permissions.grant',resource:'users',action:'permissions.grant',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.access.revoke',resource:'users',action:'access.revoke',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.role-definitions.manage',resource:'roles',action:'definitions.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.level-definitions.manage',resource:'levels',action:'definitions.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.admin.appoint',resource:'users',action:'admin.appoint',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.admin-levels.manage',resource:'levels',action:'admin-levels.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.access-policies.manage',resource:'access-policies',action:'manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.delegations.manage',resource:'delegations',action:'manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.access-changes.approve',resource:'users',action:'access-changes.approve',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.groups.manage',resource:'user-groups',action:'manage',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.permission-catalog.manage',resource:'permissions',action:'catalog.manage',risk:'CRITICAL',delegable:false,systemOwned:true},
  {code:'pcc.users.custom-roles.create',resource:'roles',action:'custom-roles.create',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.custom-levels.create',resource:'levels',action:'custom-levels.create',risk:'HIGH',delegable:true,systemOwned:false},
  {code:'pcc.users.system-permissions.manage',resource:'permissions',action:'system-permissions.manage',risk:'CRITICAL',delegable:false,systemOwned:true},
  {code:'pcc.users.access-profiles.provision',resource:'users',action:'access-profiles.provision',risk:'CRITICAL',delegable:false,systemOwned:true},
  {code:'pcc.users.scope.manage.users',resource:'users',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.scope.manage.roles',resource:'roles',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.scope.manage.levels',resource:'levels',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.scope.manage.permissions',resource:'permissions',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.scope.manage.access-policies',resource:'access-policies',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.scope.manage.delegations',resource:'delegations',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
  {code:'pcc.users.scope.manage.user-groups',resource:'user-groups',action:'scope.manage',risk:'CRITICAL',delegable:false,systemOwned:false},
];

export const NPCC_STANDARD_PERMISSIONS:readonly NPCCStandardPermission[]=Object.freeze(
  standardPermissions.map(permission=>Object.freeze(permission)),
);

export function getNPCCStandardLevelsForRole(roleKey: string): readonly NPCCStandardLevel[] {
  return NPCC_STANDARD_LEVELS.filter((level) => level.roleKey === roleKey);
}
