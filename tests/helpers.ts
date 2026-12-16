/**
 * Test helpers: a journal of what ran, assertions that unwrap Results, and waits for
 * promises and a manual clock.
 *
 *   const journal = recorder();
 *   const heaterOn = journal.step("heater on");      // an action that writes "heater on"
 *   ...
 *   assert.deepEqual(journal.lines, ["exit idle", "start beep", "heater on"]);
 */
import assert from "node:assert/strict";
import type { ActionHandler, ErrorInfo, ManualClock, Result } from "../index.js";

/** A journal of what ran, in order, and actions that write to it. */
export interface Recorder {
  readonly lines: string[];
  /** An action that records `line` when it runs. */
  step<C>(line: string): ActionHandler<C>;
  clear(): void;
}

/** A new, empty journal. */
export function recorder(): Recorder {
  const lines: string[] = [];
  return {
    lines,
    step: (line) => () => {
      lines.push(line);
    },
    clear: () => lines.splice(0, lines.length),
  };
}

/** Unwraps a successful Result, failing the test with the error message otherwise. */
export function expectOk<T, E extends ErrorInfo>(result: Result<T, E>): T {
  if (!result.ok) assert.fail(`Expected success, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

/** Returns the error of a failed Result, failing the test if it succeeded. */
export function expectError<T, E extends ErrorInfo>(result: Result<T, E>): E {
  if (result.ok) assert.fail("Expected a failure, but the operation succeeded.");
  return result.error;
}

/** Lets pending promise callbacks run. */
export function flushPromises(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Moves a manual clock forward, then lets the machine finish the steps the clock queued. */
export async function wait(clock: ManualClock, ms: number): Promise<void> {
  clock.advance(ms);
  await flushPromises();
}
