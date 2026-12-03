import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Injectable } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';

@Catch()
@Injectable()
export class InfrastructureUnavailableFilter extends BaseExceptionFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    if (this.isInfrastructureFailure(exception)) {
      const response = host.switchToHttp().getResponse();
      response.status(503).json({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'A required backend service is temporarily unavailable.',
      });
      return;
    }

    if (this.replyHttpException(exception, host)) return;
    super.catch(exception, host);
  }

  /**
   * Some third-party Nest guards can provide the HttpException contract while
   * crossing package boundaries where instanceof is unreliable. Preserve the
   * intended 4xx/5xx status instead of accidentally turning it into HTTP 500.
   */
  private replyHttpException(exception: unknown, host: ArgumentsHost): boolean {
    if (typeof exception !== 'object' || exception === null) return false;
    const candidate = exception as { getStatus?: () => number; getResponse?: () => unknown };
    if (typeof candidate.getStatus !== 'function' || typeof candidate.getResponse !== 'function') return false;

    try {
      const status = candidate.getStatus();
      if (!Number.isInteger(status) || status < 400 || status > 599) return false;
      const body = candidate.getResponse();
      this.adapterHost.httpAdapter.reply(host.switchToHttp().getResponse(), body, status);
      return true;
    } catch {
      return false;
    }
  }

  private isInfrastructureFailure(exception: unknown): boolean {
    if (!(exception instanceof Error) || exception instanceof HttpException) {
      return false;
    }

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
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'EHOSTUNREACH',
      'ENOTFOUND',
      'EPIPE',
    ]);
    const mongoUnavailableCodes = new Set([91, 11600, 11602, 13435, 13436]);

    return networkErrorNames.has(candidate.name)
      || networkErrorCodes.has(String(candidate.code ?? ''))
      || mongoUnavailableCodes.has(Number(candidate.code));
  }
}
