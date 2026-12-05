import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { RedisStreamDomainEventConsumerWorker } from './RedisStreamDomainEventConsumerWorker.js';

export interface SharedEventInboxWorker {
  run(signal: AbortSignal): Promise<void>;
}

type WorkerRegistration = {
  worker: SharedEventInboxWorker;
  controller: AbortController;
  completion?: Promise<void>;
};

/**
 * Owns the lifecycle of explicitly registered Shared Inbox workers.
 *
 * No worker is created or activated by default. A future composition root must
 * register a fully configured consumer worker deliberately. Shutdown aborts
 * all loops and awaits their in-flight poll before the Nest application exits.
 */
@Injectable()
export class SharedEventInboxWorkerRuntime implements OnModuleInit, OnModuleDestroy {
  private readonly registrations = new Set<WorkerRegistration>();
  private started = false;
  private stopping = false;

  register(worker: RedisStreamDomainEventConsumerWorker | SharedEventInboxWorker): void {
    if (this.started || this.stopping) {
      throw new Error('SHARED_EVENT_INBOX_RUNTIME_ALREADY_STARTED');
    }
    if (!worker || typeof worker.run !== 'function') {
      throw new TypeError('SHARED_EVENT_INBOX_WORKER_REQUIRED');
    }
    this.registrations.add({ worker, controller: new AbortController() });
  }

  onModuleInit(): void {
    if (this.started) throw new Error('SHARED_EVENT_INBOX_RUNTIME_ALREADY_STARTED');
    this.started = true;
    for (const registration of this.registrations) {
      registration.completion = registration.worker.run(registration.controller.signal);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    for (const registration of this.registrations) registration.controller.abort();
    await Promise.allSettled(
      [...this.registrations].map(registration => registration.completion ?? Promise.resolve()),
    );
    this.registrations.clear();
  }
}
