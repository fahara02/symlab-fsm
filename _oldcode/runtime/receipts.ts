/**
 * Atomically join one in-flight command, retain its Result, and replay it.
 *
 * key -> absent  -> claim BEFORE execute -> retain Result
 *     -> present + same fingerprint    -> join/replay
 *     -> present + changed fingerprint -> conflict (no execute)
 *
 * A durable adapter must preserve this contract across its own transactions.
 */
import {
  fault,
  success,
  validResult,
  type ErrorInfo,
  type FsmError,
  type Result,
} from "../result.js";
export interface Receipt<T, E extends ErrorInfo> {
  readonly replayed: boolean;
  readonly result: Result<T, E>;
}
export interface ReceiptStore<T, E extends ErrorInfo> {
  run(
    key: string,
    fingerprint: string,
    execute: () => Promise<Result<T, E>>,
  ): Promise<Result<Receipt<T, E>, E | FsmError>>;
}
interface Pending<T, E extends ErrorInfo> {
  readonly fingerprint: string;
  readonly promise: Promise<Result<T, E | FsmError>>;
}
class LocalReceiptStore<T, E extends ErrorInfo> implements ReceiptStore<
  T,
  E | FsmError
> {
  private readonly entries = new Map<string, Pending<T, E>>();
  constructor(private readonly capacity: number) {}
  async run(
    key: string,
    fingerprint: string,
    execute: () => Promise<Result<T, E | FsmError>>,
  ): Promise<Result<Receipt<T, E | FsmError>, E | FsmError>> {
    try {
      if (
        !key.trim() ||
        !Number.isSafeInteger(this.capacity) ||
        this.capacity < 1
      )
        return fault("INVALID_CONFIGURATION");
      const existing = this.entries.get(key);
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          return fault("IDEMPOTENCY_CONFLICT");
        return success({ replayed: true, result: await existing.promise });
      }
      if (this.entries.size >= this.capacity)
        return fault("IDEMPOTENCY_CAPACITY");
      let finish: (result: Result<T, E | FsmError>) => void = () => {};
      const promise = new Promise<Result<T, E | FsmError>>((resolve) => {
        finish = resolve;
      });
      this.entries.set(key, { fingerprint, promise });
      let result: Result<T, E | FsmError>;
      try {
        result = await execute();
        if (!validResult(result)) result = fault("INTERNAL_ERROR");
      } catch {
        result = fault("INTERNAL_ERROR");
      }
      finish(result);
      return success({ replayed: false, result });
    } catch {
      return fault("RECEIPT_STORE_FAILED");
    }
  }
}
export function memoryReceiptStore<T, E extends ErrorInfo = never>(
  capacity = Number.MAX_SAFE_INTEGER,
): ReceiptStore<T, E | FsmError> {
  return new LocalReceiptStore(capacity);
}
