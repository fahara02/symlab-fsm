/**
 * Nothing throws: every failure is a Result, never an exception or a crash.
 *
 * Each test is an attack from the library review, kept so it can never come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  action,
  actions,
  after,
  event,
  every,
  field,
  follower,
  from,
  guard,
  machine,
  memoryReceipts,
  not,
  ok,
  type ReceiptStore,
  type Scheduler,
  state,
  type Step,
} from "../../index.js";
import { expectError, expectOk, flushPromises } from "../helpers.js";
import { back, bump, type Count, go, twoStates } from "./fixture.js";

test("a clock that throws is reported on the step, and the transition still completes", async () => {
  const broken: Scheduler = {
    schedule: () => {
      throw new Error("timer service down");
    },
  };
  const { pair, stateB } = twoStates({ scheduler: broken });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.to, stateB);
  assert.deepEqual(
    step.failures.map((failure) => [failure.source, failure.phase, failure.error.code]),
    [['time event "Tick"', "timer", "TIMER_FAILED"]],
  );
  assert.match(step.failures[0]!.error.message, /timer service down/);
});

test("a clock that hands back something other than a cancel function is reported", async () => {
  const odd = { schedule: () => "not a function" } as unknown as Scheduler;
  const { pair } = twoStates({ scheduler: odd });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));
  expectOk(await pair.send(back));

  assert.equal(step.failures[0]?.error.code, "TIMER_FAILED");
});

test("a handler that throws something unprintable is still reported", async () => {
  const { pair } = twoStates({
    effect: () => {
      throw Object.create(null);
    },
  });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.failures[0]?.error.code, "HANDLER_THREW");
  assert.match(step.failures[0]!.error.message, /cannot be shown/);
});

test("an error whose message cannot be read is still reported", async () => {
  const hostile = new Error("x");
  Object.defineProperty(hostile, "message", {
    get() {
      throw new Error("no");
    },
  });
  const { pair } = twoStates({
    effect: () => {
      throw hostile;
    },
  });
  expectOk(await pair.start());

  assert.equal(expectOk(await pair.send(go)).failures[0]?.error.code, "HANDLER_THREW");
});

test("bad send options and keys are refused as INVALID_REQUEST", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  const hostileOptions = Object.defineProperty({}, "key", {
    get() {
      throw new Error("no");
    },
  });

  assert.equal(expectError(await pair.send(bump, { by: 1 }, { key: "" })).code, "INVALID_REQUEST");
  assert.equal(expectError(await pair.send(bump, { by: 1 }, hostileOptions)).code, "INVALID_REQUEST");
  assert.equal(expectError(await pair.send(bump, { by: 1 }, { key: 7 } as never)).code, "INVALID_REQUEST");
  expectOk(await pair.send(bump, { by: 1 }, null as never));
});

test("hostile payloads are refused as INVALID_DATA, never thrown", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  let deep: unknown = 1;
  for (let level = 0; level < 100_000; level++) deep = { inner: deep };
  const trap = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("trap");
      },
    },
  );
  const hostileClass = Object.create(
    Object.defineProperty({}, "constructor", {
      get() {
        throw new Error("no");
      },
    }),
  );
  class Items extends Array<number> {}

  for (const payload of [deep, trap, hostileClass, Items.from([1]), Object.assign([1], { extra: 2 })]) {
    const sent = await pair.send(bump, { by: 1, extra: payload } as never);
    assert.equal(expectError(sent).code, "INVALID_DATA");
  }
  assert.equal(pair.snapshot().context.count, 0);
});

test("a __proto__ key cannot smuggle data into a payload", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());

  const sent = await pair.send(bump, JSON.parse('{"__proto__":{"admin":true},"by":1}'));

  assert.equal(expectError(sent).code, "INVALID_DATA");
  assert.match(expectError(sent).message, /payload.__proto__/);
});

test("broken definitions and options are reported, never thrown", () => {
  const trap = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("trap");
      },
    },
  );
  const leader = twoStates().pair;

  assert.equal(expectError(machine("M", undefined as never)).code, "INVALID_DEFINITION");
  assert.equal(
    expectError(machine("M", { initial: state("A"), context: trap, transitions: [] })).code,
    "INVALID_DEFINITION",
  );
  assert.equal(expectError(follower("F", { of: leader, states: null as never })).code, "INVALID_DEFINITION");
});

test("an answer that changes each time it is read cannot leave a step half done", async () => {
  let reads = 0;
  const shifty = {
    value: 1,
    get ok() {
      reads++;
      if (reads > 1) throw new Error("read twice");
      return true;
    },
  };
  const { pair, stateB } = twoStates({ effect: () => shifty });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.to, stateB);
  assert.equal(pair.snapshot().state, stateB);
  expectOk(await pair.send(back));
});

test("an async listener that rejects is ignored, like one that throws", async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown): void => void unhandled.push(reason);
  process.on("unhandledRejection", record);
  try {
    const { pair } = twoStates();
    pair.subscribe(async () => {
      throw new Error("listener failed later");
    });
    expectOk(await pair.start());
    expectOk(await pair.send(go));
    await flushPromises();
    await flushPromises();
  } finally {
    process.off("unhandledRejection", record);
  }

  assert.deepEqual(unhandled, []);
});

test("definitions made from values outside the types are reported, never thrown", () => {
  const go = event("Go");
  const a = state("A");

  const fromNothing = machine("M", {
    initial: a,
    context: {},
    transitions: [
      from({} as never)
        .on(go)
        .to(a),
    ],
  });
  const toText = machine("M", {
    initial: a,
    context: {},
    transitions: [
      from(a)
        .on(go)
        .to("B" as never),
    ],
  });
  const fromNull = machine("M", { initial: a, context: {}, transitions: [from(null as never).on(go)] });
  const noOptions = machine("M", { initial: state("B", null as never), context: {}, transitions: [] });
  const noHandlers = machine("M", {
    initial: state("C", { entry: actions(null as never) as never }),
    context: {},
    transitions: [],
  });

  expectOk(noOptions); // no options at all simply means no entry or exit behaviour
  for (const built of [fromNothing, toText, fromNull, noHandlers]) {
    assert.equal(expectError(built).code, "INVALID_DEFINITION");
  }
  assert.ok(action("ok", () => undefined));
});

test("a name with a line break is refused: it would break diagrams and tables", () => {
  const a = state("A");
  const built = machine("M", { initial: a, context: {}, transitions: [from(a).on(event("Go\n  [*] --> s1")).to(a)] });

  assert.match(expectError(built).message, /line break/);
});

test("handlers and options whose properties are hostile are reported, never thrown", () => {
  const a = state("A");
  const numberName = Object.defineProperty(() => undefined, "name", { value: 42 });
  const noName = Object.defineProperty(() => undefined, "name", { value: undefined });
  const hostileOptions = {
    get entry(): never {
      throw new Error("boom");
    },
  };
  const hostileHandlers = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("trap");
      },
    },
  );

  assert.doesNotThrow(() => from(a).on(event("Go")).do(numberName, noName));
  assert.doesNotThrow(() => state("B", hostileOptions as never));
  assert.doesNotThrow(() => actions(hostileHandlers as never));
  assert.equal(
    expectError(machine("M", { initial: state("C", hostileOptions as never), context: {}, transitions: [] })).code,
    "INVALID_DEFINITION",
  );
});

test("not() of something that is not a guard is a definition mistake, found when the machine is built", () => {
  const a = state("A");
  const built = machine("M", {
    initial: a,
    context: {},
    transitions: [
      from(a)
        .on(event("Go"))
        .when(not(42 as never))
        .to(a),
    ],
  });

  assert.equal(expectError(built).code, "INVALID_DEFINITION");
});

test("names that are not strings are reported, never thrown", () => {
  const a = state("A");

  assert.doesNotThrow(() => action(Symbol("x") as never, () => undefined));
  assert.doesNotThrow(() => guard(Symbol("x") as never, () => true));
  assert.doesNotThrow(() => after(10, Symbol("x") as never));
  assert.doesNotThrow(() =>
    from({
      get name(): never {
        throw new Error("boom");
      },
    } as never).on(event("Go")),
  );
  const built = machine("M", {
    initial: a,
    context: {},
    transitions: [
      from(a)
        .on(after(10, Symbol("x") as never))
        .to(a),
    ],
  });
  assert.equal(expectError(built).code, "INVALID_DEFINITION");
});

test("actions() names every handler it can read; one that cannot be read is reported when the machine is built", () => {
  const out = actions({
    beep: () => undefined,
    get heaterOn(): never {
      throw new Error("boom");
    },
  });
  const unlistable = actions(
    new Proxy({} as Record<"heaterOn", () => void>, {
      ownKeys() {
        throw new Error("trap");
      },
    }),
  );
  const a = state("A", { entry: out.beep });

  const one = machine("M", { initial: state("B", { entry: out.heaterOn }), context: {}, transitions: [] });
  const other = machine("N", { initial: state("C", { entry: unlistable.heaterOn }), context: {}, transitions: [] });

  assert.equal(a.entry.length, 1);
  assert.equal(expectError(one).code, "INVALID_DEFINITION");
  assert.equal(expectError(other).code, "INVALID_DEFINITION");
});

test("a machine's methods work when taken off it: const { send } = machine", async () => {
  const { pair } = twoStates();
  const { start, send, snapshot, subscribe, describe, stop } = pair;
  let told = 0;
  subscribe(() => void told++);

  expectOk(await start());
  expectOk(await send(go));

  assert.equal(snapshot().state.name, "B");
  assert.equal(describe().name, "Pair");
  assert.equal(told, 2);
  expectOk(await stop());
});

test("a machine shows nothing of its engine: only the public methods", () => {
  const { pair } = twoStates();

  assert.deepEqual(Object.keys(pair).sort(), [
    "can",
    "describe",
    "name",
    "send",
    "snapshot",
    "start",
    "stop",
    "subscribe",
  ]);
  assert.equal(Object.isFrozen(pair), true);
});

test("a Proxy that throws on every question is reported by each definition function, never thrown", () => {
  const hostile = new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error("trap");
      },
      get() {
        throw new Error("trap");
      },
    },
  ) as never;
  const a = state("A");
  const go = event("Go");

  assert.doesNotThrow(() => from(hostile).on(go));
  assert.doesNotThrow(() => from(a).on(hostile));
  assert.doesNotThrow(() => from(a).on(go).when(hostile));
  assert.doesNotThrow(() => from(a).on(go).do(hostile));
  assert.doesNotThrow(() => from(a).on(go).to(hostile));
  assert.doesNotThrow(() => not(hostile));
  assert.doesNotThrow(() => field<{ n: number }>("n").cycle(null as never));
  const built = machine("M", { initial: a, context: {}, transitions: [from(a).on(go).do(hostile)] });
  assert.equal(expectError(built).code, "INVALID_DEFINITION");
});

test("a value whose kind cannot be read is still refused at its exact place", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  const odd = Object.create(
    new Proxy(
      {},
      {
        get() {
          throw new Error("boom");
        },
      },
    ),
  ) as object;

  const sent = await pair.send(bump, { by: 1, odd } as never);

  assert.equal(expectError(sent).code, "INVALID_DATA");
  assert.match(expectError(sent).message, /^payload\.odd is a class instance\.$/);
});

test("refusals read as English: an Error, a Date", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());

  const withError = await pair.send(bump, { by: 1, e: new Error("x") } as never);
  const withDate = await pair.send(bump, { by: 1, d: new Date(0) } as never);

  assert.match(expectError(withError).message, /payload\.e is an Error\./);
  assert.match(expectError(withDate).message, /payload\.d is a Date\./);
});

test("actions() of something that is not an object reports each action when the machine is built", () => {
  const out = actions(null as never) as Record<string, never>;

  const built = machine("M", { initial: state("S", { entry: out.heaterOn }), context: {}, transitions: [] });

  assert.equal(expectError(built).code, "INVALID_DEFINITION");
});

test("memoryReceipts() with hostile arguments answers every request with the reason, never a throw", async () => {
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error("trap");
      },
    },
  );
  const step = (): Promise<{ ok: true; value: number }> => Promise.resolve({ ok: true, value: 1 });
  const throwingKeep = {
    get keepForMs(): never {
      throw new Error("boom");
    },
  };

  const stores = [
    memoryReceipts(hostile as never),
    memoryReceipts(5, hostile as never),
    memoryReceipts(5, throwingKeep),
    memoryReceipts(Symbol("five") as never),
  ];

  for (const store of stores) {
    const answer = await (store as ReceiptStore<number>).run("k", "f", step);
    assert.equal(expectError(answer).code, "RECEIPT_STORE_FAILED");
  }
});

test("a definition wrapped in a Proxy is reported as not made by this library, never thrown", () => {
  const a = new Proxy(state("A"), {});
  const go = new Proxy(event("Go"), {});
  const ready = new Proxy(
    guard("ready", () => true),
    {},
  );

  assert.doesNotThrow(() => from(a as never).on(event("Go")));
  assert.doesNotThrow(() => from(state("B")).on(go));
  assert.doesNotThrow(() => from(state("C")).on(event("Go")).when(ready));
  assert.doesNotThrow(() => not(ready));
  assert.doesNotThrow(() =>
    state("D", {
      entry: new Proxy(
        action("beep", () => undefined),
        {},
      ),
    }),
  );
  const b = state("B");
  const built = machine("M", { initial: b, context: {}, transitions: [from(b).on(go).to(b)] });
  assert.equal(expectError(built).code, "INVALID_DEFINITION");
  assert.match(expectError(built).message, /needs an event/);
});

test("machine() and follower() refuse a Proxy of a state by name, even one that forwards every read", () => {
  const forwarding = <T extends object>(target: T): T =>
    new Proxy(target, { get: (real, key) => Reflect.get(real, key, real) as unknown });
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));

  const asInitial = machine("M", { initial: forwarding(state("A")), context: {}, transitions: [] });
  const asPair = follower("F", { of: leader, states: [[idle, forwarding(state("Shown"))]], transitions: [] });

  assert.match(expectError(asInitial).message, /must be a state made by state\(\)/);
  assert.match(expectError(asPair).message, /Each pair must be \[their state, my state\]/);
});

test("a Proxy that passes instanceof but throws on every read is reported by from(), when() and not(), never thrown", () => {
  const throwing = <T extends object>(target: T): T =>
    new Proxy(target, {
      get() {
        throw new Error("trap");
      },
    });
  const go = event("Go");

  assert.doesNotThrow(() => from(throwing(state("A"))).on(go));
  assert.doesNotThrow(() =>
    from(state("B"))
      .on(go)
      .when(throwing(guard("ready", () => true))),
  );
  assert.doesNotThrow(() =>
    from(state("C"))
      .on(go)
      .do(throwing(action("beep", () => undefined))),
  );
  assert.doesNotThrow(() => not(throwing(guard("ready", () => true))));
});

test("a payload array whose length changes between reads is walked by its first length, never for ever", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  let reads = 0;
  const lying = new Proxy([], {
    get(target, key, receiver) {
      if (key === "length") return reads++ < 1 ? 0 : Infinity;
      return Reflect.get(target, key, receiver) as unknown;
    },
  });

  const step = expectOk(await pair.send(bump, { by: 1, items: lying } as never));

  assert.deepEqual(step.payload, { by: 1, items: [] });
});

test("a rule whose target is not a state is reported at build, so describe() never meets one", () => {
  const a = state("A");
  const go = event("Go");

  const toEvent = machine("M", {
    initial: a,
    context: {},
    transitions: [
      from(a)
        .on(go)
        .to(event("X") as never),
    ],
  });
  const toAction = machine("N", {
    initial: a,
    context: {},
    transitions: [
      from(a)
        .on(go)
        .to(action("beep", () => undefined) as never),
    ],
  });

  assert.match(expectError(toEvent).message, /its target must be a state/);
  assert.match(expectError(toAction).message, /its target must be a state/);
});

test("a delay or a field key that is not what the types ask for is reported, never thrown", () => {
  assert.doesNotThrow(() => after(Symbol("ms") as never));
  assert.doesNotThrow(() => every(Symbol("ms") as never));
  assert.doesNotThrow(() => field(Symbol("key") as never));
});

test("an array with a hole is refused as a hole, and cycle() of an unreadable list is a definition mistake", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  const holey: unknown[] = [1, 2, 3];
  delete holey[1];
  (holey as unknown as Record<string, unknown>)["extra"] = 4;

  const sent = await pair.send(bump, { by: 1, items: holey } as never);
  const revoked = Proxy.revocable([1, 2], {});
  revoked.revoke();

  assert.match(expectError(sent).message, /payload\.items\[1\] is a hole/);
  assert.doesNotThrow(() => field<{ n: number }>("n").cycle(revoked.proxy as never));
});

test("a store answering with a promise whose parts throw when read: the caller still gets the step", async () => {
  const hostile = new Promise<never>(() => undefined);
  Object.defineProperty(hostile, "constructor", {
    get: () => {
      throw new Error("no constructor");
    },
  });
  let runs = 0;
  const store: ReceiptStore<Step<Count>> = {
    run: (_key, _fingerprint, execute) => {
      void execute();
      return hostile;
    },
  };
  const { pair } = twoStates({ effect: () => void runs++, receipts: store });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go, undefined, { key: "k" }));

  assert.equal(runs, 1);
  assert.equal(step.failures.at(-1)?.phase, "receipt");
  assert.equal(step.failures.at(-1)?.error.code, "RECEIPT_STORE_FAILED");
});

/** An answer whose `ok` cannot be read: the types accept it (a class with a getter). */
class Unreadable {
  get ok(): true {
    throw new Error("ok cannot be read");
  }
}

