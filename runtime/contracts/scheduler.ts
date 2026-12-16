/**
 * What a machine needs from a clock: a call later, and a way to cancel it.
 *
 * The machine never calls `setTimeout` itself; it asks a Scheduler. That keeps the
 * engine free of Node or browser types, and lets tests (and the teaching lab) use a
 * clock that only moves when told to (runtime/time/).
 */

/** Stops a scheduled call. Calling it twice is harmless. */
export type Cancel = () => void;

/** A clock the machine can ask for a call later: real, manual, or your own. */
export interface Scheduler {
  /** Calls `fire` once, `delayMs` milliseconds from now. */
  schedule(delayMs: number, fire: () => void): Cancel;
}
