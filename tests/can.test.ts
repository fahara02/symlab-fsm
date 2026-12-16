/**
 * can(event, payload?): asks whether send would accept an event now, without running
 * anything, and answers the same refusal send would give.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { event, finalState, from, guard, isFsmError, machine, manualClock, state } from "../index.js";
import { addTime, closeDoor, createMicrowave, cyclePower, openDoor, start, stop } from "../example/microwave.js";
import { silentHardware } from "../benchmarks/hardware.js";
import { expectError, expectOk } from "./helpers.js";

interface Count {
  count: number;
}

const go = event("Go");

test("can runs nothing: no action, no revision change, no listener, no snapshot change", async () => {
  let ran = 0;
  const a = state<Count>("A");
  const b = state<Count>("B");
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      transitions: [
        from(a)
          .on(go)
          .do(({ context }) => {
            ran++;
            context.count++;
          })
          .to(b),
      ],
    }),
  );
  expectOk(await fsm.start());
  let told = 0;
  fsm.subscribe(() => void told++);
  const before = fsm.snapshot();

  assert.equal(expectOk(await fsm.can(go)), true);
  assert.equal(ran, 0);
  assert.equal(told, 0);
  assert.equal(fsm.snapshot().revision, before.revision);
  assert.equal(fsm.snapshot().state, a);
  assert.equal(fsm.snapshot().context, before.context);
});

test("can answers the same refusal as send, including rejectedBy", async () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const first = guard<Count>("first", () => false);
  const second = guard<Count>("second", () => false);
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      transitions: [from(a).on(go).when(first).to(b), from(a).on(go).when(second).to(b)],
    }),
  );
  expectOk(await fsm.start());

  const asked = expectError(await fsm.can(go));
  const sent = expectError(await fsm.send(go));

  assert.equal(asked.code, "GUARD_REJECTED");
  assert.ok(isFsmError(asked) && isFsmError(sent));
  assert.deepEqual(asked.rejectedBy, ["first", "second"]);
  assert.deepEqual(asked.rejectedBy, sent.rejectedBy);
  assert.equal(asked.message, sent.message);
});

test("can handles async guards, payloads, unknown events and missing rules like send does", async () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const pay = event<{ amount: number }>("Pay");
  const ask = event("Ask");
  const onlyInB = event("Only in B");
  const stranger = event("Stranger");
  const later = guard<Count, { amount: number }>("later", async ({ payload }) => {
    await Promise.resolve();
    return payload.amount > 0;
  });
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      transitions: [from(a).on(pay).when(later).to(b), from(a).on(ask).to(b), from(b).on(onlyInB).to(a)],
    }),
  );
  expectOk(await fsm.start());

  assert.equal(expectOk(await fsm.can(pay, { amount: 1 })), true);
  assert.equal(expectError(await fsm.can(pay, { amount: 0 })).code, "GUARD_REJECTED");
  assert.equal(expectError(await fsm.can(pay, { amount: new Date() } as never)).code, "INVALID_DATA");
  assert.equal(expectOk(await fsm.can(ask)), true);
  assert.equal(expectError(await fsm.can(onlyInB)).code, "NO_TRANSITION");
  assert.equal(expectError(await fsm.can(stranger)).code, "UNKNOWN_EVENT");
});

test("can reports not-started, stopped and final states like send does", async () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const done = finalState<Count>("Done");
  const build = () =>
    expectOk(machine<Count>("M", { initial: a, context: { count: 0 }, transitions: [from(a).on(go).to(b)] }));
  const ending = () =>
    expectOk(machine<Count>("M", { initial: a, context: { count: 0 }, transitions: [from(a).on(go).to(done)] }));

  const idle = build();
  assert.equal(expectError(await idle.can(go)).code, "NOT_STARTED");

  const stopped = build();
  expectOk(await stopped.start());
  expectOk(await stopped.stop());
  assert.equal(expectError(await stopped.can(go)).code, "STOPPED");

  const ended = ending();
  expectOk(await ended.start());
  expectOk(await ended.send(go));
  assert.equal(expectError(await ended.can(go)).code, "FINAL_STATE");
});

const allButtons = [
  { name: "start", event: start },
  { name: "stop", event: stop },
  { name: "open door", event: openDoor },
  { name: "close door", event: closeDoor },
  { name: "add time", event: addTime },
  { name: "power", event: cyclePower },
] as const;

async function checkMicrowaveState(setup: readonly (typeof start)[], expectedState: string): Promise<void> {
  for (const button of allButtons) {
    const oven = expectOk(createMicrowave(silentHardware, { scheduler: manualClock() }));
    expectOk(await oven.controller.start());
    for (const setupEvent of setup) expectOk(await oven.controller.send(setupEvent));
    assert.equal(oven.controller.snapshot().state.name, expectedState);
    const allowed = await oven.controller.can(button.event);
    const sent = await oven.controller.send(button.event);
    assert.equal(allowed.ok, sent.ok, `${button.name} in ${expectedState}`);
    if (!allowed.ok && !sent.ok) {
      assert.equal(allowed.error.code, sent.error.code);
      assert.equal(allowed.error.message, sent.error.message);
      assert.deepEqual(
        (allowed.error as { rejectedBy?: unknown }).rejectedBy,
        (sent.error as { rejectedBy?: unknown }).rejectedBy,
      );
    }
  }
}

test("can and send agree on every event in every state of the microwave", async () => {
  await checkMicrowaveState([], "Idle");
  await checkMicrowaveState([openDoor], "Door open");
  await checkMicrowaveState([start], "Cooking");
});
