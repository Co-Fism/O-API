import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class AccountSecurityLogger {
    private readonly logger = new Logger('AccountSecurity');

    statusChanged(data: {
        actorId: string;
        actorRole: string;
        targetUserId: string;
        previousStatus: string;
        newStatus: string;
        reason: string;
        requestId?: string;
    }): void {
        this.logger.log(JSON.stringify({ event: 'account.status.changed', ...data, occurredAt: new Date().toISOString() }));
    }

    tokensRevoked(data: { userId: string; scope: 'token' | 'all'; actorId?: string; reason: string }): void {
        this.logger.warn(JSON.stringify({ event: 'auth.tokens.revoked', ...data, occurredAt: new Date().toISOString() }));
    }

    passwordRevoked(data: { actorId: string; actorRole: string; targetUserId: string }): void {
        this.logger.warn(JSON.stringify({ event: 'account.password.revoked', ...data, occurredAt: new Date().toISOString() }));
    }

    securityFailure(event: string, data: Record<string, unknown>): void {
        this.logger.warn(JSON.stringify({ event, ...data, occurredAt: new Date().toISOString() }));
    }
}
