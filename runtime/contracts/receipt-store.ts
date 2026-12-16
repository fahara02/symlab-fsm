/**
 * The contract of a receipt store: where the answers of keyed requests are kept
 * (README section 8 explains keyed requests).
 *
 *   first time        claim the key -> run the request -> keep the answer
 *   same request      wait for the first answer (even while it is still running) -> replay it
 *   different data    IDEMPOTENCY_CONFLICT; nothing runs
 *   refused request   forget the claim, so the request can be tried again
 *
 * Claiming and running happen in one call, `run`, so they cannot be pulled apart: that
 * is what makes a store shared by several copies of a machine safe. For a database,
 * insert the key with a unique constraint (that insert is the claim), run `execute`,
 * then save the answer.
 *
 * A Step holds definitions, not plain data: a store shared across processes keeps what
 * it needs to rebuild an equal Step (names and data) from the model.
 *
 * A store may answer IDEMPOTENCY_CONFLICT, RECEIPTS_FULL or RECEIPT_STORE_FAILED: these
 * keep their code and reach the caller as the library's own error, naming the machine.
 * Any other error becomes RECEIPT_STORE_FAILED.
 */
import type { ErrorInfo, Result } from "../../core/result.js";

/** What a store reports about a keyed request. */
export interface Receipt<T> {
  /**
   * True when the answer is the one kept from an earlier request with this key. The machine
   * does not rely on it: an answer it did not run itself is always a repeat.
   */
  readonly replayed: boolean;
  readonly result: Result<T, ErrorInfo>;
}

/** Where the answers of keyed requests are kept: one atomic `run` per key. */
export interface ReceiptStore<T> {
  /**
   * Runs `execute` at most once for `key`, atomically. The fingerprint identifies the
   * request (machine, model, event and data): the same key with another fingerprint is
   * IDEMPOTENCY_CONFLICT. Only successful answers are kept. A refusal is
   * IDEMPOTENCY_CONFLICT, RECEIPTS_FULL or RECEIPT_STORE_FAILED (the code is kept, the
   * machine named); any other error reaches the caller as RECEIPT_STORE_FAILED.
   */
  run(key: string, fingerprint: string, execute: () => Promise<Result<T, ErrorInfo>>): Promise<Result<Receipt<T>>>;
}
