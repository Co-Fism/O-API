import './instrument.js'; // sentry
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { Redis } from 'ioredis';
import helmet from 'helmet';
import compression from 'compression';
import { json, urlencoded } from 'express';
import { SentryExceptionFilter } from './Shared/Filters/SentryException.filter.js';
import path from 'node:path';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { DomainExceptionFilter } from './Shared/Filters/DomainException.filter.js';
import { setupMongoPerformanceMonitoring } from './Shared/Monitoring/MongoPerformance.monitor.js';
import { StructuredLogService } from './Shared/Monitoring/StructuredLog.service.js';
import { TrafficControlEngine } from './Shared/TrafficControl/TrafficControlEngine.service.js';
import { TrafficControlTelemetry } from './Shared/TrafficControl/TrafficControlTelemetry.service.js';
import { createTrafficControlAdmissionMiddleware } from './Shared/TrafficControl/TrafficControlAdmission.middleware.js';
import { TrafficControlPolicyRegistry } from './Shared/TrafficControl/TrafficControlPolicyRegistry.service.js';
import { formatTrafficControlStartupCode } from './Shared/TrafficControl/TrafficControlResourceDiscovery.service.js';
import { TRAFFIC_CONTROL_REDIS_CLIENT } from './Shared/TrafficControl/TrafficControl.module.js';

async function bootstrap() {
    // app
    // Disable Nest's implicit body parser so the central admission gate runs first.
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        bodyParser: false,
        // Buffer Nest startup messages until Pino is installed so route mapping
        // and application lifecycle logs use one consistent logger from startup.
        bufferLogs: true,
    });
    app.useLogger(app.get(Logger));

    // config
    const configService = app.get(ConfigService);
    const mongoMonitoring = setupMongoPerformanceMonitoring(
        app,
        configService.get<number>('MONGODB_SLOW_QUERY_THRESHOLD_MS') ?? 100,
    );
    
    // port
    const port = configService.get<number>('PORT') || 3000;
    
    // env
    const nodeEnv = configService.get<string>('NODE_ENV') || 'development';

    // Only trust explicitly configured ingress hops; never enable blanket trust proxy.
    const trustedProxyHops = configService.get<string>('TRUST_PROXY');
    if (trustedProxyHops) {
        const trustedHops = trustedProxyHops.split(',').map(value => value.trim()).filter(Boolean);
        if (trustedHops.length > 0) app.set('trust proxy', trustedHops);
    }

    // logger
    const structuredLogs = app.get(StructuredLogService);

    // Apply security and CORS headers before admission so 429/503 responses
    // remain readable by browser clients. Admission still precedes body parsing.
    app.use(helmet({
        contentSecurityPolicy: nodeEnv === 'production',
        crossOriginEmbedderPolicy: false,
    }));

    app.enableCors({
        origin: nodeEnv === 'production'
            ? ['https://myshop.com', 'https://www.myshop.com']
            : '*',
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        exposedHeaders: ['X-Request-Id', 'X-Trace-Id', 'ETag'],
    });

    // Central admission runs before body parsing, validation, authentication,
    // or controller work, while CORS/Helmet headers are already in place.
    app.use(createTrafficControlAdmissionMiddleware(
        app.get(TrafficControlEngine),
        app.get(TrafficControlTelemetry),
        () => { void structuredLogs.record('throttle', 'warn', 'http.throttled'); },
    ));

    // Body parsing intentionally stays behind the admission gate.
    app.use(json({ limit: '10mb' }));
    app.use(urlencoded({ extended: true, limit: '10mb' }));

    // pipes
    app.useGlobalPipes(new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
    }));

    // compress
    app.use(compression());

    // assets
    app.useStaticAssets(path.join(process.cwd(), 'public'), {
        prefix: '/',
    });

    // sentry and exception filters
    const httpAdapterHost = app.get(HttpAdapterHost);
    app.useGlobalFilters(new SentryExceptionFilter(httpAdapterHost, structuredLogs));
    app.useGlobalFilters(new DomainExceptionFilter(structuredLogs));

    const swaggerConfig = new DocumentBuilder()
        .setTitle('O-API')
        .setDescription('O-API modular commerce backend API — active development, not production-ready.')
        .setVersion('0.32.0')
        .addBearerAuth()
        .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);

    const authUserTagDescriptions = [
        { name: 'Auth - OTP', description: 'OTP request and verification flows used to authenticate accounts.' },
        { name: 'Auth - Sessions', description: 'Session revocation and logout operations.' },
        { name: 'User - Profile', description: 'Read and update the authenticated user profile.' },
        { name: 'User - Registration', description: 'Customer registration and account completion.' },
        { name: 'User - Password Login', description: 'Password login and login-identifier requirements after OTP verification.' },
        { name: 'User - Email & Credentials', description: 'Email ownership verification, email changes, and password management.' },
        { name: 'User - Administration', description: 'Administrative user, role, level, and account-status management.' },
    ];

    for (const [route, pathItem] of Object.entries(document.paths)) {
        const isAuthRoute = route.startsWith('/auth/');
        const isUserRoute = route.startsWith('/users/');
        if (!isAuthRoute && !isUserRoute) continue;
        for (const operation of Object.values(pathItem ?? {})) {
            if (!operation || typeof operation !== 'object' || !('tags' in operation)) continue;
            const currentTags = Array.isArray(operation.tags) ? operation.tags : [];
            operation.tags = currentTags.filter((tag: string) =>
                isAuthRoute ? tag !== 'Auth' : tag !== 'User'
            );
        }
    }

    document.tags = [
        ...(document.tags ?? []).filter((tag: { name: string }) => tag.name !== 'Auth' && tag.name !== 'User'),
        ...authUserTagDescriptions,
    ];

    SwaggerModule.setup('api', app, document);

    // Start HTTP first. Route mapping is complete when listen resolves; now
    // release queued Mongo observations so their Pino records always follow routes.
    await app.listen(port);
    mongoMonitoring.activate();
    console.log(`Application is running on: http://localhost:${port}`);

    const registry = app.get(TrafficControlPolicyRegistry);
    const redis = app.get<Redis>(TRAFFIC_CONTROL_REDIS_CLIENT, { strict: false });
    let redisHealthy = false;
    try {
        redisHealthy = (await redis.ping()) === 'PONG';
    } catch {
        redisHealthy = false;
    }

    const snapshot = registry.getOperationalSnapshot();
    const hasRequiredCatchAll = (subject: 'ip' | 'server') => snapshot.policies.some(policy =>
        policy.enabled && policy.module === '*' && policy.operation === '*' &&
        policy.method === '*' && policy.route === '*' &&
        policy.scope === 'server' && policy.subject === subject
    );
    const policyHealthy = hasRequiredCatchAll('ip') &&
        hasRequiredCatchAll('server') && snapshot.policyCount > 0;
    const startupCode = formatTrafficControlStartupCode(
        snapshot.resourceProfile,
        redisHealthy,
        policyHealthy ? snapshot.policyCount : 0,
    );
    const status = redisHealthy && policyHealthy ? 'HEALTHY' : 'DEGRADED';
    console.log(`[O-API][TRAFFIC-CONTROL][${status}] ${startupCode}`);
}

bootstrap();
