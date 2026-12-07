import { randomUUID } from 'node:crypto';

/**
 * Framework-independent domain event base.
 * Aggregate identity and version are part of the event contract so consumers
 * can safely persist, dispatch, and deduplicate events.
 */
export abstract class DomainEvent<T extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> {
  readonly eventId = randomUUID();
  readonly occurredAt = new Date();

  protected constructor(
    readonly aggregateId: string,
    readonly aggregateVersion: number,
    readonly payload: T,
  ) {}

  abstract readonly eventName: string;
  abstract readonly eventVersion: number;
}

/**
 * Minimal event-sourced aggregate base. Events are only removed after the
 * persistence boundary has successfully committed them.
 */
export abstract class AggregateRoot {
  private currentVersion: number;
  private readonly events: DomainEvent[] = [];

  protected constructor(version = 0) {
    if (!Number.isSafeInteger(version) || version < 0) {
      throw new Error('Aggregate version must be a non-negative safe integer.');
    }
    this.currentVersion = version;
  }

  protected recordEvent<T extends DomainEvent>(factory: (nextVersion: number) => T): T {
    const event = factory(this.currentVersion + 1);
    this.currentVersion++;
    this.events.push(event);
    return event;
  }

  get version(): number {
    return this.currentVersion;
  }

  /** Non-destructive read for transactional persistence. */
  peekDomainEvents(): readonly DomainEvent[] {
    return [...this.events];
  }

  /** Call only after the aggregate state and its events are durably committed. */
  pullDomainEvents(): DomainEvent[] {
    const result = [...this.events];
    this.events.length = 0;
    return result;
  }
}

export abstract class ValueObject {
  protected abstract components(): readonly unknown[];

  equals(other: ValueObject | null | undefined): boolean {
    return !!other
      && this.constructor === other.constructor
      && JSON.stringify(this.components()) === JSON.stringify(other.components());
  }
}
