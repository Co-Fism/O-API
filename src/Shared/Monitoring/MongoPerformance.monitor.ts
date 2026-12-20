import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { StructuredLogService } from './StructuredLog.service.js';

type MongoCommandFailure = {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    codeName?: unknown;
};

type MongoCommandStartedEvent = {
    requestId: number;
    commandName: string;
    databaseName?: string;
    command?: Record<string, unknown>;
};

type MongoCommandEvent = {
    requestId: number;
    commandName: string;
    duration: number;
    databaseName?: string;
    failure?: unknown;
};

export type MongoPerformanceMonitoring = {
    /**
     * Flush startup observations only after Nest has completed route mapping and
     * the HTTP listener is ready. This keeps startup log ordering deterministic.
     */
    activate(): void;
};

const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);
const MAX_PENDING_STARTUP_EVENTS = 256;

function safeFailureMetadata(failure: unknown): Record<string, string | number> {
    if (!failure || typeof failure !== 'object') return {};
    const error = failure as MongoCommandFailure;
    const metadata: Record<string, string | number> = {};

    if (typeof error.name === 'string' && error.name.length > 0) {
        metadata.failureName = error.name.slice(0, 80);
    }
    if (typeof error.code === 'number' && Number.isFinite(error.code)) {
        metadata.failureCode = error.code;
    } else if (typeof error.code === 'string' && /^[A-Z0-9_]{1,64}$/i.test(error.code)) {
        metadata.failureCode = error.code;
    }
    if (typeof error.codeName === 'string' && /^[A-Z0-9_]{1,80}$/i.test(error.codeName)) {
        metadata.failureCodeName = error.codeName;
    }
    if (typeof error.message === 'string' && error.message.length > 0) {
        // Preserve actionable Mongo error context while removing credentials,
        // connection strings and duplicate-key values that may contain PII.
        const message = error.message
            .replace(/mongodb(?:\+srv)?:\/\/[^\s"'\x60]+/gi, '[redacted-mongodb-uri]')
            .replace(/\b(password|passwd|pwd|token|secret)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1=[redacted]')
            .replace(/dup key:\s*\{[^}]*\}/gi, 'dup key: [redacted]')
            .slice(0, 240);
        metadata.failureMessage = message;
    }
    return metadata;
}

export function setupMongoPerformanceMonitoring(
    app: INestApplication,
    thresholdMs: number,
): MongoPerformanceMonitoring {
    const connection = app.get<Connection>(getConnectionToken());
    const logs = app.get(StructuredLogService);
    const client = connection.getClient();
    const pendingStartupEvents: Array<() => void> = [];
    const pendingIndexCommands = new Map<number, { collection?: string; indexNames?: string; indexCount?: number }>();
    let activated = false;
    let droppedStartupEvents = 0;

    const record = (operation: () => void): void => {
        if (activated) {
            operation();
            return;
        }
        if (pendingStartupEvents.length < MAX_PENDING_STARTUP_EVENTS) {
            pendingStartupEvents.push(operation);
        } else {
            droppedStartupEvents += 1;
        }
    };

    client.on('commandStarted', (event: MongoCommandStartedEvent) => {
        if (event.commandName !== 'createIndexes' || !Number.isSafeInteger(event.requestId)) return;
        const collection = typeof event.command?.createIndexes === 'string'
            ? event.command.createIndexes.slice(0, 120)
            : undefined;
        const indexes = Array.isArray(event.command?.indexes) ? event.command.indexes : [];
        const indexNames = indexes
            .map(index => index && typeof index === 'object' && 'name' in index ? index.name : undefined)
            .filter((name): name is string => typeof name === 'string' && /^[A-Za-z0-9_.-]{1,120}$/.test(name))
            .slice(0, 32);
        if (pendingIndexCommands.size >= 128) {
            const oldestRequestId = pendingIndexCommands.keys().next().value;
            if (oldestRequestId !== undefined) pendingIndexCommands.delete(oldestRequestId);
        }
        pendingIndexCommands.set(event.requestId, {
            ...(collection ? { collection } : {}),
            ...(indexNames.length ? { indexNames: indexNames.join(',') } : {}),
            indexCount: indexes.length,
        });
    });

    client.on('commandSucceeded', (event: MongoCommandEvent) => {
        if (event.commandName === 'createIndexes') pendingIndexCommands.delete(event.requestId);
        if (WRITE_COMMANDS.has(event.commandName)) {
            record(() => {
                void logs.record('database', 'info', 'database.write_succeeded', {
                    database: event.databaseName,
                    command: event.commandName,
                    durationMs: event.duration,
                }, 'Database write completed');
            });
        }

        if (event.duration >= thresholdMs) {
            record(() => {
                void logs.recordSlow(event.commandName, event.duration, thresholdMs, event.databaseName);
            });
        }
    });

    client.on('commandFailed', (event: MongoCommandEvent) => {
        const failure = safeFailureMetadata(event.failure);
        const indexCommand = event.commandName === 'createIndexes'
            ? pendingIndexCommands.get(event.requestId)
            : undefined;
        pendingIndexCommands.delete(event.requestId);
        record(() => {
            void logs.record('databaseError', 'error', 'database.operation_failed', {
                database: event.databaseName,
                command: event.commandName,
                durationMs: event.duration,
                ...(indexCommand ?? {}),
                ...failure,
            }, 'Database operation failed');
        });
    });

    return {
        activate(): void {
            if (activated) return;
            activated = true;
            for (const operation of pendingStartupEvents.splice(0)) operation();
            if (droppedStartupEvents > 0) {
                void logs.record('databaseError', 'warn', 'database.startup_observations_bounded', {
                    droppedCount: droppedStartupEvents,
                    maxPendingEvents: MAX_PENDING_STARTUP_EVENTS,
                }, 'Some database startup observations were bounded');
                droppedStartupEvents = 0;
            }
        },
    };
}
