import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import * as Sentry from '@sentry/nestjs';
import { ThrottlerException } from '@nestjs/throttler';
import { StructuredLogService } from '../Monitoring/StructuredLog.service.js';

/**
 * Captures unexpected server-side exceptions and correlates them with the
 * request ID emitted by the HTTP logger middleware.
 *
 * Expected 4xx responses are not reported as application errors.
 */
@Catch()
class SentryExceptionFilter extends BaseExceptionFilter {
    constructor(httpAdapterHost: HttpAdapterHost, private readonly logs: StructuredLogService) {
        super(httpAdapterHost.httpAdapter);
    }

    catch(exception: unknown, host: ArgumentsHost): void {
        const http = host.switchToHttp();
        const request = http.getRequest<Request & { id?: string; traceId?: string }>();
        const status = exception instanceof HttpException ? exception.getStatus() : 500;
        const routePath = typeof request.route?.path === 'string'
            ? `${request.baseUrl ?? ''}${request.route.path}`
            : request.path;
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

        const isUnexpectedServerError =
            !(exception instanceof HttpException) ||
            exception.getStatus() >= 500;

        if (isUnexpectedServerError) {
            const requestId = request.id;

            Sentry.withScope((scope) => {
                if (requestId) {
                    scope.setTag('request_id', requestId);
                }
                if (request.traceId) {
                    scope.setTag('trace_id', request.traceId);
                }

                const routePath = typeof request.route?.path === 'string'
                    ? request.route.path
                    : request.path;

                scope.setContext('http_request', {
                    request_id: requestId,
                    trace_id: request.traceId,
                    method: request.method,
                    route: `${request.baseUrl ?? ''}${routePath ?? ''}`,
                    status_code: exception instanceof HttpException ? exception.getStatus() : 500,
                });

                Sentry.captureException(exception);
            });
        }

        super.catch(exception, host);
    }
}

export { SentryExceptionFilter };
