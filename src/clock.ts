// Injectable clock so tests can pin time without touching the system clock.

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface FixedClock extends Clock {
  set(iso: string): void;
  advance(ms: number): void;
}

/** A mutable clock starting at `iso`, for tests and simulations. */
export function fixedClock(iso = "2026-01-01T00:00:00.000Z"): FixedClock {
  let ms = new Date(iso).getTime();
  return {
    now: () => new Date(ms),
    set(iso) {
      ms = new Date(iso).getTime();
    },
    advance(delta) {
      ms += delta;
    },
  };
}

/** ISO 8601 timestamp used in front matter. */
export function isoStamp(date: Date): string {
  return date.toISOString();
}
