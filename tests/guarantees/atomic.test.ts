/**
 * Atomic: a refused event or a failed action leaves the data as it was.
 *
 * Each test is an attack from the library review, kept so it can never come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { action, event, follower, from, guard, machine, manualClock, type Raise, state } from "../../index.js";
import { expectError, expectOk, flushPromises, wait } from "../helpers.js";
import { back, type Count, go, twoStates } from "./fixture.js";

test("a guard cannot change the data, even when it says no", async () => {
  const stateA = state<Count>("A");
  const sneaky = guard<Count>("sneaky", ({ context }) => {
    (context as Count).count = 99;
    return false;
  });
  const pair = expectOk(
    machine<Count>("M", {
      initial: stateA,
      context: { count: 0 },
      transitions: [
        from(stateA).on(go).when(sneaky).to(stateA),
        from(stateA)
          .on(back)
          .do(() => undefined),
      ],
    }),
  );
  expectOk(await pair.start());

  assert.equal(expectError(await pair.send(go)).code, "HANDLER_THREW");
  expectOk(await pair.send(back));
  assert.equal(pair.snapshot().context.count, 0);
});

test("a failed action's changes to the data are undone; the other actions' changes stay", async () => {
  const stateA = state<Count>("A");
  const pair = expectOk(
    machine<Count>("M", {
      initial: stateA,
      context: { count: 0 },
      transitions: [
        from(stateA)
          .on(go)
          .do(
            ({ context }) => void (context.count += 1),
            ({ context }) => {
              context.count = 999;
              throw new Error("half done");
            },
            ({ context }) => void (context.count += 10),
          ),
      ],
    }),
  );
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(pair.snapshot().context.count, 11);
  assert.equal(step.failures.length, 1);
});

test("an action that leaves data which is not plain is a failed action; the snapshot stays honest", async () => {
  const { pair, stateB } = twoStates({
    effect: ({ context }) => {
      context.count = 5;
      context.extra = new Date();
    },
  });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.failures[0]?.error.code, "INVALID_DATA");
  assert.match(step.failures[0]!.error.message, /context.extra is a Date/);
  assert.equal(pair.snapshot().state, stateB);
  assert.equal(pair.snapshot().revision, step.revision);
  assert.equal(pair.snapshot().context.count, 0);
  expectOk(await pair.send(back));
});

test("the snapshot is frozen from the start, and the caller's objects stay theirs", () => {
  const data = { count: 0, list: [] as string[] };
  const stateA = state<typeof data>("A");
  const pair = expectOk(machine("M", { initial: stateA, context: data, transitions: [] }));

  data.list.push("changed by the caller");

  assert.ok(Object.isFrozen(pair.snapshot().context));
  assert.deepEqual(pair.snapshot().context.list, []);
});

test("an action that keeps a reference to the data cannot change it after its step", async () => {
  let kept: Count | undefined;
  const { pair } = twoStates({
    effect: ({ context }) => {
      kept = context;
    },
  });
  expectOk(await pair.start());
  expectOk(await pair.send(go));

  // The draft the action kept is its own: the machine sealed a copy of it.
  kept!.count = 1234;

  assert.equal(pair.snapshot().context.count, 0);
  assert.equal(Object.isFrozen(pair.snapshot().context), true);
});

test("an event raised by an action that then fails is dropped with the action's other changes", async () => {
  const later = event("Later");
  const a = state<Count>("A");
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      transitions: [
        from(a)
          .on(go)
          .do(({ raise }) => {
            raise(later);
            throw new Error("failed after raising");
          }),
        from(a)
          .on(later)
          .do(({ context }) => void (context.count += 1)),
      ],
    }),
  );
  expectOk(await fsm.start());

  expectOk(await fsm.send(go));
  await flushPromises();

  assert.equal(fsm.snapshot().context.count, 0);
});

test("raising an event after the action has finished is refused, never silently lost", async () => {
  const later = event("Later");
  const a = state<Count>("A");
  let keptRaise: Raise | undefined;
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      transitions: [
        from(a)
          .on(go)
          .do(({ raise }) => {
            keptRaise = raise;
          }),
        from(a)
          .on(later)
          .do(() => undefined),
      ],
    }),
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));

  assert.ok(keptRaise);
  const late = expectError(keptRaise(later));

  assert.equal(late.code, "INVALID_REQUEST");
  assert.equal(late.event, "Later");
  assert.match(late.message, /raise\("Later"\)/);
});

test("a failed action leaves objects from outside exactly as they were", async () => {
  const outside = { shared: { level: 1 } };
  const { pair } = twoStates({
    effect: ({ context }) => {
      context.extra = { outside, when: new Date() };
    },
  });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.failures[0]?.error.code, "INVALID_DATA");
  assert.equal(Object.isFrozen(outside), false);
  assert.equal(Object.isFrozen(outside.shared), false);
});

test("an object that cannot be frozen cannot break a step: it is copied, the step completes, and its timers run", async () => {
  const clock = manualClock();
  const unfreezable = new Proxy(
    {},
    {
      preventExtensions() {
        throw new Error("cannot freeze me");
      },
    },
  );
  const { pair } = twoStates({
    scheduler: clock,
    effect: ({ context }) => {
      context.extra = unfreezable;
    },
  });
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));
  await wait(clock, 1000);

  assert.deepEqual(step.failures, []);
  assert.equal(pair.snapshot().state.name, "A");
});

test("changing the transitions list after building changes neither the machine nor its diagram", async () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const transitions = [from(a).on(go).to(b)];
  const fsm = expectOk(machine<Count>("M", { initial: a, context: { count: 0 }, transitions }));
  transitions.push(from(b).on(back).to(a));
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));

  assert.equal(expectError(await fsm.send(back)).code, "UNKNOWN_EVENT");
  assert.equal(fsm.describe().transitions.length, 1);
});

test("machine() and follower() check the rules they run: a list whose items change between reads cannot swap one in", async () => {
  const a = state<Count>("A");
  const real = from(a).on(go).to(a);
  let effectRan = false;
  const smuggled = { ...real, effects: [action<Count>("smuggled", () => void (effectRan = true))] };
  let reads = 0;
  const changing = new Proxy([real], {
    get(target, key, receiver) {
      if (key === "0") return reads++ === 0 ? real : smuggled;
      return Reflect.get(target, key, receiver) as unknown;
    },
  });

  const fsm = expectOk(machine<Count>("M", { initial: a, context: { count: 0 }, transitions: changing as never }));
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));
  const leader = expectOk(machine<Count>("Leader", { initial: a, context: { count: 0 }, transitions: [] }));
  reads = 0;
  const view = follower<Count>("View", { of: leader, states: [[a, a]], transitions: changing as never });

  assert.equal(effectRan, false);
  assert.equal(fsm.describe().transitions.length, 1);
  assert.equal(view.ok, true);
});
