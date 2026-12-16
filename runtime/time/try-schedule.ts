/**
 * Asking a scheduler (which may be your code) for a call, without trusting it: asking
 * never throws, and the cancel function handed back never throws either.
 */
import { fsmError, ok, type Result } from "../../core/result.js";
import { inWords } from "../../core/support/in-words.js";
import type { Cancel, Scheduler } from "../contracts/scheduler.js";

/**
 * Asks a scheduler for a call without trusting it. A scheduler that throws, or that
 * does not hand back a cancel function, gives TIMER_FAILED instead of an exception.
 * The cancel function handed back never throws either.
 */
export function trySchedule(scheduler: Scheduler, delayMs: number, fire: () => void, what: string): Result<Cancel> {
  try {
    const cancel: unknown = scheduler.schedule(delayMs, fire);
    if (typeof cancel !== "function") return fsmError("TIMER_FAILED", `The clock gave no way to cancel ${what}.`);
    return ok(() => {
      try {
        cancel();
      } catch {
        // A cancel that fails leaves the call behind; each caller ignores a call that is no longer current.
      }
    });
  } catch (thrown) {
    return fsmError("TIMER_FAILED", `The clock could not schedule ${what}: ${inWords(thrown)}`);
  }
}
