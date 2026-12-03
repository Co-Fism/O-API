import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TokenRevocationService } from '../Security/TokenRevocation.service.js';

@Injectable()
class JwtAuthGuard implements CanActivate {
    constructor(
        private readonly jwtService: JwtService,
        private readonly tokenRevocation: TokenRevocationService,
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
            if (typeof payload.sub !== 'string' || typeof payload.role !== 'string') {
                throw new UnauthorizedException('token payload is invalid');
            }
            if (await this.tokenRevocation.isRevoked(payload)) {
                throw new UnauthorizedException('token has been revoked');
            }
            request.user = payload;
            return true;
        } catch (error) {
            if (error instanceof ServiceUnavailableException) throw error;
            throw new UnauthorizedException('token is invalid, revoked or has expired');
        }
    }
}
export { JwtAuthGuard };
