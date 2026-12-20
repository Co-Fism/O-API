import { Global, Module } from '@nestjs/common';
import { createRedisClient } from './RedisConnection.factory.js';
import { UploadAdmissionGuard } from '../Guards/UploadAdmission.guard.js';
import { RedisCapacityLimiter } from './RedisCapacityLimiter.service.js';

@Global()
@Module({
    providers: [
        // One application-wide admission guard/limiter pair must arbitrate every
        // multipart endpoint. Local registrations create isolated semaphores.
        UploadAdmissionGuard,
        RedisCapacityLimiter,
        {
            provide: 'REDIS_CLIENT',
            useFactory: () => {
                return createRedisClient();
            },
        },
        {
            // Upload admission has stricter failure semantics than ordinary
            // application Redis traffic: never queue or replay a reservation
            // while Redis is unavailable.
            provide: 'UPLOAD_CAPACITY_REDIS_CLIENT',
            useFactory: () => {
                return createRedisClient({ profile: 'critical' });
            },
        },
    ],
    exports: ['REDIS_CLIENT', 'UPLOAD_CAPACITY_REDIS_CLIENT', UploadAdmissionGuard, RedisCapacityLimiter],
})
export class RedisModule { }
