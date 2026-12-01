import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import * as Sentry from '@sentry/nestjs';

/**
 * Captures unexpected server-side exceptions and correlates them with the
 * request ID emitted by the HTTP logger middleware.
 *
 * Expected 4xx responses are not reported as application errors.
 */
@Catch()
class SentryExceptionFilter extends BaseExceptionFilter {
    constructor(httpAdapterHost: HttpAdapterHost) {
        super(httpAdapterHost.httpAdapter);
    }

    catch(exception: unknown, host: ArgumentsHost): void {
        const isUnexpectedServerError =
            !(exception instanceof HttpException) ||
            exception.getStatus() >= 500;

        if (isUnexpectedServerError) {
            const http = host.switchToHttp();
            const request = http.getRequest<Request & { id?: string; traceId?: string }>();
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
