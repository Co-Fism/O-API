import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { SellerApplicationLifecycleAuditService } from './SellerApplicationLifecycleAudit.service.js';

type AuthenticatedRequest = Request & {
  user?: { sub?: string; id?: string; role?: string; roles?: string[] };
  id?: string;
  route?: { path?: string };
  params: Record<string, string>;
};

@Injectable()
export class SellerApplicationLifecycleAuditMiddleware implements NestMiddleware {
  private static lastPersistenceWarningAt = 0;

  constructor(private readonly audit: SellerApplicationLifecycleAuditService) {}

  use(request: AuthenticatedRequest, response: Response, next: NextFunction): void {
    const startedAt = process.hrtime.bigint();
    // Never trust a client-supplied correlation header; Pino's request id is server-generated.
    const correlationId = typeof request.id === 'string' && request.id.length <= 100
      ? request.id
      : randomUUID();
    let recorded = false;

    const record = (aborted: boolean): void => {
      if (recorded) return;
      recorded = true;
      const elapsed = Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
      const statusCode = aborted ? 499 : response.statusCode;
      const outcome = statusCode >= 500 || aborted ? 'ERROR' : statusCode >= 400 ? 'REJECTED' : 'SUCCESS';
      // Never persist raw unmatched URL segments: they may contain attacker-controlled
      // identifiers, PII, or arbitrary payload fragments.
      const routePath = typeof request.route?.path === 'string'
        ? request.route.path
        : 'unmatched';
      const route = (routePath.startsWith('/') ? routePath : '/' + routePath).slice(0, 240);
      const method = request.method.toUpperCase();
      const actorId = request.user?.sub ?? request.user?.id ?? null;
      const actorRole = request.user?.role ?? (Array.isArray(request.user?.roles) ? request.user.roles.join(',').slice(0, 80) : null);
      const applicationIdParam = request.params?.applicationId;
      const applicationId = typeof applicationIdParam === 'string' && /^[a-f0-9]{24}$/i.test(applicationIdParam)
        ? applicationIdParam
        : null;
      const documentIdParam = request.params?.documentId;
      const documentId = typeof documentIdParam === 'string' && /^[0-9a-f-]{36}$/i.test(documentIdParam)
        ? documentIdParam
        : null;

      void this.audit.record({
        operation: 'seller_application.http.' + method.toLowerCase() + '.' + route.replace(/[^a-zA-Z0-9/:_-]/g, '_'),
        applicationId,
        documentId,
        actorId: typeof actorId === 'string' ? actorId.slice(0, 128) : null,
        actorRole: typeof actorRole === 'string' ? actorRole.slice(0, 80) : null,
        method,
        route,
        outcome,
        statusCode,
        durationMs: elapsed,
        correlationId,
      }).catch(() => {
        // Keep the emergency signal bounded during a MongoDB outage; never echo
        // attacker-controlled values or send these events through the Pino logger.
        const now = Date.now();
        if (now - SellerApplicationLifecycleAuditMiddleware.lastPersistenceWarningAt >= 30_000) {
          SellerApplicationLifecycleAuditMiddleware.lastPersistenceWarningAt = now;
          process.stderr.write('[SELLER_APPLICATION_AUDIT_FAILURE] persistence unavailable\\n');
        }
      });
    };

    response.once('finish', () => record(false));
    response.once('close', () => {
      if (!response.writableFinished) record(true);
    });
    next();
  }
}
