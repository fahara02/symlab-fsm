/**
 * Waiting line gauge and limit (snapshot().waiting, maxWaiting / QUEUE_FULL), and
 * observer errors (onListenerError).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { event, from, machine, manualClock, state, type Step } from "../index.js";
import { expectError, expectOk, flushPromises } from "./helpers.js";

interface Count {
  count: number;
}

const Go = event("Go");
const Poke = event("Poke");

function slowMachine(maxWaiting?: number) {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const a = state<Count>("A");
  const fsm = expectOk(
    machine<Count>("Slow", {
      initial: a,
      context: { count: 0 },
      scheduler: manualClock(),
      maxWaiting,
      transitions: [
        from(a)
          .on(Go)
          .do(async ({ context }) => {
            await gate;
            context.count += 100;
          }),
        from(a)
          .on(Poke)
          .do(({ context }) => void context.count++),
      ],
    }),
  );
  return { fsm, release };
}

test("snapshot().waiting shows how many events wait behind the running step", async () => {
  const { fsm, release } = slowMachine();
  expectOk(await fsm.start());
  assert.equal(fsm.snapshot().waiting, 0);

  const slow = fsm.send(Go);
  await flushPromises();
  assert.equal(fsm.snapshot().waiting, 0, "the running step is not waiting");

  const waiting = [fsm.send(Poke), fsm.send(Poke), fsm.send(Poke)];
  assert.equal(fsm.snapshot().waiting, 3);
  release();
  await Promise.all([slow, ...waiting]);
  assert.equal(fsm.snapshot().waiting, 0);
  assert.equal(fsm.snapshot().context.count, 103);
});

test("maxWaiting refuses what would wait with QUEUE_FULL; accepted events still run", async () => {
  const { fsm, release } = slowMachine(2);
  expectOk(await fsm.start());
  const slow = fsm.send(Go);
  await flushPromises();
  const first = fsm.send(Poke);
  const second = fsm.send(Poke);
  const third = fsm.send(Poke);

  assert.equal(fsm.snapshot().waiting, 2);
  const refused = expectError(await third);
  assert.equal(refused.code, "QUEUE_FULL");
  assert.equal((refused as { event?: string }).event, "Poke");
  release();
  await Promise.all([slow, first, second]);
  assert.equal(fsm.snapshot().waiting, 0);
  assert.equal(fsm.snapshot().context.count, 102);
});

test("maxWaiting 0 still accepts when the machine is idle, and refuses while a step runs", async () => {
  const { fsm, release } = slowMachine(0);
  expectOk(await fsm.start());
  await flushPromises();
  const slow = fsm.send(Go);
  await flushPromises();
  const refused = await fsm.send(Poke);

  assert.equal(expectError(refused).code, "QUEUE_FULL");
  release();
  expectOk(await slow);
  expectOk(await fsm.send(Poke));
});

test("no maxWaiting by default: many events wait without QUEUE_FULL", async () => {
  const { fsm, release } = slowMachine();
  expectOk(await fsm.start());
  const slow = fsm.send(Go);
  await flushPromises();
  const many = Array.from({ length: 200 }, () => fsm.send(Poke));
  assert.equal(fsm.snapshot().waiting, 200);
  release();
  const answers = await Promise.all([slow, ...many]);
  assert.ok(answers.every((answer) => answer.ok));
  assert.equal(fsm.snapshot().context.count, 300);
});

test("a maxWaiting that is not a whole number from 0 up (or Infinity) is a definition mistake", () => {
  const a = state<Count>("A");
  for (const maxWaiting of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const built = machine<Count>("M", { initial: a, context: { count: 0 }, maxWaiting, transitions: [] });
    assert.equal(expectError(built).code, "INVALID_DEFINITION");
  }
  assert.equal(
    machine<Count>("M", { initial: a, context: { count: 0 }, maxWaiting: Infinity, transitions: [] }).ok,
    true,
  );
});

test("a throwing listener is reported to onListenerError with its step, and the step still stands", async () => {
  const a = state<Count>("A");
  const join = event("Join");
  const failures: { error: unknown; revision: number }[] = [];
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      onListenerError: (error, step: Step<Count>) => void failures.push({ error, revision: step.revision }),
      transitions: [
        from(a)
          .on(join)
          .do(() => undefined),
      ],
    }),
  );
  const boom = new Error("broken listener");
  fsm.subscribe(() => {
    throw boom;
  });
  expectOk(await fsm.start());
  expectOk(await fsm.send(join));

  assert.deepEqual(
    failures.map((failure) => [failure.error, failure.revision]),
    [
      [boom, 1],
      [boom, 2],
    ],
  );
});

test("an async listener rejection is reported to onListenerError, with no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown): void => void unhandled.push(reason);
  process.on("unhandledRejection", record);
  try {
    const a = state<Count>("A");
    const join = event("Join");
    const failures: unknown[] = [];
    const fsm = expectOk(
      machine<Count>("M", {
        initial: a,
        context: { count: 0 },
        onListenerError: (error) => void failures.push(error),
        transitions: [
          from(a)
            .on(join)
            .do(() => undefined),
        ],
      }),
    );
    const reason = new Error("async listener failed");
    fsm.subscribe(async () => {
      await Promise.resolve();
      throw reason;
    });
    expectOk(await fsm.start());
    await flushPromises();
    await flushPromises();

    assert.deepEqual(failures, [reason]);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", record);
  }
});

test("onListenerError itself is guarded: its throw or rejection is ignored", async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown): void => void unhandled.push(reason);
  process.on("unhandledRejection", record);
  try {
    const a = state<Count>("A");
    const join = event("Join");
    let called = 0;
    const fsm = expectOk(
      machine<Count>("M", {
        initial: a,
        context: { count: 0 },
        onListenerError: async () => {
          called++;
          throw new Error("reporter failed too");
        },
        transitions: [
          from(a)
            .on(join)
            .do(() => undefined),
        ],
      }),
    );
    fsm.subscribe(() => {
      throw new Error("listener failed");
    });
    expectOk(await fsm.start());
    expectOk(await fsm.send(join));
    await flushPromises();
    await flushPromises();

    assert.equal(called, 2);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", record);
  }
});

test("onListenerError that is not a function is a definition mistake", () => {
  const a = state<Count>("A");
  const built = machine<Count>("M", {
    initial: a,
    context: { count: 0 },
    onListenerError: "nope" as never,
    transitions: [],
  });

  assert.match(expectError(built).message, /onListenerError/);
});

test("an idle machine answers the same snapshot object every time, even after its last event was refused", async () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const fsm = expectOk(
    machine<Count>("Once", { initial: a, context: { count: 0 }, transitions: [from(a).on(Go).to(b)] }),
  );
  expectOk(await fsm.start());

  const answers = await Promise.all([fsm.send(Go), fsm.send(Go), fsm.send(Go)]);

  assert.deepEqual(
    answers.map((answer) => answer.ok),
    [true, false, false],
  );
  assert.equal(fsm.snapshot(), fsm.snapshot());
  assert.equal(fsm.snapshot().waiting, 0);
});
