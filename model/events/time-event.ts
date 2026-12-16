/**
 * Time events: armed when the source state is entered, cancelled when it is left.
 *
 *   after(5000)    fires once, 5 s after entry
 *   every(1000)    fires every second for as long as the state lasts
 *   after(({ context }) => context.waitMs, "Arrived")   a delay read from the data on entry
 *
 * A delay written as a literal must be more than 0, or TypeScript refuses it (`Positive`).
 */
import type { Immutable } from "../../core/data/immutable.js";
import { MAX_DELAY_MS } from "../../core/support/delay.js";
import { inWords } from "../../core/support/in-words.js";
import type { Positive } from "../../core/support/positive.js";
import { handlerName } from "../naming.js";
import { Event } from "./event.js";

/** What a delay read from the data is shown: the context, frozen. */
export interface DelayScope<C> {
  readonly context: Immutable<C>;
}

/** Reads a delay in milliseconds from the machine's data when the source state is entered. */
export type DelayHandler<C = unknown> = (scope: DelayScope<C>) => number;

/** What an untyped delay callback is shown: any context field, for callbacks without a type annotation. */
interface LooseDelayScope {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an unannotated callback may read any field
  readonly context: any;
}

/** A time event: fires after a delay once the machine is in the transition's source state. */
export class TimeEvent extends Event<void> {
  /** Milliseconds to wait after entering the source state; undefined for a delay read from the data. */
  readonly delayMs: number | undefined;
  /** Fixed delay, or a function read once on entry (`after` only). */
  readonly delay: number | DelayHandler<unknown>;
  /** The function's readable name for a dynamic delay, or null for a fixed one. */
  readonly delayName: string | null;
  /** `every` events fire again after each delay for as long as the state lasts. */
  readonly repeats: boolean;

  constructor(name: string, delay: number | DelayHandler<unknown>, repeats: boolean) {
    super(name);
    this.delay = delay;
    this.repeats = repeats;
    if (typeof delay === "function") {
      this.delayMs = undefined;
      this.delayName = handlerName(delay, "delay");
      if (repeats) this.note(`"${this.name}" needs a whole number of milliseconds, from 1 to ${MAX_DELAY_MS}.`);
    } else {
      this.delayMs = delay;
      this.delayName = null;
      if (!Number.isSafeInteger(delay) || delay <= 0 || delay > MAX_DELAY_MS) {
        this.note(`"${this.name}" needs a whole number of milliseconds, from 1 to ${MAX_DELAY_MS}.`);
      }
    }
    Object.freeze(this);
  }
}

/** A time event that fires once, its delay read from the data (untyped callback form). */
export function after(read: (scope: LooseDelayScope) => unknown, name?: string): TimeEvent;
/** A time event that fires once, its delay read from the data when the source state is entered. */
export function after<C>(read: DelayHandler<C>, name?: string): TimeEvent;
/** A time event that fires once, `ms` milliseconds after the source state is entered. */
export function after<const N extends number>(ms: Positive<N>, name?: string): TimeEvent;
/** A time event that fires once, after a fixed or data-read delay. */
export function after(ms: number | ((scope: never) => unknown), name?: string): TimeEvent {
  const label = typeof ms === "function" ? `after ${handlerName(ms, "delay")}` : `after ${inWords(ms)} ms`;
  return new TimeEvent(name ?? label, ms as unknown as number | DelayHandler<unknown>, false);
}

/** A time event that fires every `ms` milliseconds while the source state lasts. */
export function every<const N extends number>(ms: Positive<N>, name = `every ${inWords(ms)} ms`): TimeEvent {
  return new TimeEvent(name, ms, true);
}
