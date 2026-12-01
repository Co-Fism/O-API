import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { RequestContextService } from './RequestContext.service.js';

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
    constructor(private readonly requestContext: RequestContextService) {}

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (context.getType() !== 'http') return next.handle();

        const request = context.switchToHttp().getRequest<Request & { id?: string; traceId?: string }>();
        return this.requestContext.run({
            requestId: request.id,
            traceId: request.traceId,
        }, () => next.handle());
    }
}
