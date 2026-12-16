/**
 * The work of one step: its actions, each run on its own draft of the data.
 *
 *   draft = a fresh copy of the data -> the action changes the draft
 *     |
 *     +-- it succeeded, and the draft is still plain data -> the draft is frozen and becomes the data
 *     +-- it failed, or left data that is not plain       -> the draft is thrown away
 *
 * The draft is made on the action's first look at `context` (runtime/engine/draft-scope.ts):
 * an action that never looks (a beep, a light) costs no copy, and leaves nothing to check.
 *
 * So a failed action's half-made changes are undone, while the actions before and
 * after it keep theirs, and the step goes on (an action fault never halts a
 * transition). An action that keeps a reference to its draft cannot change the
 * machine later: the machine sealed a frozen copy of it, so the draft is the action's own.
 *
 * Everything that ran is recorded in order (`ran`), and everything that went wrong
 * is listed (`failures`) for the step to report.
 */
import type { Immutable } from "../../core/data/immutable.js";
import type { DataError } from "../../core/data/plain.js";
import { done, type ErrorInfo, type FsmError, fsmError, isFsmError, type Result } from "../../core/result.js";
import { andThen, type Eventually, isPending } from "../../core/support/eventually.js";
import type { Action } from "../../model/behaviour.js";
import type { ActionRun, Failure, Phase } from "../contracts/report.js";
import type { Deadline } from "../time/deadline.js";
import { type Place, runAction } from "./call-safely.js";
import { DraftScope, type StepScope } from "./draft-scope.js";

/** One phase of a step: its actions, and which phase they are (exit, effect, entry...). */
type PhaseActions<C, E extends ErrorInfo> = readonly [readonly Action<C, unknown, E>[], Phase];

/** One `run` in progress: the step's scope and the phases still to run. */
interface PhaseRun<C, E extends ErrorInfo> {
  readonly scope: StepScope<C>;
  readonly phases: readonly PhaseActions<C, E>[];
}

/** One step's actions, their drafts, and the record of what ran and what failed. */
export class StepWork<C, E extends ErrorInfo> {
  readonly ran: ActionRun[] = [];
  readonly failures: Failure<E>[] = [];
  #data: Immutable<C>;
  readonly #deadline: Deadline;

  constructor(data: Immutable<C>, deadline: Deadline) {
    this.#data = data;
    this.#deadline = deadline;
  }

  /** The data as the last successful action left it: frozen, plain, and only the machine's. */
  get data(): Immutable<C> {
    return this.#data;
  }

  /** Lists problems found outside the actions (a time event the clock could not arm). */
  addFailures(failures: readonly Failure<E>[]): void {
    this.failures.push(...failures);
  }

  /**
   * Runs the phases of a step in order (exit, effects, entry...). A failure is recorded
   * and the next action still runs. Actions that answer at once are run without
   * waiting; the result is a promise only if some action returned one.
   */
  run(scope: StepScope<C>, ...phases: readonly PhaseActions<C, E>[]): Eventually<void> {
    return this.#runFrom({ scope, phases }, 0, 0);
  }

  /** Runs from action `firstAction` of phase `firstPhase` onwards. */
  #runFrom(run: PhaseRun<C, E>, firstPhase: number, firstAction: number): Eventually<void> {
    for (const [index, [actions, phase]] of run.phases.entries()) {
      if (index < firstPhase) continue;
      const place = placeOf(run.scope, phase);
      for (const [position, action] of actions.entries()) {
        if (index === firstPhase && position < firstAction) continue;
        const outcome = this.#runOnDraft(action, run.scope, place);
        if (isPending(outcome)) {
          return outcome.then((late) => {
            this.#record(action.name, phase, late);
            return this.#runFrom(run, index, position + 1);
          });
        }
        this.#record(action.name, phase, outcome);
      }
    }
    return undefined;
  }

  /** Runs one action on a fresh draft of the data; keeps the draft only if the action succeeded. */
  #runOnDraft(
    action: Action<C, unknown, E>,
    scope: StepScope<C>,
    place: Place,
  ): Eventually<Result<void, E | FsmError>> {
    const drafting = new DraftScope<C>(scope, this.#data);
    const outcome = runAction(action, drafting, place, this.#deadline);
    return andThen(outcome, (settled) => {
      if (!settled.ok && isFsmError(settled.error) && settled.error.code === "HANDLER_TIMEOUT") drafting.abort();
      drafting.close();
      if (!settled.ok) return settled;
      const kept = drafting.draft === undefined ? done : this.#keep(drafting.seal(), action.name, place);
      // The action's raised events go with its other changes: queued only if it succeeded.
      if (kept.ok) for (const request of drafting.raised) scope.raising.queue(request);
      return kept;
    });
  }

  /** Lists an action that ran, and its failure if it failed. */
  #record(action: string, phase: Phase, outcome: Result<void, E | FsmError>): void {
    this.ran.push(Object.freeze({ action, phase, ok: outcome.ok }));
    if (!outcome.ok) this.failures.push(Object.freeze({ source: action, phase, error: outcome.error }));
  }

  /** Makes a successful action's sealed draft the data, if it is still plain data. */
  #keep(checked: Result<Immutable<C>, DataError>, actionName: string, place: Place): Result<void, FsmError> {
    if (!checked.ok) {
      const message = `Action "${actionName}" left data that is not plain: ${checked.error.message}`;
      return fsmError("INVALID_DATA", message, place);
    }
    this.#data = checked.value;
    return done;
  }
}

/** Where an action runs, for its error messages: entry actions run in the state being entered. */
function placeOf<C>(scope: StepScope<C>, phase: Phase): Place {
  const state = phase === "entry" ? scope.to : scope.from;
  return { machine: scope.machine, state: state.name, event: scope.event.name };
}
