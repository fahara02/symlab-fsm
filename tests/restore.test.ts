/**
 * Restoring a stopped machine in a new process: same state, data and revision; no entry
 * actions again; time events armed afresh.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { after, event, finalState, follower, from, machine, manualClock, state } from "../index.js";
import { expectError, expectOk, recorder, wait } from "./helpers.js";

interface Oven {
  seconds: number;
  tags: string[];
}

test("a restored machine keeps its state, data and revision, and runs no entry actions", async () => {
  const journal = recorder();
  const clock = manualClock();
  const idle = state<Oven>("Idle");
  const cooking = state<Oven>("Cooking", { entry: journal.step("heater on"), exit: journal.step("heater off") });
  const go = event("Go");
  const poke = event("Poke");
  const build = (restore?: { state: string; context: Oven; revision: number }) =>
    machine<Oven>("Oven", {
      initial: idle,
      context: { seconds: 60, tags: [] },
      scheduler: clock,
      restore,
      transitions: [
        from(idle).on(go).to(cooking),
        from(cooking)
          .on(poke)
          .do(({ context }) => void (context.seconds += 1)),
      ],
    });

  const original = expectOk(build({ state: "Cooking", context: { seconds: 12, tags: ["a"] }, revision: 7 }));
  assert.equal(original.snapshot().state, cooking);
  assert.equal(original.snapshot().status, "running");
  assert.equal(original.snapshot().revision, 7);
  assert.deepEqual(original.snapshot().context, { seconds: 12, tags: ["a"] });
  assert.deepEqual(journal.lines, [], "entry actions do not run on restore");

  const step = expectOk(await original.send(poke));

  assert.equal(step.revision, 8);
  assert.equal(step.from, cooking);
  assert.equal(step.to, cooking);
  assert.equal(original.snapshot().context.seconds, 13);
  assert.deepEqual(journal.lines, []);
});

test("stop, save as JSON, restore in a new machine, and the next event behaves as before", async () => {
  const clock = manualClock();
  const idle = state<{ n: number }>("Idle");
  const busy = state<{ n: number }>("Busy");
  const go = event("Go");
  const back = event("Back");
  const build = (restore?: { state: string; context: { n: number }; revision: number }) =>
    machine("Job", {
      initial: idle,
      context: { n: 0 },
      scheduler: clock,
      restore,
      transitions: [
        from(idle)
          .on(go)
          .do(({ context }) => void context.n++)
          .to(busy),
        from(busy).on(back).to(idle),
      ],
    });

  const first = expectOk(build());
  expectOk(await first.start());
  expectOk(await first.send(go));
  expectOk(await first.stop());
  const saved = JSON.parse(
    JSON.stringify({
      state: first.snapshot().state.name,
      context: first.snapshot().context,
      revision: first.snapshot().revision,
    }),
  ) as { state: string; context: { n: number }; revision: number };

  const second = expectOk(build(saved));
  expectOk(await second.start());
  const step = expectOk(await second.send(back));

  assert.equal(step.revision, saved.revision + 1);
  assert.equal(second.snapshot().state, idle);
  assert.equal(second.snapshot().context.n, 1);
});

test("a restored `after` starts its wait afresh, not from the old visit", async () => {
  const oldClock = manualClock();
  const waiting = state<{ n: number }>("Waiting");
  const done = state<{ n: number }>("Done");
  const timeout = after(1000, "Timeout");
  const build = (
    clock: ReturnType<typeof manualClock>,
    restore?: { state: string; context: { n: number }; revision: number },
  ) =>
    machine("Timer", {
      initial: waiting,
      context: { n: 0 },
      scheduler: clock,
      restore,
      transitions: [from(waiting).on(timeout).to(done)],
    });

  const first = expectOk(build(oldClock));
  expectOk(await first.start());
  await wait(oldClock, 600);
  const saved = {
    state: first.snapshot().state.name,
    context: first.snapshot().context,
    revision: first.snapshot().revision,
  };
  expectOk(await first.stop());

  const newClock = manualClock();
  const second = expectOk(build(newClock, saved));
  await wait(newClock, 999);
  assert.equal(second.snapshot().state, waiting);
  await wait(newClock, 1);
  assert.equal(second.snapshot().state, done);
});

test("a restored machine can be resumed with start(), without a new revision or entry actions", async () => {
  const journal = recorder();
  const idle = state<{ n: number }>("Idle", { entry: journal.step("enter idle") });
  const other = state<{ n: number }>("Other");
  const go = event("Go");
  const restored = expectOk(
    machine("Job", {
      initial: idle,
      context: { n: 0 },
      restore: { state: "Idle", context: { n: 4 }, revision: 3 },
      transitions: [from(idle).on(go).to(other)],
    }),
  );

  const resumed = expectOk(await restored.start());
  assert.equal(resumed.revision, 3);
  assert.deepEqual(journal.lines, []);
  const step = expectOk(await restored.send(go));
  assert.equal(step.revision, 4);
  assert.equal(restored.snapshot().context.n, 4);
});

test("restore checks the state name, the data and the revision as strictly as any input", () => {
  const idle = state<{ n: number; extra?: unknown }>("Idle");
  const base = { initial: idle, context: { n: 0 }, transitions: [] };

  const badState = machine<{ n: number }>("M", {
    ...base,
    restore: { state: "Nope", context: { n: 0 }, revision: 1 },
  });
  const badData = machine<{ n: number; extra?: unknown }>("M", {
    ...base,
    restore: { state: "Idle", context: { n: 0, extra: new Date(0) }, revision: 1 },
  });
  const badRevision = machine<{ n: number }>("M", {
    ...base,
    restore: { state: "Idle", context: { n: 0 }, revision: -1 },
  });
  const notObject = machine<{ n: number }>("M", { ...base, restore: "Idle" as never });

  assert.match(expectError(badState).message, /restore\.state.*Nope.*not a state/);
  assert.match(expectError(badData).message, /context\.extra is a Date/);
  assert.match(expectError(badRevision).message, /restore\.revision/);
  assert.match(expectError(notObject).message, /restore.*object/);
  assert.equal(expectError(badState).code, "INVALID_DEFINITION");
});

test("restoring into a final state ends the machine", async () => {
  const idle = state<{ n: number }>("Idle");
  const done = finalState<{ n: number }>("Done");
  const go = event("Go");
  const restored = expectOk(
    machine<{ n: number }>("M", {
      initial: idle,
      context: { n: 0 },
      restore: { state: "Done", context: { n: 1 }, revision: 2 },
      transitions: [from(idle).on(go).to(done)],
    }),
  );

  assert.equal(restored.snapshot().status, "final");
  assert.equal(expectError(await restored.send(go)).code, "FINAL_STATE");
});

test("a restored machine can be followed, and start() tells its listeners and brings its followers along", async () => {
  const idle = state<{ n: number }>("Idle");
  const busy = state<{ n: number }>("Busy");
  const dark = state<{ n: number }>("Dark");
  const lit = state<{ n: number }>("Lit");
  const leader = expectOk(
    machine("Job", {
      initial: idle,
      context: { n: 0 },
      restore: { state: "Busy", context: { n: 4 }, revision: 9 },
      transitions: [from(idle).on(event("Go")).to(busy)],
    }),
  );
  const lamp = expectOk(
    follower("Lamp", {
      of: leader,
      states: [
        [idle, dark],
        [busy, lit],
      ],
    }),
  );
  const heard: string[] = [];
  leader.subscribe((step) => void heard.push(step.kind));

  const step = expectOk(await leader.start());

  assert.equal(step.revision, 9);
  assert.equal(step.followers.length, 1);
  assert.equal(lamp.snapshot().state, lit);
  assert.equal(lamp.snapshot().context.n, 4);
  assert.deepEqual(heard, ["start"]);
});
