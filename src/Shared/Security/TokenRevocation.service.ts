import { randomInt } from 'node:crypto';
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
        return this.executeSessionCommand(async () => {
            const key = `auth:token-version:${userId}`;
            let currentVersion = await this.redis.get(key);
            if (currentVersion === null) {
                // A fresh random epoch prevents tokens issued before Redis data loss
                // from becoming valid again when the version key is recreated.
                await this.redis.set(key, String(randomInt(1, 2 ** 48)), 'NX');
                currentVersion = await this.redis.get(key);
            }
            const parsedVersion = Number(currentVersion);
            if (!Number.isSafeInteger(parsedVersion) || parsedVersion < 1) {
                throw new Error('Session version state is missing or malformed.');
            }
            return parsedVersion;
        });
    }

    async isRevoked(payload: RevocableJwtPayload & { ver?: number }): Promise<boolean> {
        if (!payload.sub || !payload.jti || !Number.isSafeInteger(payload.ver) || (payload.ver as number) < 1) return true;
        const [tokenRevoked, currentVersion] = await this.executeSessionCommand(() =>
            this.redis.mget(
                `auth:revoked:jti:${payload.jti}`,
                `auth:token-version:${payload.sub}`,
            ),
        );
        if (tokenRevoked || currentVersion === null || currentVersion === undefined) return true;
        const parsedVersion = Number(currentVersion);
        if (!Number.isSafeInteger(parsedVersion) || parsedVersion < 1) return true;
        return payload.ver !== parsedVersion;
    }
}
