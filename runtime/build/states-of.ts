/**
 * Every state a machine's definition mentions: the initial state, and each transition's
 * sources and target. Used for the machine's description and its definition checks.
 */
import type { ErrorInfo } from "../../core/result.js";
import type { State } from "../../model/behaviour.js";
import type { AnyTransition } from "../../model/transitions/transition.js";

/** Every state the transitions mention, starting with the initial one. */
export function statesOf<C, E extends ErrorInfo>(
  initial: State<C, E>,
  transitions: readonly AnyTransition<C, E>[],
): readonly State<C, E>[] {
  const found = new Set<State<C, E>>([initial]);
  for (const transition of transitions) {
    for (const source of transition.sources) found.add(source);
    if (transition.target) found.add(transition.target);
  }
  return [...found];
}
