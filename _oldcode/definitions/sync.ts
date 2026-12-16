/** Sync is a library protocol, not an application subscription/revision convention. */
import { NamedDefinition } from "./identity.js";
import { Condition } from "./predicates.js";
import { SyncEvent } from "./events.js";
import { success, type ErrorInfo } from "../result.js";
import type { State } from "./state.js";
import type { StateMachine } from "../runtime/contracts.js";
export class SyncLink<
  C extends object,
  E extends ErrorInfo = never,
> extends NamedDefinition {
  constructor(
    name: string,
    readonly event: SyncEvent<C>,
    readonly target: StateMachine<C, E>,
  ) {
    super("syncLink", name);
    Object.freeze(this);
  }
}
export function syncLink<C extends object, E extends ErrorInfo = never>(
  name: string,
  event: SyncEvent<C>,
  target: StateMachine<C, E>,
): SyncLink<C, E> {
  return new SyncLink(name, event, target);
}
export function syncCondition<C extends object, E extends ErrorInfo = never>(
  name: string,
  event: SyncEvent<C>,
  sourceState: State<C, E>,
): Condition<C, E> {
  return new Condition<C, E>(name, ({ signal }) => {
    const payload = signal.payload(event);
    return payload.ok
      ? success(payload.value.state.id === sourceState.id)
      : payload;
  });
}
