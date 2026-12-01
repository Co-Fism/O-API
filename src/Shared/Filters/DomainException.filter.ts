import { ExceptionFilter, Catch, ArgumentsHost, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainException } from '../Exceptions/DomainException.js';
import { StructuredLogService } from '../Monitoring/StructuredLog.service.js';

@Catch(DomainException)
class DomainExceptionFilter implements ExceptionFilter {
  constructor(private readonly logs: StructuredLogService) {}

  catch(exception: DomainException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { id?: string; traceId?: string }>();
    const status = HttpStatus.BAD_REQUEST;

    void this.logs.record('clientError', 'warn', 'domain.validation_error', {
      requestId: request.id,
      traceId: request.traceId,
      method: request.method,
      route: typeof request.route?.path === 'string' ? request.route.path : 'unmatched',
      statusCode: status,
      errorCode: exception.code,
    }, 'Domain validation error');

    response.status(status).json({
      success: false,
      statusCode: status,
      code: exception.code,
      message: exception.message,
      timestamp: new Date().toISOString(),
    });
  }
}
export { DomainExceptionFilter };
