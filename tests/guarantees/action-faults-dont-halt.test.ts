/**
 * Action faults don't halt a transition: a failing exit, effect or entry action is
 * listed in `step.failures`, every other action still runs, and the transition completes.
 *
 * Each test is an attack from the library review, kept so it can never come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { action, err, event, from, machine, state } from "../../index.js";
import { expectOk, flushPromises, recorder } from "../helpers.js";
import { type Count, go } from "./fixture.js";

test("exit, effect and entry failures are all listed; every action still runs, in order", async () => {
  const journal = recorder();
  const fail = (name: string) =>
    action(name, () => {
      journal.lines.push(name);
      throw new Error(`${name} failed`);
    });
  const stateA = state("A", { exit: fail("exit A") });
  const stateB = state("B", { entry: [fail("entry B"), action("entry B 2", journal.step("entry B 2"))] });
  const pair = expectOk(
    machine("M", { initial: stateA, context: {}, transitions: [from(stateA).on(go).do(fail("effect")).to(stateB)] }),
  );
  expectOk(await pair.start());

  const step = expectOk(await pair.send(go));

  assert.equal(step.to, stateB);
  assert.deepEqual(journal.lines, ["exit A", "effect", "entry B", "entry B 2"]);
  assert.deepEqual(
    step.ran.map((run) => [run.action, run.phase, run.ok]),
    [
      ["exit A", "exit", false],
      ["effect", "effect", false],
      ["entry B", "entry", false],
      ["entry B 2", "entry", true],
    ],
  );
  assert.equal(step.failures.length, 3);
});

test("a failing action is reported, and the transition still completes", async () => {
  interface Jammed {
    readonly code: "JAMMED";
    readonly message: string;
    readonly tray: number;
  }
  const journal = recorder();
  const idle = state<Count>("Idle");
  const busy = state<Count>("Busy", { entry: journal.step("enter busy") });
  const jam = () => err<Jammed>({ code: "JAMMED", message: "Tray 2 is jammed.", tray: 2 });
  const worker = expectOk(
    machine<Count>("Jam", { initial: idle, context: { count: 0 }, transitions: [from(idle).on(go).do(jam).to(busy)] }),
  );
  expectOk(await worker.start());

  const step = expectOk(await worker.send(go));

  assert.equal(step.to, busy);
  assert.deepEqual(journal.lines, ["enter busy"]);
  assert.equal(step.failures.length, 1);
  assert.equal(step.failures[0]!.source, "jam");
  assert.deepEqual(step.failures[0]!.error, { code: "JAMMED", message: "Tray 2 is jammed.", tray: 2 });
});

test("when a raised event fails on its own turn, the failure is listed on the next step", async () => {
  const later = event("Later");
  const start = event("Go");
  const next = event("Next");
  const a = state("A", {});
  const fsm = expectOk(
    machine("M", {
      initial: a,
      context: {},
      transitions: [
        from(a)
          .on(start)
          .do(({ raise }) => void raise(later)),
        from(a)
          .on(later)
          .when(() => {
            throw new Error("broken guard");
          })
          .to(a),
        from(a)
          .on(next)
          .do(() => undefined),
      ],
    }),
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(start));
  await flushPromises();

  const step = expectOk(await fsm.send(next));

  assert.ok(step.failures.some((failure) => failure.phase === "raise" && failure.source.includes("Later")));
});

test("an action answering { ok: false } with a plain Error is a listed fault, and its changes are undone", async () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const save = event("Save");
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      transitions: [
        from(a)
          .on(save)
          .do(({ context }) => {
            context.count = 99;
            return { ok: false, error: new Error("disk full") } as never;
          })
          .to(b),
      ],
    }),
  );
  expectOk(await fsm.start());

  const step = expectOk(await fsm.send(save));

  assert.equal(step.failures[0]?.error.code, "INVALID_HANDLER_RESULT");
  assert.equal(fsm.snapshot().context.count, 0);
  assert.equal(step.to.name, "B");
});
