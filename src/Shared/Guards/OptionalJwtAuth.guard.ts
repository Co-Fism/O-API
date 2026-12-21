import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TokenRevocationService } from '../Security/TokenRevocation.service.js';
import { PCCUsersService } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { AccountControlStatus } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';

@Injectable()
class OptionalJwtAuthGuard implements CanActivate {
    constructor(private readonly jwtService: JwtService, private readonly tokenRevocation: TokenRevocationService, private readonly pccUsers: PCCUsersService) {}
    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest();
        const authHeader = request.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return true; 
        }
        const token = authHeader.slice(7);
        let payload: { sub?: unknown; role?: unknown; jti?: unknown; ver?: unknown; pccVer?: unknown };
        try {
            payload = await this.jwtService.verifyAsync(token);
        } catch {
            // Invalid/expired credentials may use the public route anonymously.
            return true;
        }
        if (typeof payload.sub !== 'string' || typeof payload.role !== 'string'
            || typeof payload.jti !== 'string' || typeof payload.ver !== 'number'
            || !Number.isSafeInteger(payload.pccVer) || (payload.pccVer as number) < 1) return true;
        // A valid token whose revocation status cannot be checked must not be
        // silently downgraded to anonymous access during a Redis outage.
        if (await this.tokenRevocation.isRevoked({
            sub: payload.sub,
            jti: payload.jti,
            ver: payload.ver,
        })) return true;
        let controlProfile;
        try {
            controlProfile = await this.pccUsers.getAccountControlProfile(payload.sub);
        } catch {
            throw new ServiceUnavailableException('PCC account-control service is unavailable');
        }
        // Optional authentication may fall back to anonymous access, but must
        // never attach a blocked or ungoverned identity to the request.
        if (!controlProfile || controlProfile.status !== AccountControlStatus.ACTIVE
            || controlProfile.version !== payload.pccVer) return true;
        const mode = (process.env.PCC_AUTHORIZATION_MODE ?? 'SHADOW').trim().toUpperCase();
        if (mode !== 'SHADOW' && mode !== 'ENFORCE') {
            throw new ServiceUnavailableException('PCC authorization mode is invalid');
        }
        if (mode === 'ENFORCE') {
            let access;
            try {
                access = await this.pccUsers.getEffectiveAccessProfile(payload.sub);
            } catch {
                throw new ServiceUnavailableException('PCC role and level authorization data is unavailable or inconsistent');
            }
            const tokenRole = payload.role as string;
            if (!access || !access.roles.some(role => role.key === tokenRole.toUpperCase())) return true;
            request.user = { ...payload, pccRoles: access.roles.map(role => role.key), pccLevels: access.levels, pccAuthorizationMode: mode };
            return true;
        }
        request.user = { ...payload, pccAuthorizationMode: mode };
        return true;
    }
}
export{OptionalJwtAuthGuard}