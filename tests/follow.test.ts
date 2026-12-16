/**
 * Followers: a machine that mirrors another one's state and data.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { action, event, every, field, finalState, follower, from, machine, manualClock, state } from "../index.js";
import { expectError, expectOk, flushPromises, recorder } from "./helpers.js";

interface Light {
  level: number;
}

const toggle = event("Toggle");
const brighter = event("Brighter");

function lamp(journal = recorder()) {
  const level = field<Light>("level");
  const off = state<Light>("Off");
  const on = state<Light>("On");
  const switchBox = expectOk(
    machine<Light>("Switch", {
      initial: off,
      context: { level: 1 },
      transitions: [
        from(off).on(toggle).to(on),
        from(on).on(toggle).to(off),
        from(off, on).on(brighter).do(level.add(1)),
      ],
    }),
  );
  const dark = state<Light>("Dark", { entry: journal.step("dark") });
  const lit = state<Light>("Lit", { entry: journal.step("lit"), exit: journal.step("leave lit") });
  const panel = expectOk(
    follower<Light>("Panel", {
      of: switchBox,
      states: [
        [off, dark],
        [on, lit],
      ],
      onUpdate: ({ context }) => void journal.lines.push(`show ${context.level}`),
    }),
  );
  return { switchBox, panel, dark, lit, journal };
}

test("a follower starts with the machine it follows, in the paired state", async () => {
  const { switchBox, panel, dark, journal } = lamp();

  const step = expectOk(await switchBox.start());

  assert.equal(panel.snapshot().state, dark);
  assert.equal(panel.snapshot().status, "running");
  assert.deepEqual(journal.lines, ["dark"]);
  assert.equal(expectOk(step.followers[0]!).kind, "start");
});

test("a follower moves to the paired state, with exit and entry", async () => {
  const { switchBox, panel, lit, journal } = lamp();
  expectOk(await switchBox.start());
  journal.clear();

  expectOk(await switchBox.send(toggle));
  assert.equal(panel.snapshot().state, lit);
  expectOk(await switchBox.send(toggle));

  assert.deepEqual(journal.lines, ["lit", "leave lit", "dark"]);
});

test("when the followed machine stays put, the follower copies its data and runs onUpdate", async () => {
  const { switchBox, panel, journal } = lamp();
  expectOk(await switchBox.start());
  journal.clear();

  expectOk(await switchBox.send(brighter));

  assert.equal(panel.snapshot().context.level, 2);
  assert.deepEqual(journal.lines, ["show 2"]);
});

test("stopping the followed machine stops its followers", async () => {
  const { switchBox, panel } = lamp();
  expectOk(await switchBox.start());

  expectOk(await switchBox.stop());

  assert.equal(panel.snapshot().status, "stopped");
});

test("followers must be created before the machine they follow starts", async () => {
  const { switchBox } = lamp();
  expectOk(await switchBox.start());

  const late = follower<Light>("Late", { of: switchBox, states: [] });

  assert.equal(expectError(late).code, "FOLLOW_INVALID");
});

test("a follower can have rules of its own; the next step it follows wins", async () => {
  const off = state<Light>("Off");
  const on = state<Light>("On");
  const switchBox = expectOk(
    machine<Light>("Switch", { initial: off, context: { level: 1 }, transitions: [from(off).on(toggle).to(on)] }),
  );
  const dim = event("Dim");
  const dark = state<Light>("Dark");
  const dimmed = state<Light>("Dimmed");
  const lit = state<Light>("Lit");
  const panel = expectOk(
    follower<Light>("Panel", {
      of: switchBox,
      states: [
        [off, dark],
        [on, lit],
      ],
      transitions: [from(dark).on(dim).to(dimmed)],
    }),
  );
  expectOk(await switchBox.start());

  expectOk(await panel.send(dim));
  assert.equal(panel.snapshot().state, dimmed);
  expectOk(await switchBox.send(toggle));
  assert.equal(panel.snapshot().state, lit);
});

test("a stopped follower keeps its data: it takes nothing from a step it cannot follow", async () => {
  const { switchBox, panel } = lamp();
  expectOk(await switchBox.start());
  expectOk(await panel.stop());

  expectOk(await switchBox.send(brighter));

  assert.equal(switchBox.snapshot().context.level, 2);
  assert.equal(panel.snapshot().context.level, 1);
});

test("pairing one of the leader's states twice is a definition mistake", () => {
  const off = state<Light>("Off");
  const switchBox = expectOk(machine<Light>("Switch", { initial: off, context: { level: 1 }, transitions: [] }));

  const twice = follower<Light>("Panel", {
    of: switchBox,
    states: [
      [off, state<Light>("Dark")],
      [off, state<Light>("Dim")],
    ],
  });

  assert.match(expectError(twice).message, /"Off" is paired twice/);
});

test("a state pair written without its brackets is named as the mistake", () => {
  const idle = state("Idle");
  const shown = state("Shown");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));

  const built = follower("Display", { of: leader, states: [idle, [idle, shown]] as never, transitions: [] });

  assert.match(expectError(built).message, /Each pair in `states` must be \[their state, my state\]\./);
});

test("a follower's paired states need names of their own, and none may be final", () => {
  const idle = state("Idle");
  const busy = state("Busy");
  const leader = expectOk(
    machine("Leader", { initial: idle, context: {}, transitions: [from(idle).on(event("Go")).to(busy)] }),
  );

  const sameNames = follower("Display", {
    of: leader,
    states: [
      [idle, state("X")],
      [busy, state("X")],
    ],
    transitions: [],
  });
  // @ts-expect-error A follower's own state may not be final: a compile error, and refused at run time too.
  const intoFinal = follower("Display", { of: leader, states: [[idle, finalState("Done")]], transitions: [] });

  assert.match(expectError(sameNames).message, /Two different states are named "X"/);
  assert.match(expectError(intoFinal).message, /"Done" is a final state/);
});

test("a follower with a broken pair still hears about every mistake, by name", () => {
  const idle = state("Idle");
  const busy = state("Busy");
  const leader = expectOk(
    machine("Leader", { initial: idle, context: {}, transitions: [from(idle).on(event("Go")).to(busy)] }),
  );

  const built = follower("Display", {
    of: leader,
    states: [
      [idle, state("X")],
      [busy, null],
    ] as never,
    transitions: [],
  });

  assert.match(expectError(built).message, /Each pair must be \[their state, my state\]\./);
});

test("a follower made after the machine it follows has started is FOLLOW_INVALID, whatever state that machine is in", async () => {
  const idle = state("Idle");
  const busy = state("Busy");
  const go = event("Go");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [from(idle).on(go).to(busy)] }));
  expectOk(await leader.start());
  expectOk(await leader.send(go));

  const late = follower("Display", { of: leader, states: [[idle, state("Shown")]], transitions: [] });

  assert.equal(expectError(late).code, "FOLLOW_INVALID");
});

test("a follower's own rule may not lead into a final state either", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));
  const shown = state("Shown");

  const built = follower("Display", {
    of: leader,
    states: [[idle, shown]],
    transitions: [from(shown).on(event("Close")).to(finalState("Closed"))],
  });

  assert.match(expectError(built).message, /leads into a final state/);
});

test("a follower stopped on its own leaves the machine it follows, which no longer tells it anything", async () => {
  const { switchBox, panel } = lamp();
  expectOk(await switchBox.start());
  expectOk(await panel.stop());

  const step = expectOk(await switchBox.send(brighter));

  assert.deepEqual(step.followers, []);
});

test("when the machine it follows reaches a final state, a follower stops with it, and its timers with it", async () => {
  const clock = manualClock();
  const working = state("Working");
  const done = finalState("Done");
  const finish = event("Finish");
  const leader = expectOk(
    machine("Job", {
      initial: working,
      context: {},
      scheduler: clock,
      transitions: [from(working).on(finish).to(done)],
    }),
  );
  const blinking = state("Blinking");
  let blinks = 0;
  const lamp = expectOk(
    follower("Lamp", {
      of: leader,
      scheduler: clock,
      states: [[working, blinking]],
      transitions: [
        from(blinking)
          .on(every(100, "Blink"))
          .do(() => void blinks++),
      ],
    }),
  );
  expectOk(await leader.start());

  expectOk(await leader.send(finish));
  await flushPromises();
  clock.advance(1000);
  await flushPromises();

  assert.equal(lamp.snapshot().status, "stopped");
  assert.equal(blinks, 0);
  assert.equal(clock.pending, 0);
});

test("a follower starts with the machine it follows, never on its own", async () => {
  const { switchBox, panel } = lamp();

  const alone = await panel.start();

  assert.equal(expectError(alone).code, "FOLLOW_INVALID");
  expectOk(await switchBox.start());
  assert.equal(panel.snapshot().status, "running");
});

test("onUpdate that is a Proxy of an action is named as the mistake, never run", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));
  const forwarding = new Proxy(
    action("beep", () => undefined),
    { get: (real, key) => Reflect.get(real, key, real) as unknown },
  );

  const built = follower("F", { of: leader, states: [[idle, state("Shown")]], onUpdate: forwarding });

  // Taken for a plain handler (it is not an action this library made), it is refused as one that is not a function.
  assert.match(expectError(built).message, /needs a function/);
});

test("follower() reads its options once: a getter that changes its answer cannot slip a Proxy in", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));
  const real = state("Shown");
  const sneaky = new Proxy(real, { get: (target, key) => Reflect.get(target, key, target) as unknown });
  let reads = 0;
  const options = {
    of: leader,
    get states(): [[typeof idle, typeof real]] {
      reads++;
      return [[idle, reads === 1 ? real : sneaky]];
    },
  };

  const built = expectOk(follower("F", options));

  assert.equal(reads, 1);
  assert.equal(
    built.describe().states.some((shown) => shown.name === "Shown"),
    true,
  );
});

test("a follower lists each mistake once, even when a pair is also the initial state", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));

  const built = follower("F", { of: leader, states: [[idle, state("")]], transitions: [] });

  const message = expectError(built).message;
  assert.equal(message.split("A state needs a name.").length - 1, 1);
});

test("follower() reads options kept on a prototype, as machine() does", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));
  class Options {
    get of(): typeof leader {
      return leader;
    }
    get states(): [[typeof idle, ReturnType<typeof state>]] {
      return [[idle, state("Shown")]];
    }
  }

  expectOk(follower("F", new Options()));
});

test("a follower with no time limit cannot hold up a machine that has one", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, timeoutMs: 1000, transitions: [] }));

  const unbounded = follower("F", {
    of: leader,
    timeoutMs: Infinity,
    states: [[idle, state("Shown")]],
    transitions: [],
  });

  assert.match(expectError(unbounded).message, /`timeoutMs` must be finite/);
});

test("a follower's initial pair into a final state is one mistake, said once", () => {
  const idle = state("Idle");
  const leader = expectOk(machine("Leader", { initial: idle, context: {}, transitions: [] }));

  const built = follower("F", { of: leader, states: [[idle, finalState("Done") as never]], transitions: [] });

  const message = expectError(built).message;
  assert.match(message, /"Done" is a final state/);
  assert.doesNotMatch(message, /end before it began/);
});
