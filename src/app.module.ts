import { Module, ExecutionContext } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { MongooseModule } from '@nestjs/mongoose';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { ThrottlerModuleOptions, ThrottlerStorage } from '@nestjs/throttler';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';

// config
import { validateEnv } from './Shared/Configs/env.validation.js';
import { InfrastructureUnavailableFilter } from './Shared/Filters/InfrastructureUnavailable.filter.js';

// modules
import { UserModule } from './Modules/User/User.module.js';
import { ProductModule } from './Modules/Product/Product.module.js';
import { CategoryModule } from './Modules/Product/Category.module.js';
import { CartModule } from './Modules/Cart/Cart.module.js';
import { PaymentModule } from './Modules/Payment/Payment.module.js';
import { OrderModule } from './Modules/Order/Order.module.js';
import { NotificationModule } from './Modules/Notification/Notification.module.js';
import { RedisModule } from './Shared/Redis/Redis.module.js';
import { AuthModule } from './Modules/Auth/Auth.module.js';
import { ReviewModule } from './Modules/Reviews/Review.module.js';
import { AddressModule } from './Modules/Address/Address.module.js';
import { WalletModule } from './Modules/Wallet/Wallet.module.js';
import { SupportModule } from './Modules/Support/Support.module.js';
import { EnterpriseProductSystemModule } from './Modules/EnterpriseProductSystem/EnterpriseProductSystem.module.js';
import { MIModule } from './Modules/Bots/MI/MI.module.js';
import { SentryModule } from '@sentry/nestjs/setup';
import { MonitoringModule } from './Shared/Monitoring/Monitoring.module.js';
import { RequestContextInterceptor } from './Shared/Monitoring/RequestContext.interceptor.js';
import { DomainEventInboxModule } from './Shared/Events/DomainEventInbox.module.js';
import { SharedEventInboxModule } from './Shared/EventAudit/SharedEventInbox.module.js';
import { SharedAuditAwsCompositionModule } from './Shared/Composition/SharedAuditAwsComposition.module.js';
import { SharedAuditLocalCompositionModule } from './Shared/Composition/SharedAuditLocalComposition.module.js';

/**
 * The load-test bypass is deliberately restricted to non-production environments.
 * env.validation.ts rejects the flag in production before the app starts.
 */
class EnvironmentAwareThrottlerGuard extends ThrottlerGuard {
    constructor(
        @InjectThrottlerOptions() options: ThrottlerModuleOptions,
        @InjectThrottlerStorage() storage: ThrottlerStorage,
        reflector: Reflector,
    ) {
        super(options, storage, reflector);
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        if (
            process.env.THROTTLE_DISABLE_FOR_LOADTEST?.toLowerCase() === 'true' &&
            process.env.NODE_ENV !== 'production'
        ) {
            return true;
        }

        return super.canActivate(context);
    }
}

@Module({
    imports: [
        // Sentry NestJS instrumentation for request lifecycle and application spans
        SentryModule.forRoot(),
        MonitoringModule,
        DomainEventInboxModule,
        // Shared Inbox is available to future modules; no consumers/workers are registered by default.
        SharedEventInboxModule,
        // config
        ConfigModule.forRoot({
            isGlobal: true,
            validate: validateEnv,
        }),
        ...(process.env.AUDIT_AWS_ENABLED?.toLowerCase() === 'true'
            ? [SharedAuditAwsCompositionModule.registerFromEnvironment()]
            : process.env.NODE_ENV !== 'production' && process.env.SHARED_AUDIT_HMAC_KEY
                ? [SharedAuditLocalCompositionModule.registerFromEnvironment()]
                : []),

        // database
        MongooseModule.forRootAsync({
            inject: [ConfigService],
            useFactory: (config: ConfigService) => ({
                uri: config.getOrThrow<string>('MONGO_URI'),
                serverSelectionTimeoutMS: config.get<number>('MONGODB_SERVER_SELECTION_TIMEOUT_MS', 5000),
                // Production MongoDB traffic must be encrypted. Certificate and
                // hostname verification remain enabled; never permit TLS bypasses.
                tls: config.get<string>('NODE_ENV') === 'production',
                tlsAllowInvalidCertificates: false,
                tlsAllowInvalidHostnames: false,
                // Enable MongoDB driver command events; payloads are never logged.
                monitorCommands: true,
            }),
        }),

        // logger
        LoggerModule.forRoot({
            pinoHttp: {
                // Production logs stay machine-readable JSON for log collectors.
                // Human-readable formatting is development-only.
                ...(process.env.NODE_ENV !== 'production' ? {
                    transport: {
                        target: 'pino-pretty',
                        options: {
                            colorize: true,
                            translateTime: 'SYS:standard',
                        },
                    },
                } : {}),
                level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
                // Use a server-generated ID so clients cannot spoof request correlation.
                genReqId: (req, res) => {
                    const requestId = randomUUID();
                    const traceId = randomUUID();
                    (req as typeof req & { traceId?: string }).traceId = traceId;
                    res.setHeader('X-Request-Id', requestId);
                    res.setHeader('X-Trace-Id', traceId);
                    return requestId;
                },
                // Keep request logs useful without recording query strings or credentials.
                serializers: {
                    req: (req) => {
                        const route = (req as typeof req & { route?: { path?: string } }).route?.path;
                        return {
                            id: req.id,
                            trace_id: (req as typeof req & { traceId?: string }).traceId,
                            method: req.method,
                            route: typeof route === 'string' ? route : 'unmatched',
                        };
                    },
                    // Never serialize response headers (Set-Cookie and auth metadata).
                    res: (res) => ({ statusCode: res.statusCode }),
                },
                redact: {
                    paths: [
                        'req.headers.authorization',
                        'req.headers.cookie',
                        'req.headers.set-cookie',
                        'req.headers.x-api-key',
                        'req.body.password',
                        'req.body.currentPassword',
                        'req.body.token',
                        'req.body.accessToken',
                        'req.body.refreshToken',
                        'req.body.otp',
                        'req.body.code',
                    ],
                    censor: '***HIDDEN***',
                },
                customProps: (_req, _res) => ({
                    context: 'HTTP',
                }),
                customLogLevel: (_req, res, err) => {
                    if (res.statusCode >= 400 && res.statusCode < 500) return 'warn';
                    if (res.statusCode >= 500 || err) return 'error';
                    return 'info';
                },
            },
        }),

        // throttle
        ThrottlerModule.forRoot([
            { name: 'short', ttl: 1000, limit: 10 },
            { name: 'medium', ttl: 60000, limit: 100 },
            { name: 'long', ttl: 3600000, limit: 1000 },
        ]),

        // events
        EventEmitterModule.forRoot(),
        // schedule
        ScheduleModule.forRoot(),

        // modules
        UserModule,
        ProductModule,
        CategoryModule,
        CartModule,
        PaymentModule,
        OrderModule,
        NotificationModule,
        AuthModule,
        RedisModule,
        ReviewModule,
        AddressModule,
        WalletModule,
        SupportModule,
        EnterpriseProductSystemModule,
        MIModule,
    ],
    controllers: [],
    providers: [
        {
            provide: APP_FILTER,
            useClass: InfrastructureUnavailableFilter,
        },
        {
            provide: APP_GUARD,
            useClass: EnvironmentAwareThrottlerGuard,
        },
        {
            provide: APP_INTERCEPTOR,
            useClass: RequestContextInterceptor,
        },
    ],
})
export class AppModule {}
