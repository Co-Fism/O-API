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
    constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}

    async revokeToken(payload: RevocableJwtPayload): Promise<void> {
        if (!payload.jti || !payload.exp) {
            throw new ServiceUnavailableException('Token is missing revocation metadata.');
        }
        const ttl = Math.max(1, payload.exp - Math.floor(Date.now() / 1000));
        await this.redis.set(`auth:revoked:jti:${payload.jti}`, '1', 'EX', ttl);
    }

    async revokeAllUserTokens(userId: string): Promise<void> {
        const now = Math.floor(Date.now() / 1000);
        const configuredTtl = Number(process.env.JWT_REVOCATION_TTL_SECONDS || 2592000);
        if (!Number.isInteger(configuredTtl) || configuredTtl < 60) {
            throw new ServiceUnavailableException('JWT_REVOCATION_TTL_SECONDS must be at least 60 seconds.');
        }
        await this.redis.set(`auth:revoked-before:${userId}`, String(now), 'EX', configuredTtl);
    }

    async isRevoked(payload: RevocableJwtPayload): Promise<boolean> {
        if (!payload.sub || !payload.jti || !payload.iat) return true;
        const [tokenRevoked, revokedBefore] = await this.redis.mget(
            `auth:revoked:jti:${payload.jti}`,
            `auth:revoked-before:${payload.sub}`,
        );
        if (tokenRevoked) return true;
        return Boolean(revokedBefore && payload.iat <= Number(revokedBefore));
    }
}
