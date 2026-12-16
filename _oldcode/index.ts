/**
 * The canonical client API: named factories, raw typed rows, configuration, Results.
 * Definition classes are exported as TYPES only. No constructor/string API coexists.
 */
export { success, failure } from "./result.js";
export type {
  Result,
  ErrorInfo,
  FsmError,
  ErrorCode,
  ErrorFrame,
  Phase,
} from "./result.js";
export { event, controlEvent, syncEvent } from "./definitions/events.js";
export type {
  Event,
  ControlEvent,
  SyncEvent,
  Signal,
  EventObject,
  Timing,
  SyncPayload,
} from "./definitions/events.js";
export {
  stateAction,
  transitionAction,
  controlAction,
} from "./definitions/actions.js";
export type {
  StateAction,
  TransitionAction,
  ControlAction,
} from "./definitions/actions.js";
export { condition, guard } from "./definitions/predicates.js";
export type { Condition, Guard } from "./definitions/predicates.js";
export { state, stateEvent } from "./definitions/state.js";
export type { State, StateEvent, StateOptions } from "./definitions/state.js";
export { controlValue } from "./definitions/control.js";
export type { ControlValue, NumericKey } from "./definitions/control.js";
export { transitionTable } from "./definitions/table.js";
export type { TransitionTable, TransitionRow } from "./definitions/table.js";
export type { Transition } from "./definitions/transition.js";
export { syncLink, syncCondition } from "./definitions/sync.js";
export type { SyncLink } from "./definitions/sync.js";
export { stateMachine } from "./runtime/state-machine.js";
export type {
  LinkLifecycleReport,
  StateMachine,
  Configuration,
  Snapshot,
  Dispatch,
  Lifecycle,
  ActionReport,
  SyncReport,
  SendOptions,
  Bindings,
  Scheduler,
  Cancel,
  Status,
  Listener,
} from "./runtime/contracts.js";
export type {
  StateHandler,
  TransitionHandler,
  PredicateHandler,
  StateScope,
  TransitionScope,
  PredicateScope,
  Raise,
} from "./definitions/scopes.js";
export type {
  Value,
  Immutable,
  MaybePromise,
  EmptyContext,
} from "./definitions/data.js";
export type { DefinitionInfo, DefinitionKind } from "./definitions/identity.js";
export type { GraphDescription } from "./compiler/graph.js";
export { memoryReceiptStore } from "./runtime/receipts.js";
export type { Receipt, ReceiptStore } from "./runtime/receipts.js";
export { benchmark } from "./benchmark.js";
export type {
  BenchmarkOptions,
  BenchmarkResult,
  BenchmarkSample,
  BenchmarkTest,
} from "./benchmark.js";
