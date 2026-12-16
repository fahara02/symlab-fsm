/**
 * The last step both builders share, once a definition has passed every check: plan the
 * rules (the builder's frozen copy, runtime/build/rules-of.ts), make the engine, and
 * describe it from those same rules.
 */
import type { Immutable } from "../../core/data/immutable.js";
import type { ErrorInfo } from "../../core/result.js";
import type { State } from "../../model/behaviour.js";
import type { AnyTransition } from "../../model/transitions/transition.js";
import { describeMachine, type MachineOutline } from "../../describe/machine-description.js";
import { Machine } from "../engine/machine.js";
import { planFor } from "../engine/plan.js";
import type { RestoredStart } from "../engine/start-position.js";
import type { Settings } from "./settings.js";

/** What a checked definition gives the engine. */
export interface CheckedDefinition<C, E extends ErrorInfo> {
  readonly name: string;
  readonly initial: State<C, E>;
  readonly data: Immutable<C>;
  readonly rules: readonly AnyTransition<C, E>[];
  readonly settings: Settings<C, E>;
  readonly follows: MachineOutline<C, E>["follows"];
  /** A checked restore point, for a machine picked up from a stopped process. */
  readonly restore?: RestoredStart<C, E>;
  /** The states the diagram shows, worked out the first time it is asked for. */
  readonly states: () => readonly State<C, E>[];
}

/** Makes the engine for a checked definition. */
export function construct<C, E extends ErrorInfo>(checked: CheckedDefinition<C, E>): Machine<C, E> {
  const { name, initial, data, rules, settings, follows, restore, states } = checked;
  const plan = planFor(rules);
  const outline = { name, initial, rules, follows };
  return new Machine<C, E>({
    name,
    initial,
    data,
    plan,
    describe: () => describeMachine({ ...outline, states: states() }),
    restore,
    ...settings,
  });
}
