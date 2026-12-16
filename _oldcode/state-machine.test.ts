/** Public-contract tests: Node execution, nominal objects, generic errors and RTC behavior. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  state,
  stateAction,
  stateEvent,
  transitionAction,
  controlAction,
  controlEvent,
  event,
  controlValue,
  condition,
  guard,
  transitionTable,
  stateMachine,
  syncEvent,
  syncCondition,
  syncLink,
  success,
  failure,
  memoryReceiptStore,
  type Dispatch,
  type ErrorInfo,
  type FsmError,
  type Result,
  type Scheduler,
  type StateHandler,
  type StateMachine,
} from "./index.js";
function value<T, E extends ErrorInfo>(result: Result<T, E>): T {
  if (!result.ok) assert.fail(result.error.code + ": " + result.error.message);
  return result.value;
}
function error<T, E extends ErrorInfo>(result: Result<T, E>, code: string): E {
  if (result.ok) assert.fail("Expected " + code);
  assert.equal(result.value, null);
  assert.equal(result.error.code, code);
  return result.error;
}
const latch = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
interface Context {
  count: number;
}
class Clock implements Scheduler {
  readonly jobs: { fire: () => void; cancelled: boolean; delay: number }[] = [];
  schedule(delay: number, fire: () => void) {
    const job = { fire, cancelled: false, delay };
    this.jobs.push(job);
    return success(() => {
      job.cancelled = true;
      return success(undefined);
    });
  }
}
function fixture() {
  const begin = controlEvent("Begin"),
    back = controlEvent("Back"),
    inspect = controlEvent("Inspect");
  const ready = state<Context>("Ready"),
    active = state<Context>("Active");
  const always = condition<Context>("Always"),
    allowed = guard<Context>("Allowed");
  const count = controlValue<Context>("Count", "count"),
    increment = controlAction("Increment", count.add(1));
  const table = transitionTable("Counter", [
    [ready, begin, always, allowed, active, []],
    [active, back, always, allowed, ready, []],
    [active, inspect, always, allowed, null, [increment]],
  ]);
  const machine = value(
    stateMachine("Counter", { initial: ready, table, context: { count: 0 } }),
  );
  return {
    machine,
    begin,
    back,
    inspect,
    ready,
    active,
    always,
    allowed,
    increment,
    table,
  };
}

test("only named factories/raw rows are needed; duplicate labels do not route", async () => {
  const f = fixture();
  error(await f.machine.send(f.begin), "NOT_STARTED");
  value(await f.machine.start());
  const duplicate = controlEvent("Begin");
  assert.notEqual(duplicate.id, f.begin.id);
  error(await f.machine.send(duplicate), "UNKNOWN_EVENT");
  const moved = value(await f.machine.send(f.begin));
  assert.equal(moved.to, f.active);
  assert.equal(value(f.machine.snapshot()).state, f.active);
  assert.equal(Reflect.set(f.begin, "id", duplicate.id), false);
  value(await f.machine.stop());
  error(await f.machine.send(f.begin), "ALREADY_STOPPED");
});

test("listener registration cannot alter an in-flight macrostep", async () => {
  const f = fixture(),
    entered = latch(),
    resume = latch();
  value(
    await f.machine.setActions(
      new Map([
        [
          f.increment,
          async () => {
            entered.release();
            await resume.promise;
            return success(undefined);
          },
        ],
      ]),
    ),
  );
  value(await f.machine.start());
  value(await f.machine.send(f.begin));
  const moving = f.machine.send(f.inspect);
  await entered.promise;
  error(
    f.machine.subscribe(() => success(undefined)),
    "MACHINE_BUSY",
  );
  resume.release();
  value(await moving);
  const unsubscribe = value(f.machine.subscribe(() => success(undefined)));
  value(unsubscribe());
  value(await f.machine.stop());
});

test("sparse or accessor-backed traces cannot escape callback Result validation", async () => {
  const f = fixture();
  value(await f.machine.start());
  const trace = new Array(1);
  value(
    await f.machine.setConditions(
      new Map([
        [
          f.always,
          () =>
            ({
              ok: false,
              value: null,
              error: { code: "BROKEN", message: "Bad trace" },
              trace,
            }) as never,
        ],
      ]),
    ),
  );
  error(await f.machine.send(f.begin), "INVALID_CALLBACK_RESULT");
  let invoked = false;
  Object.defineProperty(trace, "0", {
    get() {
      invoked = true;
      return { phase: "guard" };
    },
  });
  error(await f.machine.send(f.begin), "INVALID_CALLBACK_RESULT");
  assert.equal(invoked, false);
  value(await f.machine.stop());
});

test("timer adapter failures are explicit operation diagnostics without reversing an accepted transition", async () => {
  const tick = controlEvent("Tick", { afterMs: 1 }),
    go = controlEvent("Go"),
    ready = state<Context>("Ready"),
    timed = state<Context>("Timed", { events: [tick] });
  const yes = condition<Context>("Yes"),
    allowed = guard<Context>("Allowed");
  const scheduler: Scheduler = {
    schedule() {
      return failure({
        source: "fsm",
        code: "SCHEDULER_FAILED",
        message: "Timer unavailable",
      });
    },
  };
  const table = transitionTable("Timers", [
    [ready, go, yes, allowed, timed, []],
    [timed, tick, yes, allowed, null, []],
  ]);
  const machine = value(
    stateMachine("Timers", {
      initial: ready,
      table,
      context: { count: 0 },
      scheduler,
    }),
  );
  value(await machine.start());
  const moved = value(await machine.send(go));
  assert.equal(moved.to, timed);
  assert.equal(moved.runtime.length, 1);
  error(moved.runtime[0]!, "SCHEDULER_FAILED");
  assert.equal(value(machine.snapshot()).lastError?.code, "SCHEDULER_FAILED");
  value(await machine.stop());
  const initial = value(
    stateMachine("Initial timer", {
      initial: timed,
      table,
      context: { count: 0 },
      scheduler,
    }),
  );
  const started = value(await initial.start());
  assert.equal(started.runtime.length, 1);
  value(await initial.stop());
});

test("sync lifecycle ownership is FIFO; a new source cannot silently acquire a stopped target", async () => {
  const update = syncEvent<Context>("Update"),
    entered = latch(),
    resume = latch();
  const leave = stateAction<Context>("Delayed exit", async () => {
    entered.release();
    await resume.promise;
    return success(undefined);
  });
  const react = stateEvent<Context>("Update state", update, []),
    targetState = state<Context>("Target", { exit: [leave], events: [react] });
  const target = value(
    stateMachine("Target", {
      initial: targetState,
      table: transitionTable<Context>("Target", []),
      context: { count: 0 },
    }),
  );
  const sourceState = state<Context>("Source"),
    table = transitionTable<Context>("Source", []),
    link = syncLink("Target link", update, target);
  const a = value(
    stateMachine("A", {
      initial: sourceState,
      table,
      context: { count: 0 },
      sync: [link],
    }),
  );
  const b = value(
    stateMachine("B", {
      initial: sourceState,
      table,
      context: { count: 0 },
      sync: [link],
    }),
  );
  value(await a.start());
  const stopping = a.stop();
  await entered.promise;
  const starting = b.start();
  resume.release();
  value(await stopping);
  error(await starting, "ALREADY_STOPPED");
  assert.equal(value(b.snapshot()).status, "idle");
});

test("requested sync lifecycle reports retain failures from target initial entry actions", async () => {
  const update = syncEvent<Context>("Update"),
    domain = { code: "PORT_OFFLINE", message: "No device", port: 7 } as const;
  const failed = stateAction<Context, typeof domain>("Device entry", () =>
    failure(domain),
  );
  const react = stateEvent<Context, typeof domain>("Update", update, []),
    initial = state("Target", { entry: [failed], events: [react] });
  const target = value(
    stateMachine("Target", {
      initial,
      table: transitionTable<Context, typeof domain>("Target", []),
      context: { count: 0 },
    }),
  );
  const source = state<Context, typeof domain>("Source"),
    machine = value(
      stateMachine("Source", {
        initial: source,
        table: transitionTable<Context, typeof domain>("Source", []),
        context: { count: 0 },
        sync: [syncLink("Target", update, target)],
      }),
    );
  const result = value(await machine.start(true));
  assert.equal(result.links.length, 1);
  const child = value(result.links[0]!.result);
  assert.equal(child.actions.length, 1);
  const report = child.actions[0]!.result;
  assert.equal(report.ok, false);
  if (!report.ok) assert.equal(report.error, domain);
  value(await machine.stop());
});

test("every current-state candidate consumes the same immutable Signal before first-enabled selection", async () => {
  const signalEvent = controlEvent("Request"),
    otherEvent = controlEvent("Other");
  const ready = state<Context>("Ready"),
    done = state<Context>("Done");
  const seen: object[] = [],
    executed: string[] = [];
  const first = condition<Context>("First", ({ signal }) => {
    seen.push(signal);
    return success(true);
  });
  const second = condition<Context>("Second", ({ signal }) => {
    seen.push(signal);
    return success(true);
  });
  const never = condition<Context>("Unrelated", () => {
    assert.fail("Other-state predicate must not run");
  });
  const allowed = guard<Context>("Allowed");
  const firstEffect = transitionAction<Context>("First effect", () => {
    executed.push("first");
    return success(undefined);
  });
  const secondEffect = transitionAction<Context>("Second effect", () => {
    executed.push("second");
    return success(undefined);
  });
  const table = transitionTable("Selection", [
    [ready, signalEvent, first, allowed, done, [firstEffect]],
    [ready, signalEvent, second, allowed, done, [secondEffect]],
    [done, signalEvent, never, allowed, null, []],
    [ready, otherEvent, never, allowed, null, []],
  ]);
  const machine = value(
    stateMachine("Selection", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  value(await machine.send(signalEvent));
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
  assert.equal(Object.isFrozen(seen[0]), true);
  assert.deepEqual(executed, ["first"]);
});

test("conditions and guards are separate; false rows fall through without effects", async () => {
  const request = controlEvent("Request"),
    ready = state<Context>("Ready"),
    done = state<Context>("Done");
  const order: string[] = [];
  const no = condition<Context>("No", () => {
    order.push("condition-false");
    return success(false);
  });
  const yes = condition<Context>("Yes"),
    denied = guard<Context>("Denied", () => {
      order.push("guard-false");
      return success(false);
    }),
    allowed = guard<Context>("Allowed");
  const wrong = transitionAction<Context>("Wrong", () => {
    assert.fail("Disabled effect");
  });
  const table = transitionTable("Checks", [
    [ready, request, no, allowed, done, [wrong]],
    [ready, request, yes, denied, done, [wrong]],
    [ready, request, yes, allowed, done, []],
  ]);
  const machine = value(
    stateMachine("Checks", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  value(await machine.send(request));
  assert.deepEqual(order, ["condition-false", "guard-false"]);
  assert.equal(value(machine.snapshot()).state, done);
});

test("state effects and transition effects use distinct scopes and deterministic lifecycle order", async () => {
  const request = controlEvent("Request"),
    order: string[] = [];
  const entry = stateAction<Context>("Entry", ({ phase, state }) => {
    assert.equal(phase, "entry");
    order.push("entry:" + state.name);
    return success(undefined);
  });
  const exit = stateAction<Context>("Exit", ({ phase }) => {
    assert.equal(phase, "exit");
    order.push("exit");
    return success(undefined);
  });
  const effect = transitionAction<Context>("Effect", ({ from, to }) => {
    assert.equal(from.name, "Ready");
    assert.equal(to.name, "Active");
    order.push("effect");
    return success("receipt");
  });
  const ready = state("Ready", { entry: [entry], exit: [exit] }),
    active = state("Active", { entry: [entry] });
  const table = transitionTable("Lifecycle", [
    [
      ready,
      request,
      condition<Context>("Always"),
      guard<Context>("Allowed"),
      active,
      [effect],
    ],
  ]);
  const machine = value(
    stateMachine("Lifecycle", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  const result = value(
    await machine.send(request, undefined, { reportActions: true }),
  );
  assert.deepEqual(order, ["entry:Ready", "exit", "effect", "entry:Active"]);
  assert.deepEqual(
    result.actions.map((report) => report.phase),
    ["exit", "effect", "entry"],
  );
  assert.equal(value(result.actions[1]!.result), "receipt");
});

interface PortError extends ErrorInfo {
  readonly code: "PORT_REJECTED";
  readonly device: number;
}
test("typed domain errors and thrown actions are reports; the permitted transition and later actions continue", async () => {
  const request = controlEvent("Request"),
    back = controlEvent("Back"),
    domain: PortError = {
      code: "PORT_REJECTED",
      message: "Expected device refusal",
      device: 7,
    };
  const rejected: StateHandler<Context, PortError> = () => failure(domain);
  const failed = stateAction("Rejected state action", rejected);
  const thrown = transitionAction<Context, PortError>(
    "Thrown effect",
    async () => {
      throw new Error("Private exception text");
    },
  );
  let continued = false;
  const next = transitionAction<Context, PortError>("Continue", () => {
    continued = true;
    return success(undefined);
  });
  const ready = state("Ready", { exit: [failed] }),
    active = state("Active", { entry: [failed] });
  const always = condition<Context>("Always"),
    allowed = guard<Context>("Allowed");
  const table = transitionTable<Context, PortError>("Independent effects", [
    [ready, request, always, allowed, active, [thrown, next]],
    [active, back, always, allowed, ready, []],
  ]);
  const machine = value(
    stateMachine("Independent effects", {
      initial: ready,
      table,
      context: { count: 0 },
    }),
  );
  value(await machine.start());
  const result = value(
    await machine.send(request, undefined, { reportActions: true }),
  );
  assert.equal(result.to, active);
  assert.equal(continued, true);
  assert.equal(result.actions.length, 4);
  const retained = error(result.actions[0]!.result, "PORT_REJECTED");
  assert.equal(retained, domain);
  assert.equal((retained as PortError).device, 7);
  error(result.actions[1]!.result, "CALLBACK_THROWN");
  assert.equal(result.actions[1]!.result.trace[0]!.action, "Thrown effect");
  assert.equal(
    JSON.stringify(result.actions[1]!.result, (_, item) =>
      typeof item === "bigint" ? String(item) : item,
    ).includes("Private exception text"),
    false,
  );
  value(await machine.send(back));
  assert.equal(value(machine.snapshot()).state, ready);
});

test("predicate failure preserves the typed error, invokes no effects and the machine remains usable", async () => {
  const request = controlEvent("Request"),
    ready = state<Context>("Ready"),
    active = state<Context>("Active");
  let effects = 0;
  const domain: PortError = {
    code: "PORT_REJECTED",
    message: "Policy refused",
    device: 5,
  };
  const check = guard<Context, PortError>("Policy", () => failure(domain));
  const effect = transitionAction<Context>("Effect", () => {
    effects++;
    return success(undefined);
  });
  const table = transitionTable<Context, PortError>("Predicate error", [
    [ready, request, condition<Context>("Always"), check, active, [effect]],
  ]);
  const machine = value(
    stateMachine("Predicate error", {
      initial: ready,
      table,
      context: { count: 0 },
    }),
  );
  value(await machine.start());
  const denied = await machine.send(request);
  assert.equal(error(denied, "PORT_REJECTED"), domain);
  assert.equal(denied.trace[0]!.phase, "dispatch");
  assert.equal(effects, 0);
  value(await machine.setGuards(new Map([[check, () => success(true)]])));
  value(await machine.send(request));
  assert.equal(effects, 1);
});

test("malformed Result traces and non-boolean predicate values cannot escape as typed results", async () => {
  const f = fixture();
  value(await f.machine.start());
  const bad = (() => ({
    ok: true,
    value: true,
    error: null,
    trace: [42],
  })) as unknown as () => Result<boolean>;
  value(await f.machine.setGuards(new Map([[f.allowed, bad]])));
  error(await f.machine.send(f.begin), "INVALID_CALLBACK_RESULT");
  const notBoolean = (() => success("yes")) as unknown as () => Result<boolean>;
  value(await f.machine.setGuards(new Map([[f.allowed, notBoolean]])));
  error(await f.machine.send(f.begin), "INVALID_CALLBACK_RESULT");
  value(await f.machine.setGuards(new Map([[f.allowed, () => success(true)]])));
  value(await f.machine.send(f.begin));
});

test("FIFO serializes concurrent requests and registry changes; snapshots cannot reveal partial steps", async () => {
  const gate = latch(),
    entered = latch(),
    request = controlEvent("Request"),
    log: string[] = [];
  const ready = state<Context>("Ready"),
    always = condition<Context>("Always"),
    allowed = guard<Context>("Allowed");
  const action = transitionAction<Context>("External I/O", async () => {
    log.push("old:start");
    entered.release();
    await gate.promise;
    log.push("old:end");
    return success(undefined);
  });
  const table = transitionTable("FIFO", [
    [ready, request, always, allowed, null, [action]],
  ]);
  const machine = value(
    stateMachine("FIFO", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  const first = machine.send(request);
  await entered.promise;
  const update = machine.setActions(
    new Map([
      [
        action,
        () => {
          log.push("new");
          return success(undefined);
        },
      ],
    ]),
  );
  const second = machine.send(request);
  error(machine.snapshot(), "MACHINE_BUSY");
  gate.release();
  value(await first);
  value(await update);
  value(await second);
  assert.deepEqual(log, ["old:start", "old:end", "new"]);
  const description = value(machine.describe());
  assert.equal(Object.isFrozen(description.outgoing[0]!.candidates), true);
});

test("many concurrent internal events execute once in order and input context is not shared", async () => {
  const f = fixture();
  value(await f.machine.start());
  value(await f.machine.send(f.begin));
  const results = await Promise.all(
    Array.from({ length: 100 }, () => f.machine.send(f.inspect)),
  );
  results.forEach(value);
  assert.equal(value(f.machine.snapshot()).context.count, 100);
  assert.equal(value(f.machine.snapshot()).revision, 101);
});

test("raised events run after the current step without nested-await deadlock", async () => {
  const next = controlEvent("Next"),
    ready = state<Context>("Ready"),
    active = state<Context>("Active"),
    done = state<Context>("Done");
  const raiseNext = transitionAction<Context>("Raise", ({ raise }) =>
    raise(next),
  );
  const first = controlEvent("First"),
    always = condition<Context>("Always"),
    allowed = guard<Context>("Allowed");
  const table = transitionTable("Raised", [
    [ready, first, always, allowed, active, [raiseNext]],
    [active, next, always, allowed, done, []],
  ]);
  const machine = value(
    stateMachine("Raised", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  assert.equal(value(await machine.send(first)).to, active);
  value(await machine.start());
  assert.equal(value(machine.snapshot()).state, done);
});

test("self transitions reenter; state event reactions run without exit/reentry", async () => {
  const tick = controlEvent("Tick"),
    again = controlEvent("Again"),
    log: string[] = [];
  const entry = stateAction<Context>("Enter", () => {
    log.push("enter");
    return success(undefined);
  });
  const exit = stateAction<Context>("Exit", () => {
    log.push("exit");
    return success(undefined);
  });
  const react = stateAction<Context>("React", ({ phase }) => {
    assert.equal(phase, "event");
    log.push("event");
    return success(undefined);
  });
  const ready = state("Ready", {
    entry: [entry],
    exit: [exit],
    events: [stateEvent("Tick reaction", tick, [react])],
  });
  const table = transitionTable("Internal", [
    [
      ready,
      again,
      condition<Context>("Always"),
      guard<Context>("Allowed"),
      ready,
      [],
    ],
  ]);
  const machine = value(
    stateMachine("Internal", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  value(await machine.send(tick));
  value(await machine.send(again));
  assert.deepEqual(log, ["enter", "event", "exit", "enter"]);
});

test("state-scoped periodic events rearm without reentry, then cancel and discard stale callbacks", async () => {
  const clock = new Clock(),
    tick = controlEvent("Tick", { everyMs: 10 }),
    leave = controlEvent("Leave");
  const count = controlValue<Context>("Count", "count"),
    increment = controlAction("Increment", count.add(1));
  const active = state<Context>("Active", { events: [tick] }),
    done = state<Context>("Done");
  const table = transitionTable("Timer", [
    [
      active,
      tick,
      condition<Context>("Always"),
      guard<Context>("Allowed"),
      null,
      [increment],
    ],
    [
      active,
      leave,
      condition<Context>("Leave"),
      guard<Context>("Leave allowed"),
      done,
      [],
    ],
  ]);
  const machine = value(
    stateMachine("Timer", {
      initial: active,
      table,
      context: { count: 0 },
      scheduler: clock,
    }),
  );
  value(await machine.start());
  clock.jobs[0]!.fire();
  value(await machine.start());
  assert.equal(value(machine.snapshot()).context.count, 1);
  assert.equal(clock.jobs.length, 2);
  value(await machine.send(leave));
  assert.equal(clock.jobs[1]!.cancelled, true);
  clock.jobs[1]!.fire();
  value(await machine.start());
  assert.equal(value(machine.snapshot()).context.count, 1);
  value(await machine.stop());
});

test("Node's default scheduler delivers a state-owned timed event without a browser", async () => {
  const done = latch(),
    tick = controlEvent("Timed", { afterMs: 0 });
  const action = stateAction<Context>("Finish", () => {
    done.release();
    return success(undefined);
  });
  const ready = state("Ready", {
    events: [tick, stateEvent("Timed reaction", tick, [action])],
  });
  const machine = value(
    stateMachine("Node timer", {
      initial: ready,
      table: transitionTable<Context>("Timer", []),
      context: { count: 0 },
    }),
  );
  value(await machine.start());
  await done.promise;
  value(await machine.stop());
});

test("same-key commands replay once, conflict on changed data and never rewind current state", async () => {
  const f = fixture();
  value(await f.machine.start());
  const results = await Promise.all([
    f.machine.send(f.begin, undefined, { key: "open" }),
    f.machine.send(f.begin, undefined, { key: "open" }),
  ]);
  assert.equal(value(results[0]!).replayed, false);
  assert.equal(value(results[1]!).replayed, true);
  value(await f.machine.send(f.back));
  assert.equal(
    value(await f.machine.send(f.begin, undefined, { key: "open" })).to,
    f.active,
  );
  assert.equal(value(f.machine.snapshot()).state, f.ready);
  error(
    await f.machine.send(f.back, undefined, { key: "open" }),
    "IDEMPOTENCY_CONFLICT",
  );
});

test("shared receipt stores keep delimiter-containing scopes and keys separate", async () => {
  const f = fixture(),
    receipts = memoryReceiptStore<Dispatch<Context>>();
  const a = value(
    stateMachine("A", {
      initial: f.ready,
      table: f.table,
      context: { count: 0 },
      receipts,
      receiptScope: "tenant:a",
    }),
  );
  const b = value(
    stateMachine("B", {
      initial: f.ready,
      table: f.table,
      context: { count: 0 },
      receipts,
      receiptScope: "tenant",
    }),
  );
  value(await a.start());
  value(await b.start());
  assert.equal(
    value(await a.send(f.begin, undefined, { key: "b" })).replayed,
    false,
  );
  assert.equal(
    value(await b.send(f.begin, undefined, { key: "a:b" })).replayed,
    false,
  );
  assert.equal(value(b.snapshot()).state, f.active);
  assert.equal(value(b.snapshot()).revision, 1);
  value(await a.stop());
  value(await b.stop());
});

test("a malformed receipt adapter cannot leak an incomplete Dispatch", async () => {
  const f = fixture();
  const receipts = {
    async run() {
      return success({
        replayed: false,
        result: success({ from: f.ready, to: f.active }),
      }) as never;
    },
  };
  const machine = value(
    stateMachine("Adapter", {
      initial: f.ready,
      table: f.table,
      context: { count: 0 },
      receipts,
      receiptScope: "adapter",
    }),
  );
  value(await machine.start());
  error(
    await machine.send(f.begin, undefined, { key: "one" }),
    "RECEIPT_STORE_FAILED",
  );
  assert.equal(value(machine.snapshot()).state, f.ready);
  value(await machine.stop());
});

test("sync links validate names and explicit target startup retains manual lifecycle ownership", async () => {
  const update = syncEvent<Context>("Update"),
    react = stateEvent<Context>("Update", update, []),
    targetState = state<Context>("Target", { events: [react] });
  const target = value(
    stateMachine("Target", {
      initial: targetState,
      table: transitionTable<Context>("Target", []),
      context: { count: 0 },
    }),
  );
  const initial = state<Context>("Source"),
    table = transitionTable<Context>("Source", []);
  error(
    stateMachine("Invalid link", {
      initial,
      table,
      context: { count: 0 },
      sync: [syncLink("", update, target)],
    }),
    "INVALID_CONFIGURATION",
  );
  const source = value(
    stateMachine("Source", {
      initial,
      table,
      context: { count: 0 },
      sync: [syncLink("Target", update, target)],
    }),
  );
  value(await source.start());
  value(await target.start());
  value(await source.stop());
  assert.equal(value(target.snapshot()).status, "running");
  value(await target.stop());
});

test("payloads are immutable and fingerprint distinctions cannot bypass changed-data checks", async () => {
  const write = event<{ amount: number }>("Write"),
    ready = state<Context>("Ready");
  const save = transitionAction<Context>("Save", ({ context, signal }) => {
    const input = signal.payload(write);
    if (!input.ok) return input;
    context.count = input.value.amount;
    return success(undefined);
  });
  const table = transitionTable("Payload", [
    [
      ready,
      write,
      condition<Context>("Always"),
      guard<Context>("Allowed"),
      null,
      [save],
    ],
  ]);
  const machine = value(
    stateMachine("Payload", { initial: ready, table, context: { count: 0 } }),
  );
  value(await machine.start());
  const payload = { amount: 3 };
  const pending = machine.send(write, payload, { key: "write" });
  payload.amount = 9;
  value(await pending);
  assert.equal(value(machine.snapshot()).context.count, 3);
  error(
    await machine.send(write, { amount: 4 }, { key: "write" }),
    "IDEMPOTENCY_CONFLICT",
  );
  error(
    await machine.send(write, { amount: undefined } as unknown as {
      amount: number;
    }),
    "INVALID_EVENT",
  );
});

test("receipt storage joins a pending execution and preserves custom failure types", async () => {
  const receipts = memoryReceiptStore<number, PortError>(1),
    gate = latch();
  let calls = 0;
  const work = async (): Promise<Result<number, PortError>> => {
    calls++;
    await gate.promise;
    return failure({ code: "PORT_REJECTED", message: "Refused", device: 2 });
  };
  const first = receipts.run("key", "same", work),
    second = receipts.run("key", "same", work);
  error(await receipts.run("key", "changed", work), "IDEMPOTENCY_CONFLICT");
  gate.release();
  error(value(await first).result, "PORT_REJECTED");
  assert.equal(value(await second).replayed, true);
  assert.equal(calls, 1);
  error(await receipts.run("another", "same", work), "IDEMPOTENCY_CAPACITY");
});

test("automatic sync initializes targets, copies context, and refreshes without fake state changes", async () => {
  const changed = syncEvent<Context>("Completed"),
    begin = controlEvent("Begin"),
    tick = controlEvent("Tick");
  const ready = state<Context>("Ready"),
    active = state<Context>("Active");
  const count = controlValue<Context>("Count", "count"),
    increment = controlAction("Increment", count.add(1));
  const always = condition<Context>("Always"),
    allowed = guard<Context>("Allowed");
  const sourceTable = transitionTable("Source", [
    [ready, begin, always, allowed, active, []],
    [active, tick, always, allowed, null, [increment]],
  ]);
  const seen: number[] = [];
  const render = stateAction<Context>("Render", ({ context }) => {
    seen.push(context.count);
    return success(undefined);
  });
  const refresh = stateEvent("Refresh", changed, [render]);
  const dark = state("Dark", { entry: [render], events: [refresh] }),
    lit = state("Lit", { entry: [render], events: [refresh] });
  const sourceActive = syncCondition("Source active", changed, active),
    sourceReady = syncCondition("Source ready", changed, ready);
  const targetTable = transitionTable("Target", [
    [dark, changed, sourceActive, allowed, lit, []],
    [lit, changed, sourceReady, allowed, dark, []],
  ]);
  const target = value(
    stateMachine("Target", {
      initial: dark,
      table: targetTable,
      context: { count: 0 },
    }),
  );
  const source = value(
    stateMachine("Source", {
      initial: ready,
      table: sourceTable,
      context: { count: 0 },
      sync: [syncLink("Display", changed, target)],
    }),
  );
  value(await source.start());
  assert.equal(value(target.snapshot()).status, "running");
  value(await source.send(begin));
  assert.equal(value(target.snapshot()).state, lit);
  value(await source.send(tick));
  assert.equal(value(target.snapshot()).state, lit);
  assert.equal(value(target.snapshot()).context.count, 1);
  assert.equal(seen.at(-1), 1);
  value(await source.stop());
  assert.equal(value(target.snapshot()).status, "stopped");
});

test("raw extra columns, wrong object roles and final-state behaviors are rejected", () => {
  const f = fixture();
  const seven = [f.ready, f.begin, f.always, f.allowed, f.active, [], "extra"];
  const table = transitionTable("Bad width", [
    seven,
  ] as unknown as typeof f.table.rows);
  error(
    stateMachine("Bad width", {
      initial: f.ready,
      table,
      context: { count: 0 },
    }),
    "INVALID_CONFIGURATION",
  );
  const final = state<Context>("Final", {
    final: true,
    entry: [stateAction<Context>("Wrong")],
  });
  error(
    stateMachine("Final", {
      initial: final,
      table: transitionTable<Context>("Empty", []),
      context: { count: 0 },
    }),
    "INVALID_CONFIGURATION",
  );
});
