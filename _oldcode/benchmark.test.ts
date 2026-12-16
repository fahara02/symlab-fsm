/** Clock-controlled measurements check the protocol, not host-dependent speed thresholds. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  benchmark,
  success,
  failure,
  controlEvent,
  state,
  condition,
  guard,
  transitionTable,
  stateMachine,
  type Result,
  type ErrorInfo,
} from "./index.js";
function value<T, E extends ErrorInfo>(result: Result<T, E>): T {
  if (!result.ok) assert.fail(result.error.code);
  return result.value;
}
test("benchmark excludes setup/warmup and calculates nearest-rank percentiles", async () => {
  const clock = [10, 11, 20, 23, 30, 35, 40, 47],
    order: string[] = [];
  const result = value(
    await benchmark(
      async ({ phase, iteration }) => {
        await Promise.resolve();
        order.push(phase + iteration);
        return success(undefined);
      },
      {
        iterations: 4,
        warmup: 2,
        now: () => clock.shift()!,
        setup: ({ phase, iteration }) => {
          order.push("setup-" + phase + iteration);
          return success(undefined);
        },
      },
    ),
  );
  assert.deepEqual(result.samplesMs, [1, 3, 5, 7]);
  assert.equal(result.totalMs, 16);
  assert.equal(result.meanMs, 4);
  assert.equal(result.p50Ms, 3);
  assert.equal(result.p95Ms, 7);
  assert.equal(result.iterationsPerSecond, 250);
  assert.equal(order.length, 12);
});
test("benchmark preserves domain failure and returns typed failures for clocks and thrown tests", async () => {
  assert.equal(
    (await benchmark(() => success(undefined), { iterations: 0 })).error?.code,
    "INVALID_BENCHMARK",
  );
  const backwards = [3, 1];
  assert.equal(
    (
      await benchmark(() => success(undefined), {
        iterations: 1,
        now: () => backwards.shift()!,
      })
    ).error?.code,
    "INVALID_BENCHMARK",
  );
  const failed = await benchmark(
    () =>
      failure({
        code: "ASSERTION_FAILED",
        message: "Expected result",
        expected: 42,
      }),
    { iterations: 1 },
  );
  assert.equal(failed.error?.code, "ASSERTION_FAILED");
  if (!failed.ok && failed.error.code === "ASSERTION_FAILED")
    assert.equal(failed.error.expected, 42);
  assert.equal(
    (
      await benchmark(
        async () => {
          throw new Error("External scenario failure");
        },
        { iterations: 1 },
      )
    ).error?.code,
    "BENCHMARK_FAILED",
  );
  assert.equal(
    value(
      await benchmark(() => success(undefined), {
        iterations: 1,
        now: () => 0,
      }),
    ).iterationsPerSecond,
    null,
  );
});
test("machine benchmarks an event cycle without a test callback", async () => {
  const next = controlEvent("Next"),
    first = state("First"),
    second = state("Second"),
    always = condition("Always"),
    allowed = guard("Allowed");
  const table = transitionTable("Cycle", [
    [first, next, always, allowed, second, []],
    [second, next, always, allowed, first, []],
  ]);
  const machine = value(
    stateMachine("Cycle", { initial: first, table, context: {} }),
  );
  value(await machine.start());
  assert.equal(
    value(await machine.benchmark([next, next], { iterations: 3, warmup: 1 }))
      .iterations,
    3,
  );
  assert.equal(value(machine.snapshot()).state, first);
});
