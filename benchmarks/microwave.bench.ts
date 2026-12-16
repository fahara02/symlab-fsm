/**
 * How fast is a step? Times the microwave (controller and its following display).
 *
 *   npm run bench
 *
 * Four workloads: internal transitions (+30 s, then clear), external transitions with
 * exit and entry (open and close the door), refusals (Start with the door open), and
 * power cycling. Each event also moves or updates the display, so a step here is two
 * machines' work. The hardware does nothing, so the numbers are the library's own cost.
 * Method: benchmarks/measure.ts (warm-up, interleaved samples, median and minimum).
 */
import { type Event, manualClock } from "../index.js";
import { addTime, closeDoor, createMicrowave, cyclePower, openDoor, start, stop } from "../example/microwave.js";
import { silentHardware } from "./hardware.js";
import { measure, type Workload } from "./measure.js";

const cycles: readonly (readonly [string, readonly Event[]])[] = [
  ["internal transitions (+30 s, then clear)", [addTime, stop]],
  ["external transitions (open, close door)", [openDoor, closeDoor]],
  ["refusals (Start while the door is open)", [openDoor, start, start, closeDoor]],
  ["power cycling", [cyclePower]],
];

/** A workload that sends its events, in a cycle, to its own started microwave. */
async function workload(name: string, events: readonly Event[]): Promise<Workload> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  await oven.start();
  let next = 0;
  return {
    name,
    run: async (count) => {
      for (let sent = 0; sent < count; sent++) {
        const event = events[next++ % events.length];
        if (event) await oven.send(event);
      }
    },
  };
}

const workloads = await Promise.all(cycles.map(([name, events]) => workload(name, events)));
const timings = await measure(workloads, { warmup: 20_000, samples: 9, perSample: 20_000 });
console.log(`Node ${process.version} · ${process.platform} ${process.arch}   (µs per event)\n`);
console.log(`${"workload".padEnd(44)} ${"median".padStart(8)} ${"min".padStart(8)}`);
for (const [name, timing] of timings) {
  console.log(`${name.padEnd(44)} ${timing.median.toFixed(2).padStart(8)} ${timing.min.toFixed(2).padStart(8)}`);
}
