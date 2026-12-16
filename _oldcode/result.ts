/**
 * One result protocol, extensible application errors, and deterministic trace frames.
 *
 * success -> value + error:null
 * failure -> value:null + original typed error + library-owned trace
 *
 * Tracing never rewrites an application's error into a library error code.
 */
export interface ErrorInfo {
  readonly code: string;
  readonly message: string;
}
export const errorMessages = {
  INVALID_CONFIGURATION: "The machine definition is invalid.",
  INVALID_CONTEXT: "The supplied context or control value is invalid.",
  DUPLICATE_ID: "Different definitions have the same compiler ID.",
  UNKNOWN_STATE: "The state object is not registered in this graph.",
  UNKNOWN_EVENT: "The event object is not registered in this graph.",
  INVALID_EVENT: "The event payload is invalid.",
  NOT_STARTED: "Start the machine before sending events.",
  ALREADY_STOPPED: "The machine has stopped.",
  MACHINE_BUSY: "The operation requires a completed step.",
  FINAL_STATE: "The machine has reached a final state.",
  NO_TRANSITION: "The active state has no transition for this event.",
  CONDITION_REJECTED: "No candidate condition was satisfied.",
  GUARD_REJECTED: "No applicable candidate guard was satisfied.",
  CALLBACK_THROWN: "A client callback threw or rejected.",
  INVALID_CALLBACK_RESULT: "A client callback returned an invalid Result.",
  SCHEDULER_FAILED: "A timer could not be scheduled or cancelled.",
  TIMER_CANCELLED: "The timer's owning activation has ended.",
  IDEMPOTENCY_CONFLICT: "The key was used for different command data.",
  IDEMPOTENCY_CAPACITY: "The receipt store is full; no receipt was evicted.",
  RECEIPT_STORE_FAILED: "The receipt outcome requires reconciliation.",
  STALE_SYNC: "The source snapshot is already consumed or superseded.",
  SYNC_CYCLE: "Synchronization links must be acyclic.",
  SYNC_FAILED: "A completed source snapshot could not be synchronized.",
  INVALID_BENCHMARK: "Benchmark options or clock readings are invalid.",
  BENCHMARK_FAILED: "The supplied benchmark scenario failed.",
  COMPILER_BUSY: "Another compiler holds the manifest lock.",
  COMPILER_FAILED: "The compiler could not publish its output.",
  INTERNAL_ERROR: "An unexpected runtime failure was contained.",
} as const;
export type ErrorCode = keyof typeof errorMessages;
export interface FsmError extends ErrorInfo {
  readonly source: "fsm";
  readonly code: ErrorCode;
}
export type Phase =
  | "configuration"
  | "condition"
  | "guard"
  | "entry"
  | "exit"
  | "event"
  | "effect"
  | "observer"
  | "sync"
  | "timer"
  | "dispatch"
  | "compiler"
  | "benchmark";
export interface ErrorFrame {
  readonly phase: Phase;
  readonly machine?: string;
  readonly state?: string;
  readonly event?: string;
  readonly action?: string;
  readonly definitionId?: bigint;
  readonly index?: number;
}
export type ResultSuccess<T> = {
  readonly ok: true;
  readonly value: T;
  readonly error: null;
  readonly trace: readonly ErrorFrame[];
};
export type ResultFailure<E extends ErrorInfo> = {
  readonly ok: false;
  readonly value: null;
  readonly error: E;
  readonly trace: readonly ErrorFrame[];
};
export type Result<T, E extends ErrorInfo = FsmError> =
  ResultSuccess<T> | ResultFailure<E>;
