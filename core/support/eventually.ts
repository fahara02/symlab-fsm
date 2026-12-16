/**
 * A value now, or a promise of it later.
 *
 * Most guards and actions answer at once. Wrapping every answer in a promise would
 * make each one wait for the next turn of the event loop for no reason, so the
 * engine passes such answers straight on and only waits when there is something to
 * wait for. Three tools:
 *
 *   andThen(value, next)                    in plain code: `next` runs now, or when it arrives
 *   isPending(value) ? await value : value  in async code: waits only for a real promise
 *   isThenable(answer)                      for outside code's answers: anything with a then method
 */
import { isObject } from "./shape.js";

/** A value now, or a promise of it later. */
export type Eventually<T> = T | Promise<T>;

/** Applies `next` now if the value is already here, or when it arrives. */
export function andThen<T, U>(value: Eventually<T>, next: (value: T) => Eventually<U>): Eventually<U> {
  return value instanceof Promise ? value.then(next) : next(value);
}

/** True when the value is still on its way: only then is there anything to wait for. */
export function isPending<T>(value: Eventually<T>): value is Promise<T> {
  return value instanceof Promise;
}

/** True for a promise, or anything with a `then` method: something that answers later. */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (isObject(value) || typeof value === "function") && typeof (value as { then?: unknown }).then === "function";
}
