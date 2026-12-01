import { Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import * as Sentry from '@sentry/nestjs';

/**
 * Captures unexpected server-side exceptions while preserving Nest's
 * standard HTTP exception response handling.
 *
 * Expected 4xx responses are application control flow and are not reported.
 * DomainException is handled by the dedicated DomainExceptionFilter.
 */
@Catch()
class SentryExceptionFilter extends BaseExceptionFilter {
    constructor(httpAdapterHost: HttpAdapterHost) {
        super(httpAdapterHost.httpAdapter);
    }

    catch(exception: unknown, host: Parameters<BaseExceptionFilter['catch']>[1]): void {
        const isUnexpectedServerError =
            !(exception instanceof HttpException) ||
            exception.getStatus() >= 500;

        if (isUnexpectedServerError) {
            Sentry.captureException(exception);
        }

        super.catch(exception, host);
    }
}

export { SentryExceptionFilter };
