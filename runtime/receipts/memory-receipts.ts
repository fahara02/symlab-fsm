/**
 * The built-in receipt store: in memory, for one process, with a fixed capacity.
 *
 * It claims a key before running, so a duplicate that arrives while the first is still
 * running waits for the same answer. Refused requests and failed steps are not kept,
 * and a store whose clock cannot be read refuses before anything runs. With a keep
 * time, the oldest kept answer claimed longer ago than that makes room.
 */
import { type ErrorInfo, type FsmError, fsmError, ok, type Result } from "../../core/result.js";
import { inWords } from "../../core/support/in-words.js";
import type { Positive } from "../../core/support/positive.js";
import type { Receipt, ReceiptStore } from "../contracts/receipt-store.js";

/** How long an in-memory store keeps answers, and the clock it reads (for tests). */
export interface KeepOptions {
  /** Answers claimed longer ago than this may be forgotten to make room. Default: kept for ever (a full store refuses). */
  readonly keepForMs?: number;
  /** The time now, in ms. Default: `Date.now`. */
  readonly now?: () => number;
}

/** A store's settings as read: the keep time and clock, or why the options could not be read. */
interface StoreSettings {
  readonly keepForMs: unknown;
  readonly now: unknown;
  readonly unreadable: string | null;
}

/** A key that has been claimed: its request, when it came in, and its answer (which may still be on its way). */
interface Claim<T> {
  readonly fingerprint: string;
  readonly claimedAt: number;
  readonly answer: Promise<Result<T, ErrorInfo>>;
  /** True once the step succeeded and its answer is kept; only a kept answer may be forgotten. */
  kept: boolean;
}

/** How many receipts an in-memory store holds when not told otherwise. */
const DEFAULT_CAPACITY = 10_000; // constant: the library default, overridden by the capacity argument

/** An in-memory store holding at most `capacity` receipts, for one process. */
export function memoryReceipts<T, const N extends number = typeof DEFAULT_CAPACITY>(
  capacity: Positive<N> = DEFAULT_CAPACITY as Positive<N>,
  options: KeepOptions | null = {},
): ReceiptStore<T> {
  const claims = new Claims<T>(capacity, readKeepOptions(options));
  const store: ReceiptStore<T> = { run: (key, fingerprint, execute) => claims.run(key, fingerprint, execute) };
  return Object.freeze(store);
}

/** How long the store a machine makes for itself keeps answers before it may forget them: a day. */
const DEFAULT_KEEP_MS = 86_400_000; // constant: the keep time of the store a machine makes for itself

/**
 * The store a machine makes for itself on its first keyed request: the default capacity,
 * answers kept a day. Past 10 000 in one day, RECEIPTS_FULL; then room is made again.
 */
export function defaultReceipts<T>(): ReceiptStore<T> {
  return memoryReceipts<T>(DEFAULT_CAPACITY, { keepForMs: DEFAULT_KEEP_MS });
}

/**
 * The keep time and clock, read safely: options that throw when read become settings the
 * store refuses (with the reason), never a throw from `memoryReceipts`.
 */
function readKeepOptions(options: KeepOptions | null | undefined): StoreSettings {
  try {
    const { keepForMs = Infinity, now = (): number => Date.now() } = options ?? {};
    return { keepForMs, now, unreadable: null };
  } catch (thrown) {
    return { keepForMs: undefined, now: undefined, unreadable: inWords(thrown) };
  }
}

/**
 * The claimed keys of one store, oldest claim first (a Map keeps the order keys were
 * added), and the rules for keeping and forgetting them.
 */
class Claims<T> {
  readonly #claims = new Map<string, Claim<T>>();
  readonly #capacity: number;
  readonly #keepForMs: number;
  readonly #now: () => number;
  /** Checked once: a store that cannot work refuses every request with the reason. */
  readonly #unusable: Result<never, FsmError> | null;

  constructor(capacity: unknown, settings: StoreSettings) {
    this.#capacity = capacity as number;
    this.#keepForMs = settings.keepForMs as number;
    this.#now = settings.now as () => number;
    this.#unusable = storeSettingProblem(capacity, settings);
  }

