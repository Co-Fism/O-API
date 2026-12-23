import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { SellerApplicationLifecycleAuditService } from './SellerApplicationLifecycleAudit.service.js';
import { runWithSellerApplicationCorrelationId } from './SellerApplicationLifecycleContext.js';

type AuthenticatedRequest = Request & {
  user?: { sub?: string; id?: string; role?: string; roles?: string[] };
  id?: string;
  route?: { path?: string };
  params: Record<string, string>;
};

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const DOCUMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATIC_ROUTE_SEGMENTS = new Set([
  'users', 'me', 'admin', 'operations', 'seller-applications', 'seller-activation',
  'documents', 'verification', 'contact-otp', 'submit', 'review', 'assign',
  'request-changes', 'approve', 'reject', 'reviewers', 'reviewer-performance',
  'alerts', 'history', 'request-otp', 'complete', 'decline', 'reapply', 'activation',
]);

function normalizeLifecycleRoute(request: AuthenticatedRequest): string {
  const routeTemplate = typeof request.route?.path === 'string'
    ? (request.baseUrl ?? '') + request.route.path
    : (request.path ?? '');
  if (typeof routeTemplate !== 'string') return '/unmatched';

  const safePath = routeTemplate.split('?')[0] ?? '';
  const segments = safePath.split('/').filter(Boolean);
  if (!segments.includes('seller-applications') && !segments.includes('seller-activation')) {
    return '/unmatched';
  }

  return '/' + segments.map((segment, index) => {
    if (segment.startsWith(':') && /^:[a-zA-Z][a-zA-Z0-9_]*$/.test(segment)) return segment;
    if (segments[index - 1] === 'seller-applications' && OBJECT_ID_PATTERN.test(segment)) return ':applicationId';
    if (segments[index - 1] === 'documents' && DOCUMENT_ID_PATTERN.test(segment)) return ':documentId';
    return STATIC_ROUTE_SEGMENTS.has(segment) ? segment : ':segment';
  }).join('/');
}

function requestIdentifier(
  request: AuthenticatedRequest,
  parameter: 'applicationId' | 'documentId',
): string | null {
  const supplied = request.params?.[parameter];
  if (typeof supplied === 'string') {
    const pattern = parameter === 'applicationId' ? OBJECT_ID_PATTERN : DOCUMENT_ID_PATTERN;
    if (pattern.test(supplied)) return supplied;
  }

  const safePath = (request.path ?? '').split('?')[0] ?? '';
  const segments = safePath.split('/').filter(Boolean);
  const marker = parameter === 'applicationId' ? 'seller-applications' : 'documents';
  const index = segments.indexOf(marker);
  const candidate = index >= 0 ? segments[index + 1] : undefined;
  const pattern = parameter === 'applicationId' ? OBJECT_ID_PATTERN : DOCUMENT_ID_PATTERN;
  return typeof candidate === 'string' && pattern.test(candidate) ? candidate : null;
}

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
      // Express middleware often runs before req.route/req.params are populated.
      // Normalize the raw path against a strict route allowlist and replace identifiers.
      const route = normalizeLifecycleRoute(request).slice(0, 240);
      const method = request.method.toUpperCase();
      const actorId = request.user?.sub ?? request.user?.id ?? null;
      const actorRole = request.user?.role ?? (Array.isArray(request.user?.roles) ? request.user.roles.join(',').slice(0, 80) : null);
      const applicationId = requestIdentifier(request, 'applicationId');
      const documentId = requestIdentifier(request, 'documentId');

      void this.audit.record({
        operation: 'seller_application.http.' + method.toLowerCase() + '.' + route.replace(/[^a-zA-Z0-9/:_-]/g, '_'),
        applicationId,
        documentId,
        actorId: typeof actorId === 'string' ? actorId.slice(0, 128) : null,
        actorRole: typeof actorRole === 'string' ? actorRole.slice(0, 80) : null,
        method,
        route,
        evidenceType: 'HTTP_OUTCOME',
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
    runWithSellerApplicationCorrelationId(correlationId, next);
  }
}
