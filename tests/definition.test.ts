/**
 * Definitions: mistakes are reported together when the machine is built, and a
 * machine can describe itself as UML.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { actions, after, event, finalState, from, machine, state } from "../index.js";
import { expectError, expectOk } from "./helpers.js";

interface Count {
  count: number;
}

test("every mistake in a definition is reported at once", () => {
  const done = finalState<Count>("Done");
  const idle = state<Count>("Idle");
  // TypeScript already rejects the first two mistakes; the run-time check is for plain JavaScript.
  const created = machine<Count>("Broken", {
    initial: idle,
    context: { count: 0 },
    transitions: [
      // @ts-expect-error -- nothing leaves a final state
      from(done).on(event("Restart")).to(idle),
      // @ts-expect-error -- a delay must be more than 0
      from(idle).on(after(-5)).to(done),
      from(idle).on(event("")).to(done),
    ],
  });

  const error = expectError(created);

  assert.equal(error.code, "INVALID_DEFINITION");
  assert.match(error.message, /Final state "Done" cannot be left\./);
  assert.match(error.message, /"after -5 ms" needs a whole number of milliseconds, from 1 to 2147483647\./);
  assert.match(error.message, /An event needs a name\./);
});

test("the starting data must be plain data", () => {
  const idle = state<{ extra: Date }>("Idle");

  const error = expectError(machine("Dated", { initial: idle, context: { extra: new Date(0) }, transitions: [] }));

  assert.match(error.message, /context\.extra is a Date\./);
});

test("two different events with the same name are a definition mistake", () => {
  const a = state("A");
  const created = machine("M", {
    initial: a,
    context: {},
    transitions: [from(a).on(event("Pay")).to(a), from(a).on(event("Pay")).to(a)],
  });

  assert.match(expectError(created).message, /Two different events are named "Pay"/);
});

test("a delay or timeout longer than a clock can wait is a definition mistake", () => {
  const a = state("A");
  const tooLong = Number("3000000000");

  const late = machine("M", { initial: a, context: {}, transitions: [from(a).on(after(tooLong)).to(a)] });
  const lingering = machine("M", { initial: a, context: {}, timeoutMs: tooLong, transitions: [] });

  assert.match(expectError(late).message, /from 1 to 2147483647/);
  assert.match(expectError(lingering).message, /at most 2147483647 ms/);
});

test("actions() names the methods of a class, and calls them on their object", async () => {
  class Hardware {
    beeps = 0;
    beep(): void {
      this.beeps++;
    }
  }
  const hardware = new Hardware();
  const out = actions<object, "beep">(hardware as unknown as Record<"beep", () => void>);
  const idle = state("Idle", { entry: out.beep });
  const device = expectOk(machine("Device", { initial: idle, context: {}, transitions: [] }));

  expectOk(await device.start());

  assert.equal(out.beep.name, "beep");
  assert.equal(hardware.beeps, 1);
});

test("a machine cannot start in a final state: it would end before it began", () => {
  const done = finalState("Done");

  const built = machine("M", { initial: done as never, context: {}, transitions: [] });

  assert.match(expectError(built).message, /cannot be a final state/);
});

test("a rule lists each state once, has one target, and a list holds each rule once", () => {
  const a = state("A");
  const b = state("B");
  const go = event("Go");
  const rule = from(a).on(go).to(b);

  const twiceListed = machine("M", { initial: a, context: {}, transitions: [from(a, a).on(go).to(b)] });
  const twoTargets = machine("N", { initial: a, context: {}, transitions: [from(a).on(go).to(b).to(a)] });
  const sameRuleTwice = machine("P", { initial: a, context: {}, transitions: [rule, rule] });

  assert.match(expectError(twiceListed).message, /lists state "A" twice/);
  assert.match(expectError(twoTargets).message, /has more than one target/);
  assert.match(expectError(sameRuleTwice).message, /Transition 2 repeats transition 1\./);
});
