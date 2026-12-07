/** Deterministic time source for domain and application orchestration. */
export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class FixedClock implements Clock {
  constructor(private timestamp: number) {
    if (!Number.isFinite(timestamp)) {
      throw new Error('Invalid fixed clock timestamp.');
    }
  }

  now(): Date {
    return new Date(this.timestamp);
  }

  advance(milliseconds: number): void {
    if (!Number.isFinite(milliseconds)) {
      throw new Error('Invalid clock advance.');
    }
    this.timestamp += milliseconds;
  }
}
