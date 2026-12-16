/**
 * The table compiler materializes each row once. There is no public row constructor.
 *
 * identical Signal -> event identity -> Condition -> Guard -> enabled / disabled
 *                         false ---------------------------> no effects
 */
import { NamedDefinition } from "./identity.js";
import {
  traced,
  success,
  type ErrorInfo,
  type FsmError,
  type Result,
} from "../result.js";
import type { EventObject, Signal } from "./events.js";
import type { State } from "./state.js";
import type { TransitionAction } from "./actions.js";
import type { Condition, Guard } from "./predicates.js";
import type { Decision, PredicateHandler, PredicateScope } from "./scopes.js";
export interface PredicateBindings<C extends object, E extends ErrorInfo> {
  readonly conditions?: ReadonlyMap<Condition<C, E>, PredicateHandler<C, E>>;
  readonly guards?: ReadonlyMap<Guard<C, E>, PredicateHandler<C, E>>;
}
export class Transition<
  C extends object,
  E extends ErrorInfo = never,
> extends NamedDefinition {
  readonly sources: readonly State<C, E>[];
  readonly actions: readonly TransitionAction<C, E>[];
  constructor(
    id: bigint,
    sources: readonly State<C, E>[],
    readonly event: EventObject,
    readonly condition: Condition<C, E>,
    readonly guard: Guard<C, E>,
    readonly target: State<C, E> | null,
    actions: readonly TransitionAction<C, E>[],
    compiled = false,
  ) {
    super(
      "transition",
      sources.map((value) => value.name).join(" / ") +
        " -- " +
        event.name +
        " --> " +
        (target?.name ?? "internal"),
      id,
      compiled,
    );
    this.sources = Object.freeze([...sources]);
    this.actions = Object.freeze([...actions]);
    Object.freeze(this);
  }
  async canExecute(
    signal: Signal,
    scope: PredicateScope<C>,
    bindings: PredicateBindings<C, E> = {},
  ): Promise<Result<Decision, E | FsmError>> {
    if (signal.event !== this.event)
      return success({ enabled: false, reason: "event" });
    const condition = traced(
      await this.condition.evaluate(
        scope,
        bindings.conditions?.get(this.condition),
      ),
      {
        phase: "condition",
        state: scope.from.name,
        event: signal.event.name,
        action: this.condition.name,
        definitionId: this.condition.id,
      },
    );
    if (!condition.ok) return condition;
    if (!condition.value)
      return success({ enabled: false, reason: "condition" });
    const guard = traced(
      await this.guard.evaluate(scope, bindings.guards?.get(this.guard)),
      {
        phase: "guard",
        state: scope.from.name,
        event: signal.event.name,
        action: this.guard.name,
        definitionId: this.guard.id,
      },
    );
    if (!guard.ok) return guard;
    return success(
      guard.value
        ? { enabled: true, reason: null }
        : { enabled: false, reason: "guard" },
    );
  }
}
