import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Injectable } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';

@Catch()
@Injectable()
export class InfrastructureUnavailableFilter extends BaseExceptionFilter implements ExceptionFilter {
  constructor(adapterHost: HttpAdapterHost) {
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

    super.catch(exception, host);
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
