/**
 * Where a rule starts: `from(cooking).on(stop).to(idle)`.
 *
 * Only open states are accepted: nothing leaves a final state.
 */
import type { ErrorInfo } from "../../core/result.js";
import type { OpenState } from "../behaviour.js";
import type { Event } from "../events/event.js";
import { Transition } from "./transition.js";

/** The start of a transition: the state (or states) it leaves from. */
export interface From<C, E extends ErrorInfo> {
  /** The event that triggers the transition. */
  on<P>(trigger: Event<P>): Transition<C, P, E>;
}

/**
 * Starts a transition: `from(cooking).on(stop).to(idle)`. Several sources share one rule.
 * Only open states are accepted: nothing leaves a final state.
 */
export function from<C, E extends ErrorInfo = ErrorInfo>(
  first: OpenState<C, E>,
  ...others: readonly OpenState<C, E>[]
): From<C, E> {
  const sources = [first, ...others];
  return {
    on: <P>(trigger: Event<P>) => new Transition<C, P, E>({ sources, trigger, guard: null, effects: [], target: null }),
  };
}
