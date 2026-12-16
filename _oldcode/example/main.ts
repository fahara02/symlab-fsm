/** Browser hardware adapter. All appliance policies live in microwave.ts. */
import {
  createMicrowave,
  start,
  stop,
  openDoorRequest,
  closeDoorRequest,
  addTime,
  cyclePower,
  type OvenContext,
  type OvenError,
} from "./microwave.js";
import {
  success,
  failure,
  type Result,
  type Event,
  type FsmError,
  type StateHandler,
} from "../index.js";
import { MicrowaveSound } from "./sound.js";

function text(id: string, value: string): void {
  const node = document.getElementById(id);
  if (node) node.textContent = value;
}
const unavailable = () =>
  failure({
    code: "OVEN_HARDWARE",
    message: "The appliance view is unavailable.",
    component: "display",
  } as const);

async function mount(): Promise<Result<void, OvenError | FsmError>> {
  const oven = document.getElementById("oven"),
    door = document.getElementById("door"),
    soundButton = document.getElementById("sound");
  if (!oven || !door || !soundButton) return unavailable();
  const sound = new MicrowaveSound();
  let soundEnabled = false;
  const output = {
    doorOpen: false,
    lamp: false,
    heating: false,
    heater: false,
  };
  const light =
    (
      key: "lamp" | "heating",
      on: boolean,
    ): StateHandler<OvenContext, OvenError> =>
    () => {
      output[key] = on;
      oven.dataset[key] = on ? "on" : "off";
      if (key === "lamp") {
        text("lamp-state", on ? "ON" : "OFF");
        document
          .getElementById("lamp")
          ?.setAttribute(
            "aria-label",
            on ? "Chamber lamp on" : "Chamber lamp off",
          );
      } else
        document
          .getElementById("heat-icon")
          ?.setAttribute("aria-label", on ? "Heating on" : "Heating off");
      return success(undefined);
    };
  const setDoor = (open: boolean): Result<void> => {
    output.doorOpen = open;
    oven.dataset.door = open ? "open" : "closed";
    door.setAttribute("aria-expanded", String(open));
    door.setAttribute(
      "aria-label",
      open ? "Close microwave door" : "Open microwave door",
    );
    return success(undefined);
  };
  const created = createMicrowave({
    redPowerLightOn: () => {
      oven.dataset.power = "on";
      return success(undefined);
    },
    chamberLightOn: light("lamp", true),
    chamberLightOff: light("lamp", false),
    heatingLightOn: light("heating", true),
    heatingLightOff: light("heating", false),
    heaterOn: () => {
      output.heater = true;
      return success(undefined);
    },
    heaterOff: () => {
      output.heater = false;
      return success(undefined);
    },
    openDoor: () => setDoor(true),
    closeDoor: () => setDoor(false),
    showRemainingTime: ({ context }) => {
      const seconds = context.remainingSeconds;
      text(
        "digits",
        String(Math.floor(seconds / 60)).padStart(2, "0") +
          ":" +
          String(seconds % 60).padStart(2, "0"),
      );
      text("power-readout", context.power + "%");
      return success(undefined);
    },
    startSound: sound.beepStart,
    stopSound: sound.beepStop,
    finishedSound: sound.beepDone,
  });
  if (!created.ok) return created;
  const model = created.value;
  const inspect = (): Result<void, OvenError> => {
    const controller = model.control.snapshot(),
      display = model.display.snapshot();
    if (!controller.ok || !display.ok) return unavailable();
    text("control-state", controller.value.state.name);
    text("display-state", display.value.state.name);
    text("revision", "SYNC #" + display.value.revision);
    text("mode", controller.value.state.name.toUpperCase());
    // Presentation derives only from hardware outputs; it never permits a transition.
    oven.dataset.display = output.heating
      ? "heating"
      : output.doorOpen
        ? "open"
        : "standby";
    return success(undefined);
  };
  async function dispatch(
    command: Event<void>,
  ): Promise<Result<void, OvenError | FsmError>> {
    const result = await model.control.send(command, undefined, {
      reportActions: true,
    });
    if (!result.ok) {
      text(
        "message",
        result.error.code === "GUARD_REJECTED"
          ? "Door locked while cooking. Press Stop before opening."
          : result.error.code === "NO_TRANSITION"
            ? "Close the door before starting."
            : result.error.message,
      );
      return result;
    }
    const failed = result.value.actions.find((report) => !report.result.ok);
    text(
      "message",
      failed
        ? "Transition completed; an appliance action reported a failure."
        : "Ready for the next command.",
    );
    return success(undefined);
  }
  for (const [id, command] of [
    ["start", start],
    ["stop", stop],
    ["add-time", addTime],
    ["power", cyclePower],
  ] as const)
    document.getElementById(id)?.addEventListener("click", () => {
      void dispatch(command);
    });
  // Choosing open/close is an input mapping. Cooking safety is solely the table guard.
  door.addEventListener("click", () => {
    void dispatch(output.doorOpen ? closeDoorRequest : openDoorRequest);
  });
  document.getElementById("reset")?.addEventListener("click", () => {
    void (async (): Promise<Result<void, OvenError | FsmError>> => {
      await dispatch(stop);
      return dispatch(stop);
    })();
  });
  soundButton.addEventListener("click", () => {
    void (async (): Promise<Result<void, OvenError>> => {
      const enabled = await sound.setEnabled(!soundEnabled);
      if (!enabled.ok) {
        text("message", enabled.error.message);
        return enabled;
      }
      soundEnabled = enabled.value;
      soundButton.setAttribute("aria-pressed", String(soundEnabled));
      text("sound", soundEnabled ? "Sound on ♪" : "Sound off ♩");
      return success(undefined);
    })();
  });
  model.control.subscribe(({ signal, to, revision, sync }) => {
    const list = document.getElementById("events");
    if (list) {
      const item = document.createElement("li"),
        label = document.createElement("span");
      label.textContent = signal.event.name.toUpperCase();
      item.append(
        label,
        document.createTextNode(to.name + " · sync #" + revision),
      );
      list.prepend(item);
      while (list.children.length > 12) list.lastElementChild?.remove();
    }
    // Diagnostic labels consume the completed notification directly. Appliance
    // outputs still come exclusively from hardware actions of the two FSMs.
    text("control-state", to.name);
    text("mode", to.name.toUpperCase());
    const display = sync[0]?.result;
    if (display?.ok) {
      text("display-state", display.value.to.name);
      text("revision", "SYNC #" + display.value.revision);
    }
    oven.dataset.display = output.heating
      ? "heating"
      : output.doorOpen
        ? "open"
        : "standby";
    return success(undefined);
  });
  window.addEventListener(
    "pagehide",
    () => {
      void model.control.stop();
      void sound.close();
    },
    { once: true },
  );
  const started = await model.control.start();
  if (!started.ok) return started;
  return inspect();
}
void mount().then((result) => {
  if (!result.ok) text("message", result.error.message);
});
