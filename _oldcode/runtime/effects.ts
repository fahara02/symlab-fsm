/**
 * Effects produce reports. They do not return a transition decision.
 *
 * state entry/exit/event -> StateScope       -> StateAction.execute
 * selected row          -> TransitionScope  -> TransitionAction.execute
 *                                      any Result -> next action, in order
 */
import { success, traced, type ErrorInfo, type Result } from "../result.js";
import type { StateAction, TransitionAction } from "../definitions/actions.js";
import type { StateScope, TransitionScope } from "../definitions/scopes.js";
import type { ActionReport, Bindings } from "./contracts.js";
export async function stateEffects<C extends object, E extends ErrorInfo>(
  actions: readonly StateAction<C, E>[],
  scope: StateScope<C>,
  bindings: Bindings<C, E>,
  capture: boolean,
): Promise<Result<readonly ActionReport<C, E>[]>> {
  const reports: ActionReport<C, E>[] = [];
  for (const action of actions) {
    const result = traced(
      await action.execute(scope, bindings.stateActions?.get(action)),
      {
        phase: scope.phase,
        state: scope.state.name,
        event: scope.signal.event.name,
        action: action.name,
        definitionId: action.id,
      },
    );
    if (capture)
      reports.push(Object.freeze({ action, phase: scope.phase, result }));
  }
  return success(Object.freeze(reports));
}
export async function transitionEffects<C extends object, E extends ErrorInfo>(
  actions: readonly TransitionAction<C, E>[],
  scope: TransitionScope<C>,
  bindings: Bindings<C, E>,
  capture: boolean,
): Promise<Result<readonly ActionReport<C, E>[]>> {
  const reports: ActionReport<C, E>[] = [];
  for (const action of actions) {
    const result = traced(
      await action.execute(scope, bindings.actions?.get(action)),
      {
        phase: "effect",
        state: scope.to.name,
        event: scope.signal.event.name,
        action: action.name,
        definitionId: action.id,
      },
    );
    if (capture)
      reports.push(Object.freeze({ action, phase: "effect", result }));
  }
  return success(Object.freeze(reports));
}
