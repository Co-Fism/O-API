import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TokenRevocationService } from '../Security/TokenRevocation.service.js';

@Injectable()
class OptionalJwtAuthGuard implements CanActivate {
    constructor(private readonly jwtService: JwtService, private readonly tokenRevocation: TokenRevocationService) {}
    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest();
        const authHeader = request.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return true; 
        }
        const token = authHeader.slice(7);
        let payload: { sub?: unknown; role?: unknown; jti?: unknown; ver?: unknown };
        try {
            payload = await this.jwtService.verifyAsync(token);
        } catch {
            // Invalid/expired credentials may use the public route anonymously.
            return true;
        }
        if (typeof payload.sub !== 'string' || typeof payload.role !== 'string'
            || typeof payload.jti !== 'string' || typeof payload.ver !== 'number') return true;
        // A valid token whose revocation status cannot be checked must not be
        // silently downgraded to anonymous access during a Redis outage.
        if (await this.tokenRevocation.isRevoked({
            sub: payload.sub,
            jti: payload.jti,
            ver: payload.ver,
        })) return true;
        request.user = payload;
        return true;
    }
}
export{OptionalJwtAuthGuard}