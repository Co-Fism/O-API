import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { StructuredLogService } from './StructuredLog.service.js';

type MongoCommandEvent = {
    commandName: string;
    duration: number;
    databaseName?: string;
};

const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);

export function setupMongoPerformanceMonitoring(app: INestApplication, thresholdMs: number): void {
    const connection = app.get<Connection>(getConnectionToken());
    const logs = app.get(StructuredLogService);
    const client = connection.getClient();

    client.on('commandSucceeded', (event: MongoCommandEvent) => {
        if (WRITE_COMMANDS.has(event.commandName)) {
            void logs.record('database', 'info', 'database.write_succeeded', {
                database: event.databaseName,
                command: event.commandName,
                durationMs: event.duration,
            }, 'Database write completed');
        }

        if (event.duration >= thresholdMs) {
            void logs.recordSlow(event.commandName, event.duration, thresholdMs, event.databaseName);
        }
    });

    client.on('commandFailed', (event: MongoCommandEvent) => {
        void logs.record('databaseError', 'error', 'database.operation_failed', {
            database: event.databaseName,
            command: event.commandName,
            durationMs: event.duration,
        }, 'Database operation failed');
    });
}
