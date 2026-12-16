/**
 * Time events: armed when a state is entered, cancelled when it is left.
 *
 * Each entry into a state starts a new "visit". A timer remembers the visit it was
 * armed for; if it fires after the machine has left (or left and come back), its
 * visit is over and the firing is ignored. A stale timer can never act on a later visit.
 *
 * The clock is outside code. If it cannot arm a time event, the problem is handed
 * back as a Failure (phase "timer") and listed on the step; the machine carries on.
 *
 * An `every` event is aimed at `start + n × period` when the clock can tell the time.
 * A timer that fires late (a sleeping laptop) gives one tick, then the next is aimed at
 * the next beat instead of firing a burst of all the missed ones.
 */
import type { Immutable } from "../../core/data/immutable.js";
import { fsmError } from "../../core/result.js";
import { MAX_DELAY_MS } from "../../core/support/delay.js";
import { EMPTY } from "../../core/support/empty.js";
import { inWords } from "../../core/support/in-words.js";
import type { TimeEvent } from "../../model/events/time-event.js";
import type { Failure } from "../contracts/report.js";
import type { Cancel, Scheduler } from "../contracts/scheduler.js";
import { readClockNow } from "./clock-now.js";
import { trySchedule } from "./try-schedule.js";

/** Called when a time event falls due during `visit`. */
type OnTime = (event: TimeEvent, visit: number) => void;

/** One scheduled beat of a repeating time event: index 1 is due at start + period. */
interface Beat {
  readonly start: number;
  readonly period: number;
  readonly index: number;
  readonly delay: number;
}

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
  enter(events: readonly TimeEvent[], context: unknown): readonly Failure<never>[] {
    if (events.length === 0) return EMPTY;
    const failures: Failure<never>[] = [];
    for (const timeEvent of events) {
      const read = readDelay(timeEvent, context);
      if (!read.ok) {
        failures.push(read.failure);
        continue;
      }
      const delayMs = read.ms;
      const failed = this.#arm(timeEvent, delayMs, this.#startBeat(timeEvent, delayMs));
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
  #arm(timeEvent: TimeEvent, delayMs: number, beat: Beat | undefined): Failure<never> | null {
    const visit = this.#visit;
    const what = timeEventLabel(timeEvent);
    // The token names this timer before the clock is asked: a clock may fire at once,
    // before it has even handed back its cancel function.
    const token = {};
    let arming = true;
    let fired = false;
    const armed = trySchedule(
      this.#scheduler,
      beat ? beat.delay : delayMs,
      () => {
        // One firing per arming: a clock that calls twice cannot multiply the timers.
        if (fired) return;
        fired = true;
        // A repeating event fired while it is armed would re-arm and fire again for ever.
        if (arming && timeEvent.repeats) return;
        this.#armed.delete(token);
        if (visit !== this.#visit) return;
        if (timeEvent.repeats) this.#rearm(timeEvent, delayMs, beat);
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

  /** The first beat of an `every` event, when the clock can tell the time. */
  #startBeat(timeEvent: TimeEvent, delayMs: number): Beat | undefined {
    if (!timeEvent.repeats) return undefined;
    const now = readClockNow(this.#scheduler);
    if (now === undefined) return undefined;
    return { start: now, period: delayMs, index: 1, delay: delayMs };
  }

  /** The next beat after a firing, skipping any beats that passed while the clock slept. */
  #nextBeat(beat: Beat): Beat | undefined {
    const now = readClockNow(this.#scheduler);
    if (now === undefined) return undefined;
    // The clock went back: the old beat means nothing on it, so start counting again from here.
    if (now < beat.start + (beat.index - 1) * beat.period) {
      return { start: now, period: beat.period, index: 1, delay: beat.period };
    }
    const index = Math.max(beat.index + 1, Math.floor((now - beat.start) / beat.period) + 1);
    const delay = Math.max(1, Math.round(beat.start + index * beat.period - now));
    if (!Number.isSafeInteger(delay)) return undefined;
    return { start: beat.start, period: beat.period, index, delay };
  }

  /** Arms an `every` event again as it fires; a failure is reported, since nobody waits for it. */
  #rearm(timeEvent: TimeEvent, delayMs: number, beat: Beat | undefined): void {
    const next = beat ? this.#nextBeat(beat) : undefined;
    const failed = this.#arm(timeEvent, delayMs, next);
    if (failed) this.#onFailure(failed);
  }
}

/** A time event's delay for this entry: fixed, or read once from the context. */
function readDelay(
  timeEvent: TimeEvent,
  context: unknown,
): { readonly ok: true; readonly ms: number } | { readonly ok: false; readonly failure: Failure<never> } {
  if (typeof timeEvent.delay === "number") return { ok: true, ms: timeEvent.delay };
  const what = timeEventLabel(timeEvent);
  try {
    const answer: unknown = timeEvent.delay({ context: context as Immutable<unknown> });
    if (typeof answer !== "number" || !Number.isSafeInteger(answer) || answer <= 0 || answer > MAX_DELAY_MS) {
      return failedDelay(
        what,
        `The delay for ${what} must be a whole number of milliseconds, from 1 to ${MAX_DELAY_MS}.`,
      );
    }
    return { ok: true, ms: answer };
  } catch (thrown) {
    return failedDelay(what, `The delay for ${what} could not be read: ${inWords(thrown)}.`);
  }
}

function failedDelay(what: string, message: string): { readonly ok: false; readonly failure: Failure<never> } {
  const failure: Failure<never> = Object.freeze({
    source: what,
    phase: "timer",
    error: fsmError("TIMER_FAILED", message).error,
  });
  return { ok: false, failure };
}
