/**
 * Time events: armed when a state is entered, cancelled when it is left.
 *
 * Each entry into a state starts a new "visit". A timer remembers the visit it was
 * armed for; if it fires after the machine has left (or left and come back), its
 * visit is over and the firing is ignored. A stale timer can never act on a later visit.
 *
 * The clock is outside code. If it cannot arm a time event, the problem is handed
 * back as a Failure (phase "timer") and listed on the step; the machine carries on.
 */
import { fsmError } from "../../core/result.js";
import { EMPTY } from "../../core/support/empty.js";
import type { TimeEvent } from "../../model/events/time-event.js";
import type { Failure } from "../contracts/report.js";
import type { Cancel, Scheduler } from "../contracts/scheduler.js";
import { trySchedule } from "./try-schedule.js";

/** Called when a time event falls due during `visit`. */
type OnTime = (event: TimeEvent, visit: number) => void;

/** How a time event is named in failures: `time event "Tick"`. */
export function timeEventLabel(event: TimeEvent): string {
  return `time event "${event.name}"`;
}

/** The time events of the current state visit: arms them on entry, cancels them on exit. */
export class StateTimers {
  #visit = 0;
  /** The armed time events of this visit: a token for each, and how to cancel it. */
  readonly #armed = new Map<object, Cancel>();
  /**
   * How many firings of each time event wait for their step. Only one step per time event
   * waits in the queue at a time; firings that come meanwhile are counted, not queued, and
   * each gets its step in turn. However slow a step, the memory a backlog uses is one number.
   */
  readonly #due = new Map<TimeEvent, number>();

  readonly #scheduler: Scheduler;
  readonly #onTime: OnTime;
  readonly #onFailure: (failure: Failure<never>) => void;

  constructor(scheduler: Scheduler, onTime: OnTime, onFailure: (failure: Failure<never>) => void) {
    this.#scheduler = scheduler;
    this.#onTime = onTime;
    this.#onFailure = onFailure;
  }

  /** The current visit. A firing from another visit is stale. */
  get visit(): number {
    return this.#visit;
  }

  /**
   * Arms the time events of the state just entered (each listed once). Returns a Failure
   * for each one the clock could not arm. The first visit begins when the machine starts;
   * each later one begins when `leave` ends the one before.
   */
  enter(events: readonly TimeEvent[]): readonly Failure<never>[] {
    if (events.length === 0) return EMPTY;
    const failures: Failure<never>[] = [];
    for (const timeEvent of events) {
      const failed = this.#arm(timeEvent);
      if (failed) failures.push(failed);
    }
    return failures;
  }

  /** Cancels every armed time event; the current visit is over. */
  leave(): void {
    // The visit ends first: a clock whose cancel fires the timer anyway finds it stale.
    this.#visit++;
    this.#due.clear();
    if (this.#armed.size === 0) return;
    const cancels = [...this.#armed.values()];
    this.#armed.clear();
    for (const cancel of cancels) cancel();
  }

  /** A time event's step is starting. If more firings of it are counted, the next one's step is queued. */
  stepStarting(timeEvent: TimeEvent): void {
    const waiting = (this.#due.get(timeEvent) ?? 1) - 1;
    if (waiting === 0) {
      this.#due.delete(timeEvent);
      return;
    }
    this.#due.set(timeEvent, waiting);
    this.#onTime(timeEvent, this.#visit);
  }

  /**
   * Arms one time event for the current visit. An `every` event is armed again the moment
   * it fires, so its period stays exact however long its step waits in the queue.
   */
  #arm(timeEvent: TimeEvent): Failure<never> | null {
    const visit = this.#visit;
    const what = timeEventLabel(timeEvent);
    // The token names this timer before the clock is asked: a clock may fire at once,
    // before it has even handed back its cancel function.
    const token = {};
    let arming = true;
    let fired = false;
    const armed = trySchedule(
      this.#scheduler,
      timeEvent.delayMs,
      () => {
        // One firing per arming: a clock that calls twice cannot multiply the timers.
        if (fired) return;
        fired = true;
        // A repeating event fired while it is armed would re-arm and fire again for ever.
        if (arming && timeEvent.repeats) return;
        this.#armed.delete(token);
        if (visit !== this.#visit) return;
        if (timeEvent.repeats) this.#rearm(timeEvent);
        const waiting = this.#due.get(timeEvent) ?? 0;
        this.#due.set(timeEvent, waiting + 1);
        if (waiting === 0) this.#onTime(timeEvent, visit);
      },
      what,
    );
    arming = false;
    if (!armed.ok) return Object.freeze({ source: what, phase: "timer", error: armed.error });
    if (fired && timeEvent.repeats) {
      const message = `The clock fired ${what} while arming it; a repeating event armed that way would never let time pass.`;
      return Object.freeze({ source: what, phase: "timer", error: fsmError("TIMER_FAILED", message).error });
    }
    if (!fired) this.#armed.set(token, armed.value);
    return null;
  }

  /** Arms an `every` event again as it fires; a failure is reported, since nobody waits for it. */
  #rearm(timeEvent: TimeEvent): void {
    const failed = this.#arm(timeEvent);
    if (failed) this.#onFailure(failed);
  }
}
