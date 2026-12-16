/**
 * A clock that stands still until `advance` is called: for tests and demonstrations.
 *
 *   const clock = manualClock();
 *   clock.advance(3000);   // fires everything due in the next three seconds, in order
 *
 * Calls due at the same moment fire in the order they were scheduled.
 */
import type { Scheduler } from "../contracts/scheduler.js";

/** A clock that stands still until `advance` is called. Time only moves when you say so. */
export interface ManualClock extends Scheduler {
  /** Moves time forward, firing every call that falls due, in time order. */
  advance(ms: number): void;
  /** Milliseconds passed since the clock was made. */
  readonly now: number;
  /** How many calls are waiting. */
  readonly pending: number;
}

/** A call waiting for its time. */
interface Waiting {
  readonly at: number;
  readonly fire: () => void;
}

/** A clock for tests and demonstrations: time moves only when `advance` is called. */
export function manualClock(): ManualClock {
  let now = 0;
  /** Waiting calls, kept sorted by time; equal times stay in the order they were added. */
  const waiting: Waiting[] = [];
  return Object.freeze({
    schedule(delayMs: number, fire: () => void) {
      // A delay that is not a positive number is no delay (and cannot jam the sorted list).
      const entry: Waiting = { at: now + (Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0), fire };
      waiting.splice(insertionPoint(waiting, entry.at), 0, entry);
      return () => {
        const position = waiting.indexOf(entry);
        if (position >= 0) waiting.splice(position, 1);
      };
    },
    advance(ms: number) {
      // Time never moves backwards: a negative or non-number step is no step at all.
      const until = now + (Number.isFinite(ms) && ms > 0 ? ms : 0);
      try {
        for (let due = waiting[0]; due !== undefined && due.at <= until; due = waiting[0]) {
          waiting.shift();
          // A call left over from an advance that threw is late, not early: time never moves backwards.
          now = Math.max(now, due.at);
          due.fire();
        }
      } finally {
        // Time reaches `until` even when a callback of your own throws; and a callback may
        // have advanced the clock itself: time never moves backwards.
        now = Math.max(now, until);
      }
    },
    get now() {
      return now;
    },
    get pending() {
      return waiting.length;
    },
  });
}

/** Where a call due at `at` goes: after every call due at the same time or earlier. */
function insertionPoint(waiting: readonly Waiting[], at: number): number {
  let low = 0;
  let high = waiting.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((waiting[middle]?.at ?? Infinity) <= at) low = middle + 1;
    else high = middle;
  }
  return low;
}
