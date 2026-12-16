/**
 * A whole machine's description, from its parts: names only, frozen. The machine
 * builds it on first use (`machine.describe()`).
 */
import type { ErrorInfo } from "../core/result.js";
import type { State } from "../model/behaviour.js";
import type { Transition } from "../model/transitions/transition.js";
import { describeState, describeTransition, type Description } from "./description.js";

/** The parts a machine's description is made from. */
export interface MachineOutline<C, E extends ErrorInfo> {
  readonly name: string;
  readonly initial: State<C, E>;
  readonly states: readonly State<C, E>[];
  readonly rules: readonly Transition<C, unknown, E>[];
  readonly follows: { readonly machine: string; readonly pairs: ReadonlyMap<State<C, E>, State<C, E>> } | null;
}

/** Describes a whole machine from its parts: names only, frozen. */
export function describeMachine<C, E extends ErrorInfo>({
  name,
  initial,
  states,
  rules,
  follows,
}: MachineOutline<C, E>): Description {
  return Object.freeze({
    name,
    initial: initial.name,
    states: Object.freeze(states.map(describeState)),
    transitions: Object.freeze(rules.map(describeTransition)),
    follows: follows
      ? Object.freeze({
          machine: follows.machine,
          pairs: Object.freeze(
            [...follows.pairs].map(([theirs, mine]) => Object.freeze([theirs.name, mine.name] as const)),
          ),
        })
      : null,
  });
}
