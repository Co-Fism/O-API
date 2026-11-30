import { Module } from '@nestjs/common';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { IdempotencyService } from './Security/Idempotency.service.js';
import { TokenRevocationService } from './Security/TokenRevocation.service.js';
import { AccountSecurityLogger } from './Security/AccountSecurityLogger.service.js';

@Module({
    imports: [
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
    providers: [IdempotencyService, TokenRevocationService, AccountSecurityLogger],
    exports: [JwtModule, IdempotencyService, TokenRevocationService, AccountSecurityLogger],
})
export class AuthSharedModule {}