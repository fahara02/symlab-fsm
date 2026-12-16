/**
 * Which failures are a plain "no" for an event nobody waits for (a time event or raised
 * event), and so are not listed on the next step.
 */
import { type ErrorInfo, type FsmErrorCode, isFsmError } from "../../core/result.js";

/** The answers that are a plain "no" for an event nobody waits for, not a failure to list. */
const REFUSAL_CODES = Object.freeze([
  "NO_TRANSITION",
  "GUARD_REJECTED",
  "FINAL_STATE",
  "STOPPED",
] as const satisfies readonly FsmErrorCode[]);

/**
 * A plain "no" for an event nobody waits for: no transition, a guard said no, or the
 * machine has ended or stopped (an event raised on the step into a final state).
 */
export function isRefusal(error: ErrorInfo): boolean {
  return isFsmError(error) && (REFUSAL_CODES as readonly FsmErrorCode[]).includes(error.code);
}
