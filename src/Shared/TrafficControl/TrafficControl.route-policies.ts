import type { TrafficControlPolicy } from './TrafficControl.types.js';
import type { TrafficControlResourceProfile } from './TrafficControlResourceDiscovery.service.js';

interface RouteBudget {
  method: string;
  route: string;
  module: 'address' | 'user' | 'seller' | 'auth' | 'status';
  operation: string;
  ipSecond: number;
  ipMinute: number;
  aggregateSecond: number;
  ipHour?: number;
  ipDay?: number;
  aggregateMinute?: number;
  aggregateHour?: number;
  aggregateDay?: number;
}

/**
 * Only bounded contexts with implemented and wired HTTP workflows receive
 * route-specific budgets. Everything else remains protected by the two
 * server-level catch-all policies until its API contract is complete.
 */
const ROUTES: readonly RouteBudget[] = [
  // Address v2
  { method: 'POST', route: '/addresses/v2', module: 'address', operation: 'create', ipSecond: 1, ipMinute: 8, aggregateSecond: 5 },
  { method: 'GET', route: '/addresses/v2', module: 'address', operation: 'read', ipSecond: 2, ipMinute: 40, aggregateSecond: 30 },
  { method: 'GET', route: '/addresses/v2/default', module: 'address', operation: 'read', ipSecond: 2, ipMinute: 40, aggregateSecond: 20 },
  { method: 'GET', route: '/addresses/v2/:id', module: 'address', operation: 'read', ipSecond: 3, ipMinute: 60, aggregateSecond: 30 },
  { method: 'PATCH', route: '/addresses/v2/:id', module: 'address', operation: 'update', ipSecond: 1, ipMinute: 15, aggregateSecond: 5 },
  { method: 'POST', route: '/addresses/v2/:id/default', module: 'address', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 5 },
  { method: 'DELETE', route: '/addresses/v2/:id', module: 'address', operation: 'delete', ipSecond: 1, ipMinute: 10, aggregateSecond: 4 },

  // User identity, profile and account completion
  { method: 'GET', route: '/users/me', module: 'user', operation: 'read', ipSecond: 3, ipMinute: 20, aggregateSecond: 80 },
  { method: 'PATCH', route: '/users/me', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 10 },
  { method: 'POST', route: '/users/register-customer', module: 'user', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 4 },
  { method: 'POST', route: '/users/login/email-password', module: 'user', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 5 },
  { method: 'POST', route: '/users/login/phone-password', module: 'user', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 5 },
  { method: 'POST', route: '/users/login/username-password', module: 'user', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 5 },
  { method: 'POST', route: '/users/login/check-identifier', module: 'user', operation: 'create', ipSecond: 2, ipMinute: 5, aggregateSecond: 8 },
  { method: 'POST', route: '/users/me/email/verification/otp', module: 'user', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 3 },
  { method: 'POST', route: '/users/me/password/otp', module: 'user', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 3 },

  // Seller Application is implemented under the User HTTP namespace.
  { method: 'POST', route: '/users/me/seller-applications', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 4 },
  { method: 'GET', route: '/users/me/seller-applications', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 30, aggregateSecond: 15 },
  { method: 'GET', route: '/users/me/seller-applications/:applicationId', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 30, aggregateSecond: 15 },
  { method: 'PATCH', route: '/users/me/seller-applications/:applicationId', module: 'seller', operation: 'update', ipSecond: 1, ipMinute: 15, aggregateSecond: 5 },
  { method: 'DELETE', route: '/users/me/seller-applications/:applicationId', module: 'seller', operation: 'delete', ipSecond: 1, ipMinute: 2, aggregateSecond: 3 },
  { method: 'POST', route: '/users/me/seller-applications/:applicationId/contact-otp', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 2 },
  { method: 'POST', route: '/users/me/seller-applications/:applicationId/submit', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 2 },
  { method: 'POST', route: '/users/me/seller-applications/:applicationId/documents', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 2 },
  { method: 'GET', route: '/users/me/seller-applications/:applicationId/verification', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 20, aggregateSecond: 10 },
  { method: 'GET', route: '/users/me/seller-applications/:applicationId/documents/:documentId', module: 'seller', operation: 'read', ipSecond: 1, ipMinute: 10, aggregateSecond: 5 },
  { method: 'DELETE', route: '/users/me/seller-applications/:applicationId/documents/:documentId', module: 'seller', operation: 'delete', ipSecond: 1, ipMinute: 10, aggregateSecond: 4 },
  { method: 'PATCH', route: '/users/me/seller-applications/:applicationId/documents/:documentId/preview', module: 'seller', operation: 'update', ipSecond: 1, ipMinute: 3, aggregateSecond: 4 },
  { method: 'GET', route: '/users/me/seller-activation', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 20, aggregateSecond: 10 },
  { method: 'POST', route: '/users/me/seller-activation/request-otp', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 2 },
  { method: 'POST', route: '/users/me/seller-activation/complete', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 2 },
  { method: 'POST', route: '/users/me/seller-activation/decline', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 3 },
  { method: 'GET', route: '/users/admin/seller-applications', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 60, aggregateSecond: 20 },
  { method: 'GET', route: '/users/admin/seller-applications/:applicationId', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 40, aggregateSecond: 15 },
  { method: 'POST', route: '/users/admin/seller-applications/:applicationId/review', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 20, aggregateSecond: 5 },
  { method: 'POST', route: '/users/admin/seller-applications/:applicationId/request-changes', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 10, aggregateSecond: 4 },
  { method: 'POST', route: '/users/admin/seller-applications/:applicationId/approve', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 10, aggregateSecond: 4 },
  { method: 'POST', route: '/users/admin/seller-applications/:applicationId/reject', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 10, aggregateSecond: 4 },
  { method: 'DELETE', route: '/users/admin/seller-applications/:applicationId', module: 'seller', operation: 'delete', ipSecond: 1, ipMinute: 10, aggregateSecond: 3 },

  // Authentication OTP routes retain their former per-IP throttling limits.
  { method: 'POST', route: '/auth/otp/request', module: 'auth', operation: 'create', ipSecond: 3, ipMinute: 3, aggregateSecond: 50, aggregateMinute: 1_500 },
  { method: 'POST', route: '/auth/otp/verify', module: 'auth', operation: 'create', ipSecond: 5, ipMinute: 5, aggregateSecond: 100, aggregateMinute: 3_000 },

  // User profile, credentials and administration limits previously supplied by @Throttle.
  { method: 'PATCH', route: '/users/me/full-name', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'PATCH', route: '/users/me/email', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'PUT', route: '/users/me/password', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'DELETE', route: '/users/admin/:id/password', module: 'user', operation: 'delete', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'PATCH', route: '/users/me/password', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'PATCH', route: '/users/:id/status', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 20 },
  { method: 'GET', route: '/users/admin/:id/status-history', module: 'user', operation: 'read', ipSecond: 2, ipMinute: 10, aggregateSecond: 20 },
  { method: 'PATCH', route: '/users/admin/:id/promote', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'PATCH', route: '/users/admin/:id/block', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 20 },
  { method: 'PATCH', route: '/users/admin/:id/level', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 5, aggregateSecond: 10 },
  { method: 'PATCH', route: '/users/admin/:id/unblock', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 20 },
  { method: 'PATCH', route: '/users/admin/:id/role', module: 'user', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 20 },

  // Seller Application reviewer/admin workflows retain their former per-IP limits.
  { method: 'GET', route: '/users/admin/seller-applications/reviewers', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 20, aggregateSecond: 20 },
  { method: 'GET', route: '/users/admin/seller-applications/queue', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 30, aggregateSecond: 30 },
  { method: 'GET', route: '/users/admin/seller-applications/reviewer-performance', module: 'seller', operation: 'read', ipSecond: 1, ipMinute: 10, aggregateSecond: 10 },
  { method: 'GET', route: '/users/admin/seller-applications/alerts', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 20, aggregateSecond: 20 },
  { method: 'POST', route: '/users/admin/seller-applications/:applicationId/assign', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 10, aggregateSecond: 10 },
  { method: 'POST', route: '/users/admin/seller-applications/:applicationId/events/:eventId/replay', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 3, aggregateSecond: 10 },
  { method: 'GET', route: '/users/admin/seller-applications/:applicationId/history', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 20, aggregateSecond: 20 },

  // Infrastructure status endpoints retain their short, hourly and daily limits.
  { method: 'GET', route: '/status', module: 'status', operation: 'read', ipSecond: 3, ipMinute: 3, ipHour: 10, aggregateSecond: 30, aggregateMinute: 900, aggregateHour: 9_000 },
  { method: 'GET', route: '/status/metrics/history', module: 'status', operation: 'read', ipSecond: 2, ipMinute: 2, ipHour: 3, ipDay: 10, aggregateSecond: 20, aggregateMinute: 600, aggregateHour: 6_000, aggregateDay: 20_000 },
  { method: 'GET', route: '/status/metrics/load-test-sample', module: 'status', operation: 'read', ipSecond: 90, ipMinute: 90, ipHour: 900, ipDay: 3_000, aggregateSecond: 100, aggregateMinute: 3_000, aggregateHour: 30_000, aggregateDay: 100_000 },
  { method: 'GET', route: '/status/metrics', module: 'status', operation: 'read', ipSecond: 5, ipMinute: 5, ipHour: 10, aggregateSecond: 50, aggregateMinute: 1_500, aggregateHour: 15_000 },

  // Seller storefront and seller-product read workflows
  { method: 'GET', route: '/sellers', module: 'seller', operation: 'read', ipSecond: 3, ipMinute: 90, aggregateSecond: 40 },
  { method: 'POST', route: '/sellers', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 5, aggregateSecond: 3 },
  { method: 'GET', route: '/sellers/owner/mine', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 30, aggregateSecond: 15 },
  { method: 'GET', route: '/sellers/:sellerIdOrSlug', module: 'seller', operation: 'read', ipSecond: 3, ipMinute: 90, aggregateSecond: 40 },
  { method: 'GET', route: '/sellers/:sellerId/manage', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 30, aggregateSecond: 15 },
  { method: 'PATCH', route: '/sellers/:sellerId', module: 'seller', operation: 'update', ipSecond: 1, ipMinute: 15, aggregateSecond: 5 },
  { method: 'PATCH', route: '/sellers/:sellerId/status', module: 'seller', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 3 },
  { method: 'POST', route: '/sellers/:sellerId/tags', module: 'seller', operation: 'create', ipSecond: 1, ipMinute: 10, aggregateSecond: 3 },
  { method: 'DELETE', route: '/sellers/:sellerId/tags/:tagKey', module: 'seller', operation: 'delete', ipSecond: 1, ipMinute: 10, aggregateSecond: 3 },
  { method: 'PATCH', route: '/sellers/:sellerId/verification', module: 'seller', operation: 'update', ipSecond: 1, ipMinute: 10, aggregateSecond: 3 },
  { method: 'GET', route: '/sellers/:sellerId/products', module: 'seller', operation: 'read', ipSecond: 3, ipMinute: 90, aggregateSecond: 30 },
  { method: 'GET', route: '/sellers/:sellerId/products/manage', module: 'seller', operation: 'read', ipSecond: 2, ipMinute: 30, aggregateSecond: 15 },
];

