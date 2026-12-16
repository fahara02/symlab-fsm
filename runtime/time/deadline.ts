/**
 * How long a guard or action may take, measured on the machine's own clock.
 *
 * Only a handler that returned a promise is timed: one that answered at once cannot hang.
 * Waiting for it ends in one of four ways:
 *
 *   answered     the handler's answer came in time
 *   rejected     the handler's promise failed in time
 *   timed out    the deadline came first; the late answer is ignored
 *   clock failed the clock could not arm the deadline, so the handler is not waited for
 *                at all: waiting without a deadline could mean waiting for ever
 *
 * A late rejection never surfaces as an unhandled one, and a wait keeps nothing on a promise
 * once it ends: waiting goes through core/support/settled.ts, one subscription per promise.
 */
import { type FsmError, ok, type Result } from "../../core/result.js";
import { type Settled, whenSettled } from "../../core/support/settled.js";
import type { Cancel, Scheduler } from "../contracts/scheduler.js";
import { trySchedule } from "./try-schedule.js";

/** How long a handler may take, measured on the machine's own clock. */
export interface Deadline {
  readonly scheduler: Scheduler;
  readonly ms: number;
}

/** How waiting for a handler ended: it settled, or the deadline ended the wait first. */
export type Waited =
  Settled | { readonly kind: "timed out" } | { readonly kind: "clock failed"; readonly error: FsmError };

/** Waits for a handler's promise, but no longer than the deadline (see the header). */
export function withinDeadline(work: PromiseLike<unknown>, deadline: Deadline): Promise<Waited> {
  return new Promise((resolve) => {
    let cancel: Cancel | undefined;
    let finished = false;
    // A promise settles in a later turn, so `finish` never runs before `stopListening` is set.
    const finish = (waited: Waited): void => {
      if (finished) return;
      finished = true;
      stopListening();
      cancel?.();
      resolve(waited);
    };
    const stopListening = whenSettled(work, finish);
    const armed = armDeadline(deadline, () => finish({ kind: "timed out" }), "a handler timeout");
    if (armed.ok) cancel = armed.value;
    else finish({ kind: "clock failed", error: armed.error });
  });
}

/**
 * Arms a deadline on the machine's clock: the way to cancel it, nothing to cancel when
 * there is no limit (`timeoutMs: Infinity`), or TIMER_FAILED when the clock cannot arm it.
 */
export function armDeadline(
  deadline: Deadline,
  onExpire: () => void,
  what: string,
): Result<Cancel | undefined, FsmError> {
  if (!Number.isFinite(deadline.ms)) return ok(undefined);
  return trySchedule(deadline.scheduler, deadline.ms, onExpire, what);
}
