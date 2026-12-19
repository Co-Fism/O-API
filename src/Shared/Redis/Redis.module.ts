import { Global, Module } from '@nestjs/common';
import { Redis } from 'ioredis';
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
                return new Redis({
                    host: process.env.REDIS_HOST || 'localhost',
                    port: parseInt(process.env.REDIS_PORT || '6379'),
                });
            },
        },
        {
            // Dedicated fail-fast connection for central request admission.
            // No offline queue or command replay: an uncertain decision fails closed.
            provide: 'TRAFFIC_CONTROL_REDIS_CLIENT',
            useFactory: () => new Redis({
                host: process.env.REDIS_HOST || 'localhost',
                port: Number.parseInt(process.env.REDIS_PORT || '6379', 10),
                enableOfflineQueue: false,
                maxRetriesPerRequest: 1,
                autoResendUnfulfilledCommands: false,
                connectTimeout: 5000,
                commandTimeout: 3000,
                retryStrategy: (times: number) => Math.min(times * 250, 2000),
            }),
        },
        {
            // Upload admission has stricter failure semantics than ordinary
            // application Redis traffic: never queue or replay a reservation
            // while Redis is unavailable.
            provide: 'UPLOAD_CAPACITY_REDIS_CLIENT',
            useFactory: () => {
                return new Redis({
                    host: process.env.REDIS_HOST || 'localhost',
                    port: parseInt(process.env.REDIS_PORT || '6379'),
                    enableOfflineQueue: false,
                    maxRetriesPerRequest: 1,
                    autoResendUnfulfilledCommands: false,
                    connectTimeout: 5000,
                    commandTimeout: 3000,
                    retryStrategy: (times: number) => Math.min(times * 250, 2000),
                });
            },
        },
    ],
    exports: ['REDIS_CLIENT', 'UPLOAD_CAPACITY_REDIS_CLIENT', 'TRAFFIC_CONTROL_REDIS_CLIENT', UploadAdmissionGuard, RedisCapacityLimiter],
})
export class RedisModule { }
