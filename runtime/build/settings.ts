/**
 * The settings every machine shares: its clock (default: the real clock), its timeout
 * (default: 30 s) and its receipt store (default: none until a keyed request needs one;
 * the machine then makes an in-memory store).
 */
import type { ErrorInfo } from "../../core/result.js";
import { MAX_DELAY_MS } from "../../core/support/delay.js";
import { hasMethod } from "../../core/support/shape.js";
import type { CommonOptions } from "../contracts/options.js";
import type { ReceiptStore } from "../contracts/receipt-store.js";
import type { Step } from "../contracts/report.js";
import { realClock } from "../time/real-clock.js";
import type { MachineParts } from "../engine/parts.js";

/** The settings every machine shares, with the clock and timeout defaults filled in. */
export type Settings<C, E extends ErrorInfo> = Pick<
  MachineParts<C, E>,
  "scheduler" | "timeoutMs" | "receipts" | "maxWaiting" | "onListenerError"
>;

/** How long a guard or action may take when `timeoutMs` is not given. */
const DEFAULT_TIMEOUT_MS = 30_000; // constant: the library default, overridden by timeoutMs

/** The settings given, with a default for each one left out. */
export function settingsOf<C, E extends ErrorInfo>(options: CommonOptions<C, E>): Settings<C, E> {
  return {
    scheduler: options.scheduler ?? realClock,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    receipts: options.receipts as ReceiptStore<Step<C, E>> | undefined,
    maxWaiting: options.maxWaiting ?? Infinity,
    onListenerError: options.onListenerError,
  };
}

/** Everything wrong with the settings: a clock without schedule(), a timeout of 0... */
export function settingProblems<C, E extends ErrorInfo>({
  scheduler,
  timeoutMs,
  receipts,
  maxWaiting,
  onListenerError,
}: Settings<C, E>): string[] {
  const problems: string[] = [];
  if (!hasMethod(scheduler, "schedule")) problems.push("`scheduler` needs a schedule() method.");
  const timeout = timeoutProblem(timeoutMs);
  if (timeout) problems.push(timeout);
  if (receipts !== undefined && !hasMethod(receipts, "run")) problems.push("`receipts` needs a run() method.");
  const waitLimit = maxWaitingProblem(maxWaiting);
  if (waitLimit) problems.push(waitLimit);
  if (onListenerError !== undefined && typeof onListenerError !== "function") {
    problems.push("`onListenerError` must be a function.");
  }
  return problems;
}

function timeoutProblem(timeoutMs: number): string | null {
  if (timeoutMs === Infinity) return null;
  if (typeof timeoutMs === "number" && timeoutMs > 0 && timeoutMs <= MAX_DELAY_MS) return null;
  return `\`timeoutMs\` must be more than 0 and at most ${MAX_DELAY_MS} ms (or Infinity).`;
}

function maxWaitingProblem(maxWaiting: number): string | null {
  if (maxWaiting === Infinity) return null;
  if (Number.isSafeInteger(maxWaiting) && maxWaiting >= 0) return null;
  return "`maxWaiting` must be a whole number of events (0 or more), or Infinity.";
}
