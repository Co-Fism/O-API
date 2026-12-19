import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { TrafficControlEngine } from './TrafficControlEngine.service.js';

type AuthenticatedRequest = Request & {
  user?: { id?: string; userId?: string; sub?: string };
  route?: { path?: string };
};

const ROUTE_MODULES: Readonly<Record<string, string>> = {
  addresses: 'address',
  address: 'address',
  users: 'user',
  user: 'user',
  products: 'product',
  product: 'product',
  categories: 'category',
  carts: 'cart',
  cart: 'cart',
  orders: 'order',
  order: 'order',
  payments: 'payment',
  payment: 'payment',
  reviews: 'review',
  wallets: 'wallet',
  wallet: 'wallet',
  auth: 'auth',
  notifications: 'notification',
};

function operationFor(method: string): string {
  switch (method.toUpperCase()) {
    case 'POST': return 'create';
    case 'PUT':
    case 'PATCH': return 'update';
    case 'DELETE': return 'delete';
    default: return 'read';
  }
}

@Injectable()
export class TrafficControlHttpGuard implements CanActivate {
  constructor(private readonly engine: TrafficControlEngine) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const response = http.getResponse<Response>();
    if (process.env.THROTTLE_DISABLE_FOR_LOADTEST?.toLowerCase() === 'true' && process.env.NODE_ENV !== 'production') return true;
    const rawPath = request.route?.path;
    const routePath = [request.baseUrl, typeof rawPath === 'string' ? rawPath : request.path].filter(Boolean).join('/');
    const segments = routePath.split('?')[0]?.split('/').filter(Boolean).map(segment => segment.toLowerCase()) ?? [];
    const firstSegment = segments.find(segment => segment !== 'api' && segment !== 'v1' && segment !== 'v2') ?? 'unknown';
    const moduleName = ROUTE_MODULES[firstSegment] ?? (firstSegment.replace(/s$/, '') || 'unknown');
    const actorId = request.user?.id ?? request.user?.userId ?? request.user?.sub;
    const ip = request.ip ?? request.socket.remoteAddress ?? 'unknown';

    try {
      await this.engine.assertAllowed({
        module: moduleName,
        operation: operationFor(request.method),
        ...(actorId ? { actorId: String(actorId) } : {}),
        ip,
      });
      return true;
    } catch (error) {
      if (error && typeof error === 'object' && 'getStatus' in error &&
          typeof (error as { getStatus?: unknown }).getStatus === 'function' &&
          (error as { getStatus(): number }).getStatus() === 429) {
        const payload = (error as { getResponse(): unknown }).getResponse();
        const retry = payload && typeof payload === 'object' &&
          'retryAfterSeconds' in payload ? Number((payload as { retryAfterSeconds: unknown }).retryAfterSeconds) : 1;
        response.setHeader('Retry-After', String(Math.max(1, retry || 1)));
      }
      throw error;
    }
  }
}
