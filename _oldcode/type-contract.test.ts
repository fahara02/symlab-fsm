/** Compile with tsc: every @ts-expect-error must correspond to a real rejection. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  state,
  controlEvent,
  event,
  condition,
  guard,
  stateAction,
  transitionAction,
  transitionTable,
  stateMachine,
  failure,
  success,
  type ErrorInfo,
  type Result,
  type TransitionRow,
  type StateHandler,
  type StateMachine,
} from "./index.js";
interface Context {
  count: number;
}
interface StorageError extends ErrorInfo {
  readonly code: "STORAGE_OFFLINE";
  readonly retryAfterMs: number;
}
const a = state<Context>("A"),
  b = state<Context>("B"),
  go = controlEvent("Go"),
  yes = condition<Context>("Yes"),
  allowed = guard<Context>("Allowed");
const stateEffect = stateAction<Context>("State effect"),
  effect = transitionAction<Context>("Transition effect");

// This function is typechecked but never executes invalid application code.
function compileContract(machine: StateMachine<Context, StorageError>): void {
  // @ts-expect-error states cannot occupy the event column
  const wrongEvent: TransitionRow<Context> = [a, a, yes, allowed, b, []];
  const wrongCondition: TransitionRow<Context> = [
    a,
    go,
    // @ts-expect-error a guard cannot be an applicability condition
    allowed,
    allowed,
    b,
    [],
  ];
  // @ts-expect-error conditions cannot occupy the guard column
  const wrongGuard: TransitionRow<Context> = [a, go, yes, yes, b, []];
  const wrongAction: TransitionRow<Context> = [
    a,
    go,
    yes,
    allowed,
    b,
    // @ts-expect-error state effects cannot be transition effects
    [stateEffect],
  ];
  // @ts-expect-error no string state routing
  const stringState: TransitionRow<Context> = ["A", go, yes, allowed, b, []];
  // @ts-expect-error entry accepts StateAction objects only
  state("Bad entry", { entry: [effect] });
  const callbackAction: TransitionRow<Context> = [
    a,
    go,
    yes,
    allowed,
    b,
    // @ts-expect-error bare callback functions are not effect objects
    [() => success(undefined)],
  ];
  const payload = event<{ id: number }>("Payload");
  // @ts-expect-error typed payload cannot be omitted
  void machine.send(payload);
  // @ts-expect-error typed payload must have the declared shape
  void machine.send(payload, { id: "wrong" });
  // @ts-expect-error predicates must produce boolean Results
  guard<Context>("Bad predicate", () => success(42));
  void [
    wrongEvent,
    wrongCondition,
    wrongGuard,
    wrongAction,
    stringState,
    callbackAction,
  ];
}
const storageFailure = failure({
  code: "STORAGE_OFFLINE",
  message: "Storage is offline",
  retryAfterMs: 100,
});
const handler: StateHandler<Context, StorageError> = () => storageFailure;
const appResult: Result<number, StorageError> = storageFailure;
test("application error payload and code remain typed under the universal Result protocol", () => {
  assert.equal(appResult.ok, false);
  if (!appResult.ok) assert.equal(appResult.error.retryAfterMs, 100);
  assert.equal(typeof handler, "function");
  assert.equal(typeof compileContract, "function");
});
