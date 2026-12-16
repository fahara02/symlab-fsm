/**
 * What building answers: the machine, or one INVALID_DEFINITION listing every mistake.
 * A builder runs inside `buildSafely`, so even a hostile definition cannot make it throw.
 */
import { type ErrorInfo, type FsmError, fsmError, type Result } from "../../core/result.js";
import { inWords } from "../../core/support/in-words.js";
import type { StateMachine } from "../contracts/state-machine.js";

/** What `machine()` and `follower()` answer: the machine, or every mistake found. */
export type BuildResult<C, E extends ErrorInfo> = Result<StateMachine<C, E>, FsmError>;

/** Runs a builder; anything it throws (a hostile Proxy as options...) becomes INVALID_DEFINITION. */
export function buildSafely<C, E extends ErrorInfo>(name: string, build: () => BuildResult<C, E>): BuildResult<C, E> {
  try {
    return build();
  } catch (thrown) {
    return invalidDefinition(name, [`The definition could not be read (${inWords(thrown)}).`]);
  }
}

/** The INVALID_DEFINITION error, listing every problem found. */
export function invalidDefinition(name: string, problems: readonly string[]): Result<never, FsmError> {
  const label = typeof name === "string" && name !== "" ? name : "(unnamed)";
  return fsmError("INVALID_DEFINITION", `Machine "${label}" is not valid: ${problems.join(" ")}`, { machine: label });
}
