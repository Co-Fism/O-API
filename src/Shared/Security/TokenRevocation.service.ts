import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Redis } from 'ioredis';

export interface RevocableJwtPayload {
    sub: string;
    jti?: string;
    iat?: number;
    exp?: number;
}

@Injectable()
export class TokenRevocationService {
    constructor(@Inject('AUTH_SESSION_REDIS_CLIENT') private readonly redis: Redis) {}

    private async executeSessionCommand<T>(operation: () => Promise<T>): Promise<T> {
        try {
            return await operation();
        } catch {
            throw new ServiceUnavailableException('Session validation is temporarily unavailable.');
        }
    }

    async revokeToken(payload: RevocableJwtPayload): Promise<void> {
        if (!payload.jti || !payload.exp) {
            throw new ServiceUnavailableException('Token is missing revocation metadata.');
        }
        const ttl = Math.max(1, payload.exp - Math.floor(Date.now() / 1000));
        await this.executeSessionCommand(() =>
            this.redis.set(`auth:revoked:jti:${payload.jti}`, '1', 'EX', ttl),
        );
    }

    async revokeAllUserTokens(userId: string): Promise<void> {
        await this.executeSessionCommand(() => this.redis.incr(`auth:token-version:${userId}`));
    }

    async getCurrentVersion(userId: string): Promise<number> {
        return this.executeSessionCommand(async () =>
            Number((await this.redis.get(`auth:token-version:${userId}`)) || 0),
        );
    }

    async isRevoked(payload: RevocableJwtPayload & { ver?: number }): Promise<boolean> {
        if (!payload.sub || !payload.jti || typeof payload.ver !== 'number') return true;
        const [tokenRevoked, currentVersion] = await this.executeSessionCommand(() =>
            this.redis.mget(
                `auth:revoked:jti:${payload.jti}`,
                `auth:token-version:${payload.sub}`,
            ),
        );
        if (tokenRevoked) return true;
        return payload.ver !== Number(currentVersion || 0);
    }
}
