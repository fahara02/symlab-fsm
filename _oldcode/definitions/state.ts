/** State-owned behavior is complete when the state is declared. */
import { NamedDefinition } from "./identity.js";
import { ControlEvent, type EventObject, type Signal } from "./events.js";
import { StateAction } from "./actions.js";
import { fault, success, type ErrorInfo, type Result } from "../result.js";
import type { EmptyContext } from "./data.js";
import type { Decision } from "./scopes.js";
export interface StateOptions<C extends object, E extends ErrorInfo = never> {
  readonly entry?: readonly StateAction<C, E>[];
  readonly exit?: readonly StateAction<C, E>[];
  readonly events?: readonly (StateEvent<C, E> | ControlEvent)[];
  readonly final?: boolean;
}
export class State<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends NamedDefinition {
  readonly entry: readonly StateAction<C, E>[];
  readonly exit: readonly StateAction<C, E>[];
  readonly events: readonly (StateEvent<C, E> | ControlEvent)[];
  readonly final: boolean;
  readonly valid: Result<void>;
  constructor(name: string, options: StateOptions<C, E> = {}) {
    super("state", name);
    try {
      this.entry = Object.freeze([...(options.entry ?? [])]);
      this.exit = Object.freeze([...(options.exit ?? [])]);
      this.events = Object.freeze([...(options.events ?? [])]);
      this.final = options.final ?? false;
      this.valid =
        typeof this.final === "boolean"
          ? success(undefined)
          : fault("INVALID_CONFIGURATION");
    } catch {
      this.entry = [];
      this.exit = [];
      this.events = [];
      this.final = false;
      this.valid = fault("INVALID_CONFIGURATION");
    }
    Object.freeze(this);
  }
}
/** A reaction is an internal candidate; it does not pretend to change state. */
export class StateEvent<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends NamedDefinition {
  readonly actions: readonly StateAction<C, E>[];
  readonly valid: Result<void>;
  constructor(
    name: string,
    readonly event: EventObject,
    actions: readonly StateAction<C, E>[],
  ) {
    super("stateEvent", name);
    try {
      this.actions = Object.freeze([...actions]);
      this.valid = success(undefined);
    } catch {
      this.actions = [];
      this.valid = fault("INVALID_CONFIGURATION");
    }
    Object.freeze(this);
  }
  async canExecute(signal: Signal): Promise<Result<Decision>> {
    return success(
      signal.event === this.event
        ? { enabled: true, reason: null }
        : { enabled: false, reason: "event" },
    );
  }
}
export function state<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
>(name: string, options: StateOptions<C, E> = {}): State<C, E> {
  return new State(name, options);
}
export function stateEvent<C extends object, E extends ErrorInfo = never>(
  name: string,
  event: EventObject,
  actions: readonly StateAction<C, E>[],
): StateEvent<C, E> {
  return new StateEvent(name, event, actions);
}
