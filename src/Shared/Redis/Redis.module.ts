import { Global, Module } from '@nestjs/common';
import { createRedisClient } from './RedisConnection.factory.js';
import { UploadAdmissionGuard } from '../Guards/UploadAdmission.guard.js';
import { RedisCapacityLimiter } from './RedisCapacityLimiter.service.js';

@Global()
@Module({
    providers: [
        UploadAdmissionGuard,
        RedisCapacityLimiter,
        { provide: 'REDIS_CLIENT', useFactory: () => createRedisClient() },
        { provide: 'AUTH_SESSION_REDIS_CLIENT', useFactory: () => createRedisClient({ profile: 'critical' }) },
        { provide: 'UPLOAD_CAPACITY_REDIS_CLIENT', useFactory: () => createRedisClient({ profile: 'critical' }) },
    ],
    exports: ['REDIS_CLIENT', 'AUTH_SESSION_REDIS_CLIENT', 'UPLOAD_CAPACITY_REDIS_CLIENT', UploadAdmissionGuard, RedisCapacityLimiter],
})
export class RedisModule { }
