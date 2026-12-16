/**
 * Lifecycle and ordering: starting, stopping, final states, and one step at a time.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { event, finalState, from, machine, state, type StateMachine, type Step } from "../index.js";
import { expectError, expectOk, flushPromises, recorder } from "./helpers.js";

interface Count {
  count: number;
}

const go = event("Go");
const bump = event("Bump");

function counter(journal = recorder()) {
  const idle = state<Count>("Idle", { entry: journal.step("enter idle") });
  const done = finalState<Count>("Done");
  const worker = expectOk(
    machine<Count>("Counter", {
      initial: idle,
      context: { count: 0 },
      transitions: [
        from(idle)
          .on(bump)
          .do(async ({ context }) => {
            const before = context.count;
            await Promise.resolve(); // a slow action: nothing else may run meanwhile
            context.count = before + 1;
          }),
        from(idle).on(go).do(journal.step("finish")).to(done),
      ],
    }),
  );
  return { worker, idle, done, journal };
}

test("a machine handles nothing until started; starting enters the initial state", async () => {
  const { worker, idle, journal } = counter();

  assert.equal(expectError(await worker.send(bump)).code, "NOT_STARTED");
  const step = expectOk(await worker.start());

  assert.equal(step.kind, "start");
  assert.equal(step.to, idle);
  assert.equal(step.revision, 1);
  assert.deepEqual(journal.lines, ["enter idle"]);
  assert.equal(expectError(await worker.start()).code, "ALREADY_STARTED");
});

test("events are handled one at a time, in the order sent, even when actions are slow", async () => {
  const { worker } = counter();
  expectOk(await worker.start());

  const answers = await Promise.all([worker.send(bump), worker.send(bump), worker.send(bump)]);

  assert.deepEqual(
    answers.map((answer) => expectOk(answer).revision),
    [2, 3, 4],
  );
  assert.equal(worker.snapshot().context.count, 3, "no update was lost");
});

test("reaching a final state ends the machine", async () => {
  const { worker, done } = counter();
  expectOk(await worker.start());

  expectOk(await worker.send(go));

  assert.equal(worker.snapshot().state, done);
  assert.equal(worker.snapshot().status, "final");
  assert.equal(expectError(await worker.send(bump)).code, "FINAL_STATE");
});

test("a stopped machine refuses everything; stopping twice is harmless", async () => {
  const { worker } = counter();
  expectOk(await worker.start());

  expectOk(await worker.stop());
  expectOk(await worker.stop());

  assert.equal(worker.snapshot().status, "stopped");
  assert.equal(expectError(await worker.send(bump)).code, "STOPPED");
  assert.equal(expectError(await worker.start()).code, "STOPPED");
});

test("an event raised by an action runs after the current step, never inside it", async () => {
  const journal = recorder();
  const ping = event("Ping");
  const pong = event("Pong");
  const idle = state<Count>("Idle");
  const worker = expectOk(
    machine<Count>("Raiser", {
      initial: idle,
      context: { count: 0 },
      transitions: [
        from(idle)
          .on(ping)
          .do(({ raise }) => {
            raise(pong);
            journal.lines.push("ping finished");
          }),
        from(idle).on(pong).do(journal.step("pong")),
      ],
    }),
  );
  expectOk(await worker.start());
  const seen: string[] = [];
  worker.subscribe((step) => seen.push(step.event.name));

  expectOk(await worker.send(ping));
  await flushPromises();

  assert.deepEqual(journal.lines, ["ping finished", "pong"]);
  assert.deepEqual(seen, ["Ping", "Pong"]);
});

test("listeners see each completed step; a listener that throws does not break the machine", async () => {
  const { worker } = counter();
  const steps: Step<Count>[] = [];
  worker.subscribe(() => {
    throw new Error("broken listener");
  });
  const unsubscribe = worker.subscribe((step) => steps.push(step));
  expectOk(await worker.start());
  expectOk(await worker.send(bump));
  unsubscribe();
  expectOk(await worker.send(bump));

  assert.deepEqual(
    steps.map((step) => step.revision),
    [1, 2],
  );
});

test("snapshots and payloads are frozen copies: outside code cannot change the machine's data", async () => {
  const item = event<{ name: string; tags: string[] }>("Item");
  const idle = state<{ last: string; tags: string[] }>("Idle");
  const worker = expectOk(
    machine("Copier", {
      initial: idle,
      context: { last: "", tags: [] as string[] },
      transitions: [
        from(idle)
          .on(item)
          .do(({ context, payload }) => {
            context.last = payload.name;
            context.tags = [...payload.tags];
          }),
      ],
    }),
  );
  expectOk(await worker.start());
  const sent = { name: "tea", tags: ["hot"] };

  expectOk(await worker.send(item, sent));
  sent.tags.push("changed afterwards");
  const picture = worker.snapshot();

  assert.deepEqual(picture.context, { last: "tea", tags: ["hot"] });
  assert.ok(Object.isFrozen(picture.context));
  assert.ok(Object.isFrozen(picture.context.tags));
});

test("data that is not plain is refused, naming the exact place", async () => {
  const item = event<{ extra: Date }>("Item");
  const idle = state<Count>("Idle");
  const worker = expectOk(
    machine<Count>("Strict", { initial: idle, context: { count: 0 }, transitions: [from(idle).on(item)] }),
  );
  expectOk(await worker.start());

  const error = expectError(await worker.send(item, { extra: new Date(0) }));

  assert.equal(error.code, "INVALID_DATA");
  assert.equal(error.message, "payload.extra is a Date.");
});

test("start() on a machine that has ended says it has ended, not that it is running", async () => {
  const open = state("Open");
  const done = finalState("Done");
  const finish = event("Finish");
  const job = expectOk(machine("Job", { initial: open, context: {}, transitions: [from(open).on(finish).to(done)] }));
  expectOk(await job.start());
  expectOk(await job.send(finish));

  const again = await job.start();

  assert.equal(expectError(again).code, "FINAL_STATE");
});

test("stop() on a machine that has ended leaves it ended: later sends still say FINAL_STATE", async () => {
  const open = state("Open");
  const done = finalState("Done");
  const finish = event("Finish");
  const job = expectOk(machine("Job", { initial: open, context: {}, transitions: [from(open).on(finish).to(done)] }));
  expectOk(await job.start());
  expectOk(await job.send(finish));

  expectOk(await job.stop());

  assert.equal(job.snapshot().status, "final");
  assert.equal(expectError(await job.send(finish)).code, "FINAL_STATE");
});

test("a listener subscribed by a step's action hears that step; one unsubscribed there does not", async () => {
  const open = state("Open");
  const go = event("Go");
  const heard: string[] = [];
  let leave = (): void => undefined;
  // The action needs the machine it belongs to, which exists only once it is built.
  const built: { machine?: StateMachine<unknown> } = {};
  const job = expectOk(
    machine("Job", {
      initial: open,
      context: {},
      transitions: [
        from(open)
          .on(go)
          .do(() => {
            built.machine?.subscribe(() => void heard.push("late joiner"));
            leave();
          }),
      ],
    }),
  );
  built.machine = job;
  leave = job.subscribe(() => void heard.push("leaver"));
  expectOk(await job.start());
  heard.length = 0;

  expectOk(await job.send(go));

  assert.deepEqual(heard, ["late joiner"]);
});

test("a listener added or removed inside a listener changes only the next step", async () => {
  const open = state("Open");
  const go = event("Go");
  const job = expectOk(
    machine("Job", {
      initial: open,
      context: {},
      transitions: [
        from(open)
          .on(go)
          .do(() => undefined),
      ],
    }),
  );
  const heard: string[] = [];
  let step = 0;
  let leaveTwo = (): void => undefined;
  job.subscribe(() => {
    step++;
    heard.push(`one:${step}`);
    if (step === 1) {
      leaveTwo();
      job.subscribe(() => void heard.push(`new:${step}`));
    }
  });
  leaveTwo = job.subscribe(() => void heard.push(`two:${step}`));
  expectOk(await job.start());

  expectOk(await job.send(go));

  assert.deepEqual(heard, ["one:1", "two:1", "one:2", "new:2"]);
});