export function createDefaultTrafficControlPolicies(profile: TrafficControlResourceProfile): readonly TrafficControlPolicy[] {
  const result: TrafficControlPolicy[] = [
    {
      id: 'default-http-per-ip', module: '*', operation: '*', method: '*', route: '*',
      enabled: true, scope: 'server', subject: 'ip',
      windows: [{ limit: 10, windowMs: 1_000 }, { limit: 100, windowMs: 60_000 }, { limit: 1_000, windowMs: 3_600_000 }],
    },
    {
      id: 'default-http-total-server', module: '*', operation: '*', method: '*', route: '*',
      enabled: true, scope: 'server', subject: 'server',
      windows: [{ limit: 100 * profile.capacityFactor, windowMs: 1_000 }, { limit: 3_000 * profile.capacityFactor, windowMs: 60_000 }],
    },
  ];

  for (const item of ROUTES) {
    const suffix = item.route.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    result.push(
      {
        id: `route-${item.method.toLowerCase()}-${suffix}-ip`,
        module: item.module, operation: item.operation, method: item.method, route: item.route,
        enabled: true, scope: 'global', subject: 'ip',
        // Shared Redis counters must use identical limits on every replica.
        windows: [
          { limit: item.ipSecond, windowMs: 1_000 },
          { limit: item.ipMinute, windowMs: 60_000 },
          ...(item.ipHour ? [{ limit: item.ipHour, windowMs: 3_600_000 }] : []),
          ...(item.ipDay ? [{ limit: item.ipDay, windowMs: 86_400_000 }] : []),
        ],
      },
      {
        id: `route-${item.method.toLowerCase()}-${suffix}-aggregate`,
        module: item.module, operation: item.operation, method: item.method, route: item.route,
        enabled: true, scope: 'global', subject: 'server',
        // Global aggregate budgets are fixed; local capacity must never alter a
        // quota shared by replicas with different container resource profiles.
        windows: [
          { limit: item.aggregateSecond, windowMs: 1_000 },
          { limit: item.aggregateMinute ?? item.aggregateSecond * 30, windowMs: 60_000 },
          ...(item.aggregateHour ? [{ limit: item.aggregateHour, windowMs: 3_600_000 }] : []),
          ...(item.aggregateDay ? [{ limit: item.aggregateDay, windowMs: 86_400_000 }] : []),
        ],
      },
    );
  }
  return Object.freeze(result);
}

export function routePatternMatches(pattern: string, route: string): boolean {
  if (pattern === '*') return true;
  const expected = pattern.split('/').filter(Boolean);
  const actual = route.split('/').filter(Boolean);
  return expected.length === actual.length && expected.every((part, index) =>
    part.startsWith(':') || part.toLowerCase() === actual[index]?.toLowerCase());
}

export function normalizeTrafficControlPath(path: string): string {
  const segments = path.split('?')[0]?.split('/').filter(Boolean) ?? [];
  if (segments[0]?.toLowerCase() === 'api') segments.shift();
  if (segments[0]?.toLowerCase() === 'v1' || segments[0]?.toLowerCase() === 'v2') segments.shift();
  // Express route matching is case-insensitive by default. Canonicalize paths
  // before policy resolution so case variants cannot evade dedicated budgets.
  return '/' + segments.map(segment => segment.toLowerCase()).join('/');
}
