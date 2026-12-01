import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

export type RequestLogContext = {
    requestId?: string;
    traceId?: string;
};

@Injectable()
export class RequestContextService {
    private readonly storage = new AsyncLocalStorage<RequestLogContext>();

    run<T>(context: RequestLogContext, callback: () => T): T {
        return this.storage.run(context, callback);
    }

    get(): RequestLogContext | undefined {
        return this.storage.getStore();
    }
}
