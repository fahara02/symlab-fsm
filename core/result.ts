/**
 * Results: how every part of the library reports success or failure.
 *
 * Nothing in this library throws on its own account: a function that can fail returns a
 * Result (the test clock's `advance` passes on an error thrown by your own callback):
 *
 *   const sent = await oven.send(start);
 *   if (!sent.ok) console.log(sent.error.message); // "Start" was refused in "Idle": "seconds > 0" said no.
 *   else console.log(sent.value.to.name);           // "Cooking"
 *
 * Your own handlers may return your own error type (any object with a `code` and a
 * `message`); the library passes it back unchanged. The library's own errors are
 * FsmErrors: a stable code, a sentence, and where it happened.
 */
import { inWords } from "./support/in-words.js";
import { isObject } from "./support/shape.js";

// ---------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------

/** The smallest shape an error needs: a stable code for programs, a sentence for people. */
export interface ErrorInfo {
  readonly code: string;
  readonly message: string;
}

/** A finished operation that worked. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** A finished operation that did not work, and why. */
export interface Err<E extends ErrorInfo> {
  readonly ok: false;
  readonly error: E;
}

/** The answer of anything that can fail: `ok` with a value, or not `ok` with an error. */
export type Result<T, E extends ErrorInfo = FsmError> = Ok<T> | Err<E>;

/** A successful Result carrying `value`. */
export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

/** A failed Result carrying `error`. */
export function err<E extends ErrorInfo>(error: E): Err<E> {
  return { ok: false, error };
}

/** The one shared "it worked, nothing to return" result. */
export const done: Ok<undefined> = Object.freeze(ok(undefined));

/**
 * Reads a value that may be a Result, each field exactly once, and returns it rebuilt
 * as the library's own Result (or undefined if it is not one). Outside code may hand
 * back an object whose fields change each time they are read; the copy cannot. The
 * error object inside is passed on as it is: read its message with `messageOf`.
 */
export function readResult(value: unknown): Result<unknown, ErrorInfo> | undefined {
  if (!isObject(value) || !("ok" in value)) return undefined;
  const flag: unknown = value.ok;
  if (flag === true) return "value" in value ? ok(value.value) : undefined;
  if (flag !== false) return undefined;
  const error: unknown = value.error;
  return isErrorInfo(error) ? err(error) : undefined;
}

/**
 * An error's message, read once and safely: outside code's error may have a message that
 * is not a string, or a getter that throws. Never throws itself.
 */
export function messageOf(error: ErrorInfo): string {
  try {
    const message: unknown = error.message;
    return typeof message === "string" ? message : inWords(message);
  } catch (thrown) {
    return `an unreadable message (${inWords(thrown)})`;
  }
}

function isErrorInfo(value: unknown): value is ErrorInfo {
  if (!isObject(value)) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}

// ---------------------------------------------------------------------------------
// The library's own errors
// ---------------------------------------------------------------------------------

/**
 * Every reason the library itself can give for refusing or failing.
 *
 *   Your definition       INVALID_DEFINITION, FOLLOW_INVALID
 *   Your request          INVALID_REQUEST, INVALID_DATA, UNKNOWN_EVENT, QUEUE_FULL
 *   The machine's state   NOT_STARTED, ALREADY_STARTED, STOPPED, FINAL_STATE
 *   The rules             NO_TRANSITION, GUARD_REJECTED
 *   Your handlers         HANDLER_THREW, HANDLER_TIMEOUT, INVALID_HANDLER_RESULT
 *   Safe-to-repeat keys   IDEMPOTENCY_CONFLICT, RECEIPTS_FULL, RECEIPT_STORE_FAILED
 *   The clock             TIMER_FAILED
 *   Between steps         TOO_MANY_FAILURES (more problems than a step can list)
 *   The library itself    INTERNAL_ERROR (a bug: please report it)
 */
export type FsmErrorCode =
  | "INVALID_DEFINITION"
  | "FOLLOW_INVALID"
  | "INVALID_REQUEST"
  | "INVALID_DATA"
  | "UNKNOWN_EVENT"
  | "QUEUE_FULL"
  | "NOT_STARTED"
  | "ALREADY_STARTED"
  | "STOPPED"
  | "FINAL_STATE"
  | "NO_TRANSITION"
  | "GUARD_REJECTED"
  | "HANDLER_THREW"
  | "HANDLER_TIMEOUT"
  | "INVALID_HANDLER_RESULT"
  | "IDEMPOTENCY_CONFLICT"
  | "RECEIPTS_FULL"
  | "RECEIPT_STORE_FAILED"
  | "TIMER_FAILED"
  | "TOO_MANY_FAILURES"
  | "INTERNAL_ERROR";

/**
 * An error raised by the library. Besides the code and message it says where it
 * happened, so a log line can be read without a debugger.
 */
export interface FsmError extends ErrorInfo {
  readonly code: FsmErrorCode;
  /** The machine that refused or failed. */
  readonly machine?: string;
  /** The state the machine was in. */
  readonly state?: string;
  /** The event being handled. */
  readonly event?: string;
  /** For GUARD_REJECTED: the guards that said no, in the order they were asked. */
  readonly rejectedBy?: readonly string[];
}

/** Every error object the library has made, so `isFsmError` can recognise them. */
const libraryErrors = new WeakSet<object>();

/** Builds a library error. `details` adds the where-it-happened fields. */
export function fsmError(
  code: FsmErrorCode,
  message: string,
  details: Omit<FsmError, "code" | "message"> = {},
): Err<FsmError> {
  const error: FsmError = Object.freeze({ code, message, ...details });
  libraryErrors.add(error);
  return err(error);
}

/**
 * Tells the library's own errors apart from your errors, so their extra fields can be read:
 *
 *   if (isFsmError(error) && error.code === "GUARD_REJECTED") show(error.rejectedBy);
 */
export function isFsmError(error: ErrorInfo): error is FsmError {
  return libraryErrors.has(error);
}
