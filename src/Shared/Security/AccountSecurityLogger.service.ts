import { Injectable } from '@nestjs/common';
import { StructuredLogService } from '../Monitoring/StructuredLog.service.js';

@Injectable()
export class AccountSecurityLogger {
    constructor(private readonly logs: StructuredLogService) {}

    statusChanged(data: {
        actorId: string;
        actorRole: string;
        targetUserId: string;
        previousStatus: string;
        newStatus: string;
        reason: string;
        requestId?: string;
    }): void {
        void this.logs.record('security', 'warn', 'account.status.changed', {
            actorRole: data.actorRole,
            previousStatus: data.previousStatus,
            newStatus: data.newStatus,
            requestId: data.requestId,
        }, 'Account status changed');
    }

    tokensCreated(data: { type: 'access' | 'refresh'; reason: string }): void {
        void this.logs.record('token', 'info', 'auth.tokens.created', {
            tokenType: data.type,
            reason: data.reason,
        }, 'Authentication token issued');
    }

    tokensRevoked(data: { userId: string; scope: 'token' | 'all'; actorId?: string; reason: string }): void {
        void this.logs.record('token', 'warn', 'auth.tokens.revoked', {
            scope: data.scope,
        }, 'Authentication token revoked');
    }

    passwordRevoked(data: { actorId: string; actorRole: string; targetUserId: string }): void {
        void this.logs.record('security', 'warn', 'account.password.revoked', {
            actorRole: data.actorRole,
        }, 'Account password revoked');
    }

    securityFailure(event: string, data: Record<string, unknown>): void {
        void this.logs.record('security', 'warn', event, {
            failureType: event,
            ...data,
        }, 'Security event');
    }
}
