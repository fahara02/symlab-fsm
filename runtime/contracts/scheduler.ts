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
  /**
   * The clock's reading in milliseconds, on the same scale as `delayMs`, as a method or
   * a number (the manual clock has a `now` number). When present, `every` aims each tick
   * at `start + n × period`; without it, each wait starts from the last firing.
   */
  readonly now?: (() => number) | number;
}
