/**
 * Telling listeners about a step: a broken observer must never break the machine, and
 * `onListenerError`, when given, is told about the breakage and is itself guarded.
 *
 * Shared promises never-settling must not grow memory: one subscription per promise, and
 * only the latest step waiting on it is kept.
 */
import type { ErrorInfo } from "../../core/result.js";
import { isThenable } from "../../core/support/eventually.js";
import { handleRejection, whenSettled } from "../../core/support/settled.js";
import type { ListenerErrorHandler } from "../contracts/options.js";
import type { Listener, Step } from "../contracts/report.js";

/** Tells one listener a step; its throw or rejection goes to `onError`, when given. */
export function tell<C, E extends ErrorInfo>(
  listener: Listener<C, E>,
  step: Step<C, E>,
  onError: ListenerErrorHandler<C, E> | undefined,
): void {
  const report = onError ? reporter(onError) : undefined;
  try {
    const returned: unknown = listener(step);
    if (!isThenable(returned)) return;
    if (!report) {
      handleRejection(returned);
      return;
    }
    observeRejection(returned, step, report);
  } catch (thrown) {
    report?.(thrown, step);
  }
}

/** Wraps `onListenerError` so its own throw or rejection is ignored. */
function reporter<C, E extends ErrorInfo>(
  onError: ListenerErrorHandler<C, E>,
): (error: unknown, step: unknown) => void {
  return (error, step) => {
    try {
      const outcome: unknown = onError(error, step as Step<C, E>);
      if (isThenable(outcome)) handleRejection(outcome);
    } catch {
      // Deliberately ignored: onListenerError is guarded like the listener itself.
    }
  };
}

/** The latest step waiting on each not-yet-settled listener promise, so one promise is one subscription. */
const pendingListenerFailures = new WeakMap<
  object,
  { readonly report: (error: unknown, step: unknown) => void; readonly step: unknown }
>();
/** Promises already subscribed to for listener failures (one subscription per promise, as for every wait). */
const watchedListenerPromises = new WeakSet<object>();

/** Reports a listener promise's rejection once, without adding a waiter per step for a shared promise. */
function observeRejection(
  promise: PromiseLike<unknown>,
  step: unknown,
  report: (error: unknown, step: unknown) => void,
): void {
  pendingListenerFailures.set(promise as object, { report, step });
  if (watchedListenerPromises.has(promise as object)) return;
  watchedListenerPromises.add(promise as object);
  whenSettled(promise, (settled) => {
    watchedListenerPromises.delete(promise as object);
    const latest = pendingListenerFailures.get(promise as object);
    pendingListenerFailures.delete(promise as object);
    if (settled.kind === "rejected" && latest) latest.report(settled.reason, latest.step);
  });
}
