/**
 * The public API: everything an application needs, nothing it doesn't. Grouped by
 * layer, lowest first; each layer uses only the ones before it.
 *
 *   core/        ok, err, done, isFsmError       every operation returns a Result; nothing throws
 *   model/       event, after, every             what can happen
 *                state, finalState               where the machine can be
 *                guard, not, action, actions     what it decides and does
 *                field                           ready-made actions and guards for numbers
 *                from(...).on(...).when(...).do(...).to(...)    the transitions
 *   describe/    toMermaid, toTable              a diagram and a table from machine.describe()
 *                arrowLabel, describeState,      one state or transition, as names
 *                describeTransition
 *   runtime/     machine, follower               build and run (every mistake reported at once)
 *                realClock, manualClock          clocks for time events and timeouts
 *                memoryReceipts                  safe-to-repeat requests
 *
 * Types for your own code: the same checks the library makes, available to you.
 *
 *   ContextOf<typeof oven>, ErrorOf<typeof oven>   a machine's data and error types
 *   PayloadOf<typeof paid>                         the data an event carries
 *   OpenState<C>                                   a state that can be left (not final)
 *   Positive<N>                                    a number literal above 0
 *   Immutable<T>, NumberKey<C>                     read-only data, the number fields of a type
 *
 * Definitions (Event, State, Action, Guard, Transition) are exported as types: make them
 * with their functions (`event`, `state`, ...), which check them and freeze them.
 */

// core/
export type { Positive } from "./core/support/positive.js";
export {
  done,
  err,
  type Err,
  type ErrorInfo,
  type FsmError,
  type FsmErrorCode,
  isFsmError,
  ok,
  type Ok,
  type Result,
} from "./core/result.js";
export type { Immutable } from "./core/data/immutable.js";
export type { AbortSignal } from "./model/signal.js";

// model/
export { event, type Event, type PayloadOf, type SignalEvent } from "./model/events/event.js";
export { after, type DelayHandler, type DelayScope, every, type TimeEvent } from "./model/events/time-event.js";
export {
  action,
  type Action,
  type ActionHandler,
  type ActionLike,
  actions,
  type ActionScope,
  type Answer,
  finalState,
  guard,
  type Guard,
  type GuardHandler,
  type GuardLike,
  type GuardScope,
  not,
  type OpenState,
  type PayloadArgument,
  type Raise,
  state,
  type State,
  type StateOptions,
} from "./model/behaviour.js";
export { from, type From } from "./model/transitions/from.js";
export type { Transition } from "./model/transitions/transition.js";
export { field, type Field, type NumberKey } from "./model/field.js";

// describe/
export {
  describeState,
  describeTransition,
  type Description,
  type StateDescription,
  type TransitionDescription,
} from "./describe/description.js";
export { arrowLabel } from "./describe/label.js";
export { toMermaid } from "./describe/mermaid.js";
export { checkReachable } from "./describe/reachable.js";
export { toTable } from "./describe/table.js";

// runtime/
export type { Cancel, Scheduler } from "./runtime/contracts/scheduler.js";
export type {
  CommonOptions,
  FollowerOptions,
  ListenerErrorHandler,
  MachineOptions,
  Restore,
} from "./runtime/contracts/options.js";
export type { Receipt, ReceiptStore } from "./runtime/contracts/receipt-store.js";
export type {
  ActionRun,
  Failure,
  Listener,
  Phase,
  Snapshot,
  Status,
  Step,
  StepAnswer,
  StepKind,
} from "./runtime/contracts/report.js";
export type {
  CanArguments,
  ContextOf,
  ErrorOf,
  SendArguments,
  SendOptions,
  StateMachine,
} from "./runtime/contracts/state-machine.js";
export { realClock } from "./runtime/time/real-clock.js";
export { manualClock, type ManualClock } from "./runtime/time/manual-clock.js";
export { type KeepOptions, memoryReceipts } from "./runtime/receipts/memory-receipts.js";
export { machine } from "./runtime/build/build-machine.js";
export type { BuildResult } from "./runtime/build/build-result.js";
export { follower } from "./runtime/build/build-follower.js";
