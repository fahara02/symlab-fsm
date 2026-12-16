/**
 * Measuring time fairly on a busy computer.
 *
 *   warm up -> several samples, workloads interleaved -> median and minimum per workload
 *
 * Warming up lets the JavaScript engine compile the hot paths first. Interleaving
 * spreads background load evenly over the workloads. The median is the typical cost;
 * the minimum is the cost with the least interference, the steadiest number to compare.
 */
export interface Timing {
  readonly median: number;
  readonly min: number;
}

/** Something to time: `run(count)` does `count` operations and returns when they are done. */
export interface Workload {
  readonly name: string;
  run(count: number): Promise<void>;
}

/** How a measurement runs: warm-up operations, number of samples, operations per sample. */
export interface Plan {
  readonly warmup: number;
  readonly samples: number;
  readonly perSample: number;
}

/** Microseconds per operation for each workload: warmed up, sampled in turns. */
export async function measure(workloads: readonly Workload[], plan: Plan): Promise<Map<string, Timing>> {
  for (const workload of workloads) await workload.run(plan.warmup);
  const samples = new Map(workloads.map((workload) => [workload, [] as number[]]));
  for (let round = 0; round < plan.samples; round++) {
    for (const workload of rotate(workloads, round)) {
      const began = performance.now();
      await workload.run(plan.perSample);
      samples.get(workload)?.push(((performance.now() - began) * 1000) / plan.perSample);
    }
  }
  return new Map([...samples].map(([workload, values]) => [workload.name, summarise(values)]));
}

function rotate<T>(items: readonly T[], by: number): readonly T[] {
  const shift = by % items.length;
  return [...items.slice(shift), ...items.slice(0, shift)];
}

function summarise(values: readonly number[]): Timing {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)] ?? Number.NaN, min: sorted[0] ?? Number.NaN };
}
