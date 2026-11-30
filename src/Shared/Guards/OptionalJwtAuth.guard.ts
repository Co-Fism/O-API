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
        const token = authHeader.split(' ')[1];
        try {
            const payload = await this.jwtService.verifyAsync(token);
            if (typeof payload.sub === 'string' && typeof payload.role === 'string'
                && !(await this.tokenRevocation.isRevoked(payload))) {
                request.user = payload;
            }
        } catch {
        }
        return true;
    }
}
export{OptionalJwtAuthGuard}