test("not() of a guard whose later answer cannot be read reports HANDLER_THREW, as the guard itself does", async () => {
  const unreadable = guard<Count>("unreadable", () => Promise.resolve(new Unreadable() as never));
  const stateA = state<Count>("A");
  const stateB = state<Count>("B");
  const pair = expectOk(
    machine<Count>("Pair", {
      initial: stateA,
      context: { count: 0 },
      transitions: [from(stateA).on(go).when(not(unreadable)).to(stateB)],
    }),
  );
  expectOk(await pair.start());

  const asked = await pair.send(go);

  assert.equal(expectError(asked).code, "HANDLER_THREW");
  assert.equal(pair.snapshot().state, stateA);
});

test("a store whose answer cannot be read fails the request, and the machine keeps working", async () => {
  const store: ReceiptStore<Step<Count>> = { run: () => Promise.resolve(new Unreadable() as never) };
  const { pair } = twoStates({ receipts: store });
  expectOk(await pair.start());

  const refused = await pair.send(go, undefined, { key: "k" });

  assert.equal(expectError(refused).code, "RECEIPT_STORE_FAILED");
  expectOk(await pair.send(go));
});

test("a store replaying a step whose fields cannot be read fails the request, and the machine keeps working", async () => {
  const unreadableStep = {
    get to(): never {
      throw new Error("to cannot be read");
    },
  };
  const store: ReceiptStore<Step<Count>> = {
    run: () => Promise.resolve(ok({ replayed: true, result: ok(unreadableStep as never) })),
  };
  const { pair, stateA } = twoStates({ receipts: store });
  expectOk(await pair.start());

  const refused = await pair.send(go, undefined, { key: "k" });

  assert.equal(expectError(refused).code, "RECEIPT_STORE_FAILED");
  assert.equal(pair.snapshot().state, stateA);
  expectOk(await pair.send(go));
});
