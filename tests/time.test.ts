/**
 * Time events: `after` and `every`, armed on entry and cancelled on exit.
 * A manual clock makes time move only when the test says so.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { after, event, every, field, from, guard, machine, manualClock, type Scheduler, state } from "../index.js";
import { expectOk, flushPromises, recorder, wait } from "./helpers.js";

interface Count {
  count: number;
}

test("`after` fires once, a delay after the state is entered", async () => {
  const clock = manualClock();
  const timeout = after(5000, "Timeout");
  const waiting = state<Count>("Waiting");
  const expired = state<Count>("Expired");
  const worker = expectOk(
    machine<Count>("Session", {
      initial: waiting,
      context: { count: 0 },
      scheduler: clock,
      transitions: [from(waiting).on(timeout).to(expired)],
    }),
  );
  expectOk(await worker.start());

  await wait(clock, 4999);
  assert.equal(worker.snapshot().state, waiting);
  await wait(clock, 1);
  assert.equal(worker.snapshot().state, expired);
  assert.equal(clock.pending, 0);
});

test("`every` repeats while the state lasts, without leaving and re-entering it", async () => {
  const clock = manualClock();
  const journal = recorder();
  const count = field<Count>("count");
  const tick = every(1000, "Tick");
  const running = state<Count>("Running", { entry: journal.step("enter") });
  const worker = expectOk(
    machine<Count>("Ticker", {
      initial: running,
      context: { count: 0 },
      scheduler: clock,
      transitions: [from(running).on(tick).do(count.add(1))],
    }),
  );
  expectOk(await worker.start());

  for (let second = 0; second < 3; second++) await wait(clock, 1000);

  assert.equal(worker.snapshot().context.count, 3);
  assert.deepEqual(journal.lines, ["enter"], "entered once, not on every tick");
});

test("leaving a state cancels its time events; coming back starts them afresh", async () => {
  const clock = manualClock();
  const count = field<Count>("count");
  const tick = every(1000, "Tick");
  const pause = event("Pause");
  const resume = event("Resume");
  const running = state<Count>("Running");
  const paused = state<Count>("Paused");
  const worker = expectOk(
    machine<Count>("Pausable", {
      initial: running,
      context: { count: 0 },
      scheduler: clock,
      transitions: [
        from(running).on(tick).do(count.add(1)),
        from(running).on(pause).to(paused),
        from(paused).on(resume).to(running),
      ],
    }),
  );
  expectOk(await worker.start());

  await wait(clock, 600);
  expectOk(await worker.send(pause));
  await wait(clock, 5000);
  assert.equal(worker.snapshot().context.count, 0, "no tick while paused");

  expectOk(await worker.send(resume));
  await wait(clock, 999);
  assert.equal(worker.snapshot().context.count, 0, "the delay restarts on re-entry");
  await wait(clock, 1);
  assert.equal(worker.snapshot().context.count, 1);
});

test("a time event refused by its guard still repeats", async () => {
  const clock = manualClock();
  const count = field<Count>("count");
  const tick = every(1000, "Tick");
  const running = state<Count>("Running");
  let allowed = false;
  const worker = expectOk(
    machine<Count>("Gated", {
      initial: running,
      context: { count: 0 },
      scheduler: clock,
      transitions: [
        from(running)
          .on(tick)
          .when(() => allowed)
          .do(count.add(1)),
      ],
    }),
  );
  expectOk(await worker.start());

  await wait(clock, 1000);
  allowed = true;
  await wait(clock, 1000);

  assert.equal(worker.snapshot().context.count, 1);
});

test("a time event cannot be sent from outside: it belongs to the clock", async () => {
  const waiting = state<Count>("Waiting");
  const done = state<Count>("Done");
  const timeout = after(1000, "Timeout");
  const session = expectOk(
    machine<Count>("Session", {
      initial: waiting,
      context: { count: 0 },
      scheduler: manualClock(),
      transitions: [from(waiting).on(timeout).to(done)],
    }),
  );
  expectOk(await session.start());

  // @ts-expect-error A time event comes only from the clock: sending one is a compile error, and refused at run time.
  const sent = await session.send(timeout);

  assert.equal(sent.ok, false);
  assert.equal(sent.ok ? "" : sent.error.code, "UNKNOWN_EVENT");
  assert.equal(session.snapshot().state, waiting);
});

test("a clock that fires at once, while it is still being asked, works like any other", async () => {
  const eager: Scheduler = {
    schedule: (_delayMs, fire) => {
      fire();
      return () => undefined;
    },
  };
  const waiting = state<Count>("Waiting");
  const done = state<Count>("Done");
  const session = expectOk(
    machine<Count>("Session", {
      initial: waiting,
      context: { count: 0 },
      scheduler: eager,
      transitions: [from(waiting).on(after(1000, "Timeout")).to(done)],
    }),
  );

  const started = expectOk(await session.start());
  await wait(manualClock(), 0);

  assert.deepEqual(started.failures, []);
  assert.equal(session.snapshot().state, done);
});

test("a time event whose guard fails is listed on the next step, not lost", async () => {
  const clock = manualClock();
  const tick = every(1000, "Tick");
  const broken = guard<Count>("broken", () => {
    throw new Error("sensor offline");
  });
  const poke = event("Poke");
  const running = state<Count>("Running");
  const ticker = expectOk(
    machine<Count>("Ticker", {
      initial: running,
      context: { count: 0 },
      scheduler: clock,
      transitions: [
        from(running).on(tick).when(broken).to(running),
        from(running)
          .on(poke)
          .do(() => undefined),
      ],
    }),
  );
  expectOk(await ticker.start());

  await wait(clock, 1000);
  const next = expectOk(await ticker.send(poke));

  assert.deepEqual(
    next.failures.map((failure) => [failure.source, failure.phase, failure.error.code]),
    [['time event "Tick"', "time-event", "HANDLER_THREW"]],
  );
});

test("the manual clock fires calls in time order; calls due together fire in the order they were scheduled", () => {
  const clock = manualClock();
  const fired: string[] = [];
  clock.schedule(300, () => void fired.push("late"));
  clock.schedule(100, () => void fired.push("first of two"));
  clock.schedule(100, () => void fired.push("second of two"));
  const cancel = clock.schedule(200, () => void fired.push("cancelled"));
  cancel();

  clock.advance(300);

  assert.deepEqual(fired, ["first of two", "second of two", "late"]);
  assert.equal(clock.pending, 0);
  assert.equal(clock.now, 300);
});

test("the manual clock never moves backwards", () => {
  const clock = manualClock();
  clock.advance(100);

  clock.advance(-50);
  clock.advance(Number.NaN);

  assert.equal(clock.now, 100);
});

test("the manual clock treats a delay that is not a positive number as no delay", () => {
  const clock = manualClock();
  const fired: string[] = [];
  clock.schedule(5, () => void fired.push("five"));
  clock.schedule(Number.NaN, () => void fired.push("not a number"));
  clock.schedule(-3, () => void fired.push("negative"));

  clock.advance(10);

  assert.deepEqual(fired, ["not a number", "negative", "five"]);
});

test("the manual clock never moves backwards, even when a callback advances it", () => {
  const clock = manualClock();
  clock.schedule(100, () => clock.advance(5000));

  clock.advance(1000);

  assert.equal(clock.now, 5100);
});

test("an every event keeps its period: moving the clock 3 s in one go gives 3 ticks", async () => {
  const clock = manualClock();
  const ticking = state<{ ticks: number }>("Ticking");
  const tick = every(1000, "Tick");
  const counter = expectOk(
    machine("Counter", {
      initial: ticking,
      context: { ticks: 0 },
      scheduler: clock,
      transitions: [
        from(ticking)
          .on(tick)
          .do(({ context }) => void context.ticks++),
      ],
    }),
  );
  expectOk(await counter.start());

  await wait(clock, 3000);

  assert.equal(counter.snapshot().context.ticks, 3);
  assert.equal(clock.pending, 1);
});

test("a clock that calls back twice for one timer cannot make the timers multiply", async () => {
  const twice: Scheduler & { fireAll(): void } = (() => {
    let due: (() => void)[] = [];
    return {
      schedule(_delayMs: number, fire: () => void) {
        due.push(fire);
        return () => undefined;
      },
      fireAll() {
        const now = due;
        due = [];
        for (const fire of now) {
          fire();
          fire();
        }
      },
    };
  })();
  const ticking = state<{ ticks: number }>("Ticking");
  const counter = expectOk(
    machine("Counter", {
      initial: ticking,
      context: { ticks: 0 },
      scheduler: twice,
      transitions: [
        from(ticking)
          .on(every(1000, "Tick"))
          .do(({ context }) => void context.ticks++),
      ],
    }),
  );
  expectOk(await counter.start());

  for (let round = 0; round < 8; round++) {
    twice.fireAll();
    await flushPromises();
  }

  assert.equal(counter.snapshot().context.ticks, 8);
});

test("ticks that fall due while a tick's step hangs are counted, not queued, and each runs in turn", async () => {
  const clock = manualClock();
  let release = (): void => undefined;
  const slow = new Promise<void>((done) => {
    release = done;
  });
  let steps = 0;
  const ticking = state("Ticking", {});
  const counter = expectOk(
    machine("Counter", {
      initial: ticking,
      context: {},
      scheduler: clock,
      timeoutMs: Infinity,
      transitions: [
        from(ticking)
          .on(every(10, "Tick"))
          .do(async () => {
            steps++;
            if (steps === 1) await slow;
          }),
      ],
    }),
  );
  expectOk(await counter.start());
  await wait(clock, 10);

  for (let round = 0; round < 1000; round++) clock.advance(10);
  release();
  await flushPromises();
  await flushPromises();

  for (let round = 0; round < 10; round++) await flushPromises();

  assert.equal(steps, 1001);
  assert.equal(clock.pending, 1);
});

test("the manual clock reaches the time it was asked for even when a callback of your own throws", () => {
  const clock = manualClock();
  const fired: number[] = [];
  clock.schedule(10, () => {
    throw new Error("your own callback");
  });
  clock.schedule(20, () => void fired.push(20));

  assert.throws(() => clock.advance(30));

  assert.equal(clock.now, 30);
});

test("after a callback of your own throws, the next advance never shows an earlier time", () => {
  const clock = manualClock();
  const seen: number[] = [];
  clock.schedule(10, () => {
    throw new Error("your own callback");
  });
  clock.schedule(20, () => void seen.push(clock.now));
  assert.throws(() => clock.advance(30));

  clock.advance(0);

  assert.deepEqual(seen, [30]);
  assert.equal(clock.now, 30);
});
