/**
 * The clock a machine uses unless it is given another (runtime/contracts/scheduler.ts).
 */
import type { Scheduler } from "../contracts/scheduler.js";

/** The two timer functions every JavaScript host has: Node, browsers, Deno, Bun. */
interface HostTimers {
  setTimeout(fire: () => void, delayMs: number): unknown;
  clearTimeout(timer: unknown): void;
}

const host = globalThis as unknown as HostTimers;

const clock: Scheduler = {
  schedule(delayMs, fire) {
    const timer = host.setTimeout(fire, delayMs);
    return () => host.clearTimeout(timer);
  },
};

/** The real clock: `setTimeout`, available in Node and every browser. */
export const realClock: Scheduler = Object.freeze(clock);
