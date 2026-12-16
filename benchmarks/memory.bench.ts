/**
 * How much memory does a machine take, and does a long run leak?
 *
 *   npm run bench:memory      (runs Node with --expose-gc, so the heap can be measured exactly)
 *
 * 1. Footprint: what one more machine costs when the model is shared (a server defines
 *    its model once and runs many machines from it), and what a microwave costs when
 *    its whole model is built again each time (createMicrowave binds it to hardware).
 * 2. Steady state: sends one million events to one microwave (time events armed and
 *    cancelled, the display following, a listener) and reports how the heap changed.
 *    A leak would show here as growth that rises with the number of events.
 * 3. Bursts: many events sent at once (a real backlog), then all answered. Once the
 *    backlog is done, every byte it used must be released.
 * 4. Listeners: subscribing and unsubscribing many times must leave nothing behind.
 * 4b. Timeouts: an action that keeps returning one promise that never settles, timed out
 *    each time, must not leave something behind per call.
 * 4c. Async timeouts: async actions stuck on a promise, each timed out. Once that promise
 *    is gone, every byte the waits used must be released.
 * 4d. Ticks during a hung step: an `every` event keeps falling due while its step hangs.
 *    The firings are counted, not queued, so the heap must not grow with them.
 * 4e. Followers made and stopped: a follower that stops leaves the machine it follows,
 *    so views made on the fly and closed again leave nothing behind.
 * 4f. Unsubscribing: a listener is let go at once, even while the machine sits idle.
 * 4g-4i. One shared promise that never settles, returned again and again by a guard
 *    asked through not(), by a listener, and by a receipt store: one subscription per
 *    promise, so the heap must not grow with the number of calls.
 * 4j. The same for promises that are not built-in ones from this realm (a Promise
 *    subclass, another realm's promise, a plain thenable), through every path that waits
 *    on outside promises: an action, a guard, not(), a store and a listener.
 * 5. Receipts: the memory a kept answer of a keyed request takes. The in-memory store
 *    keeps every answer (up to its capacity) on purpose: that is storage, not a leak.
 *
 * Steps 2, 3, 4 and 4b-4j are leak checks: more than LEAK_LIMIT_BYTES of growth fails the run,
 * and `npm run check` runs this file. No leak is acceptable.
 */
import { runInNewContext } from "node:vm";
import {
  event,
  type Event,
  every,
  follower,
  from,
  guard,
  machine,
  manualClock,
  not,
  type OpenState,
  type ReceiptStore,
  state,
  type Step,
  type Transition,
} from "../index.js";
import { addTime, closeDoor, createMicrowave, openDoor, start, stop } from "../example/microwave.js";
import { silentHardware } from "./hardware.js";

const exposed = (globalThis as { gc?: () => void }).gc;
if (!exposed) throw new Error("Run with --expose-gc: npm run bench:memory");
const collect: () => void = exposed;

function heapAfterCollecting(): number {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
}

/** Heap per machine when every machine runs the same, shared model. */
function sharedModelFootprint(count: number): number {
  const idle = state<{ n: number }>("Idle");
  const busy = state<{ n: number }>("Busy");
  const go = event("Go");
  const transitions = [
    from(idle).on(go).to(busy),
    from(busy)
      .on(go)
      .do(({ context }) => void context.n++)
      .to(idle),
  ];
  const before = heapAfterCollecting();
  const kept = [];
  for (let index = 0; index < count; index++) {
    kept.push(machine("Job", { initial: idle, context: { n: 0 }, transitions, scheduler: manualClock() }));
  }
  const after = heapAfterCollecting();
  if (kept.some((built) => !built.ok)) throw new Error("a machine could not be built");
  return (after - before) / count;
}

/** Heap per microwave when its whole model (states, rules, actions) is built each time. */
function footprint(count: number): number {
  const before = heapAfterCollecting();
  const kept: unknown[] = [];
  for (let index = 0; index < count; index++) kept.push(createMicrowave(silentHardware, { scheduler: manualClock() }));
  const after = heapAfterCollecting();
  if (kept.some((built) => !(built as { ok: boolean }).ok)) throw new Error("a microwave could not be built");
  return (after - before) / count;
}

