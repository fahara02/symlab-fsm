/**
 * The microwave, tested against recording hardware and a manual clock.
 * Each test reads like a short story of someone using the oven.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { type ActionHandler, isFsmError, manualClock, type ManualClock } from "../index.js";
import { expectError, expectOk, recorder, wait } from "../tests/helpers.js";
import {
  addTime,
  closeDoor,
  createMicrowave,
  cyclePower,
  type Hardware,
  openDoor,
  type Oven,
  start,
  stop,
} from "./microwave.js";

/** Hardware that writes down everything it is asked to do. */
function recordingHardware() {
  const journal = recorder();
  const note =
    (line: string): ActionHandler<Oven> =>
    () =>
      void journal.lines.push(line);
  const hardware: Hardware = {
    heaterOn: note("heater on"),
    heaterOff: note("heater off"),
    doorOpened: note("door opened"),
    doorClosed: note("door closed"),
    chamberLightOn: note("lamp on"),
    chamberLightOff: note("lamp off"),
    heatingLightOn: note("heating light on"),
    heatingLightOff: note("heating light off"),
    showTime: ({ context }) => void journal.lines.push(`show ${context.seconds}s ${context.power}%`),
    startBeep: note("start beep"),
    stopBeep: note("stop beep"),
    doneBeep: note("done beep"),
  };
  return { hardware, journal };
}

async function oven(seconds = 60) {
  const clock: ManualClock = manualClock();
  const { hardware, journal } = recordingHardware();
  const microwave = expectOk(createMicrowave(hardware, { seconds, scheduler: clock }));
  expectOk(await microwave.controller.start());
  return { ...microwave, clock, journal };
}

test("switching on: the controller is idle and the display shows standby lights and the time", async () => {
  const { controller, display, journal } = await oven();

  assert.equal(controller.snapshot().state.name, "Idle");
  assert.equal(display.snapshot().state.name, "Standby lights");
  assert.deepEqual(journal.lines, ["lamp off", "heating light off", "show 60s 100%"]);
});

test("Start cooks: start beep, heater on, and the display switches to cooking lights", async () => {
  const { controller, display, journal } = await oven();
  journal.clear();

  expectOk(await controller.send(start));

  assert.equal(controller.snapshot().state.name, "Cooking");
  assert.equal(display.snapshot().state.name, "Cooking lights");
  assert.deepEqual(journal.lines, ["start beep", "heater on", "lamp on", "heating light on", "show 60s 100%"]);
});

test("opening the door while cooking is refused, and nothing at all happens", async () => {
  const { controller, journal } = await oven();
  expectOk(await controller.send(start));
  journal.clear();

  const error = expectError(await controller.send(openDoor));

  assert.ok(isFsmError(error));
  assert.equal(error.code, "GUARD_REJECTED");
  assert.deepEqual(error.rejectedBy, ["door can open while cooking"]);
  assert.deepEqual(journal.lines, []);
  assert.equal(controller.snapshot().state.name, "Cooking");
});

test("Stop, then open: the heater goes off and an old tick can no longer count down", async () => {
  const { controller, clock, journal } = await oven(10);
  expectOk(await controller.send(start));
  await wait(clock, 500);
  expectOk(await controller.send(stop));
  expectOk(await controller.send(openDoor));
  journal.clear();

  await wait(clock, 3000);

  assert.equal(controller.snapshot().context.seconds, 10);
  assert.deepEqual(journal.lines, []);
  expectOk(await controller.send(closeDoor));
  assert.equal(controller.snapshot().state.name, "Idle", "closing the door does not resume cooking");
});

test("each second counts down without re-entering Cooking; the last second beeps once and stops", async () => {
  const { controller, clock, journal } = await oven(3);
  expectOk(await controller.send(start));
  journal.clear();

  await wait(clock, 3000);

  assert.equal(controller.snapshot().state.name, "Idle");
  assert.equal(controller.snapshot().context.seconds, 0);
  assert.deepEqual(journal.lines, [
    "show 2s 100%",
    "show 1s 100%",
    "heater off",
    "done beep",
    "lamp off",
    "heating light off",
    "show 0s 100%",
  ]);
});

test("time and power can change in any state, and the display follows", async () => {
  const { controller, display } = await oven(0);
  expectOk(await controller.send(openDoor));

  expectOk(await controller.send(addTime));
  expectOk(await controller.send(cyclePower));

  assert.deepEqual(display.snapshot().context, { seconds: 30, power: 70 });
});

test("Start with no time set is refused by its guard", async () => {
  const { controller } = await oven(0);

  const error = expectError(await controller.send(start));

  assert.ok(isFsmError(error));
  assert.deepEqual(error.rejectedBy, ["seconds > 0"]);
});

test("a sound card that fails is reported, but the oven still cooks", async () => {
  const clock = manualClock();
  const { hardware } = recordingHardware();
  const broken: Hardware = {
    ...hardware,
    startBeep: () => ({ ok: false, error: { code: "AUDIO_OFFLINE", message: "No sound card." } }),
  };
  const { controller } = expectOk(createMicrowave(broken, { scheduler: clock }));
  expectOk(await controller.start());

  const step = expectOk(await controller.send(start));

  assert.equal(step.to.name, "Cooking");
  assert.deepEqual(
    step.failures.map((failure) => failure.error.code),
    ["AUDIO_OFFLINE"],
  );
});

test("two ovens share the same buttons but never each other's data", async () => {
  const first = await oven(60);
  const second = await oven(60);

  expectOk(await first.controller.send(addTime));

  assert.equal(first.controller.snapshot().context.seconds, 90);
  assert.equal(second.controller.snapshot().context.seconds, 60);
});