const emptyTrace: readonly ErrorFrame[] = Object.freeze([]);
// Three immutable scalar envelopes dominate predicate/effect execution. Reusing
// them avoids allocation and descriptor validation; arbitrary results still pass
// the complete boundary validator. No application value enters a process cache.
const trueSuccess = Object.freeze({
  ok: true as const,
  value: true,
  error: null,
  trace: emptyTrace,
});
const falseSuccess = Object.freeze({
  ok: true as const,
  value: false,
  error: null,
  trace: emptyTrace,
});
const unitSuccess = Object.freeze({
  ok: true as const,
  value: undefined,
  error: null,
  trace: emptyTrace,
});
export function success<T>(value: T): ResultSuccess<T> {
  if (value === true) return trueSuccess as ResultSuccess<T>;
  if (value === false) return falseSuccess as ResultSuccess<T>;
  if (value === undefined) return unitSuccess as ResultSuccess<T>;
  return { ok: true, value, error: null, trace: emptyTrace };
}
export function failure<const E extends ErrorInfo>(error: E): ResultFailure<E> {
  return { ok: false, value: null, error, trace: emptyTrace };
}
/** Internal errors have one closed code set; application errors need not use it. */
export function fault(
  code: ErrorCode,
  frame?: ErrorFrame,
): ResultFailure<FsmError> {
  const result = failure(
    Object.freeze({
      source: "fsm" as const,
      code,
      message: errorMessages[code],
    }),
  );
  return frame ? traced(result, frame) : result;
}
export function traced<E extends ErrorInfo>(
  result: ResultFailure<E>,
  frame: ErrorFrame,
): ResultFailure<E>;
export function traced<T, E extends ErrorInfo>(
  result: Result<T, E>,
  frame: ErrorFrame,
): Result<T, E>;
export function traced<T, E extends ErrorInfo>(
  result: Result<T, E>,
  frame: ErrorFrame,
): Result<T, E> {
  return result.ok
    ? result
    : {
        ...result,
        trace: Object.freeze([Object.freeze({ ...frame }), ...result.trace]),
      };
}
const phases = new Set<Phase>([
  "configuration",
  "condition",
  "guard",
  "entry",
  "exit",
  "event",
  "effect",
  "observer",
  "sync",
  "timer",
  "dispatch",
  "compiler",
  "benchmark",
]);
function own(value: object, key: string): unknown {
  const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
function validFrame(value: unknown): boolean {
  if (
    !value ||
    typeof value !== "object" ||
    !phases.has(own(value, "phase") as Phase)
  )
    return false;
  for (const key of ["machine", "state", "event", "action"]) {
    const field = own(value, key);
    if (field !== undefined && typeof field !== "string") return false;
  }
  const id = own(value, "definitionId"),
    index = own(value, "index");
  return (
    (id === undefined || typeof id === "bigint") &&
    (index === undefined ||
      (typeof index === "number" && Number.isSafeInteger(index) && index >= 0))
  );
}
/** Untrusted JavaScript boundaries are checked without invoking accessors. */
export function validResult(value: unknown): boolean {
  try {
    if (!value || typeof value !== "object") return false;
    const ok = own(value, "ok"),
      payload = Reflect.getOwnPropertyDescriptor(value, "value"),
      error = own(value, "error"),
      trace = own(value, "trace");
    if (!payload || !("value" in payload) || !Array.isArray(trace))
      return false;
    for (let index = 0; index < trace.length; index++)
      if (!validFrame(own(trace, String(index)))) return false;
    if (ok === true) return error === null;
    return (
      ok === false &&
      payload.value === null &&
      !!error &&
      typeof error === "object" &&
      typeof own(error, "code") === "string" &&
      typeof own(error, "message") === "string"
    );
  } catch {
    return false;
  }
}

/** Rebuild only the protocol envelope; retain the application's typed error value. */
export function normalizeResult<T, E extends ErrorInfo>(
  result: Result<T, E>,
): Result<T, E | FsmError> {
  try {
    if (
      result === trueSuccess ||
      result === falseSuccess ||
      result === unitSuccess
    )
      return result;
    if (!validResult(result)) return fault("INVALID_CALLBACK_RESULT");
    const trace = own(result, "trace") as readonly ErrorFrame[];
    const frames: ErrorFrame[] = [];
    for (let index = 0; index < trace.length; index++) {
      const frame = own(trace, String(index)) as ErrorFrame;
      frames.push(
        Object.freeze({
          phase: own(frame, "phase") as Phase,
          machine: own(frame, "machine") as string | undefined,
          state: own(frame, "state") as string | undefined,
          event: own(frame, "event") as string | undefined,
          action: own(frame, "action") as string | undefined,
          definitionId: own(frame, "definitionId") as bigint | undefined,
          index: own(frame, "index") as number | undefined,
        }),
      );
    }
    const copied = Object.freeze(frames);
    return own(result, "ok") === true
      ? {
          ok: true,
          value: own(result, "value") as T,
          error: null,
          trace: copied,
        }
      : {
          ok: false,
          value: null,
          error: own(result, "error") as E,
          trace: copied,
        };
  } catch {
    return fault("INVALID_CALLBACK_RESULT");
  }
}
