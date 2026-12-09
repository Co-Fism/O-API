import { Module } from '@nestjs/common';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { IdempotencyService } from './Security/Idempotency.service.js';
import { TokenRevocationService } from './Security/TokenRevocation.service.js';
import { AccountSecurityLogger } from './Security/AccountSecurityLogger.service.js';
import { JwtAuthGuard } from './Guards/JwtAuth.guard.js';
import { OptionalJwtAuthGuard } from './Guards/OptionalJwtAuth.guard.js';
import { WsJwtGuard } from './Guards/WsJwt.guard.js';
import { RolesGuard } from './Guards/Roles.guard.js';
import { PCCUsersModule } from '../Modules/PlatformControlCenter/Users/PCCUsers/PCCUsers.module.js';
import { RedisModule } from './Redis/Redis.module.js';

@Module({
    imports: [
        PCCUsersModule,
        RedisModule,
        JwtModule.registerAsync({
            imports: [ConfigModule],
            inject: [ConfigService],
            useFactory: (config: ConfigService): JwtModuleOptions => ({
                secret: config.getOrThrow<string>('JWT_SECRET'),
                signOptions: { 
                    expiresIn: config.getOrThrow<string>('JWT_EXPIRES_IN') as any
                },
            }),
        }),
    ],
    providers: [IdempotencyService, TokenRevocationService, AccountSecurityLogger, JwtAuthGuard, OptionalJwtAuthGuard, WsJwtGuard, RolesGuard],
    exports: [JwtModule, PCCUsersModule, IdempotencyService, TokenRevocationService, AccountSecurityLogger, JwtAuthGuard, OptionalJwtAuthGuard, WsJwtGuard, RolesGuard],
})
export class AuthSharedModule {}