async function steadyState(events: number): Promise<{ growth: number; perEvent: number }> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  let seen = 0;
  oven.subscribe(() => void seen++);
  await oven.start();
  const cycle = [addTime, start, stop, openDoor, closeDoor];
  for (let index = 0; index < 50_000; index++) await oven.send(cycle[index % cycle.length] ?? addTime);
  const before = heapAfterCollecting();
  for (let index = 0; index < events; index++) await oven.send(cycle[index % cycle.length] ?? addTime);
  const growth = heapAfterCollecting() - before;
  return { growth, perEvent: growth / events };
}

/** Heap growth after `rounds` bursts of `size` events sent at once, each burst answered in full. */
async function bursts(rounds: number, size: number): Promise<number> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  await oven.start();
  const burst = (): Promise<unknown> => Promise.all(Array.from({ length: size }, () => oven.send(addTime)));
  // Warm up first: the engine keeps some memory for compiled code and storage on the first bursts.
  for (let round = 0; round < 50; round++) await burst();
  const before = heapAfterCollecting();
  for (let round = 0; round < rounds; round++) await burst();
  return heapAfterCollecting() - before;
}

/** Heap growth after `count` timed-out calls of an action that always returns the same never-settling promise. */
function timedOutHandlers(count: number): Promise<number> {
  const never = new Promise<void>(() => undefined);
  return timeOutsGrowth(
    {
      rule: (waiting, poke) =>
        from(waiting)
          .on(poke)
          .do(() => never),
    },
    count,
  );
}

/**
 * Heap growth after `count` async actions that wait on a promise that does not settle, each
 * timed out, once that promise is gone. While it lives, each wait holds one small
 * subscription on it (as any `await` would); once it is gone, nothing may remain.
 */
function timedOutAsyncHandlers(count: number): Promise<number> {
  const holder: { gate: Promise<void> | null } = { gate: new Promise<void>(() => undefined) };
  const waitOnGate = async (): Promise<void> => {
    await holder.gate;
  };
  const rule = (waiting: OpenState<{ n: number }>, poke: Event): Transition<{ n: number }, void> =>
    from(waiting).on(poke).do(waitOnGate);
  return timeOutsGrowth({ rule, afterwards: () => void (holder.gate = null) }, count);
}

/** One stuck-machine scenario: the rule it runs on "Poke", and how each request is sent. */
interface Stuck {
  readonly rule: (waiting: OpenState<{ n: number }>, poke: Event) => Transition<{ n: number }, void>;
  /** A store of keyed requests; each request then gets its own key. */
  readonly receipts?: ReceiptStore<Step<{ n: number }>>;
  /** Runs after the timed requests, before the heap is measured (to let go of what they wait on). */
  readonly afterwards?: () => void;
}

/**
 * The timeout scenarios' shared run: a machine with a 1 ms timeout on a manual clock.
 * After 1 000 warm-up requests, `count` requests each time out; then `afterwards` runs
 * and the heap's growth is returned.
 */
async function timeOutsGrowth(scenario: Stuck, count: number): Promise<number> {
  const clock = manualClock();
  const waiting = state<{ n: number }>("Waiting");
  const poke = event("Poke");
  const created = machine("Stuck", {
    initial: waiting,
    context: { n: 0 },
    scheduler: clock,
    timeoutMs: 1,
    receipts: scenario.receipts,
    transitions: [scenario.rule(waiting, poke)],
  });
  if (!created.ok) throw new Error(created.error.message);
  const stuck = created.value;
  await stuck.start();
  let sentSoFar = 0;
  const timeOut = async (): Promise<void> => {
    sentSoFar++;
    const sent = scenario.receipts ? stuck.send(poke, undefined, { key: `k${sentSoFar}` }) : stuck.send(poke);
    await new Promise((settled) => setImmediate(settled));
    clock.advance(1);
    await sent;
  };
  for (let index = 0; index < 1_000; index++) await timeOut();
  const before = heapAfterCollecting();
  for (let index = 0; index < count; index++) await timeOut();
  scenario.afterwards?.();
  return heapAfterCollecting() - before;
}

/** Heap growth while `count` ticks of an `every` event fall due during one step that hangs. */
async function ticksDuringAHungStep(count: number): Promise<number> {
  const clock = manualClock();
  let release = (): void => undefined;
  const hung = new Promise<void>((done) => {
    release = done;
  });
  let started = false;
  const ticking = state("Ticking", {});
  const created = machine("Ticking", {
    initial: ticking,
    context: {},
    scheduler: clock,
    timeoutMs: Infinity,
    transitions: [
      from(ticking)
        .on(every(10, "Tick"))
        .do(async () => {
          if (started) return;
          started = true;
          await hung;
        }),
    ],
  });
  if (!created.ok) throw new Error(created.error.message);
  await created.value.start();
  clock.advance(10);
  await new Promise((settled) => setImmediate(settled));
  for (let index = 0; index < 1_000; index++) clock.advance(10);
  const before = heapAfterCollecting();
  for (let index = 0; index < count; index++) clock.advance(10);
  const growth = heapAfterCollecting() - before;
  release();
  return growth;
}

