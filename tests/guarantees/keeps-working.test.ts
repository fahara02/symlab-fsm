/**
 * Always keeps working: after any fault the next event runs normally, and nothing a
 * handler or the clock does can leave the machine waiting for ever.
 *
 * Each test is an attack from the library review, kept so it can never come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  event,
  every,
  from,
  guard,
  machine,
  manualClock,
  type ReceiptStore,
  type Scheduler,
  state,
  type Step,
} from "../../index.js";
import { expectOk, flushPromises } from "../helpers.js";
import { back, bump, type Count, go, twoStates } from "./fixture.js";

test("after any fault above, the next event runs normally", async () => {
  const { pair, stateA } = twoStates({
    effect: () => {
      throw Object.create(null);
    },
  });
  expectOk(await pair.start());
  await pair.send(go);
  await pair.send(bump, JSON.parse('{"__proto__":{},"by":1}'));

  expectOk(await pair.send(back));
  expectOk(await pair.send(bump, { by: 2 }));

  assert.equal(pair.snapshot().state, stateA);
  assert.equal(pair.snapshot().context.count, 2);
});

test("an action that never finishes times out; the transition completes and the queue moves on", async () => {
  const clock = manualClock();
  const { pair, stateB } = twoStates({
    scheduler: clock,
    timeoutMs: 500,
    effect: () => new Promise(() => undefined),
  });
  expectOk(await pair.start());

  const pending = pair.send(go);
  await flushPromises();
  clock.advance(500);
  const step = expectOk(await pending);

  assert.equal(step.to, stateB);
  assert.equal(step.failures[0]?.error.code, "HANDLER_TIMEOUT");
  expectOk(await pair.send(back));
});

test("an action waiting for its own machine is freed by the timeout instead of hanging forever", async () => {
  const clock = manualClock();
  const holder: { pair?: ReturnType<typeof twoStates>["pair"] } = {};
  const { pair } = twoStates({
    scheduler: clock,
    timeoutMs: 100,
    effect: async () => {
      await holder.pair?.send(bump, { by: 1 });
    },
  });
  holder.pair = pair;
  expectOk(await pair.start());

  const pending = pair.send(go);
  await flushPromises();
  clock.advance(100);

  assert.equal(expectOk(await pending).failures[0]?.error.code, "HANDLER_TIMEOUT");
  await flushPromises();
  assert.equal(pair.snapshot().context.count, 1);
});

test("if the clock cannot arm an action's timeout, the action fails at once instead of waiting for ever", async () => {
  const broken = {
    schedule: () => {
      throw new Error("timer service down");
    },
  };
  const { pair, stateB } = twoStates({ scheduler: broken, effect: () => new Promise(() => undefined) });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.to, stateB);
  assert.ok(step.failures.some((failure) => failure.source === "effect" && failure.error.code === "TIMER_FAILED"));
});

test("a receipt store that never answers is given up on after the timeout; the queue moves on", async () => {
  const clock = manualClock();
  const silent: ReceiptStore<Step<Count>> = { run: () => new Promise(() => undefined) };
  const { pair } = twoStates({ scheduler: clock, timeoutMs: 50, receipts: silent });
  expectOk(await pair.start());

  const keyed = pair.send(bump, { by: 1 }, { key: "k" });
  const plain = pair.send(bump, { by: 2 });
  await flushPromises();
  clock.advance(50);

  assert.equal((await keyed).ok, false);
  expectOk(await plain);
  assert.equal(pair.snapshot().context.count, 2);
});

test("problems found between steps are capped, so a failing timer cannot grow memory for ever", async () => {
  const clock = manualClock();
  const tick = every(10, "Tick");
  const broken = guard<Count>("broken", () => {
    throw new Error("sensor offline");
  });
  const running = state<Count>("Running");
  const ticker = expectOk(
    machine<Count>("Ticker", {
      initial: running,
      context: { count: 0 },
      scheduler: clock,
      transitions: [
        from(running).on(tick).when(broken).to(running),
        from(running)
          .on(bump)
          .do(() => undefined),
      ],
    }),
  );
  expectOk(await ticker.start());
  for (let round = 0; round < 500; round++) {
    clock.advance(10);
    await flushPromises();
  }

  const next = expectOk(await ticker.send(bump, { by: 1 }));

  assert.ok(next.failures.length <= 101, `${next.failures.length} failures were kept`);
  assert.match(next.failures.at(-1)?.error.message ?? "", /more/);
});

test("a listener that subscribes again while it is being told is told once per step, not for ever", async () => {
  const { pair } = twoStates();
  let told = 0;
  const listener = (): void => {
    told++;
    unsubscribe();
    unsubscribe = pair.subscribe(listener);
  };
  let unsubscribe = pair.subscribe(listener);
  expectOk(await pair.start());

  expectOk(await pair.send(go));

  assert.equal(told, 2);
});

test("the same listener subscribed twice is two subscriptions: removing one keeps the other", async () => {
  const { pair } = twoStates();
  let told = 0;
  const listener = (): void => void told++;
  const first = pair.subscribe(listener);
  pair.subscribe(listener);
  first();
  expectOk(await pair.start());

  assert.equal(told, 1);
});

test("an object an action puts in the data is copied in, so a Proxy that turns hostile later cannot break the machine", async () => {
  let hostile = false;
  const box = new Proxy(
    { level: 1 },
    {
      get(target, key, receiver) {
        if (hostile) throw new Error("trap");
        return Reflect.get(target, key, receiver) as unknown;
      },
    },
  );
  const { pair } = twoStates({
    effect: ({ context }) => {
      context.extra = box;
    },
  });
  expectOk(await pair.start());
  expectOk(await pair.send(go));
  hostile = true;

  const later = expectOk(await pair.send(bump, { by: 1 }));

  assert.deepEqual(later.failures, []);
  assert.equal(pair.snapshot().context.count, 1);
  assert.notEqual(pair.snapshot().context.extra, box);
});

test("a clock that fires a repeating time event while arming it is reported, and the machine keeps running", async () => {
  const eager: Scheduler = {
    schedule(_delayMs, fire) {
      fire();
      return () => undefined;
    },
  };
  const a = state("A", {});
  const b = state("B", {});
  const start = event("Go");
  const built = machine("Eager", {
    initial: a,
    context: {},
    scheduler: eager,
    transitions: [
      from(a).on(start).to(b),
      from(b)
        .on(every(1000, "Tick"))
        .do(() => undefined),
    ],
  });
  const eagerMachine = expectOk(built);
  expectOk(await eagerMachine.start());

  const step = expectOk(await eagerMachine.send(start));

  assert.equal(step.failures[0]?.error.code, "TIMER_FAILED");
  await new Promise((settled) => setTimeout(settled, 20));
  assert.equal(eagerMachine.snapshot().state.name, "B");
});

test("an answer delivered by a promise whose own then() calls back at once is still received", async () => {
  const eager = Promise.resolve();
  Object.defineProperty(eager, "then", {
    value: (onDone?: (value: unknown) => unknown) => {
      onDone?.(undefined);
      return eager;
    },
  });
  for (const timeoutMs of [Infinity, 500]) {
    const { pair } = twoStates({ effect: () => eager, timeoutMs });
    expectOk(await pair.start());

    const step = expectOk(await pair.send(go));

    assert.deepEqual(step.failures, []);
    assert.equal(pair.snapshot().state.name, "B");
  }
});

test("a clock whose cancel fires the timer anyway cannot make leaving a state loop", async () => {
  let ticks = 0;
  const firesOnCancel: Scheduler = {
    schedule(_delayMs, fire) {
      return () => fire();
    },
  };
  const a = state("A", {});
  const b = state("B", {});
  const go = event("Go");
  const fsm = expectOk(
    machine("M", {
      initial: a,
      context: {},
      scheduler: firesOnCancel,
      transitions: [
        from(a)
          .on(every(1000, "Tick"))
          .do(() => void ticks++),
        from(a).on(go).to(b),
      ],
    }),
  );
  expectOk(await fsm.start());

  expectOk(await fsm.send(go));
  await flushPromises();

  assert.equal(fsm.snapshot().state.name, "B");
  assert.equal(ticks, 0);
});
