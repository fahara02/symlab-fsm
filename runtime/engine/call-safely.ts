/**
 * Calling application code safely.
 *
 * This is the only place the library calls your guards and actions. Whatever a
 * handler does, the caller gets back a Result:
 *
 *   returned a plain value        -> ok(value)
 *   returned a Result             -> read once and passed on (your error object is unchanged);
 *                                    { ok: false } without a proper error is INVALID_HANDLER_RESULT
 *   returned a Promise            -> awaited, then the same rules
 *   threw or rejected             -> HANDLER_THREW, naming the handler
 *   took longer than the deadline -> HANDLER_TIMEOUT; its late answer is ignored
 *   could not be given a deadline -> TIMER_FAILED at once (runtime/time/deadline.ts)
 *
 * A guard must answer yes or no. Any other answer is INVALID_HANDLER_RESULT, so a
 * guard that forgot to `return` cannot quietly allow a transition.
 */
import { done, type ErrorInfo, type FsmError, fsmError, ok, readResult, type Result } from "../../core/result.js";
import { andThen, type Eventually, isThenable } from "../../core/support/eventually.js";
import { inWords } from "../../core/support/in-words.js";
import { isObject } from "../../core/support/shape.js";
import type { Action, ActionScope, Guard, GuardScope } from "../../model/behaviour.js";
import { type Deadline, withinDeadline } from "../time/deadline.js";

/** Where a handler ran (machine, state, event), for its error messages. */
export interface Place {
  readonly machine: string;
  readonly state: string;
  readonly event: string;
}

/**
 * Asks a guard. The answer is a boolean, or the reason it could not answer.
 * A guard that answers at once is answered at once (core/support/eventually.ts).
 */
export function askGuard<C, P, E extends ErrorInfo>(
  question: Guard<C, P, E>,
  scope: GuardScope<C, P>,
  place: Place,
  deadline: Deadline,
): Eventually<Result<boolean, E | FsmError>> {
  const asked = callHandler<E>(() => question.test(scope), `Guard "${question.name}"`, place, deadline);
  return andThen(asked, (answer) => {
    if (!answer.ok) return answer;
    if (typeof answer.value === "boolean") return answer as Result<boolean, never>;
    return fsmError("INVALID_HANDLER_RESULT", `Guard "${question.name}" must answer true or false.`, place);
  });
}

/** Runs an action. Whatever it does, the caller gets a Result back: at once if the action answers at once. */
export function runAction<C, P, E extends ErrorInfo>(
  action: Action<C, P, E>,
  scope: ActionScope<C, P>,
  place: Place,
  deadline: Deadline,
): Eventually<Result<unknown, E | FsmError>> {
  return callHandler<E>(() => action.run(scope), `Action "${action.name}"`, place, deadline);
}

/** Runs a handler and turns every possible outcome into a Result. Only a promise is waited for. */
function callHandler<E extends ErrorInfo>(
  call: () => unknown,
  who: string,
  place: Place,
  deadline: Deadline,
): Eventually<Result<unknown, E | FsmError>> {
  try {
    const returned = call();
    if (isThenable(returned)) return awaitHandler<E>(returned, who, place, deadline);
    return asResult<E>(returned, who, place);
  } catch (thrown) {
    return threw(who, thrown, place);
  }
}

/** A handler that returned a promise: wait for it, but no longer than the deadline. */
async function awaitHandler<E extends ErrorInfo>(
  returned: PromiseLike<unknown>,
  who: string,
  place: Place,
  deadline: Deadline,
): Promise<Result<unknown, E | FsmError>> {
  try {
    const waited = await withinDeadline(returned, deadline);
    if (waited.kind === "answered") return asResult<E>(waited.answer, who, place);
    if (waited.kind === "rejected") return threw(who, waited.reason, place);
    if (waited.kind === "timed out") {
      return fsmError("HANDLER_TIMEOUT", `${who} did not finish within ${deadline.ms} ms.`, place);
    }
    const reason = `${who} could not be given a deadline, so it was not waited for: ${waited.error.message}`;
    return fsmError("TIMER_FAILED", reason, place);
  } catch (thrown) {
    return threw(who, thrown, place);
  }
}

/**
 * A handler's own Result is passed on; any other value is a success. An answer that says
 * `ok: false` but carries no proper error (one with a code and a message) is a mistake,
 * never a success: the action's changes are undone and the problem is listed.
 */
function asResult<E extends ErrorInfo>(answer: unknown, who: string, place: Place): Result<unknown, E | FsmError> {
  if (answer === undefined) return done;
  const read = readResult(answer) as Result<unknown, E> | undefined;
  if (read) return read;
  if (isObject(answer) && answer.ok === false) {
    const message = `${who} answered { ok: false } without an error that has a code and a message.`;
    return fsmError("INVALID_HANDLER_RESULT", message, place);
  }
  return ok(answer);
}

function threw(who: string, thrown: unknown, place: Place): Result<never, FsmError> {
  return fsmError("HANDLER_THREW", `${who} threw: ${inWords(thrown)}`, place);
}
