/**
 * Old library vs new library, on the same workload, measured the same way.
 *
 *   npm run bench:compare      (from the fsm folder)
 *
 * Workload: the old benchmark's ten-state, forty-rule job pipeline (fixture.ts),
 * written once in each API. Every state has an entry action; every rule checks the
 * counter and the checksum, then adds one to the counter. Retry and Cancel are
 * external transitions (exit and entry), Pulse is internal.
 *
 * Method (the old compare.ts method): parity first (300 deliveries, same state and
 * context after every one), 5,000-delivery warm-up, then 9 samples of 10,000
 * deliveries with the order of the two libraries alternating. Batch averages per delivery.
 */
import { performance } from "node:perf_hooks";
import { arch, cpus, platform } from "node:os";
import * as next from "../../index.js";
import { workflow, workload as oldWorkload } from "./fixture.js";

interface Work {
  count: number;
  checksum: number;
}

/** A machine reduced to what the benchmark needs. */
interface Runner {
  readonly name: string;
  send(index: number): Promise<boolean>;
  observe(): { state: string; count: number; checksum: number };
}

function newWorkflow(): { fsm: next.StateMachine<Work>; events: Map<string, next.Event> } {
  const advance = next.event("Advance");
  const retry = next.event("Retry");
  const pulse = next.event("Pulse");
  const cancel = next.event("Cancel");
  const enter = next.action<Work>("record entry", ({ context }) => {
    context.checksum = (context.checksum + 17) % 65521;
  });
  const names = ["Queued", "Validated", "Reserved", "Prepared", "Running"];
  names.push("Checking", "Persisting", "Notifying", "Archiving", "Complete");
  const states = names.map((name) => next.state<Work>(name, { entry: enter }));
  const record = next.field<Work>("count").add(1);
  // The old rows ask a condition and a guard; the new API has one guard per rule.
  const allowed = next.guard<Work>("counter and checksum valid", ({ context }) => context.count >= 0 && context.checksum >= 0);
  const queued = states[0]!;
  const transitions = states.flatMap((here, index) => [
    next.from(here).on(advance).when(allowed).do(record).to(states[(index + 1) % states.length]!),
    next.from(here).on(retry).when(allowed).do(record).to(here),
    next.from(here).on(pulse).when(allowed).do(record),
    next.from(here).on(cancel).when(allowed).do(record).to(queued),
  ]);
  const created = next.machine<Work>("Job pipeline", { initial: queued, context: { count: 0, checksum: 0 }, transitions });
  if (!created.ok) throw new Error(created.error.message);
  const events = new Map([advance, retry, pulse, cancel].map((trigger) => [trigger.name, trigger] as const));
  return { fsm: created.value, events };
}

// The old fixture's event order, by name.
const order = ["Advance", "Pulse", "Advance", "Retry", "Advance", "Pulse", "Advance", "Advance"];
order.push("Advance", "Retry", "Advance", "Advance", "Advance", "Advance", "Cancel");

async function oldRunner(): Promise<Runner> {
  const created = workflow();
  if (!created.ok) throw new Error(created.error.message);
  const fsm = created.value;
  await fsm.start();
  return {
    name: "old",
    send: async (index) => (await fsm.send(oldWorkload[index % oldWorkload.length]!)).ok,
    observe: () => {
      const shot = fsm.snapshot();
      if (!shot.ok) throw new Error(shot.error.message);
      return { state: shot.value.state.name, count: shot.value.context.count, checksum: shot.value.context.checksum };
    },
  };
}

async function newRunner(): Promise<Runner> {
  const { fsm, events } = newWorkflow();
  const sequence = order.map((name) => events.get(name)!);
  await fsm.start();
  return {
    name: "new",
    send: async (index) => (await fsm.send(sequence[index % sequence.length]!)).ok,
    observe: () => {
      const shot = fsm.snapshot();
      return { state: shot.state.name, count: shot.context.count, checksum: shot.context.checksum };
    },
  };
}

async function parity(old: Runner, fresh: Runner): Promise<void> {
  for (let index = 0; index < 300; index++) {
    if (!(await old.send(index)) || !(await fresh.send(index))) throw new Error(`delivery ${index} was refused`);
    const [a, b] = [old.observe(), fresh.observe()];
    if (a.state !== b.state || a.count !== b.count || a.checksum !== b.checksum) {
      throw new Error(`delivery ${index} differs: old ${JSON.stringify(a)}, new ${JSON.stringify(b)}`);
    }
  }
}

async function run(runner: Runner, deliveries: number): Promise<number> {
  const began = performance.now();
  for (let index = 0; index < deliveries; index++) await runner.send(index);
  return ((performance.now() - began) * 1e6) / deliveries;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

async function main(): Promise<void> {
  await parity(await oldRunner(), await newRunner());
  const runners = [await oldRunner(), await newRunner()];
  for (const runner of runners) await run(runner, 5_000);
  const timings = new Map(runners.map((runner) => [runner.name, [] as number[]]));
  for (let sample = 0; sample < 9; sample++) {
    const turn = sample % 2 === 0 ? runners : [...runners].reverse();
    for (const runner of turn) timings.get(runner.name)!.push(await run(runner, 10_000));
  }
  console.log(`Node ${process.version} · ${platform()} ${arch()} · ${cpus()[0]?.model.trim()}`);
  console.log("Parity: 300 deliveries, same state, count and checksum after each.\n");
  for (const [name, values] of timings) {
    const sorted = [...values].sort((a, b) => a - b);
    console.log(
      `${name.padEnd(4)} median ${(median(values) / 1000).toFixed(2)} µs  min ${(sorted[0]! / 1000).toFixed(2)} µs  max ${(sorted.at(-1)! / 1000).toFixed(2)} µs  per delivery`,
    );
  }
}

await main();
