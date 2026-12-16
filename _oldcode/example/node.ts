/**
 * Node host example: the SAME microwave model, driven by native timers.
 * Replace these hardware ports with a server's device/service adapter.
 *
 * node --import tsx backend/med_node/src/shared/fsm/example/node.ts
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
  createMicrowave,
  start,
  type OvenContext,
  type OvenError,
} from "./microwave.js";
import {
  success,
  type Result,
  type FsmError,
  type StateHandler,
} from "../index.js";

export async function runNodeExample(): Promise<
  Result<readonly string[], OvenError | FsmError>
> {
  const log: string[] = [];
  const port =
    (name: string): StateHandler<OvenContext, OvenError> =>
    () => {
      log.push(name);
      return success(undefined);
    };
  const created = createMicrowave(
    {
      redPowerLightOn: port("red on"),
      chamberLightOn: port("lamp on"),
      chamberLightOff: port("lamp off"),
      heatingLightOn: port("heating light on"),
      heatingLightOff: port("heating light off"),
      heaterOn: port("heater on"),
      heaterOff: port("heater off"),
      openDoor: port("door open"),
      closeDoor: port("door closed"),
      showRemainingTime: ({ context }) => {
        log.push("seconds " + context.remainingSeconds);
        return success(undefined);
      },
    },
    { initialSeconds: 1 },
  );
  if (!created.ok) return created;
  const model = created.value;
  const started = await model.control.start();
  if (!started.ok) return started;
  // A completion observer is optional. Timers and display sync need no callback.
  const completed = new Promise<Result<void, OvenError | FsmError>>(
    (resolveDone) => {
      model.control.subscribe(({ to, signal }) => {
        if (to === model.powerOn && signal.event !== start)
          resolveDone(success(undefined));
        return success(undefined);
      });
    },
  );
  const cooking = await model.control.send(start);
  if (!cooking.ok) {
    await model.control.stop();
    return cooking;
  }
  const done = await completed;
  if (!done.ok) return done;
  const stopped = await model.control.stop();
  if (!stopped.ok) return stopped;
  return success(Object.freeze(log));
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const result = await runNodeExample();
  console.log(
    JSON.stringify(result, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  );
  if (!result.ok) process.exitCode = 1;
}
