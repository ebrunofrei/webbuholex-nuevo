import "server-only";

interface PoolWaiter {
  readonly id: number;
  readonly generation: number;
  readonly resolve: (release: () => void) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  active: boolean;
}

export interface JurisprudenceEvidencePoolGuardState {
  readonly isBusy: boolean;
  readonly activeSlots: number;
  readonly waitingCount: number;
  readonly generation: number;
}

/**
 * Concurrency guard bounding access to the dedicated PostgreSQL
 * jurisprudence evidence retrieval connection pool (maxConnections = 1).
 *
 * Invariants:
 * 1. Strict single-slot acquisition bound: maxSlots = 1.
 * 2. Uncontrolled driver queue prevention: acquisition fails fast after timeoutMs (default 1000ms)
 *    before passing queries to postgres.js.
 * 3. Non-leaking cancellation: timed-out waiters are marked inactive and purged from queue;
 *    a timed-out waiter can NEVER receive a slot or execute an abandoned query later.
 * 4. In-flight protection: slot is released only after database operation completes or fails.
 * 5. Generation fencing: stale release tokens from prior generations/resets are rendered inert
 *    and cannot corrupt active slots or permit overlapping operations.
 */
export class JurisprudenceEvidencePoolGuard {
  readonly #maxSlots: number;
  #activeSlots: number = 0;
  #generation: number = 0;
  readonly #waiters: PoolWaiter[] = [];
  #nextWaiterId: number = 1;

  constructor(maxSlots: number = 1) {
    if (typeof maxSlots !== "number" || !Number.isInteger(maxSlots) || maxSlots <= 0) {
      throw new TypeError("invalid_pool_guard_max_slots");
    }
    this.#maxSlots = maxSlots;
  }

  async acquire(timeoutMs: number = 1000): Promise<() => void> {
    if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError("invalid_pool_guard_timeout_ms");
    }

    const currentGen = this.#generation;

    if (this.#activeSlots < this.#maxSlots) {
      this.#activeSlots++;
      let released = false;
      return () => {
        if (!released && this.#generation === currentGen) {
          released = true;
          this.#release(currentGen);
        }
      };
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiterId = this.#nextWaiterId++;

      const timer = setTimeout(() => {
        waiter.active = false;
        const index = this.#waiters.findIndex((w) => w.id === waiterId);
        if (index !== -1) {
          this.#waiters.splice(index, 1);
        }
        reject(new Error("evidence_pool_acquisition_timeout"));
      }, timeoutMs);

      if (typeof timer.unref === "function") {
        timer.unref();
      }

      const waiter: PoolWaiter = {
        id: waiterId,
        generation: currentGen,
        resolve,
        reject,
        timer,
        active: true,
      };

      this.#waiters.push(waiter);
    });
  }

  #release(expectedGeneration: number): void {
    if (this.#generation !== expectedGeneration) {
      return;
    }

    while (this.#waiters.length > 0) {
      const nextWaiter = this.#waiters.shift();
      if (!nextWaiter) {
        break;
      }

      if (nextWaiter.active && nextWaiter.generation === this.#generation) {
        clearTimeout(nextWaiter.timer);
        let released = false;
        const releaseGen = this.#generation;
        const releaseToken = () => {
          if (!released && this.#generation === releaseGen) {
            released = true;
            this.#release(releaseGen);
          }
        };
        // Transfer slot directly to next active waiter
        nextWaiter.resolve(releaseToken);
        return;
      }
    }

    this.#activeSlots = Math.max(0, this.#activeSlots - 1);
  }

  async run<T>(fn: () => Promise<T>, timeoutMs?: number): Promise<T> {
    const release = await this.acquire(timeoutMs ?? 1000);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  get state(): JurisprudenceEvidencePoolGuardState {
    return {
      isBusy: this.#activeSlots > 0,
      activeSlots: this.#activeSlots,
      waitingCount: this.#waiters.filter((w) => w.active).length,
      generation: this.#generation,
    };
  }

  resetForTesting(): void {
    this.#generation++;
    for (const waiter of this.#waiters) {
      waiter.active = false;
      clearTimeout(waiter.timer);
      waiter.reject(new Error("evidence_pool_guard_reset"));
    }
    this.#waiters.length = 0;
    this.#activeSlots = 0;
  }
}

type EvidencePoolGuardGlobal = typeof globalThis & {
  __buholexJurisprudenceEvidencePoolGuard__?: JurisprudenceEvidencePoolGuard | undefined;
};

export function createJurisprudenceEvidencePoolGuard(options?: {
  maxSlots?: number;
}): JurisprudenceEvidencePoolGuard {
  return new JurisprudenceEvidencePoolGuard(options?.maxSlots ?? 1);
}

export function getDefaultJurisprudenceEvidencePoolGuard(): JurisprudenceEvidencePoolGuard {
  const g = globalThis as EvidencePoolGuardGlobal;
  if (!g.__buholexJurisprudenceEvidencePoolGuard__) {
    g.__buholexJurisprudenceEvidencePoolGuard__ = createJurisprudenceEvidencePoolGuard({ maxSlots: 1 });
  }
  return g.__buholexJurisprudenceEvidencePoolGuard__;
}

export function setJurisprudenceEvidencePoolGuardForTesting(
  guard: JurisprudenceEvidencePoolGuard | undefined
): void {
  const g = globalThis as EvidencePoolGuardGlobal;
  if (guard === undefined) {
    delete g.__buholexJurisprudenceEvidencePoolGuard__;
  } else {
    g.__buholexJurisprudenceEvidencePoolGuard__ = guard;
  }
}

export const defaultJurisprudenceEvidencePoolGuard = getDefaultJurisprudenceEvidencePoolGuard();

export async function withJurisprudenceEvidencePoolSlot<T>(
  fn: () => Promise<T>,
  options?: { timeoutMs?: number; guard?: JurisprudenceEvidencePoolGuard }
): Promise<T> {
  const guard = options?.guard ?? getDefaultJurisprudenceEvidencePoolGuard();
  return await guard.run(fn, options?.timeoutMs);
}

export function resetJurisprudenceEvidencePoolGuardForTesting(): void {
  const guard = getDefaultJurisprudenceEvidencePoolGuard();
  guard.resetForTesting();
}
