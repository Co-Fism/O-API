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
    constructor(httpAdapterHost: HttpAdapterHost, private readonly logs: StructuredLogService) {
        super(httpAdapterHost.httpAdapter);
    }

    catch(exception: unknown, host: ArgumentsHost): void {
        const request = host.getType() === 'http'
            ? host.switchToHttp().getRequest<Request & { id?: string; traceId?: string }>()
            : undefined;
        const status = exception instanceof HttpException ? exception.getStatus() : 500;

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

            if (exception instanceof ThrottlerException) {
                void this.logs.record('throttle', 'warn', 'http.throttled', safeContext, 'Request rate limit exceeded');
            } else if (status >= 500) {
                void this.logs.record('serverError', 'error', 'http.server_error', safeContext, 'Unhandled server exception');
            } else if (status >= 400) {
                void this.logs.record('clientError', 'warn', 'http.client_error', safeContext, 'Client request error');
            }
        }

        const isUnexpectedServerError =
            !(exception instanceof HttpException) ||
            exception.getStatus() >= 500;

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

        super.catch(exception, host);
    }
}

export { SentryExceptionFilter };
