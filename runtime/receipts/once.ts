/**
 * Running a keyed request at most once.
 *
 *   send(pay, order, { key: "order-1042" })
 *     -> fingerprint: machine name + model digest + event name + data (whatever its key order);
 *        the model digest (from the names of its states, events, guards and actions) tells
 *        two different models that share a name apart, while copies of one model (in this
 *        process or another) still share their answers
 *     -> the store runs the step once for that key, or hands back the stored answer
 *     -> a stored answer comes back marked `replayed: true`
 *
 * If the step ran but its answer could not be saved, the caller still gets the step,
 * with the store's problem listed in `step.failures` (phase "receipt"): the work was
 * done, and saying otherwise would invite a retry that does it twice.
 */
import { fingerprint } from "../../core/data/fingerprint.js";
import {
  err,
  type ErrorInfo,
  type FsmError,
  fsmError,
  type FsmErrorCode,
  isFsmError,
  messageOf,
  ok,
  type Result,
} from "../../core/result.js";
import { inWords } from "../../core/support/in-words.js";
import type { Event } from "../../model/events/event.js";
import type { ReceiptStore } from "../contracts/receipt-store.js";
import type { Failure, Step, StepAnswer } from "../contracts/report.js";
import type { Deadline } from "../time/deadline.js";
import { askStore } from "./ask-store.js";

/** A request that carries a key: who it is for, and what it asks. */
export interface KeyedRequest {
  readonly machine: string;
  /** A digest of the machine's model: different models that share a name are told apart. */
  readonly model: string;
  readonly key: string;
  readonly event: Event<unknown>;
  readonly payload: unknown;
}

/** Runs `execute` at most once for this request's key; a repeat gets the first answer. */
export async function runOnce<C, E extends ErrorInfo>(
  store: ReceiptStore<Step<C, E>>,
  request: KeyedRequest,
  execute: () => Promise<StepAnswer<C, E>>,
  deadline: Deadline,
): Promise<StepAnswer<C, E>> {
  const identity = fingerprint([request.machine, request.model, request.event.name, request.payload ?? null]);
  let running: Promise<StepAnswer<C, E>> | undefined;
  let givenUp = false;
  // A store that asks to run the step after the machine has given up on it is refused:
  // the step would otherwise run out of turn, after later events.
  const runIt = (): Promise<StepAnswer<C, E>> =>
    givenUp ? Promise.resolve(tooLate(request.machine)) : (running ??= execute());
  const stored = await askStore(store, { key: request.key, fingerprint: identity, execute: runIt }, deadline);
  givenUp = true;
  // A store may answer before the step it started has finished; the machine still waits
  // for that step, so no later event can run inside it (one step at a time).
  const ranHere = running === undefined ? undefined : await running;
  if (stored.ok) {
    // This machine ran the step itself: its own answer wins, whatever the store says.
    if (ranHere !== undefined) return ranHere;
    // Anything else ran elsewhere (another copy, an earlier request): a repeat, whatever the store's flag says.
    return replayed(stored.value.result as StepAnswer<C, E>, request.machine);
  }
  const problem = asMachineError(stored.error, request.machine);
  if (ranHere === undefined) return err(problem);
  return withFailure(ranHere, { source: "receipt store", phase: "receipt", error: problem });
}

/** The answer for a store that asks to run a request after the machine gave up waiting for it. */
function tooLate(machine: string): Result<never, FsmError> {
  return fsmError("RECEIPT_STORE_FAILED", "The receipt store asked to run the request too late; it did not run.", {
    machine,
  });
}

/**
 * A stored answer this machine did not run, marked as a repeat (a refusal is returned
 * unchanged). The stored step is read field by field, so a step built from a class (its
 * fields are getters) keeps them all; a field that cannot be read makes the answer
 * RECEIPT_STORE_FAILED.
 */
function replayed<C, E extends ErrorInfo>(answer: StepAnswer<C, E>, machine: string): StepAnswer<C, E> {
  if (!answer.ok) return answer;
  try {
    const {
      machine: name,
      kind,
      event,
      payload,
      from,
      to,
      transition,
      revision,
      ran,
      failures,
      followers,
    } = answer.value;
    const step = { machine: name, kind, event, payload, from, to, transition, revision, ran, failures, followers };
    return Object.freeze(ok(Object.freeze({ ...step, replayed: true })));
  } catch (thrown) {
    return fsmError("RECEIPT_STORE_FAILED", `The receipt store's answer could not be read: ${inWords(thrown)}`, {
      machine,
    });
  }
}

/** The store's error as a library error that names this machine: a receipt code, TIMER_FAILED, or RECEIPT_STORE_FAILED. */
function asMachineError(error: ErrorInfo, machine: string): FsmError {
  // The store's deadline failing to arm is the library's own TIMER_FAILED: it says so as it is.
  if (isFsmError(error) && error.code === "TIMER_FAILED") return fsmError(error.code, error.message, { machine }).error;
  // Otherwise only the receipt codes pass on (runtime/contracts/receipt-store.ts); any other error is a failure.
  const code = receiptCodeOf(error);
  const madeByLibrary = isFsmError(error) && error.code === code;
  const message =
    code === "RECEIPT_STORE_FAILED" && !madeByLibrary
      ? `The receipt store failed: ${messageOf(error)}`
      : messageOf(error);
  return fsmError(code, message, { machine }).error;
}

/** The codes a receipt store may answer with, passed on unchanged (runtime/contracts/receipt-store.ts). */
const RECEIPT_CODES = Object.freeze([
  "IDEMPOTENCY_CONFLICT",
  "RECEIPTS_FULL",
  "RECEIPT_STORE_FAILED",
] as const satisfies readonly FsmErrorCode[]);

/** A store's own error code, read once and safely: one of the receipt codes, or RECEIPT_STORE_FAILED. */
function receiptCodeOf(error: ErrorInfo): (typeof RECEIPT_CODES)[number] {
  try {
    const code: unknown = error.code;
    return RECEIPT_CODES.find((known) => known === code) ?? "RECEIPT_STORE_FAILED";
  } catch {
    return "RECEIPT_STORE_FAILED";
  }
}

/** The same answer, with one more problem listed (a refusal is returned unchanged). */
function withFailure<C, E extends ErrorInfo>(answer: StepAnswer<C, E>, failure: Failure<E>): StepAnswer<C, E> {
  if (!answer.ok) return answer;
  const failures = Object.freeze([...answer.value.failures, Object.freeze(failure)]);
  return Object.freeze(ok(Object.freeze({ ...answer.value, failures })));
}
