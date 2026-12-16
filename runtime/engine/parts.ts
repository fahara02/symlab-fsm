/**
 * Everything a machine engine is built from, already checked and defaulted by
 * runtime/build/.
 */
import type { Immutable } from "../../core/data/immutable.js";
import type { ErrorInfo } from "../../core/result.js";
import type { State } from "../../model/behaviour.js";
import type { Description } from "../../describe/description.js";
import type { ListenerErrorHandler } from "../contracts/options.js";
import type { ReceiptStore } from "../contracts/receipt-store.js";
import type { Step } from "../contracts/report.js";
import type { Scheduler } from "../contracts/scheduler.js";
import type { Plan } from "./plan.js";
import type { RestoredStart } from "./start-position.js";

/** Everything a machine is built from, already checked by runtime/build/. */
export interface MachineParts<C, E extends ErrorInfo> {
  readonly name: string;
  readonly initial: State<C, E>;
  /** A frozen copy of the starting data. */
  readonly data: Immutable<C>;
  /** The transitions, indexed (runtime/engine/plan.ts); shared by machines built from the same list. */
  readonly plan: Plan<C, E>;
  readonly scheduler: Scheduler;
  readonly timeoutMs: number;
  /** The store for keyed requests; when not given, an in-memory one is made on first use. */
  readonly receipts: ReceiptStore<Step<C, E>> | undefined;
  /** How many events may wait behind a running step before send() refuses with QUEUE_FULL. */
  readonly maxWaiting: number;
  /** Told when a listener throws or rejects. */
  readonly onListenerError: ListenerErrorHandler<C, E> | undefined;
  /** A checked restore point, when picking up a stopped machine. */
  readonly restore?: RestoredStart<C, E>;
  /** Builds the description; called once, the first time `describe()` is asked. */
  readonly describe: () => Description;
}