/** Heap growth after `count` followers are made, follow one step, and are stopped on their own. */
async function followersMadeAndStopped(count: number): Promise<number> {
  const idle = state<{ n: number }>("Idle");
  const shown = state<{ n: number }>("Shown");
  const poke = event("Poke");
  const created = machine("Leader", {
    initial: idle,
    context: { n: 0 },
    transitions: [
      from(idle)
        .on(poke)
        .do(() => undefined),
    ],
  });
  if (!created.ok) throw new Error(created.error.message);
  const leader = created.value;
  const makeAndStop = async (round: number): Promise<void> => {
    const view = follower(`View ${round}`, { of: leader, states: [[idle, shown]] });
    if (!view.ok) throw new Error(view.error.message);
    await view.value.stop();
  };
  for (let round = 0; round < 1_000; round++) await makeAndStop(round);
  const before = heapAfterCollecting();
  for (let round = 0; round < count; round++) await makeAndStop(round);
  return heapAfterCollecting() - before;
}

/** Heap growth after subscribing and unsubscribing `count` listeners, with a step between each. */
async function listenerChurn(count: number): Promise<number> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  await oven.start();
  const before = heapAfterCollecting();
  for (let index = 0; index < count; index++) {
    const unsubscribe = oven.subscribe(() => undefined);
    await oven.send(addTime);
    unsubscribe();
  }
  return heapAfterCollecting() - before;
}

async function keyedRequests(count: number): Promise<number> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  await oven.start();
  const before = heapAfterCollecting();
  for (let index = 0; index < count; index++) await oven.send(addTime, undefined, { key: `order-${index}` });
  return (heapAfterCollecting() - before) / count;
}

/** Heap growth after `count` guards asked through not(), each returning the same never-settling promise, each timed out. */
function sharedPromiseThroughNot(count: number): Promise<number> {
  const never = new Promise<boolean>(() => undefined);
  const later = not(guard("later", () => never));
  return timeOutsGrowth({ rule: (waiting, poke) => from(waiting).on(poke).when(later).to(waiting) }, count);
}

/** Heap growth after `count` steps told to a listener that always returns the same never-settling promise. */
async function sharedPromiseFromListener(
  count: number,
  never: PromiseLike<never> = new Promise<never>(() => undefined),
): Promise<number> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  oven.subscribe(() => never as Promise<never>);
  await oven.start();
  for (let index = 0; index < 1_000; index++) await oven.send(addTime);
  const before = heapAfterCollecting();
  for (let index = 0; index < count; index++) await oven.send(addTime);
  return heapAfterCollecting() - before;
}

/** Heap growth after `count` keyed requests to a store that always returns the same never-settling promise. */
function sharedPromiseFromStore(count: number): Promise<number> {
  const never = new Promise<never>(() => undefined);
  const silent: ReceiptStore<Step<{ n: number }>> = { run: () => never };
  return timeOutsGrowth(
    {
      rule: (waiting, poke) =>
        from(waiting)
          .on(poke)
          .do(() => undefined),
      receipts: silent,
    },
    count,
  );
}

/** A promise that never settles, of a kind that is not a built-in Promise from this realm. */
class NeverSettles extends Promise<never> {}

/**
 * Heap growth when one never-settling promise of a given kind is returned again and again
 * through every path that waits on outside promises: an action, a guard, not(), a store
 * (each timed out or given up on `count` times) and a listener (`count` steps).
 */
async function sharedPromiseOfAnyKind(never: PromiseLike<never>, count: number): Promise<number> {
  const later = never as Promise<never>;
  const paths: readonly ((waiting: OpenState<{ n: number }>, poke: Event) => Transition<{ n: number }, void>)[] = [
    (waiting, poke) =>
      from(waiting)
        .on(poke)
        .do(() => later),
    (waiting, poke) =>
      from(waiting)
        .on(poke)
        .when(guard("later", () => later))
        .to(waiting),
    (waiting, poke) =>
      from(waiting)
        .on(poke)
        .when(not(guard("later", () => later)))
        .to(waiting),
  ];
  // Each path is measured on its own and the worst is reported: one path shrinking cannot hide another growing.
  const growths: number[] = [];
  for (const rule of paths) growths.push(await timeOutsGrowth({ rule }, count));
  const silent: ReceiptStore<Step<{ n: number }>> = { run: () => later };
  growths.push(
    await timeOutsGrowth(
      {
        rule: (waiting, poke) =>
          from(waiting)
            .on(poke)
            .do(() => undefined),
        receipts: silent,
      },
      count,
    ),
  );
  growths.push(await sharedPromiseFromListener(count, never));
  return Math.max(...growths);
}

