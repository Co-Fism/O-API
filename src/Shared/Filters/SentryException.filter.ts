import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import * as Sentry from '@sentry/nestjs';
import { ThrottlerException } from '@nestjs/throttler';
import { StructuredLogService } from '../Monitoring/StructuredLog.service.js';

/**
 * Captures unexpected server-side exceptions and correlates them with request IDs.
 * Expected 4xx responses are logged locally but are not reported as Sentry issues.
 */
@Catch()
class SentryExceptionFilter extends BaseExceptionFilter {
    constructor(private readonly adapterHost: HttpAdapterHost, private readonly logs: StructuredLogService) {
        super(adapterHost.httpAdapter);
    }

    catch(exception: unknown, host: ArgumentsHost): void {
        const request = host.getType() === 'http'
            ? host.switchToHttp().getRequest<Request & { id?: string; traceId?: string }>()
            : undefined;

        if (request && this.isInfrastructureFailure(exception)) {
            const safeContext = {
                requestId: request.id,
                traceId: request.traceId,
                method: request.method,
                route: typeof request.route?.path === 'string'
                    ? `${request.baseUrl ?? ''}${request.route.path}`
                    : 'unmatched',
                statusCode: 503,
                exceptionType: exception instanceof Error ? exception.name : 'UnknownException',
            };
            void this.logs.record(
                'incident',
                'warn',
                'http.dependency_unavailable',
                safeContext,
                'A required backend service is temporarily unavailable',
            );
            const httpAdapter = this.adapterHost.httpAdapter;
            if (httpAdapter) {
                httpAdapter.reply(
                    host.switchToHttp().getResponse(),
                    {
                        statusCode: 503,
                        error: 'Service Unavailable',
                        message: 'A required backend service is temporarily unavailable.',
                    },
                    503,
                );
                return;
            }
            super.catch(exception, host);
            return;
        }
        const exceptionContract = typeof exception === 'object' && exception !== null
            ? exception as { getStatus?: () => number; getResponse?: () => unknown }
            : null;
        const contractStatus = typeof exceptionContract?.getStatus === 'function'
            ? (() => {
                try {
                    const value = exceptionContract.getStatus?.();
                    return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599 ? value : null;
                } catch {
                    return null;
                }
            })()
            : null;
        const status = contractStatus ?? 500;

        if (request) {
            const routePath = typeof request.route?.path === 'string'
                ? `${request.baseUrl ?? ''}${request.route.path}`
                : 'unmatched';
            const safeContext = {
                requestId: request.id,
                traceId: request.traceId,
                method: request.method,
                route: routePath,
                statusCode: status,
                exceptionType: exception instanceof Error ? exception.name : 'UnknownException',
            };

            if (exception instanceof ThrottlerException || status === 429) {
                void this.logs.record('throttle', 'warn', 'http.throttled', safeContext, 'Request rate limit exceeded');
            } else if (status >= 500) {
                void this.logs.record('serverError', 'error', 'http.server_error', safeContext, 'Unhandled server exception');
            } else if (status >= 400) {
                void this.logs.record('clientError', 'warn', 'http.client_error', safeContext, 'Client request error');
            }
        }

        const isUnexpectedServerError = contractStatus === null || status >= 500;

        if (isUnexpectedServerError) {
            Sentry.withScope((scope) => {
                if (request?.id) scope.setTag('request_id', request.id);
                if (request?.traceId) scope.setTag('trace_id', request.traceId);

                if (request) {
                    const routePath = typeof request.route?.path === 'string'
                        ? request.route.path
                        : 'unmatched';
                    scope.setContext('http_request', {
                        request_id: request.id,
                        trace_id: request.traceId,
                        method: request.method,
                        route: `${request.baseUrl ?? ''}${routePath}`,
                        status_code: status,
                    });
                }

                Sentry.captureException(exception);
            });
        }

        if (!(exception instanceof HttpException) && contractStatus !== null &&
            typeof exceptionContract?.getResponse === 'function' && host.getType() === 'http') {
            try {
                const httpAdapter = this.adapterHost.httpAdapter;
                if (httpAdapter) {
                    httpAdapter.reply(
                        host.switchToHttp().getResponse(),
                        exceptionContract.getResponse(),
                        contractStatus,
                    );
                    return;
                }
            } catch {
                // Fall through to Nest's default exception handling.
            }
        }

        super.catch(exception, host);
    }

    private isInfrastructureFailure(exception: unknown): boolean {
        if (!(exception instanceof Error) || exception instanceof HttpException) return false;
        const candidate = exception as Error & { code?: string | number };
        const networkErrorNames = new Set([
            'MongoNetworkError',
            'MongoNetworkTimeoutError',
            'MongoServerSelectionError',
            'MongooseServerSelectionError',
            'MongoNotConnectedError',
            'MongoTopologyClosedError',
            'MongoPoolClearedError',
            'RedisConnectionError',
            'MaxRetriesPerRequestError',
            'ConnectionTimeoutError',
        ]);
        const networkErrorCodes = new Set([
            'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH',
            'ENOTFOUND', 'EPIPE',
        ]);
        const mongoUnavailableCodes = new Set([91, 11600, 11602, 13435, 13436]);
        return networkErrorNames.has(candidate.name)
            || networkErrorCodes.has(String(candidate.code ?? ''))
            || mongoUnavailableCodes.has(Number(candidate.code));
    }
}

export { SentryExceptionFilter };
