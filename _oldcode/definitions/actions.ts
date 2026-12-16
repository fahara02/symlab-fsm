/**
 * Client effect objects. An error is an action result, never transition eligibility.
 *
 * invoke -> validate Result -> preserve typed application error -> optional report
 *   catch ------------------> typed library failure (no exception text escapes)
 */
import { NamedDefinition, dependenciesOf } from "./identity.js";
import {
  fault,
  success,
  normalizeResult,
  type ErrorInfo,
  type FsmError,
  type Result,
} from "../result.js";
import type { EmptyContext, MaybePromise, Value } from "./data.js";
import type {
  StateHandler,
  StateScope,
  TransitionHandler,
  TransitionScope,
} from "./scopes.js";
abstract class Action<
  S extends object,
  E extends ErrorInfo,
> extends NamedDefinition {
  readonly dependencies: readonly NamedDefinition[];
  readonly valid: Result<void>;
  protected constructor(
    kind: "stateAction" | "transitionAction" | "controlAction",
    name: string,
    private readonly handler?: (
      scope: S,
    ) => MaybePromise<Result<Value, E | FsmError>>,
  ) {
    super(kind, name);
    this.dependencies = dependenciesOf(handler);
    this.valid =
      handler === undefined || typeof handler === "function"
        ? success(undefined)
        : fault("INVALID_CONFIGURATION");
  }
  async execute(
    scope: S,
    override?: (scope: S) => MaybePromise<Result<Value, E | FsmError>>,
  ): Promise<Result<Value, E | FsmError>> {
    try {
      const handler = override ?? this.handler;
      if (!handler) return success(undefined);
      const result = await handler(scope);
      return normalizeResult(result);
    } catch {
      return fault("CALLBACK_THROWN");
    }
  }
}
export class StateAction<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends Action<StateScope<C>, E> {
  declare private readonly stateActionBrand: C;
  constructor(name: string, handler?: StateHandler<C, E>) {
    super("stateAction", name, handler);
    Object.freeze(this);
  }
}
export class TransitionAction<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends Action<TransitionScope<C>, E> {
  declare private readonly transitionActionBrand: C;
  constructor(
    name: string,
    handler?: TransitionHandler<C, E>,
    kind: "transitionAction" | "controlAction" = "transitionAction",
  ) {
    super(kind, name, handler);
    Object.freeze(this);
  }
}
export class ControlAction<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
> extends TransitionAction<C, E> {
  constructor(name: string, handler?: TransitionHandler<C, E>) {
    super(name, handler, "controlAction");
  }
}
export function stateAction<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
>(name: string, handler?: StateHandler<C, E>): StateAction<C, E> {
  return new StateAction(name, handler);
}
export function transitionAction<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
>(name: string, handler?: TransitionHandler<C, E>): TransitionAction<C, E> {
  return new TransitionAction(name, handler);
}
export function controlAction<
  C extends object = EmptyContext,
  E extends ErrorInfo = never,
>(name: string, handler?: TransitionHandler<C, E>): ControlAction<C, E> {
  return new ControlAction(name, handler);
}
