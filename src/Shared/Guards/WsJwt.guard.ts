
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { JwtService } from '@nestjs/jwt';
import { TokenRevocationService } from '../Security/TokenRevocation.service.js';
import { PCCUsersService } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { AccountControlStatus } from '../../Modules/PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';
import { Socket } from 'socket.io';

interface JwtPayload {
  sub: string;
  role: string;
  iat?: number;
  exp?: number;
  jti?: string;
  ver?: number;
  pccVer?: number;
}

@Injectable()
export class WsJwtGuard implements CanActivate {
  private readonly logger = new Logger(WsJwtGuard.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly tokenRevocation: TokenRevocationService,
    private readonly pccUsers: PCCUsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const client: Socket = context.switchToWs().getClient<Socket>();

    const authToken = client.handshake.auth?.token;

    const authorization =
      client.handshake.headers.authorization;

    const bearerToken =
      typeof authorization === 'string' &&
      authorization.startsWith('Bearer ')
        ? authorization.slice(7)
        : undefined;

    const token =
      typeof authToken === 'string' && authToken.length > 0
        ? authToken
        : bearerToken;

    if (!token) {
      this.logger.warn('WebSocket connection rejected: Missing token');

      throw new UnauthorizedException(
        'Token not found in websocket connection',
      );
    }

    try {
      const payload =
        await this.jwtService.verifyAsync<JwtPayload>(token);

      if (await this.tokenRevocation.isRevoked(payload)) {
        throw new UnauthorizedException('Revoked websocket token');
      }

      if (
        typeof payload.sub !== 'string' ||
        payload.sub.length === 0 ||
        typeof payload.role !== 'string' ||
        !Number.isSafeInteger(payload.pccVer) || (payload.pccVer as number) < 1
      ) {
        throw new UnauthorizedException('Invalid token payload');
      }

      let controlProfile: Awaited<ReturnType<PCCUsersService['getAccountControlProfile']>>;
      try {
        controlProfile = await this.pccUsers.getAccountControlProfile(payload.sub);
      } catch {
        throw new ServiceUnavailableException('PCC account-control service is unavailable');
      }
      if (!controlProfile || controlProfile.status !== AccountControlStatus.ACTIVE
        || controlProfile.version !== payload.pccVer) {
        throw new UnauthorizedException('PCC account-control policy denied websocket access');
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
          throw new UnauthorizedException('WebSocket token Role is not assigned by PCC');
        }
        client.data.user = { ...payload, pccRoles: access.roles.map(role => role.key), pccLevels: access.levels, pccAuthorizationMode: authorizationMode };
      } else {
        client.data.user = { ...payload, pccAuthorizationMode: authorizationMode };
      }

      this.logger.log(`WebSocket authenticated: ${payload.sub}`);

      return true;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn('WebSocket connection rejected: Invalid token');

      throw new UnauthorizedException('Invalid websocket token');
    }
  }
}
