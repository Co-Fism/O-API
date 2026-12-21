import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TokenRevocationService } from '../Security/TokenRevocation.service.js';
import { PCCUsersService } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { AccountControlStatus } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';

@Injectable()
class JwtAuthGuard implements CanActivate {
    constructor(
        private readonly jwtService: JwtService,
        private readonly tokenRevocation: TokenRevocationService,
        private readonly pccUsers: PCCUsersService,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest();
        const authHeader = request.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            throw new UnauthorizedException('token has not been sent');
        }
        const token = authHeader.slice(7);
        try {
            const payload = await this.jwtService.verifyAsync(token);
            if (typeof payload.sub !== 'string' || typeof payload.role !== 'string'
                || !Number.isSafeInteger(payload.pccVer) || payload.pccVer < 1) {
                throw new UnauthorizedException('token payload is invalid');
            }
            if (await this.tokenRevocation.isRevoked(payload)) {
                throw new UnauthorizedException('token has been revoked');
            }
            // JWT validity proves identity only. PCCUsers remains the authority
            // for account-control status; missing/invalid/unavailable state denies access.
            let controlProfile: Awaited<ReturnType<PCCUsersService['getAccountControlProfile']>>;
            try {
                controlProfile = await this.pccUsers.getAccountControlProfile(payload.sub);
            } catch {
                throw new ServiceUnavailableException('PCC account-control service is unavailable');
            }
            if (!controlProfile || controlProfile.status !== AccountControlStatus.ACTIVE
                || controlProfile.version !== payload.pccVer) {
                throw new UnauthorizedException('account is not authorized by PCC account-control policy');
            }
            const authorizationMode = (process.env.PCC_AUTHORIZATION_MODE ?? 'SHADOW').trim().toUpperCase();
            if (authorizationMode !== 'SHADOW' && authorizationMode !== 'ENFORCE') {
                throw new ServiceUnavailableException('PCC authorization mode is invalid');
            }
            if (authorizationMode === 'ENFORCE') {
                let access;
                try {
                    access = await this.pccUsers.getEffectiveAccessProfile(payload.sub);
                } catch {
                    throw new ServiceUnavailableException('PCC role and level authorization data is unavailable or inconsistent');
                }
                if (!access || !access.roles.some(role => role.key === payload.role.toUpperCase())) {
                    throw new UnauthorizedException('token Role is not assigned by PCC');
                }
                request.user = { ...payload, pccRoles: access.roles.map(role => role.key), pccLevels: access.levels, pccAuthorizationMode: authorizationMode };
            } else {
                request.user = { ...payload, pccAuthorizationMode: authorizationMode };
            }
            return true;
        } catch (error) {
            if (error instanceof ServiceUnavailableException) throw error;
            throw new UnauthorizedException('token is invalid, revoked or has expired');
        }
    }
}
export { JwtAuthGuard };
