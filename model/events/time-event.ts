/**
 * Time events: armed when the source state is entered, cancelled when it is left.
 *
 *   after(5000)    fires once, 5 s after entry
 *   every(1000)    fires every second for as long as the state lasts
 *
 * A delay written as a literal must be more than 0, or TypeScript refuses it (`Positive`).
 */
import { MAX_DELAY_MS } from "../../core/support/delay.js";
import { inWords } from "../../core/support/in-words.js";
import type { Positive } from "../../core/support/positive.js";
import { Event } from "./event.js";

/** A time event: fires after a delay once the machine is in the transition's source state. */
export class TimeEvent extends Event<void> {
  /** Milliseconds to wait after entering the source state. */
  readonly delayMs: number;
  /** `every` events fire again after each delay for as long as the state lasts. */
  readonly repeats: boolean;

  constructor(name: string, delayMs: number, repeats: boolean) {
    super(name);
    this.delayMs = delayMs;
    this.repeats = repeats;
    if (!Number.isSafeInteger(delayMs) || delayMs <= 0 || delayMs > MAX_DELAY_MS) {
      this.note(`"${this.name}" needs a whole number of milliseconds, from 1 to ${MAX_DELAY_MS}.`);
    }
    Object.freeze(this);
  }
}

/** A time event that fires once, `ms` milliseconds after the source state is entered. */
export function after<const N extends number>(ms: Positive<N>, name = `after ${inWords(ms)} ms`): TimeEvent {
  return new TimeEvent(name, ms, false);
}

/** A time event that fires every `ms` milliseconds while the source state lasts. */
export function every<const N extends number>(ms: Positive<N>, name = `every ${inWords(ms)} ms`): TimeEvent {
  return new TimeEvent(name, ms, true);
}
