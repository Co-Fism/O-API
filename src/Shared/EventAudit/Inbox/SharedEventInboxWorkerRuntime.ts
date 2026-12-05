import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

export interface SharedEventInboxWorker {
  run(signal: AbortSignal): Promise<void>;
}

export type SharedEventInboxWorkerState = 'REGISTERED' | 'RUNNING' | 'STOPPED' | 'FAILED';

export interface SharedEventInboxWorkerStatus {
  worker: SharedEventInboxWorker;
  state: SharedEventInboxWorkerState;
  failure?: {
    name: string;
    code: string;
  };
}

type WorkerRegistration = {
  worker: SharedEventInboxWorker;
  controller: AbortController;
  state: SharedEventInboxWorkerState;
  completion?: Promise<void>;
  failure?: SharedEventInboxWorkerStatus['failure'];
};

/**
 * Owns the lifecycle of explicitly registered Shared Inbox workers.
 *
 * No worker is created or activated by default. A future composition root must
 * register a fully configured consumer worker deliberately. Worker failures
 * are captured and exposed instead of becoming unhandled rejections or leaving
 * an apparently healthy runtime behind. Shutdown aborts all loops and awaits
 * their in-flight poll before the Nest application exits.
 */
@Injectable()
export class SharedEventInboxWorkerRuntime implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SharedEventInboxWorkerRuntime.name);
  private readonly registrations = new Map<SharedEventInboxWorker, WorkerRegistration>();
  private started = false;
  private stopping = false;

  register(worker: SharedEventInboxWorker): void {
    if (this.started || this.stopping) {
      throw new Error('SHARED_EVENT_INBOX_RUNTIME_ALREADY_STARTED');
    }
    if (!worker || typeof worker.run !== 'function') {
      throw new TypeError('SHARED_EVENT_INBOX_WORKER_REQUIRED');
    }
    if (this.registrations.has(worker)) {
      throw new Error('SHARED_EVENT_INBOX_WORKER_ALREADY_REGISTERED');
    }
    this.registrations.set(worker, {
      worker,
      controller: new AbortController(),
      state: 'REGISTERED',
    });
  }

  getStatus(): readonly SharedEventInboxWorkerStatus[] {
    return [...this.registrations.values()].map(({ worker, state, failure }) => ({
      worker,
      state,
      ...(failure ? { failure: { ...failure } } : {}),
    }));
  }

  onModuleInit(): void {
    if (this.started || this.stopping) {
      throw new Error('SHARED_EVENT_INBOX_RUNTIME_ALREADY_STARTED');
    }
    this.started = true;

    for (const registration of this.registrations.values()) {
      registration.state = 'RUNNING';
      // Deferring invocation into a promise chain also captures synchronous
      // throws from a worker implementation, not only asynchronous rejections.
      registration.completion = Promise.resolve()
        .then(() => registration.worker.run(registration.controller.signal))
        .then(() => {
          registration.state = registration.controller.signal.aborted ? 'STOPPED' : 'FAILED';
          if (!registration.controller.signal.aborted) {
            registration.failure = { name: 'UnexpectedWorkerExit', code: 'SHARED_EVENT_INBOX_WORKER_EXITED' };
            this.logger.error('Shared Event Inbox worker exited before shutdown: SHARED_EVENT_INBOX_WORKER_EXITED');
          }
        })
        .catch(error => {
          registration.state = 'FAILED';
          const name = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(error.name)
            ? error.name
            : 'UnknownError';
          const candidate = error && typeof error === 'object' && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
          const code = typeof candidate === 'string' && /^[A-Z0-9_.-]{1,100}$/.test(candidate)
            ? candidate
            : 'SHARED_EVENT_INBOX_WORKER_FAILED';
          registration.failure = { name, code };
          this.logger.error(`Shared Event Inbox worker failed: ${code} (${name})`);
        });
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    for (const registration of this.registrations.values()) registration.controller.abort();
    await Promise.allSettled(
      [...this.registrations.values()].map(registration => registration.completion ?? Promise.resolve()),
    );
    for (const registration of this.registrations.values()) {
      if (registration.state !== 'FAILED') registration.state = 'STOPPED';
    }
    this.registrations.clear();
  }
}
