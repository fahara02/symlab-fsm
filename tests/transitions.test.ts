/**
 * Transitions: which rule fires, and in what order things happen when it does.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { event, from, guard, isFsmError, machine, not, state } from "../index.js";
import { expectError, expectOk, recorder } from "./helpers.js";

interface Count {
  count: number;
}

test("a transition runs exit, then the effects, then entry (the UML order)", async () => {
  const journal = recorder();
  const go = event("Go");
  const idle = state<Count>("Idle", { exit: journal.step("exit idle") });
  const busy = state<Count>("Busy", { entry: journal.step("enter busy") });
  const created = machine<Count>("Order", {
    initial: idle,
    context: { count: 0 },
    transitions: [from(idle).on(go).do(journal.step("effect 1"), journal.step("effect 2")).to(busy)],
  });
  const worker = expectOk(created);
  expectOk(await worker.start());

  const step = expectOk(await worker.send(go));

  assert.deepEqual(journal.lines, ["exit idle", "effect 1", "effect 2", "enter busy"]);
  assert.equal(step.from, idle);
  assert.equal(step.to, busy);
  assert.equal(worker.snapshot().state, busy);
});

test("an internal transition runs only its effects: no exit, no entry", async () => {
  const journal = recorder();
  const bump = event("Bump");
  const idle = state<Count>("Idle", { entry: journal.step("enter"), exit: journal.step("exit") });
  const worker = expectOk(
    machine<Count>("Internal", {
      initial: idle,
      context: { count: 0 },
      transitions: [
        from(idle)
          .on(bump)
          .do(({ context }) => void context.count++),
      ],
    }),
  );
  expectOk(await worker.start());
  journal.clear();

  expectOk(await worker.send(bump));

  assert.deepEqual(journal.lines, []);
  assert.equal(worker.snapshot().context.count, 1);
});

test("a transition to the same state leaves and re-enters it", async () => {
  const journal = recorder();
  const again = event("Again");
  const idle = state<Count>("Idle", { entry: journal.step("enter"), exit: journal.step("exit") });
  const worker = expectOk(
    machine<Count>("Self", { initial: idle, context: { count: 0 }, transitions: [from(idle).on(again).to(idle)] }),
  );
  expectOk(await worker.start());
  journal.clear();

  expectOk(await worker.send(again));

  assert.deepEqual(journal.lines, ["exit", "enter"]);
});

test("guards are asked in the order the rules are written; the first yes wins", async () => {
  const asked: string[] = [];
  const check = (name: string, answer: boolean) =>
    guard<Count>(name, () => {
      asked.push(name);
      return answer;
    });
  const go = event("Go");
  const idle = state<Count>("Idle");
  const left = state<Count>("Left");
  const right = state<Count>("Right");
  const worker = expectOk(
    machine<Count>("Choice", {
      initial: idle,
      context: { count: 0 },
      transitions: [
        from(idle).on(go).when(check("first", false)).to(left),
        from(idle).on(go).when(check("second", true)).to(right),
        from(idle).on(go).when(check("third", true)).to(left),
      ],
    }),
  );
  expectOk(await worker.start());

  const step = expectOk(await worker.send(go));

  assert.equal(step.to, right);
  assert.deepEqual(asked, ["first", "second"], "the third guard is never asked");
});

test("when every guard says no, nothing runs and the error names those guards", async () => {
  const journal = recorder();
  const go = event("Go");
  const idle = state<Count>("Idle", { exit: journal.step("exit") });
  const done = state<Count>("Done");
  const ready = guard<Count>("ready", () => false);
  const allowed = guard<Count>("allowed", () => true);
  const worker = expectOk(
    machine<Count>("Refused", {
      initial: idle,
      context: { count: 0 },
      transitions: [
        from(idle).on(go).when(ready).do(journal.step("effect")).to(done),
        from(idle).on(go).when(not(allowed)).to(done),
      ],
    }),
  );
  expectOk(await worker.start());

  const error = expectError(await worker.send(go));

  assert.ok(isFsmError(error));
  assert.equal(error.code, "GUARD_REJECTED");
  assert.deepEqual(error.rejectedBy, ["ready", "not allowed"]);
  assert.equal(error.message, `"Go" was refused in "Idle": "ready", "not allowed" said no.`);
  assert.deepEqual(journal.lines, []);
  assert.equal(worker.snapshot().state, idle);
});

test("an event with no rule in the current state is NO_TRANSITION; an event the machine never uses is UNKNOWN_EVENT", async () => {
  const go = event("Go");
  const back = event("Back");
  const stranger = event("Stranger");
  const idle = state<Count>("Idle");
  const busy = state<Count>("Busy");
  const worker = expectOk(
    machine<Count>("Rules", {
      initial: idle,
      context: { count: 0 },
      transitions: [from(idle).on(go).to(busy), from(busy).on(back).to(idle)],
    }),
  );
  expectOk(await worker.start());

  assert.equal(expectError(await worker.send(back)).code, "NO_TRANSITION");
  assert.equal(expectError(await worker.send(stranger)).code, "UNKNOWN_EVENT");
});

test("a guard that throws stops the step before anything runs", async () => {
  const journal = recorder();
  const go = event("Go");
  const idle = state<Count>("Idle", { exit: journal.step("exit") });
  const broken = guard<Count>("broken", () => {
    throw new Error("sensor offline");
  });
  const worker = expectOk(
    machine<Count>("Broken", {
      initial: idle,
      context: { count: 0 },
      transitions: [from(idle).on(go).when(broken).to(idle)],
    }),
  );
  expectOk(await worker.start());

  const error = expectError(await worker.send(go));

  assert.equal(error.code, "HANDLER_THREW");
  assert.equal(error.message, `Guard "broken" threw: sensor offline`);
  assert.deepEqual(journal.lines, []);
});

test("a guard that does not answer true or false is refused", async () => {
  const go = event("Go");
  const idle = state<Count>("Idle");
  const forgetful = guard<Count>("forgetful", () => "yes" as unknown as boolean);
  const worker = expectOk(
    machine<Count>("Forgetful", {
      initial: idle,
      context: { count: 0 },
      transitions: [from(idle).on(go).when(forgetful).to(idle)],
    }),
  );
  expectOk(await worker.start());

  assert.equal(expectError(await worker.send(go)).code, "INVALID_HANDLER_RESULT");
});

test("not() keeps an answer that is not yes or no invalid", async () => {
  const a = state<Count>("A");
  const go = event("Go");
  for (const answer of [{ ok: true }, { ok: true, value: "yes" }, undefined]) {
    const odd = guard<Count>("odd", () => answer as never);
    const fsm = expectOk(
      machine<Count>("M", { initial: a, context: { count: 0 }, transitions: [from(a).on(go).when(not(odd)).to(a)] }),
    );
    expectOk(await fsm.start());

    assert.equal(expectError(await fsm.send(go)).code, "INVALID_HANDLER_RESULT");
  }
});

test("not() inverts an answer that comes as a promise from another realm, not only a built-in Promise", async () => {
  const ForeignPromise = runInNewContext("Promise") as PromiseConstructor;
  const ready = state("Ready");
  const done = state("Done");
  const go = event("Go");
  const sayYesLater = guard("ready later", () => ForeignPromise.resolve(true));
  const sayNoLater = guard("not ready later", () => ForeignPromise.resolve(false));
  const refused = expectOk(
    machine("A", { initial: ready, context: {}, transitions: [from(ready).on(go).when(not(sayYesLater)).to(done)] }),
  );
  const allowed = expectOk(
    machine("B", { initial: ready, context: {}, transitions: [from(ready).on(go).when(not(sayNoLater)).to(done)] }),
  );
  expectOk(await refused.start());
  expectOk(await allowed.start());

  const no = await refused.send(go);
  const yes = await allowed.send(go);

  assert.equal(expectError(no).code, "GUARD_REJECTED");
  assert.equal(expectOk(yes).to.name, "Done");
});

test("a transition has one guard: a second .when() is a definition mistake, never a silent replacement", () => {
  const a = state("A");
  const rule = from(a)
    .on(event("Go"))
    .when(guard("first", () => true))
    .when(guard("second", () => true))
    .to(a);

  const built = machine("M", { initial: a, context: {}, transitions: [rule] });

  assert.match(expectError(built).message, /"A --Go--> A" has more than one guard; ask everything in one guard/);
});
