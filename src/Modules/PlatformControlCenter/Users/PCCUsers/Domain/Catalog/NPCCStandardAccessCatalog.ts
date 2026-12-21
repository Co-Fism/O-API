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

export function getNPCCStandardLevelsForRole(roleKey: string): readonly NPCCStandardLevel[] {
  return NPCC_STANDARD_LEVELS.filter((level) => level.roleKey === roleKey);
}
