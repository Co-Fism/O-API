import type { INestApplication } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

type MongoCommandEvent = {
    commandName: string;
    duration: number;
};

type MongoCommandFailedEvent = MongoCommandEvent;

export function setupMongoPerformanceMonitoring(app: INestApplication, thresholdMs: number): void {
    const connection = app.get<Connection>(getConnectionToken());
    const logger = app.get(Logger);
    const client = connection.getClient();

    client.on('commandSucceeded', (event: MongoCommandEvent) => {
        if (event.duration < thresholdMs) return;

        // Never log command documents, filters, parameters, replies, or user data.
        logger.warn({
            event: 'slow_mongodb_operation',
            command: event.commandName,
            durationMs: event.duration,
            thresholdMs,
        }, 'Slow MongoDB operation');
    });

    client.on('commandFailed', (event: MongoCommandFailedEvent) => {
        // Failure details may contain server or query information; log metadata only.
        logger.error({
            event: 'mongodb_operation_failed',
            command: event.commandName,
            durationMs: event.duration,
        }, 'MongoDB operation failed');
    });
}
