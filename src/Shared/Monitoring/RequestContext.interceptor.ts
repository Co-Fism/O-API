import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { RequestContextService, RequestLogContext } from './RequestContext.service.js';

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
    constructor(private readonly requestContext: RequestContextService) { }

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (context.getType() !== 'http') return next.handle();

        const request = context.switchToHttp().getRequest<Request & { id?: string; traceId?: string }>();

        const requestContext: RequestLogContext = {
            requestId: request.id,
            ...(request.traceId
                ? { traceId: request.traceId }
                : {}),
        };


        // Subscribe inside AsyncLocalStorage.run so async work in the controller,
        // services, and MongoDB driver inherits the same correlation IDs.
        return new Observable((subscriber) =>
            this.requestContext.run(requestContext, () => next.handle().subscribe(subscriber)),
        );
    }
}
