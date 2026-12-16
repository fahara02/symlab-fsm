/**
 * Reading a clock's optional `now` without trusting it: a clock may give it as a method
 * or a number, or leave it out, and reading it must never throw.
 */
import type { Scheduler } from "../contracts/scheduler.js";

/** The clock's reading in milliseconds, or undefined when it has no usable `now`. */
export function readClockNow(scheduler: Scheduler): number | undefined {
  try {
    const reading: unknown = scheduler.now;
    const value = typeof reading === "function" ? (reading as () => unknown).call(scheduler) : reading;
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
