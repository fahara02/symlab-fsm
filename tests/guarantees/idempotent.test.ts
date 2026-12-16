/**
 * Idempotent: a keyed request runs at most once, across copies of a machine too.
 *
 * Each test is an attack from the library review, kept so it can never come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  event,
  from,
  machine,
  manualClock,
  memoryReceipts,
  ok,
  type ReceiptStore,
  type Scheduler,
  state,
  type StateMachine,
  type Step,
} from "../../index.js";
import { expectError, expectOk, flushPromises } from "../helpers.js";
import { back, bump, type Count, go, twoStates } from "./fixture.js";

test("if the answer cannot be saved, the caller still gets the step that ran, with the problem listed", async () => {
  const forgetful: ReceiptStore<Step<Count>> = {
    run: async (_key, _fingerprint, execute) => {
      await execute();
      throw new Error("database went away");
    },
  };
  const { pair } = twoStates({ receipts: forgetful });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(bump, { by: 1 }, { key: "a" }));

  assert.equal(pair.snapshot().context.count, 1);
  assert.deepEqual(
    step.failures.map((failure) => [failure.phase, failure.error.code]),
    [["receipt", "RECEIPT_STORE_FAILED"]],
  );
});

test("a store that answers nonsense is reported, and nothing runs", async () => {
  const nonsense = { run: async () => undefined } as unknown as ReceiptStore<Step<Count>>;
  const { pair } = twoStates({ receipts: nonsense });
  expectOk(await pair.start());

  assert.equal(expectError(await pair.send(bump, { by: 1 }, { key: "a" })).code, "RECEIPT_STORE_FAILED");
  assert.equal(pair.snapshot().context.count, 0);
});

test("two copies of a machine sharing a store run a keyed request once", async () => {
  const store = memoryReceipts<Step<Count>>();
  let charges = 0;
  const slowCharge = async (): Promise<void> => {
    await flushPromises();
    charges++;
  };
  const first = twoStates({ receipts: store, effect: slowCharge }).pair;
  const second = twoStates({ receipts: store, effect: slowCharge }).pair;
  expectOk(await first.start());
  expectOk(await second.start());

  const [one, two] = await Promise.all([
    first.send(go, undefined, { key: "pay-1" }),
    second.send(go, undefined, { key: "pay-1" }),
  ]);

  assert.equal(charges, 1);
  assert.deepEqual([expectOk(one).replayed, expectOk(two).replayed].sort(), [false, true]);
});

test("a key reused by a different machine is a conflict, not a borrowed answer", async () => {
  const store = memoryReceipts<Step<Count>>();
  const stateA = state<Count>("A");
  const other = expectOk(
    machine<Count>("Other", {
      initial: stateA,
      context: { count: 0 },
      receipts: store,
      transitions: [
        from(stateA)
          .on(bump)
          .do(() => undefined),
      ],
    }),
  );
  const { pair } = twoStates({ receipts: store });
  expectOk(await pair.start());
  expectOk(await other.start());
  expectOk(await pair.send(bump, { by: 1 }, { key: "k" }));

  assert.equal(expectError(await other.send(bump, { by: 1 }, { key: "k" })).code, "IDEMPOTENCY_CONFLICT");
});

test("the same data with its keys in another order is the same request", async () => {
  const pay = event<{ amount: number; currency: string }>("Pay");
  const stateA = state<Count>("A");
  const till = expectOk(
    machine<Count>("Till", {
      initial: stateA,
      context: { count: 0 },
      transitions: [
        from(stateA)
          .on(pay)
          .do(({ context }) => void context.count++),
      ],
    }),
  );
  expectOk(await till.start());

  expectOk(await till.send(pay, { amount: 5, currency: "BDT" }, { key: "k" }));
  const again = expectOk(await till.send(pay, { currency: "BDT", amount: 5 }, { key: "k" }));

  assert.equal(again.replayed, true);
  assert.equal(till.snapshot().context.count, 1);
});

test("a refused keyed request is not remembered, so it can be tried again", async () => {
  let open = false;
  const stateA = state<Count>("A");
  const pair = expectOk(
    machine<Count>("M", {
      initial: stateA,
      context: { count: 0 },
      transitions: [
        from(stateA)
          .on(go)
          .when(() => open)
          .do(({ context }) => void context.count++),
      ],
    }),
  );
  expectOk(await pair.start());

  assert.equal(expectError(await pair.send(go, undefined, { key: "k" })).code, "GUARD_REJECTED");
  open = true;
  const retried = expectOk(await pair.send(go, undefined, { key: "k" }));

  assert.equal(retried.replayed, false);
  assert.equal(pair.snapshot().context.count, 1);
});

test("the store's deadline does not count the time the step itself takes", async () => {
  const clock = manualClock();
  const slow = (): Promise<void> => new Promise((done) => clock.schedule(60, done));
  const a = state<Count>("A");
  const work = event("Work");
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      scheduler: clock,
      timeoutMs: 100,
      transitions: [from(a).on(work).do(slow, slow)],
    }),
  );
  expectOk(await fsm.start());

  const sent = fsm.send(work, undefined, { key: "k" });
  for (let round = 0; round < 3; round++) {
    await flushPromises();
    clock.advance(60);
  }

  assert.deepEqual(expectOk(await sent).failures, []);
});

test("an in-memory store with a keep time forgets old answers when full, so keyed requests keep working", async () => {
  let now = 0;
  const store: ReceiptStore<Step<Count>> = memoryReceipts(1, { keepForMs: 1000, now: () => now });
  const { pair } = twoStates({ receipts: store });
  expectOk(await pair.start());
  expectOk(await pair.send(bump, { by: 1 }, { key: "first" }));

  now = 500;
  assert.equal(expectError(await pair.send(bump, { by: 1 }, { key: "second" })).code, "RECEIPTS_FULL");
  now = 1500;
  expectOk(await pair.send(bump, { by: 1 }, { key: "second" }));

  assert.equal(pair.snapshot().context.count, 2);
});

test("when the clock cannot arm the store's deadline, a keyed request fails at once instead of waiting for ever", async () => {
  const broken: Scheduler = {
    schedule() {
      throw new Error("no timers here");
    },
  };
  const silent: ReceiptStore<Step<Count>> = { run: () => new Promise(() => undefined) };
  const { pair } = twoStates({ scheduler: broken, receipts: silent, timeoutMs: 50 });
  expectOk(await pair.start());

  const keyed = await pair.send(bump, { by: 1 }, { key: "k" });

  assert.equal(expectError(keyed).code, "TIMER_FAILED");
  expectOk(await pair.send(bump, { by: 1 }));
});

test("the store a machine makes for itself refuses past 10 000 answers in a day, then makes room from day-old ones", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  const realNow = Date.now;
  try {
    for (let index = 0; index < 10_000; index++) expectOk(await pair.send(bump, { by: 1 }, { key: `k${index}` }));
    assert.equal(expectError(await pair.send(bump, { by: 1 }, { key: "one more" })).code, "RECEIPTS_FULL");
    const later = realNow() + 86_400_001;
    Date.now = () => later;

    expectOk(await pair.send(bump, { by: 1 }, { key: "one more" }));
  } finally {
    Date.now = realNow;
  }
});

test("a copy that waits longer than its limit on another copy's step is told so, and a retry is replayed", async () => {
  const clock = manualClock();
  const store: ReceiptStore<Step<Count>> = memoryReceipts();
  const slow = (): Promise<void> => new Promise((done) => clock.schedule(80, done));
  const a = state<Count>("A");
  const work = event("Work");
  const build = (): StateMachine<Count> =>
    expectOk(
      machine<Count>("M", {
        initial: a,
        context: { count: 0 },
        scheduler: clock,
        timeoutMs: 100,
        receipts: store,
        transitions: [from(a).on(work).do(slow, slow)],
      }),
    );
  const first = build();
  const second = build();
  expectOk(await first.start());
  expectOk(await second.start());

  const running = first.send(work, undefined, { key: "k" });
  await flushPromises();
  const waiting = second.send(work, undefined, { key: "k" });
  for (let round = 0; round < 4; round++) {
    await flushPromises();
    clock.advance(60);
  }
  expectOk(await running);

  assert.match(expectError(await waiting).message, /may be waiting for another copy's step/);
  assert.equal(expectOk(await second.send(work, undefined, { key: "k" })).replayed, true);
});

test("a store of your own can answer IDEMPOTENCY_CONFLICT and RECEIPTS_FULL, and the caller sees those codes", async () => {
  const answering = (code: string): ReceiptStore<Step<Count>> => ({
    run: () => Promise.resolve({ ok: false, error: { code, message: `the database says ${code}` } } as never),
  });
  const conflict = twoStates({ receipts: answering("IDEMPOTENCY_CONFLICT") }).pair;
  const full = twoStates({ receipts: answering("RECEIPTS_FULL") }).pair;
  const broken = twoStates({ receipts: answering("DB_DOWN") }).pair;
  for (const fsm of [conflict, full, broken]) expectOk(await fsm.start());

  assert.equal(expectError(await conflict.send(bump, { by: 1 }, { key: "k" })).code, "IDEMPOTENCY_CONFLICT");
  assert.equal(expectError(await full.send(bump, { by: 1 }, { key: "k" })).code, "RECEIPTS_FULL");
  assert.equal(expectError(await broken.send(bump, { by: 1 }, { key: "k" })).code, "RECEIPT_STORE_FAILED");
});

test("a store answering with another machine's error gets RECEIPT_STORE_FAILED, naming this machine", async () => {
  const elsewhere = twoStates().pair;
  expectOk(await elsewhere.start());
  const foreign = expectError(await elsewhere.send(back));
  const reusing: ReceiptStore<Step<Count>> = { run: () => Promise.resolve({ ok: false, error: foreign } as never) };
  const { pair } = twoStates({ receipts: reusing });
  expectOk(await pair.start());

  const answer = expectError(await pair.send(bump, { by: 1 }, { key: "k" }));

  assert.equal(answer.code, "RECEIPT_STORE_FAILED");
  assert.equal((answer as { machine?: string }).machine, "Pair");
});

test("a copy that receives the same key while the first copy's step is finishing replays it, never runs it again", async () => {
  interface Till {
    paid: number;
  }
  const store: ReceiptStore<Step<Till>> = memoryReceipts();
  const clock = manualClock();
  const open = state<Till>("Open");
  const pay = event<{ amount: number }>("Pay");
  let charged = 0;
  const rules = [
    from(open)
      .on(pay)
      .do(({ context, payload }) => {
        charged++;
        context.paid += payload.amount;
      }),
  ];
  const build = (): StateMachine<Till> =>
    expectOk(
      machine<Till>("Till", {
        initial: open,
        context: { paid: 0 },
        transitions: rules,
        receipts: store,
        scheduler: clock,
      }),
    );
  const [first, second] = [build(), build()];
  expectOk(await first.start());
  expectOk(await second.start());
  await new Promise((settled) => setTimeout(settled, 0));
  // A listener on the first copy forwards the same request to the second, as its step completes.
  let forwarded: ReturnType<StateMachine<Till>["send"]> | undefined;
  first.subscribe(() => {
    forwarded ??= second.send(pay, { amount: 5 }, { key: "order-1" });
  });

  expectOk(await first.send(pay, { amount: 5 }, { key: "order-1" }));
  const replay = expectOk(await forwarded!);

  assert.equal(charged, 1);
  assert.equal(replay.replayed, true);
  assert.equal(second.snapshot().context.paid, 0);
});

test("a replayed step built from a class (its fields are getters) keeps every field", async () => {
  const { pair: first } = twoStates();
  expectOk(await first.start());
  const original = expectOk(await first.send(go));
  /** A stored step as a store might rebuild it: a class whose fields are getters. */
  class StoredStep {
    get machine(): string {
      return original.machine;
    }
    get kind(): Step<Count>["kind"] {
      return original.kind;
    }
    get event(): Step<Count>["event"] {
      return original.event;
    }
    get payload(): unknown {
      return original.payload;
    }
    get from(): Step<Count>["from"] {
      return original.from;
    }
    get to(): Step<Count>["to"] {
      return original.to;
    }
    get transition(): Step<Count>["transition"] {
      return original.transition;
    }
    get revision(): number {
      return original.revision;
    }
    get ran(): Step<Count>["ran"] {
      return original.ran;
    }
    get failures(): Step<Count>["failures"] {
      return original.failures;
    }
    get followers(): Step<Count>["followers"] {
      return original.followers;
    }
    get replayed(): boolean {
      return false;
    }
  }
  const store: ReceiptStore<Step<Count>> = {
    run: () => Promise.resolve(ok({ replayed: true, result: ok(new StoredStep()) })),
  };
  const { pair } = twoStates({ receipts: store });
  expectOk(await pair.start());

  const replay = expectOk(await pair.send(go, undefined, { key: "k" }));

  assert.equal(replay.replayed, true);
  assert.equal(replay.to, original.to);
  assert.equal(replay.event, original.event);
  assert.equal(replay.revision, original.revision);
  assert.equal(replay.transition, original.transition);
});

test("a stored step this machine did not run is a repeat, even if the store calls it new", async () => {
  const { pair: first } = twoStates();
  expectOk(await first.start());
  const original = expectOk(await first.send(go));
  const store: ReceiptStore<Step<Count>> = {
    run: () => Promise.resolve(ok({ replayed: false, result: ok({ ...original }) })),
  };
  const { pair, stateA } = twoStates({ receipts: store });
  expectOk(await pair.start());

  const answer = expectOk(await pair.send(go, undefined, { key: "k" }));

  assert.equal(answer.replayed, true);
  assert.equal(answer.to, original.to);
  assert.ok(Object.isFrozen(answer));
  assert.equal(pair.snapshot().state, stateA);
});
