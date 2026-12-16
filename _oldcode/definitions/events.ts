/**
 * Event definitions carry compiler IDs; immutable deliveries carry payloads.
 * A definition is reused. Every outgoing candidate sees the identical delivery.
 */
import { NamedDefinition, type StateReference } from "./identity.js";
import { copyData, type Immutable, type Value } from "./data.js";
import { fault, success, type Result } from "../result.js";
export interface SyncPayload<C extends object> {
  readonly source: object;
  readonly state: StateReference;
  readonly context: Immutable<C>;
  readonly revision: number;
}
export class Signal {
  private constructor(
    readonly event: EventObject,
    private readonly data: Value,
    readonly fingerprint: string,
    readonly sync: {
      readonly source: object;
      readonly revision: number;
    } | null = null,
  ) {}
  static capture<P extends Value>(event: Event<P>, payload: P): Result<Signal> {
    const copied = copyData(payload);
    if (!copied.ok) return copied;
    const signal = new Signal(
      event,
      copied.value as Value,
      copied.value === undefined ? "unit" : JSON.stringify(copied.value),
    );
    Object.freeze(signal);
    return success(signal);
  }
  static synchronize<C extends object>(
    event: SyncEvent<C>,
    payload: SyncPayload<C>,
  ): Result<Signal> {
    const context = copyData(payload.context);
    if (!context.ok) return context;
    const data = Object.freeze({ ...payload, context: context.value });
    const signal = new Signal(
      event,
      data,
      payload.state.id.toString() +
        ":" +
        payload.revision +
        ":" +
        JSON.stringify(context.value),
      Object.freeze({ source: payload.source, revision: payload.revision }),
    );
    Object.freeze(signal);
    return success(signal);
  }
  payload<P extends Value>(expected: Event<P>): Result<Immutable<P>> {
    return this.event === expected
      ? success(this.data as Immutable<P>)
      : fault("INVALID_EVENT", { phase: "dispatch", event: this.event.name });
  }
}
export abstract class EventObject extends NamedDefinition {
  protected constructor(
    kind: "event" | "controlEvent" | "syncEvent",
    name: string,
    id?: bigint,
  ) {
    super(kind, name, id);
  }
  abstract capture(payload: Value): Result<Signal>;
}
export class Event<P extends Value = void> extends EventObject {
  declare private readonly payloadType: P;
  #empty: Signal | null = null;
  constructor(
    name: string,
    kind: "event" | "controlEvent" | "syncEvent" = "event",
    id?: bigint,
  ) {
    super(kind, name, id);
  }
  override capture(payload: P): Result<Signal> {
    if (payload === undefined && this.#empty) return success(this.#empty);
    try {
      const result = Signal.capture(this, payload);
      if (result.ok && payload === undefined) this.#empty = result.value;
      return result;
    } catch {
      return fault("INVALID_EVENT");
    }
  }
}
export type Timing =
  | { readonly everyMs: number; readonly afterMs?: never }
  | { readonly afterMs: number; readonly everyMs?: never };
export class ControlEvent extends Event<void> {
  readonly timing: Timing | null;
  constructor(name: string, timing?: Timing, id?: bigint) {
    super(name, "controlEvent", id);
    this.timing = timing ? Object.freeze({ ...timing }) : null;
    Object.freeze(this);
  }
}
export class SyncEvent<C extends object> extends Event<SyncPayload<C>> {
  constructor(name: string) {
    super(name, "syncEvent");
    Object.freeze(this);
  }
  override capture(payload: SyncPayload<C>): Result<Signal> {
    try {
      return Signal.synchronize(this, payload);
    } catch {
      return fault("INVALID_EVENT");
    }
  }
}
export const lifecycleStarted = new ControlEvent(
  "Machine started",
  undefined,
  1n,
);
export const lifecycleStopped = new ControlEvent(
  "Machine stopped",
  undefined,
  2n,
);
export function event<P extends Value = void>(name: string): Event<P> {
  const definition = new Event<P>(name);
  Object.freeze(definition);
  return definition;
}
export function controlEvent(name: string, timing?: Timing): ControlEvent {
  return new ControlEvent(name, timing);
}
export function syncEvent<C extends object>(name: string): SyncEvent<C> {
  return new SyncEvent<C>(name);
}
