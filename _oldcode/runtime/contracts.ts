/** Host-neutral runtime contracts. No Node or browser handles escape these interfaces. */
import type { ErrorInfo, FsmError, Result } from "../result.js";
import type { DefinitionInfo } from "../definitions/identity.js";
import type { Value, Immutable, MaybePromise } from "../definitions/data.js";
import type { Event, Signal } from "../definitions/events.js";
import type { State, StateEvent } from "../definitions/state.js";
import type { StateAction, TransitionAction } from "../definitions/actions.js";
import type { Condition, Guard } from "../definitions/predicates.js";
import type { Transition } from "../definitions/transition.js";
import type { TransitionTable } from "../definitions/table.js";
import type {
  StateHandler,
  TransitionHandler,
  PredicateHandler,
} from "../definitions/scopes.js";
import type { SyncLink } from "../definitions/sync.js";
import type { GraphDescription } from "../compiler/graph.js";
import type { ReceiptStore } from "./receipts.js";
import type {
  BenchmarkOptions,
  BenchmarkResult,
  BenchmarkSample,
} from "../benchmark.js";
export type Status = "idle" | "running" | "final" | "stopped";
export interface Snapshot<C extends object, E extends ErrorInfo = never> {
  readonly state: State<C, E>;
  readonly status: Status;
  readonly context: Immutable<C>;
  readonly revision: number;
  readonly lastError: E | FsmError | null;
}
export interface ActionReport<C extends object, E extends ErrorInfo = never> {
  readonly action: StateAction<C, E> | TransitionAction<C, E>;
  readonly phase: "entry" | "exit" | "event" | "effect";
  readonly result: Result<Value, E | FsmError>;
}
export interface SyncReport<C extends object, E extends ErrorInfo = never> {
  readonly link: SyncLink<C, E>;
  readonly result: Result<Dispatch<C, E>, E | FsmError>;
}
export interface Dispatch<C extends object, E extends ErrorInfo = never> {
  readonly signal: Signal;
  readonly from: State<C, E>;
  readonly to: State<C, E>;
  readonly transition: Transition<C, E> | StateEvent<C, E>;
  readonly revision: number;
  readonly changed: boolean;
  readonly replayed: boolean;
  readonly actions: readonly ActionReport<C, E>[];
  readonly sync: readonly SyncReport<C, E>[];
  readonly observers: readonly Result<void, E | FsmError>[];
  readonly runtime: readonly Result<void>[];
}
export interface LinkLifecycleReport<
  C extends object,
  E extends ErrorInfo = never,
> {
  readonly link: SyncLink<C, E>;
  readonly operation: "start" | "stop";
  readonly result: Result<Lifecycle<C, E>, E | FsmError>;
}
export interface Lifecycle<C extends object, E extends ErrorInfo = never> {
  readonly snapshot: Snapshot<C, E>;
  readonly actions: readonly ActionReport<C, E>[];
  readonly sync: readonly SyncReport<C, E>[];
  readonly runtime: readonly Result<void>[];
  readonly links: readonly LinkLifecycleReport<C, E>[];
}
export interface SendOptions {
  readonly key?: string;
  readonly reportActions?: boolean;
}
export type SendArguments<P extends Value> = P extends void
  ? [payload?: P, options?: SendOptions]
  : [payload: P, options?: SendOptions];
export type Listener<C extends object, E extends ErrorInfo = never> = (
  event: Dispatch<C, E>,
) => MaybePromise<Result<void, E | FsmError>>;
export type Cancel = () => Result<void>;
export interface Scheduler {
  schedule(delayMs: number, fire: () => void): Result<Cancel>;
}
export interface Bindings<C extends object, E extends ErrorInfo = never> {
  readonly stateActions?: ReadonlyMap<StateAction<C, E>, StateHandler<C, E>>;
  readonly actions?: ReadonlyMap<
    TransitionAction<C, E>,
    TransitionHandler<C, E>
  >;
  readonly conditions?: ReadonlyMap<Condition<C, E>, PredicateHandler<C, E>>;
  readonly guards?: ReadonlyMap<Guard<C, E>, PredicateHandler<C, E>>;
}
export interface Configuration<C extends object, E extends ErrorInfo = never> {
  readonly initial: State<C, E>;
  readonly table: TransitionTable<C, E>;
  readonly context: C;
  readonly sync?: readonly SyncLink<C, E>[];
  readonly bindings?: Bindings<C, E>;
  readonly scheduler?: Scheduler;
  readonly receipts?: ReceiptStore<Dispatch<C, E>, E | FsmError>;
  readonly receiptScope?: string;
  readonly receiptCapacity?: number;
}
export interface StateMachine<C extends object, E extends ErrorInfo = never> {
  readonly id: bigint;
  readonly name: string;
  start(
    reportActions?: boolean,
  ): Promise<Result<Lifecycle<C, E>, E | FsmError>>;
  stop(reportActions?: boolean): Promise<Result<Lifecycle<C, E>, E | FsmError>>;
  send<P extends Value>(
    event: Event<P>,
    ...args: SendArguments<P>
  ): Promise<Result<Dispatch<C, E>, E | FsmError>>;
  snapshot(): Result<Snapshot<C, E>>;
  describe(): Result<GraphDescription<C, E>>;
  subscribe(listener: Listener<C, E>): Result<() => Result<void>>;
  setActions(
    actions: ReadonlyMap<TransitionAction<C, E>, TransitionHandler<C, E>>,
  ): Promise<Result<void>>;
  setStateActions(
    actions: ReadonlyMap<StateAction<C, E>, StateHandler<C, E>>,
  ): Promise<Result<void>>;
  setConditions(
    conditions: ReadonlyMap<Condition<C, E>, PredicateHandler<C, E>>,
  ): Promise<Result<void>>;
  setGuards(
    guards: ReadonlyMap<Guard<C, E>, PredicateHandler<C, E>>,
  ): Promise<Result<void>>;
  benchmark(
    test:
      | readonly Event<void>[]
      | ((
          machine: StateMachine<C, E>,
          sample: BenchmarkSample,
        ) => MaybePromise<Result<Value, E | FsmError>>),
    options: BenchmarkOptions<E>,
  ): Promise<Result<BenchmarkResult, E | FsmError>>;
}
