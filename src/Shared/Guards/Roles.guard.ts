import { CanActivate, ExecutionContext, Injectable, ForbiddenException, UnauthorizedException, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../Decorators/Roles.decorator.js';
import { PCCUsersService } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';

type PCCAuthorizationMode='SHADOW'|'ENFORCE';
function authorizationMode():PCCAuthorizationMode {
    const value=(process.env.PCC_AUTHORIZATION_MODE??'SHADOW').trim().toUpperCase();
    if(value!=='SHADOW'&&value!=='ENFORCE') throw new ServiceUnavailableException('PCC authorization mode is invalid.');
    return value;
}

@Injectable()
class RolesGuard implements CanActivate {
    constructor(private reflector: Reflector,private readonly pccUsers:PCCUsersService) { }
    async canActivate(context: ExecutionContext): Promise<boolean> {
        const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
            context.getHandler(),
            context.getClass(),
        ]);
        if (!requiredRoles || requiredRoles.length === 0) return true;

        const request = context.switchToHttp().getRequest();
        const user = request.user;
        if(!user||typeof user.sub!=='string') throw new UnauthorizedException('Authenticated user context is missing.');

        const mode=authorizationMode();
        let pccAccess;
        try {
            pccAccess=await this.pccUsers.getEffectiveAccessProfile(user.sub);
        } catch {
            // A corrupted or unavailable PCC definition is never interpreted as
            // an empty profile or silently downgraded to a legacy authorization.
            throw new ServiceUnavailableException('PCC authorization data is unavailable or inconsistent.');
        }
        const pccRoles=pccAccess?.roles.map(role=>role.key)??[];
        request.user={...user,pccRoles,pccLevels:pccAccess?.levels??[],pccAuthorizationMode:mode};

        if(mode==='ENFORCE') {
            if(!pccAccess) throw new UnauthorizedException('PCC access profile is missing.');
            if(!requiredRoles.some(role=>pccRoles.includes(role.toUpperCase()))) {
                throw new ForbiddenException('PCC access profile does not grant a required Role.');
            }
            return true;
        }

        // SHADOW is deliberately non-authoritative: it evaluates PCC and
        // exposes the result for comparison while retaining the legacy decision.
        const legacyRole=typeof user.role==='string'?user.role:'';
        if(!requiredRoles.includes(legacyRole)) {
            throw new ForbiddenException(
                `Your account role (${legacyRole}) is not permitted for this operation. Required role(s): ${requiredRoles.join(', ')}.`,
            );
        }
        return true;
    }
}
export { RolesGuard };
