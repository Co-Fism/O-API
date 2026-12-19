import { Injectable } from '@nestjs/common';

export type TrafficControlOutcome = 'allowed' | 'rejected' | 'unavailable';

const MODULES = [
  'address', 'user', 'product', 'category', 'cart', 'order', 'payment',
  'review', 'wallet', 'auth', 'notification', 'support', 'seller', 'eps', 'monitoring',
  'system', 'other',
] as const;

type ModuleName = typeof MODULES[number];
type Counts = { allowed: number; rejected: number; unavailable: number };

/** Bounded in-memory counters; no per-request DB/Redis writes or identifying labels. */
@Injectable()
export class TrafficControlTelemetry {
  private readonly counts: Record<ModuleName, Counts> = Object.fromEntries(
    MODULES.map(module => [module, { allowed: 0, rejected: 0, unavailable: 0 }]),
  ) as Record<ModuleName, Counts>;

  record(moduleName: string, outcome: TrafficControlOutcome): void {
    const key = (MODULES as readonly string[]).includes(moduleName)
      ? moduleName as ModuleName
      : 'other';
    this.counts[key][outcome] = Math.min(Number.MAX_SAFE_INTEGER, this.counts[key][outcome] + 1);
  }

  snapshot(): Readonly<Record<ModuleName, Readonly<Counts>>> {
    return Object.freeze(Object.fromEntries(
      MODULES.map(module => [module, Object.freeze({ ...this.counts[module] })]),
    )) as Readonly<Record<ModuleName, Readonly<Counts>>>;
  }
}
