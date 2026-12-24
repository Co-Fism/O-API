/**
 * Outbound contract for the future, official User Gateway.
 *
 * This port is intentionally unbound while SellerApplication is dormant.
 * No User/PCCUsers service, repository, schema or adapter may be injected
 * directly into SellerApplication.
 */
export const SELLER_APPLICATION_USER_GATEWAY = Symbol('SELLER_APPLICATION_USER_GATEWAY');

export const SellerApplicationUserRole = {
  USER: 'USER',
  CUSTOMER: 'CUSTOMER',
  SELLER: 'SELLER',
  ADMIN: 'ADMIN',
  SUPPORT: 'SUPPORT',
  BOT: 'BOT',
  DEVELOPER: 'DEVELOPER',
} as const;
export type SellerApplicationUserRole = typeof SellerApplicationUserRole[keyof typeof SellerApplicationUserRole];

export const SellerApplicationAdminLevel = {
  TRAINEE: 'TRAINEE',
  STANDARD: 'STANDARD',
  HIGH_ACCESS: 'HIGH_ACCESS',
  OWNER: 'OWNER',
} as const;
export type SellerApplicationAdminLevel = typeof SellerApplicationAdminLevel[keyof typeof SellerApplicationAdminLevel];

export interface SellerApplicationUserSnapshot {
  readonly userId: string;
  readonly role: SellerApplicationUserRole;
  readonly adminLevel: SellerApplicationAdminLevel | null;
  readonly fullName: string | null;
  readonly username: string | null;
  readonly email: string | null;
  readonly phoneNumber: string | null;
}

export interface SellerApplicationGovernanceSnapshot {
  readonly registered: boolean;
  readonly hasAccessProfile: boolean;
  readonly accountControlStatus: 'ACTIVE' | 'DISABLED' | 'LOCKED' | 'SUSPENDED' | 'DELETED' | string;
  readonly version: number;
}

export interface SellerApplicationEffectiveAccessSnapshot {
  readonly roles: readonly { readonly key: string }[];
}

/**
 * Versioned at the User Gateway boundary before runtime wiring is permitted.
 * Implementations must enforce User/PCCUsers policy and never trust caller
 * supplied role/status data as authority.
 */
export interface SellerApplicationUserGatewayPort {
  getUser(userId: string): Promise<SellerApplicationUserSnapshot | null>;
  searchUserIds(term: string): Promise<readonly string[]>;
  getUsersByIds(userIds: readonly string[]): Promise<readonly SellerApplicationUserSnapshot[]>;
  listReviewerCandidates(): Promise<readonly SellerApplicationUserSnapshot[]>;
  getGovernanceSnapshot(userId: string): Promise<SellerApplicationGovernanceSnapshot | null>;
  getEffectiveAccessSnapshot(userId: string): Promise<SellerApplicationEffectiveAccessSnapshot | null>;
}