  /** The store's one atomic call: replay, refuse, or claim the key and run the step. */
  async run(
    key: string,
    fingerprint: string,
    execute: () => Promise<Result<T, ErrorInfo>>,
  ): Promise<Result<Receipt<T>>> {
    if (this.#unusable) return this.#unusable;
    const earlier = this.#claims.get(key);
    if (earlier) return earlier.fingerprint === fingerprint ? replay(earlier) : conflict(key);
    // The clock is read before anything runs: a store that cannot tell the time refuses,
    // rather than run a step whose answer it could not keep (which would let it run twice).
    const at = this.#time();
    if (at === undefined) return unreadableClock();
    if (this.#claims.size >= this.#capacity && !this.#forgetOldest(at)) return full(this.#capacity);
    // The claim is recorded before the step runs (it starts one microtask later): the step's
    // own actions and listeners may send the same key to another copy, which must find it.
    const claim: Claim<T> = { fingerprint, claimedAt: at, answer: Promise.resolve().then(execute), kept: false };
    this.#claims.set(key, claim);
    return ok({ replayed: false, result: await this.#awaitStep(key, claim) });
  }

  /** The store's clock, read safely: undefined when it throws or answers something that is not a time. */
  #time(): number | undefined {
    try {
      const at = this.#now();
      return Number.isFinite(at) ? at : undefined;
    } catch {
      return undefined;
    }
  }

  /** Forgets the oldest kept answer claimed longer ago than the keep time; false when none is that old. */
  #forgetOldest(at: number): boolean {
    for (const [key, claim] of this.#claims) {
      // Claims are kept in the order they came in: once one is too young, so are the rest.
      if (at - claim.claimedAt < this.#keepForMs) return false;
      if (claim.kept) return this.#claims.delete(key);
    }
    return false;
  }

  /** Waits for a claimed step. A step that failed (or rejected) gives its key back; a success is kept. */
  async #awaitStep(key: string, claim: Claim<T>): Promise<Result<T, ErrorInfo>> {
    let result: Result<T, ErrorInfo>;
    try {
      result = await claim.answer;
    } catch (thrown) {
      this.#claims.delete(key);
      throw thrown;
    }
    if (result.ok) claim.kept = true;
    else this.#claims.delete(key);
    return result;
  }
}

/** Why a store with these settings cannot work, if it cannot. */
function storeSettingProblem(
  capacity: unknown,
  { keepForMs, now, unreadable }: StoreSettings,
): Result<never, FsmError> | null {
  if (unreadable !== null) {
    return fsmError("RECEIPT_STORE_FAILED", `A receipt store's options could not be read (${unreadable}).`);
  }
  if (!Number.isSafeInteger(capacity) || (capacity as number) < 1) {
    return fsmError(
      "RECEIPT_STORE_FAILED",
      `A receipt store needs room for at least 1 receipt, not ${inWords(capacity)}.`,
    );
  }
  if (typeof keepForMs !== "number" || !(keepForMs >= 0)) {
    return fsmError(
      "RECEIPT_STORE_FAILED",
      `A receipt store's keep time must be 0 ms or more, not ${inWords(keepForMs)}.`,
    );
  }
  if (typeof now !== "function") return fsmError("RECEIPT_STORE_FAILED", "A receipt store's `now` must be a function.");
  return null;
}

async function replay<T>(earlier: Claim<T>): Promise<Result<Receipt<T>>> {
  return ok({ replayed: true, result: await earlier.answer });
}

function conflict(key: string): Result<never, FsmError> {
  return fsmError("IDEMPOTENCY_CONFLICT", `Key "${key}" was already used for a different request.`);
}

function unreadableClock(): Result<never, FsmError> {
  return fsmError("RECEIPT_STORE_FAILED", "The receipt store could not read its clock, so the request did not run.");
}

function full(capacity: number): Result<never, FsmError> {
  return fsmError(
    "RECEIPTS_FULL",
    `The receipt store is full (${capacity} ${capacity === 1 ? "receipt" : "receipts"}).`,
  );
}
