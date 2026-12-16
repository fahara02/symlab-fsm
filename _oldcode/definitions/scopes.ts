/** Effect scopes deliberately differ: state behavior is not a transition effect. */
import type { ErrorInfo, FsmError, Result } from "../result.js";
import type { Event, Signal } from "./events.js";
import type { MaybePromise, Value } from "./data.js";
import type { StateReference, TransitionReference } from "./identity.js";
export interface Raise {
  <P extends Value>(
    event: Event<P>,
    ...args: P extends void ? [payload?: P] : [payload: P]
  ): Result<void>;
}
export interface StateScope<C extends object> {
  readonly context: C;
  readonly state: StateReference;
  readonly signal: Signal;
  readonly phase: "entry" | "exit" | "event";
  readonly raise: Raise;
}
export interface TransitionScope<C extends object> {
  readonly context: C;
  readonly from: StateReference;
  readonly to: StateReference;
  readonly transition: TransitionReference;
  readonly signal: Signal;
  readonly raise: Raise;
}
export interface PredicateScope<C extends object> {
  readonly context: Readonly<C>;
  readonly from: StateReference;
  readonly to: StateReference;
  readonly signal: Signal;
}
export type StateHandler<C extends object, E extends ErrorInfo = never> = (
  scope: StateScope<C>,
) => MaybePromise<Result<Value, E | FsmError>>;
export type TransitionHandler<C extends object, E extends ErrorInfo = never> = (
  scope: TransitionScope<C>,
) => MaybePromise<Result<Value, E | FsmError>>;
export type PredicateHandler<C extends object, E extends ErrorInfo = never> = (
  scope: PredicateScope<C>,
) => MaybePromise<Result<boolean, E | FsmError>>;
export interface Decision {
  readonly enabled: boolean;
  readonly reason: "event" | "condition" | "guard" | null;
}
