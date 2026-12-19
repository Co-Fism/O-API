import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { TrafficControlEngine } from './TrafficControlEngine.service.js';
import { TrafficControlTelemetry } from './TrafficControlTelemetry.service.js';
import { TrafficControlUnavailableError, type TrafficControlFailureReason } from './TrafficControl.types.js';

const ROUTE_MODULES: Readonly<Record<string, string>> = {
  addresses: 'address', address: 'address',
  users: 'user', user: 'user',
  products: 'product', product: 'product',
  categories: 'category', category: 'category',
  carts: 'cart', cart: 'cart',
  orders: 'order', order: 'order',
  payments: 'payment', payment: 'payment',
  reviews: 'review', review: 'review',
  wallets: 'wallet', wallet: 'wallet',
  auth: 'auth', notifications: 'notification', notification: 'notification',
  support: 'support', status: 'system', monitoring: 'monitoring',
  'master-products': 'eps', 'master-product-tags': 'eps',
  sellers: 'seller', seller: 'seller',
  eps: 'eps', 'enterprise-product-system': 'eps',
};

function classifyModule(path: string): string {
  const segments = path.split('?')[0]?.split('/').filter(Boolean) ?? [];
  const first = segments.find(segment => !['api', 'v1', 'v2'].includes(segment.toLowerCase()))?.toLowerCase();
  if (!first) return 'other';
  return ROUTE_MODULES[first] ?? 'other';
}

function classifyOperation(method: string): string {
  switch (method.toUpperCase()) {
    case 'POST': return 'create';
    case 'PUT':
    case 'PATCH': return 'update';
    case 'DELETE': return 'delete';
    default: return 'read';
  }
}

const FAILURE_CODES: Readonly<Record<TrafficControlFailureReason, string>> = {
  redis_not_ready: 'TRAFFIC_CONTROL_REDIS_NOT_READY',
  redis_command_failed: 'TRAFFIC_CONTROL_REDIS_COMMAND_FAILED',
  redis_connection_lost: 'TRAFFIC_CONTROL_REDIS_CONNECTION_LOST',
  redis_invalid_response: 'TRAFFIC_CONTROL_REDIS_INVALID_RESPONSE',
  policy_missing: 'TRAFFIC_CONTROL_POLICY_UNAVAILABLE',
  actor_identity_missing: 'TRAFFIC_CONTROL_ACTOR_IDENTITY_MISSING',
  unexpected: 'TRAFFIC_CONTROL_INTERNAL_ERROR',
};

function sendUnavailable(response: Response, reason: TrafficControlFailureReason): void {
  if (response.headersSent) return;
  response.setHeader('Cache-Control', 'no-store');
  response.status(503).json({
    statusCode: 503,
    code: FAILURE_CODES[reason],
    message: 'Request admission is temporarily unavailable.',
  });
}

/** Runs before Express body parsing and before Nest routing/auth guards. */
export function createTrafficControlAdmissionMiddleware(
  engine: TrafficControlEngine,
  telemetry: TrafficControlTelemetry,
): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (process.env.THROTTLE_DISABLE_FOR_LOADTEST?.toLowerCase() === 'true' &&
        process.env.NODE_ENV !== 'production') {
      next();
      return;
    }

    // CORS preflight is transport negotiation, not a business/API operation.
    if (request.method.toUpperCase() === 'OPTIONS') {
      next();
      return;
    }

    const moduleName = classifyModule(request.path);
    const context = {
      module: moduleName,
      operation: classifyOperation(request.method),
      ip: request.ip || request.socket.remoteAddress || 'unknown',
    };

    void engine.consume(context).then(decision => {
      if (!decision.allowed) {
        telemetry.record(moduleName, 'rejected');
        const retryAfterSeconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
        response.setHeader('Retry-After', String(retryAfterSeconds));
        response.setHeader('Cache-Control', 'no-store');
        response.status(429).json({
          statusCode: 429,
          code: 'TRAFFIC_CONTROL_LIMIT_EXCEEDED',
          message: 'Request rate limit exceeded. Retry shortly.',
          retryAfterSeconds,
        });
        return;
      }

      telemetry.record(moduleName, 'allowed');
      next();
    }).catch(error => {
      const reason: TrafficControlFailureReason = error instanceof TrafficControlUnavailableError
        ? error.reason
        : 'unexpected';
      telemetry.record(moduleName, 'unavailable');
      telemetry.recordFailure(reason);
      sendUnavailable(response, reason);
    });
  };
}
