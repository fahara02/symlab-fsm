/**
 * Setup / warm-up are outside timing. A measured case includes its awaited work.
 *
 * setup -> [clock -> await given test -> clock] -> validated samples -> percentiles
 *                           failure -------------------------------> typed Result
 */
import {
  fault,
  success,
  traced,
  validResult,
  type ErrorInfo,
  type FsmError,
  type Result,
} from "./result.js";
import type { MaybePromise, Value } from "./definitions/data.js";
export interface BenchmarkSample {
  readonly iteration: number;
  readonly phase: "warmup" | "sample";
}
export type BenchmarkTest<E extends ErrorInfo = never> = (
  sample: BenchmarkSample,
) => MaybePromise<Result<Value, E | FsmError>>;
export interface BenchmarkOptions<E extends ErrorInfo = never> {
  readonly iterations: number;
  readonly warmup?: number;
  readonly setup?: BenchmarkTest<E>;
  readonly now?: () => number;
}
export interface BenchmarkResult {
  readonly iterations: number;
  readonly warmup: number;
  readonly totalMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly iterationsPerSecond: number | null;
  readonly samplesMs: readonly number[];
}
export async function benchmark<E extends ErrorInfo = never>(
  test: BenchmarkTest<E>,
  options: BenchmarkOptions<E>,
): Promise<Result<BenchmarkResult, E | FsmError>> {
  try {
    const warmup = options.warmup ?? 0;
    if (
      typeof test !== "function" ||
      !Number.isSafeInteger(options.iterations) ||
      options.iterations < 1 ||
      !Number.isSafeInteger(warmup) ||
      warmup < 0
    )
      return fault("INVALID_BENCHMARK", { phase: "benchmark" });
    const now = options.now ?? (() => performance.now()),
      samples: number[] = [];
    for (const phase of ["warmup", "sample"] as const) {
      const count = phase === "warmup" ? warmup : options.iterations;
      for (let iteration = 0; iteration < count; iteration++) {
        const sample = { iteration, phase };
        if (options.setup) {
          const setup = await options.setup(sample);
          if (!validResult(setup))
            return fault("INVALID_CALLBACK_RESULT", {
              phase: "benchmark",
              index: iteration,
            });
          if (!setup.ok)
            return traced(setup, { phase: "benchmark", index: iteration });
        }
        const before = phase === "sample" ? now() : 0;
        const result = await test(sample);
        const after = phase === "sample" ? now() : 0;
        if (!validResult(result))
          return fault("INVALID_CALLBACK_RESULT", {
            phase: "benchmark",
            index: iteration,
          });
        if (!result.ok)
          return traced(result, { phase: "benchmark", index: iteration });
        if (phase === "sample") {
          if (
            !Number.isFinite(before) ||
            !Number.isFinite(after) ||
            before < 0 ||
            after < before
          )
            return fault("INVALID_BENCHMARK", {
              phase: "benchmark",
              index: iteration,
            });
          samples.push(after - before);
        }
      }
    }
    const sorted = [...samples].sort((a, b) => a - b),
      totalMs = samples.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(totalMs))
      return fault("INVALID_BENCHMARK", { phase: "benchmark" });
    const percentile = (fraction: number) =>
      sorted[Math.ceil(sorted.length * fraction) - 1]!;
    return success(
      Object.freeze({
        iterations: samples.length,
        warmup,
        totalMs,
        minMs: sorted[0]!,
        maxMs: sorted[sorted.length - 1]!,
        meanMs: totalMs / samples.length,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        p99Ms: percentile(0.99),
        iterationsPerSecond:
          totalMs === 0 ? null : (samples.length * 1000) / totalMs,
        samplesMs: Object.freeze(samples),
      }),
    );
  } catch {
    return fault("BENCHMARK_FAILED", { phase: "benchmark" });
  }
}
