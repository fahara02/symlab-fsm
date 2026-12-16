/**
 * Real Node measurements: parity first, warm up, alternate order, retain samples.
 * The switch shares all runtime semantics; this isolates current-state routing.
 * It does not compare a full async engine with an unguarded synchronous assignment.
 */
import { performance } from "node:perf_hooks";
import { cpus, platform, arch } from "node:os";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { switchWorkflow } from "./switch.js";
import { workflow, workload, type Work } from "./fixture.js";
import {
  success,
  type Result,
  type FsmError,
  type StateMachine,
} from "../index.js";
export async function parity(): Promise<Result<void>> {
  const indexed = workflow(),
    switched = switchWorkflow();
  if (!indexed.ok) return indexed;
  if (!switched.ok) return switched;
  await indexed.value.start();
  await switched.value.start();
  for (let iteration = 0; iteration < 20; iteration++)
    for (const event of workload) {
      const a = await indexed.value.send(event, undefined, {
          reportActions: true,
        }),
        b = await switched.value.send(event, undefined, {
          reportActions: true,
        });
      if (!a.ok) return a;
      if (!b.ok) return b;
      const x = indexed.value.snapshot(),
        y = switched.value.snapshot();
      if (!x.ok) return x;
      if (!y.ok) return y;
      if (
        a.value.to !== b.value.to ||
        a.value.actions.length !== b.value.actions.length ||
        x.value.context.count !== y.value.context.count ||
        x.value.context.checksum !== y.value.context.checksum ||
        a.value.actions.some(
          (report, index) =>
            report.action !== b.value.actions[index]?.action ||
            report.phase !== b.value.actions[index]?.phase ||
            report.result.ok !== b.value.actions[index]?.result.ok,
        )
      )
        return {
          ok: false,
          value: null,
          error: {
            source: "fsm",
            code: "BENCHMARK_FAILED",
            message: "Switch and indexed traces differ.",
          },
          trace: [],
        };
    }
  await indexed.value.stop();
  await switched.value.stop();
  return success(undefined);
}
type Runner =
  | StateMachine<Work>
  | Extract<ReturnType<typeof switchWorkflow>, { ok: true }>["value"];
async function run(machine: Runner, count: number): Promise<Result<number>> {
  const begin = performance.now();
  for (let index = 0; index < count; index++) {
    const result = await machine.send(workload[index % workload.length]!);
    if (!result.ok) return result;
  }
  return success(((performance.now() - begin) * 1e6) / count);
}
export async function compare(): Promise<Result<object>> {
  const verified = await parity();
  if (!verified.ok) return verified;
  const indexed = workflow(),
    switched = workflow(true),
    independent = switchWorkflow();
  if (!indexed.ok) return indexed;
  if (!switched.ok) return switched;
  if (!independent.ok) return independent;
  await indexed.value.start();
  await switched.value.start();
  await independent.value.start();
  const operations = 10000,
    samples = 9,
    warmup = 5000;
  for (const runner of [indexed.value, switched.value, independent.value]) {
    const warmed = await run(runner, warmup);
    if (!warmed.ok) return warmed;
  }
  const runners = {
    indexed: indexed.value,
    switchRouting: switched.value,
    independentSwitch: independent.value,
  };
  const timings = {
    indexed: [] as number[],
    switchRouting: [] as number[],
    independentSwitch: [] as number[],
  };
  for (let sample = 0; sample < samples; sample++) {
    const names = ["indexed", "switchRouting", "independentSwitch"] as const;
    const order = [...names.slice(sample % 3), ...names.slice(0, sample % 3)];
    for (const name of order) {
      const result = await run(runners[name], operations);
      if (!result.ok) return result;
      timings[name].push(result.value);
    }
  }
  const latency = {
    indexed: [] as number[],
    switchRouting: [] as number[],
    independentSwitch: [] as number[],
  };
  for (let index = 0; index < 2000; index++)
    for (const name of [
      "indexed",
      "switchRouting",
      "independentSwitch",
    ] as const) {
      const begin = performance.now();
      const result = await runners[name].send(
        workload[index % workload.length]!,
      );
      if (!result.ok) return result;
      latency[name].push((performance.now() - begin) * 1e6);
    }
  await indexed.value.stop();
  await switched.value.stop();
  await independent.value.stop();
  const summarize = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return {
      medianNs: Math.round(sorted[Math.floor(sorted.length / 2)]!),
      p95Ns: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]!),
      minNs: Math.round(sorted[0]!),
      samplesNs: values.map(Math.round),
    };
  };
  return success({
    date: new Date().toISOString(),
    node: process.version,
    platform: platform(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    states: 10,
    rows: 40,
    outgoingPerState: 4,
    operationsPerSample: operations,
    samples,
    warmup,
    comparison:
      "Map vs switch routing with identical engine; independent switch implements FIFO/conditions/guards/effects, omitting unused general features.",
    parityDeliveries: 20 * workload.length,
    batchAverage: {
      indexed: summarize(timings.indexed),
      switchRouting: summarize(timings.switchRouting),
      independentSwitch: summarize(timings.independentSwitch),
    },
    individualDispatch: {
      sampleCount: 2000,
      includesClockOverhead: true,
      indexed: summarize(latency.indexed),
      switchRouting: summarize(latency.switchRouting),
      independentSwitch: summarize(latency.independentSwitch),
    },
  });
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const result = await compare();
  if (result.ok && process.argv[2])
    await writeFile(
      resolve(process.argv[2]),
      JSON.stringify(result.value, null, 2) + "\n",
    );
  console.log(
    JSON.stringify(result, (key, value) =>
      key === "samplesNs" ? undefined : value,
    ),
  );
  if (!result.ok) process.exitCode = 1;
}
