/**
 * Time upgrades: `every` stays on its beat when the clock can tell the time, and
 * `after` can read its delay from the context once on entry.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { after, event, every, from, machine, manualClock, type Scheduler, state } from "../index.js";
import { expectOk, flushPromises, wait } from "./helpers.js";

interface Count {
  count: number;
}

test("`every` keeps its period against a late clock: one tick, then back on the beat (no burst)", async () => {
  const clock = manualClock();
  let jumped = false;
  const sleepy: Scheduler = {
    schedule: (delayMs, fire) =>
      clock.schedule(delayMs, () => {
        if (!jumped) {
          jumped = true;
        }
        fire();
      }),
    now: () => clock.now + (jumped ? 950 : 0),
  };
  const ticking = state<{ ticks: number }>("Ticking");
  const counter = expectOk(
    machine("Counter", {
      initial: ticking,
      context: { ticks: 0 },
      scheduler: sleepy,
      transitions: [
        from(ticking)
          .on(every(50, "Tick"))
          .do(({ context }) => void context.ticks++),
      ],
    }),
  );
  expectOk(await counter.start());

  // The first tick is due at 50, but the clock claims 1000 when it arrives: 19 beats passed.
  await wait(clock, 50);
  assert.equal(counter.snapshot().context.ticks, 1, "one tick, not a burst of the missed ones");
  assert.equal(clock.pending, 1);

  await wait(clock, 50);
  assert.equal(counter.snapshot().context.ticks, 2, "back on the 50 ms beat");
});

test("`every` with a manual clock gives exactly one tick per period over 5 seconds", async () => {
  const clock = manualClock();
  const ticking = state<{ ticks: number }>("Ticking");
  const counter = expectOk(
    machine("Counter", {
      initial: ticking,
      context: { ticks: 0 },
      scheduler: clock,
      transitions: [
        from(ticking)
          .on(every(50, "Tick"))
          .do(({ context }) => void context.ticks++),
      ],
    }),
  );
  expectOk(await counter.start());

  for (let step = 0; step < 100; step++) await wait(clock, 50);

  assert.equal(counter.snapshot().context.ticks, 100);
  assert.equal(clock.pending, 1);
});

test("a clock with a `now` method is used to keep `every` on its beat", async () => {
  let now = 0;
  const timers: { at: number; fire: () => void }[] = [];
  const clock: Scheduler = {
    schedule(delayMs, fire) {
      const timer = { at: now + delayMs, fire };
      timers.push(timer);
      return () => {
        const position = timers.indexOf(timer);
        if (position >= 0) timers.splice(position, 1);
      };
    },
    now: () => now,
  };
  const advanceTo = (target: number): void => {
    while (timers.length > 0 && (timers[0]?.at ?? Infinity) <= target) {
      timers.sort((left, right) => left.at - right.at);
      const timer = timers.shift();
      if (!timer) break;
      now = timer.at;
      timer.fire();
    }
    now = target;
  };
  const ticking = state<{ ticks: number }>("Ticking");
  const counter = expectOk(
    machine("Counter", {
      initial: ticking,
      context: { ticks: 0 },
      scheduler: clock,
      transitions: [
        from(ticking)
          .on(every(100, "Tick"))
          .do(({ context }) => void context.ticks++),
      ],
    }),
  );
  expectOk(await counter.start());

  advanceTo(300);
  await flushPromises();

  assert.equal(counter.snapshot().context.ticks, 3);
});

test("a dynamic `after` reads the context once on entry, not once per clock read", async () => {
  const clock = manualClock();
  let reads = 0;
  function waitTime({ context }: { readonly context: { readonly count: number } }): number {
    reads++;
    return context.count;
  }
  const waiting = state<Count>("Waiting");
  const done = state<Count>("Done");
  const eventGo = event("Go");
  const before = state<Count>("Before");
  const fsm = expectOk(
    machine<Count>("Dynamic", {
      initial: before,
      context: { count: 0 },
      scheduler: clock,
      transitions: [
        from(before)
          .on(eventGo)
          .do(({ context }) => void (context.count = 250))
          .to(waiting),
        from(waiting).on(after(waitTime, "Arrived")).to(done),
      ],
    }),
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(eventGo));

  assert.equal(reads, 1);
  await wait(clock, 249);
  assert.equal(fsm.snapshot().state, waiting);
  await wait(clock, 1);
  assert.equal(fsm.snapshot().state, done);
  assert.equal(reads, 1);
});

test("a dynamic delay on the initial state is read when the machine starts", async () => {
  const clock = manualClock();
  const waiting = state<{ waitMs: number }>("Waiting");
  const done = state<{ waitMs: number }>("Done");
  function readWait({ context }: { readonly context: { readonly waitMs: number } }): number {
    return context.waitMs;
  }
  const fsm = expectOk(
    machine("Dynamic", {
      initial: waiting,
      context: { waitMs: 30 },
      scheduler: clock,
      transitions: [from(waiting).on(after(readWait, "Arrived")).to(done)],
    }),
  );
  expectOk(await fsm.start());
  await wait(clock, 29);
  assert.equal(fsm.snapshot().state, waiting);
  await wait(clock, 1);
  assert.equal(fsm.snapshot().state, done);
});

test("a bad dynamic delay is listed as TIMER_FAILED on the step that entered the state", async () => {
  for (const answer of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const waiting = state<Count>("Waiting");
    const go = event("Go");
    const fsm = expectOk(
      machine<Count>("BadDelay", {
        initial: waiting,
        context: { count: 0 },
        scheduler: manualClock(),
        transitions: [
          from(waiting)
            .on(after(() => answer, "Bad"))
            .to(waiting),
          from(waiting).on(go).to(waiting),
        ],
      }),
    );
    void go;
    const step = expectOk(await fsm.start());
    assert.equal(step.failures[0]?.error.code, "TIMER_FAILED");
    assert.equal(step.failures[0]?.source, 'time event "Bad"');
    assert.equal(step.failures[0]?.phase, "timer");
  }
  const stuck = state<Count>("Waiting");
  const throwing = expectOk(
    machine<Count>("ThrowDelay", {
      initial: stuck,
      context: { count: 0 },
      scheduler: manualClock(),
      transitions: [
        from(stuck)
          .on(
            after(() => {
              throw new Error("no delay today");
            }, "Bad"),
          )
          .to(stuck),
      ],
    }),
  );
  const step = expectOk(await throwing.start());
  assert.equal(step.failures[0]?.error.code, "TIMER_FAILED");
  assert.match(step.failures[0]?.error.message ?? "", /no delay today/);
});

test("describe() shows a dynamic delay by the function's name", () => {
  const waiting = state<Count>("Waiting");
  const done = state<Count>("Done");
  const waitForBoat = ({ context }: { readonly context: { readonly count: number } }): number => context.count;
  const built = expectOk(
    machine<Count>("Boat", {
      initial: waiting,
      context: { count: 1 },
      transitions: [from(waiting).on(after(waitForBoat, "Arrived")).to(done)],
    }),
  );

  assert.equal(built.describe().transitions[0]?.time, "after wait for boat");
  assert.equal(built.describe().transitions[0]?.event, "Arrived");
});

test("`after` with the task's untyped callback form compiles and runs", async () => {
  const clock = manualClock();
  const waiting = state<{ waitMs: number }>("Waiting");
  const done = state<{ waitMs: number }>("Done");
  const fsm = expectOk(
    machine("Untyped", {
      initial: waiting,
      context: { waitMs: 10 },
      scheduler: clock,
      transitions: [
        from(waiting)
          .on(after(({ context }) => context.waitMs, "Arrived"))
          .to(done),
      ],
    }),
  );
  expectOk(await fsm.start());
  await wait(clock, 10);
  assert.equal(fsm.snapshot().state, done);
});

test("a dynamic delay is read afresh on each entry to its state", async () => {
  const clock = manualClock();
  const waiting = state<Count>("Waiting");
  const done = state<Count>("Done");
  const go = event("Go");
  const fsm = expectOk(
    machine<Count>("Dynamic", {
      initial: waiting,
      context: { count: 10 },
      scheduler: clock,
      transitions: [
        from(waiting)
          .on(go)
          .do(({ context }) => void (context.count += 10))
          .to(waiting),
        from(waiting)
          .on(after(({ context }) => context.count, "Arrived"))
          .to(done),
      ],
    }),
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));
  await wait(clock, 19);
  assert.equal(fsm.snapshot().state, waiting);
  await wait(clock, 1);
  assert.equal(fsm.snapshot().state, done);
});

test("`every` keeps ticking when the clock is set back, instead of waiting for it to catch up", async () => {
  const waits: number[] = [];
  let now = 1_000_000;
  let fireLast = (): void => undefined;
  const clock: Scheduler = {
    schedule(delayMs, fire) {
      waits.push(delayMs);
      fireLast = fire;
      return () => undefined;
    },
    now: () => now,
  };
  const ticking = state<Count>("Ticking");
  const counter = expectOk(
    machine<Count>("Counter", {
      initial: ticking,
      context: { count: 0 },
      scheduler: clock,
      timeoutMs: Infinity,
      transitions: [
        from(ticking)
          .on(every(1000, "Tick"))
          .do(({ context }) => void context.count++),
      ],
    }),
  );
  expectOk(await counter.start());

  now += 1000;
  now -= 3_600_000;
  fireLast();
  await flushPromises();

  assert.deepEqual(waits, [1000, 1000], "not an hour and a second");
});
