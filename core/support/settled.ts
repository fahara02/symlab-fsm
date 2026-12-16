/**
 * Waiting on a promise from outside code, one subscription per promise.
 *
 * Outside code may hand back the same promise again and again (a handler, a listener or
 * a store that returns one shared promise). Each wait for it must not add a subscription
 * of its own: a promise that never settles would then keep a little more alive each time.
 * Here every promise, of any kind (a subclass, one from another realm, a plain thenable),
 * carries one subscription however often it is waited for, and a wait that ended leaves
 * nothing on it.
 */

/** How a promise settled. */
export type Settled =
  { readonly kind: "answered"; readonly answer: unknown } | { readonly kind: "rejected"; readonly reason: unknown };

/**
 * The promises already subscribed to, and who waits for each: null once nobody does.
 * One subscription per promise, not one per wait; a finished wait leaves nothing behind.
 */
const waiting = new WeakMap<PromiseLike<unknown>, Set<(settled: Settled) => void> | null>();

/**
 * Tells `notify` how `work` settles, and returns the way to stop listening. However often
 * the same promise is waited for, it carries a single subscription.
 */
export function whenSettled(work: PromiseLike<unknown>, notify: (settled: Settled) => void): () => void {
  const known = waiting.get(work);
  if (known === undefined) subscribe(work);
  const waiters = known ?? new Set<(settled: Settled) => void>();
  if (!known) waiting.set(work, waiters);
  waiters.add(notify);
  return () => {
    waiters.delete(notify);
    if (waiters.size === 0 && waiting.get(work) === waiters) waiting.set(work, null);
  };
}

/**
 * Makes sure a rejection of `work` never surfaces as unhandled, when nobody waits for its
 * answer (a listener's promise): one subscription per promise, as for every other wait.
 */
export function handleRejection(work: PromiseLike<unknown>): void {
  whenSettled(work, () => undefined)();
}

/**
 * The single subscription on a promise. Its callbacks are made here, apart from any
 * wait, so all they hold is the promise: never a waiter, its deadline or its step.
 * The built-in `then` works on any real promise (a subclass, another realm) and always
 * calls back later, as `await` does, even if outside code replaced the promise's own
 * `then`. Anything else (a plain thenable, or a promise whose own parts throw when read)
 * is wrapped once, here, by a resolve function: that never throws, so a hostile part
 * becomes a rejection, and subscribing never throws.
 */
function subscribe(work: PromiseLike<unknown>): void {
  const answered = (answer: unknown): void => tellWaiters(work, { kind: "answered", answer });
  const rejected = (reason: unknown): void => tellWaiters(work, { kind: "rejected", reason });
  try {
    Promise.prototype.then.call(work, answered, rejected);
  } catch {
    new Promise<unknown>((resolve) => resolve(work)).then(answered, rejected);
  }
}

/** Tells every waiter how `work` settled. A waiter that throws neither stops the others nor surfaces as unhandled. */
function tellWaiters(work: PromiseLike<unknown>, waited: Settled): void {
  const waiters = waiting.get(work);
  waiting.delete(work);
  if (!waiters) return;
  for (const notify of waiters) {
    try {
      notify(waited);
    } catch {
      // Deliberately ignored: each waiter answers its own caller; a fault here must not reach the promise.
    }
  }
}
