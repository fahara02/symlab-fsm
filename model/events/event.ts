/**
 * Signal events: something that happens and is sent to a machine.
 *
 *   event("Start")            an event without data:  machine.send(start)
 *   event<Order>("Paid")      an event with data:     machine.send(paid, order)
 */
import { Definition } from "../definition.js";

/** A signal event: something that happens and is sent to the machine. `P` is the data it carries. */
export class Event<P = void> extends Definition {
  /** Present only to keep the payload type; never set. */
  declare readonly payloadType?: P;

  constructor(name: string) {
    super(name, "event");
    // A subclass (TimeEvent) freezes itself once its own fields are set.
    if (new.target === Event) Object.freeze(this);
  }
}

/** The data an event carries: `PayloadOf<typeof paid>` is `Order` for `event<Order>("Paid")`. */
export type PayloadOf<V> = V extends Event<infer P> ? P : never;

/**
 * An event that may be sent or raised: a signal event. A time event comes only from the
 * machine's clock, so passing one to `send` or `raise` is a compile error.
 */
export type SignalEvent<P> = Event<P> & { readonly delayMs?: never };

/** A signal event without data: `event("Start")`. With data: `event<Order>("Paid")`. */
export function event<P = void>(name: string): Event<P> {
  return new Event<P>(name);
}
