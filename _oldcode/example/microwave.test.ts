/** The complete two-FSM appliance runs in Node: no window, DOM or audio device. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  createMicrowave,
  start,
  stop,
  openDoorRequest,
  closeDoorRequest,
  addTime,
  cyclePower,
  type OvenHardware,
  type OvenContext,
  type OvenError,
} from "./microwave.js";
import {
  success,
  failure,
  type Result,
  type ErrorInfo,
  type Scheduler,
  type StateHandler,
} from "../index.js";
function value<T, E extends ErrorInfo>(result: Result<T, E>): T {
  if (!result.ok) assert.fail(result.error.message);
  return result.value;
}
function fixture(initialSeconds = 3) {
  const calls: string[] = [],
    output = {
      red: false,
      lamp: false,
      heating: false,
      heater: false,
      open: false,
      seconds: initialSeconds,
      power: 100,
    };
  const jobs: { fire: () => void; cancelled: boolean }[] = [];
  const scheduler: Scheduler = {
    schedule(_delay, fire) {
      const job = { fire, cancelled: false };
      jobs.push(job);
      return success(() => {
        job.cancelled = true;
        return success(undefined);
      });
    },
  };
  const effect =
    (name: string, apply: () => void): StateHandler<OvenContext, OvenError> =>
    () => {
      calls.push(name);
      apply();
      return success(undefined);
    };
  const hardware: OvenHardware = {
    redPowerLightOn: effect("red on", () => {
      output.red = true;
    }),
    chamberLightOn: effect("lamp on", () => {
      output.lamp = true;
    }),
    chamberLightOff: effect("lamp off", () => {
      output.lamp = false;
    }),
    heatingLightOn: effect("heat light on", () => {
      output.heating = true;
    }),
    heatingLightOff: effect("heat light off", () => {
      output.heating = false;
    }),
    heaterOn: effect("heater on", () => {
      output.heater = true;
    }),
    heaterOff: effect("heater off", () => {
      output.heater = false;
    }),
    openDoor: effect("door open", () => {
      output.open = true;
    }),
    closeDoor: effect("door closed", () => {
      output.open = false;
    }),
    showRemainingTime: ({ context }) => {
      calls.push("digits");
      output.seconds = context.remainingSeconds;
      output.power = context.power;
      return success(undefined);
    },
    startSound: () => {
      calls.push("start sound");
      return success(undefined);
    },
    stopSound: () => {
      calls.push("stop sound");
      return success(undefined);
    },
    finishedSound: () => {
      calls.push("finished sound");
      return success(undefined);
    },
  };
  const model = value(createMicrowave(hardware, { initialSeconds, scheduler }));
  return { model, hardware, calls, output, jobs, scheduler };
}

test("power-on is initial and library starts/synchronizes the red-light display", async () => {
  const f = fixture();
  value(await f.model.control.start());
  assert.equal(value(f.model.control.snapshot()).state, f.model.powerOn);
  assert.equal(value(f.model.display.snapshot()).status, "running");
  assert.deepEqual(f.output, {
    red: true,
    lamp: false,
    heating: false,
    heater: false,
    open: false,
    seconds: 3,
    power: 100,
  });
  assert.equal(f.jobs.length, 0);
  value(await f.model.control.stop());
});

test("cooking door guard runs NO effects, sounds, sync, timer cancellation or state changes", async () => {
  const f = fixture();
  value(await f.model.control.start());
  value(await f.model.control.send(start));
  const before = value(f.model.control.snapshot()),
    displayBefore = value(f.model.display.snapshot()),
    count = f.calls.length;
  const blocked = await f.model.control.send(openDoorRequest, undefined, {
    reportActions: true,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.error.code, "GUARD_REJECTED");
  assert.equal(f.calls.length, count);
  assert.equal(f.jobs.length, 1);
  assert.equal(f.jobs[0]!.cancelled, false);
  assert.deepEqual(value(f.model.control.snapshot()).context, before.context);
  assert.equal(value(f.model.control.snapshot()).revision, before.revision);
  assert.equal(
    value(f.model.display.snapshot()).revision,
    displayBefore.revision,
  );
  assert.equal(f.output.open, false);
  assert.equal(f.output.heater, true);
  value(await f.model.control.stop());
});

test("Stop then open works; old timer cannot tick and closing does not resume heating", async () => {
  const f = fixture();
  value(await f.model.control.start());
  value(await f.model.control.send(start));
  const stale = f.jobs[0]!;
  value(await f.model.control.send(stop));
  value(await f.model.control.send(openDoorRequest));
  assert.equal(stale.cancelled, true);
  assert.equal(f.output.open, true);
  assert.equal(f.output.heater, false);
  stale.fire();
  value(await f.model.control.start());
  assert.equal(f.output.seconds, 3);
  value(await f.model.control.send(closeDoorRequest));
  assert.equal(f.output.open, false);
  assert.equal(f.output.heater, false);
  assert.equal(value(f.model.control.snapshot()).state, f.model.powerOn);
  value(await f.model.control.stop());
});

test("periodic ticks refresh digits without reentering cooking; final tick stops and beeps once", async () => {
  const f = fixture(2);
  value(await f.model.control.start());
  value(await f.model.control.send(start));
  f.jobs[0]!.fire();
  value(await f.model.control.start());
  assert.equal(f.output.seconds, 1);
  assert.equal(f.output.lamp, true);
  assert.equal(f.output.heater, true);
  assert.equal(f.calls.filter((call) => call === "heater on").length, 1);
  f.jobs[1]!.fire();
  value(await f.model.control.start());
  assert.equal(f.output.seconds, 0);
  assert.equal(f.output.lamp, false);
  assert.equal(f.output.heating, false);
  assert.equal(f.output.heater, false);
  assert.equal(f.calls.filter((call) => call === "finished sound").length, 1);
  assert.equal(f.jobs.length, 2);
  assert.equal(value(f.model.control.snapshot()).state, f.model.powerOn);
  value(await f.model.control.stop());
});

test("time and power control actions sync through both FSMs, including while door is open", async () => {
  const f = fixture();
  value(await f.model.control.start());
  value(await f.model.control.send(openDoorRequest));
  value(await f.model.control.send(addTime));
  value(await f.model.control.send(cyclePower));
  assert.equal(f.output.seconds, 33);
  assert.equal(f.output.power, 70);
  assert.equal(f.output.open, true);
  value(await f.model.control.send(stop));
  assert.equal(f.output.seconds, 0);
  value(await f.model.control.stop());
  assert.equal(value(f.model.display.snapshot()).status, "stopped");
});

test("a domain sound error is preserved but does not undo the cooking transition", async () => {
  const f = fixture(),
    audioError = {
      code: "OVEN_AUDIO",
      message: "Speaker disconnected",
      component: "speaker",
    } as const;
  const model = value(
    createMicrowave(
      { ...f.hardware, startSound: () => failure(audioError) },
      { scheduler: f.scheduler },
    ),
  );
  value(await model.control.start());
  const result = value(
    await model.control.send(start, undefined, { reportActions: true }),
  );
  assert.equal(result.to, model.cooking);
  assert.equal(f.output.heater, true);
  const report = result.actions.find((item) => !item.result.ok);
  assert.ok(report);
  if (!report.result.ok) assert.equal(report.result.error, audioError);
  value(await model.control.stop());
});

test("separate oven instances share event declarations without sharing contexts", async () => {
  const one = fixture(1),
    two = fixture(9);
  value(await one.model.control.start());
  value(await two.model.control.start());
  value(await one.model.control.send(addTime));
  assert.equal(one.output.seconds, 31);
  assert.equal(two.output.seconds, 9);
  assert.notEqual(one.model.cooking.id, two.model.cooking.id);
  value(await one.model.control.stop());
  value(await two.model.control.stop());
});
