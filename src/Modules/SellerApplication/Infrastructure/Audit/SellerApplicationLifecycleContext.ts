import { AsyncLocalStorage } from 'node:async_hooks';

const lifecycleContext = new AsyncLocalStorage<{ correlationId: string }>();

export function runWithSellerApplicationCorrelationId<T>(correlationId: string, callback: () => T): T {
  return lifecycleContext.run({ correlationId }, callback);
}

export function currentSellerApplicationCorrelationId(): string | null {
  return lifecycleContext.getStore()?.correlationId ?? null;
}