/** Whether a listener is let go as soon as it is unsubscribed, while the machine sits idle (no further step). */
async function unsubscribedListenerReleased(): Promise<boolean> {
  const created = createMicrowave(silentHardware, { scheduler: manualClock() });
  if (!created.ok) throw new Error(created.error.message);
  const oven = created.value.controller;
  await oven.start();
  let unsubscribe = (): void => undefined;
  const watched = ((): WeakRef<object> => {
    const view = { screen: new Array<number>(1_000).fill(0) };
    unsubscribe = oven.subscribe(() => void view.screen.length);
    return new WeakRef(view);
  })();
  await oven.send(addTime);
  unsubscribe();
  // A WeakRef keeps its target alive until the current job ends: collect across a few turns.
  for (let turn = 0; turn < 5; turn++) {
    heapAfterCollecting();
    await new Promise((settled) => setTimeout(settled, 0));
  }
  return watched.deref() === undefined;
}

/** More growth than this, after the work is done and the heap collected, is a leak, not noise. */
const LEAK_LIMIT_BYTES = 1024 * 1024; // constant: the leak gate's threshold, a property of this measurement

async function main(): Promise<void> {
  const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;
  console.log(`Node ${process.version} · ${process.platform} ${process.arch}\n`);
  console.log(`one machine, shared model     ${kb(sharedModelFootprint(10_000))} per machine (10 000 built)`);
  console.log(`one microwave, own model      ${kb(footprint(10_000))} per controller + display (10 000 built)`);
  const leakChecks: readonly (readonly [string, number])[] = [
    ["1 000 000 events, one at a time", (await steadyState(1_000_000)).growth],
    ["100 bursts of 10 000 events    ", await bursts(100, 10_000)],
    ["100 000 listeners, unsubscribed", await listenerChurn(100_000)],
    ["20 000 timed-out handler calls  ", await timedOutHandlers(20_000)],
    ["20 000 timed-out async handlers ", await timedOutAsyncHandlers(20_000)],
    ["300 000 ticks during a hung step", await ticksDuringAHungStep(300_000)],
    ["20 000 followers made and stopped", await followersMadeAndStopped(20_000)],
    ["20 000 not() asks of one promise ", await sharedPromiseThroughNot(20_000)],
    ["100 000 steps, listener's promise", await sharedPromiseFromListener(100_000)],
    ["20 000 asks of a silent store    ", await sharedPromiseFromStore(20_000)],
    ["worst of 5 paths x 20 000, subclass", await sharedPromiseOfAnyKind(new NeverSettles(() => undefined), 20_000)],
    [
      "worst of 5 paths x 20 000, realm   ",
      await sharedPromiseOfAnyKind(runInNewContext("new Promise(() => {})") as PromiseLike<never>, 20_000),
    ],
    [
      "worst of 5 paths x 20 000, thenable",
      await sharedPromiseOfAnyKind({ then: () => undefined } as unknown as PromiseLike<never>, 20_000),
    ],
  ];
  for (const [what, growth] of leakChecks) console.log(`${what}  heap changed by ${kb(growth)}`);
  console.log(`a kept receipt                   ${kb(await keyedRequests(5_000))} per keyed request (kept on purpose)`);
  const leaks = leakChecks.filter(([, growth]) => growth > LEAK_LIMIT_BYTES);
  for (const [what, growth] of leaks) {
    console.error(`\nLeak: ${what.trim()} grew the heap by ${kb(growth)} (limit ${kb(LEAK_LIMIT_BYTES)}).`);
  }
  const released = await unsubscribedListenerReleased();
  console.log(`an unsubscribed listener, machine idle: ${released ? "let go at once" : "STILL HELD"}`);
  if (!released) console.error("\nLeak: an unsubscribed listener is held until the next step.");
  if (leaks.length > 0 || !released) process.exitCode = 1;
}

await main();
