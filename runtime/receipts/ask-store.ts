/**
 * The one place the library calls a receipt store, which may be your code (once.ts reads
 * the stored step it hands back).
 */
import { err, type ErrorInfo, fsmError, ok, readResult, type Result } from "../../core/result.js";
import { isThenable } from "../../core/support/eventually.js";
import { inWords } from "../../core/support/in-words.js";
import { type Settled, whenSettled } from "../../core/support/settled.js";
import { isObject } from "../../core/support/shape.js";
import type { Receipt, ReceiptStore } from "../contracts/receipt-store.js";
import type { Cancel } from "../contracts/scheduler.js";
import { armDeadline, type Deadline } from "../time/deadline.js";

/** One request for a store: its key, its fingerprint, and the step to run once. */
export interface StoreRequest<T> {
  readonly key: string;
  readonly fingerprint: string;
  readonly execute: () => Promise<Result<T, ErrorInfo>>;
}

/**
 * Asks a store to run a keyed request, waiting no longer than the deadline. A throw, a
 * store that does not answer in time, or an answer that is not a Result holding a
 * Receipt becomes RECEIPT_STORE_FAILED.
 */
export function askStore<T>(
  store: ReceiptStore<T>,
  request: StoreRequest<T>,
  deadline: Deadline,
): Promise<Result<Receipt<T>, ErrorInfo>> {
  return new Promise((resolve) => {
    let stopListening = (): void => undefined;
    const storeDeadline = new StoreDeadline(deadline, (answer) => {
      // Given up on: stop listening, so a store's promise that never settles keeps nothing of this request.
      stopListening();
      resolve(answer);
    });
    // The deadline times the store's own work: it pauses while the store runs our step.
    const execute = (): Promise<Result<T, ErrorInfo>> => {
      storeDeadline.pause();
      const running = request.execute();
      void running.then(
        () => storeDeadline.arm(),
        () => storeDeadline.arm(),
      );
      return running;
    };
    // Without a deadline the store could keep the machine waiting for ever: then it is not asked.
    if (!storeDeadline.arm()) return;
    const answering = runStore(store, { ...request, execute });
    // One subscription per promise (core/support/settled.ts), however many requests share it.
    stopListening = whenSettled(answering, (waited) => {
      storeDeadline.stop();
      resolve(storeAnswerOf<T>(waited));
    });
  });
}

/**
 * The deadline for a store: armed while the store is working, paused while it runs our
 * step, and stopped for good once the store answers. It gives up (once) with
 * RECEIPT_STORE_FAILED when time runs out, or TIMER_FAILED when the clock cannot arm it.
 */
class StoreDeadline {
  readonly #deadline: Deadline;
  readonly #giveUp: (answer: Result<never, ErrorInfo>) => void;
  #cancel: Cancel | undefined;
  #stopped = false;
  /**
   * Which arming is current. A timer from an earlier arming is stale whatever the clock
   * did with it (fired on cancel, or a cancel that threw): it can never expire the store.
   */
  #generation = 0;

  constructor(deadline: Deadline, giveUp: (answer: Result<never, ErrorInfo>) => void) {
    this.#deadline = deadline;
    this.#giveUp = giveUp;
  }

  /** Arms the full deadline (again, after the step ran). False once the store has been given up on. */
  arm(): boolean {
    this.pause();
    if (this.#stopped) return false;
    const late = fsmError(
      "RECEIPT_STORE_FAILED",
      `The receipt store did not answer within ${this.#deadline.ms} ms (it may be waiting for another copy's step).`,
    );
    const mine = ++this.#generation;
    const armed = armDeadline(this.#deadline, () => this.#expire(late, mine), "a receipt store deadline");
    if (armed.ok) this.#cancel = armed.value;
    else this.#expire(err(armed.error), mine);
    return !this.#stopped;
  }

  /** Stops counting for now (the store is running our step). */
  pause(): void {
    this.#generation++;
    const cancel = this.#cancel;
    this.#cancel = undefined;
    cancel?.();
  }

  /** The store answered: the deadline is over for good. */
  stop(): void {
    this.#stopped = true;
    this.pause();
  }

  #expire(answer: Result<never, ErrorInfo>, generation: number): void {
    if (this.#stopped || generation !== this.#generation) return;
    this.stop();
    this.#giveUp(answer);
  }
}

/** Calls the store. A throw becomes a rejected promise, read like any other answer. */
function runStore<T>(store: ReceiptStore<T>, request: StoreRequest<T>): PromiseLike<unknown> {
  try {
    // The store's own promise, as it is: one subscription per promise (core/support/settled.ts).
    const answering: unknown = store.run(request.key, request.fingerprint, request.execute);
    return isThenable(answering) ? answering : Promise.resolve(answering);
  } catch (thrown) {
    return Promise.reject(thrown instanceof Error ? thrown : new Error(inWords(thrown)));
  }
}

/** The store's answer: a Result holding a Receipt, or RECEIPT_STORE_FAILED for anything else (one that cannot even be read included). */
function storeAnswerOf<T>(waited: Settled): Result<Receipt<T>, ErrorInfo> {
  if (waited.kind === "rejected") {
    return fsmError("RECEIPT_STORE_FAILED", `The receipt store failed: ${inWords(waited.reason)}`);
  }
  try {
    return (
      rebuildReceipt<T>(waited.answer) ??
      fsmError("RECEIPT_STORE_FAILED", "The receipt store answered something that is not a Result holding a Receipt.")
    );
  } catch (thrown) {
    return fsmError("RECEIPT_STORE_FAILED", `The receipt store's answer could not be read: ${inWords(thrown)}`);
  }
}

/** The store's answer, read once and rebuilt; undefined when it is not a Result holding a Receipt. */
function rebuildReceipt<T>(value: unknown): Result<Receipt<T>, ErrorInfo> | undefined {
  const answer = readResult(value);
  if (answer === undefined || !answer.ok) return answer;
  const receipt = answer.value;
  if (!isObject(receipt)) return undefined;
  const replayed: unknown = receipt.replayed;
  const result = readResult(receipt.result);
  if (typeof replayed !== "boolean" || result === undefined) return undefined;
  return ok({ replayed, result: result as Result<T, ErrorInfo> });
}
