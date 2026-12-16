/**
 * A real client of the sole public API. It declares objects, state behavior and rows.
 * No timer loop, revision counter, event subclass or synchronization callback lives here.
 *
 * POWER ON -> COOKING -- Stop / finished --> POWER ON
 *     |          |
 * Open door      +-- Open door: guard denies, NO other code runs
 *     v
 * DOOR OPEN -- Close door --> POWER ON
 *
 * control completion -> library SyncEvent -> independent lamps/digits FSM
 */
import {
  state,
  stateAction,
  stateEvent,
  transitionAction,
  controlAction,
  controlEvent,
  controlValue,
  syncEvent,
  syncCondition,
  syncLink,
  condition,
  guard,
  transitionTable,
  stateMachine,
  success,
  failure,
  type ErrorInfo,
  type FsmError,
  type Result,
  type StateMachine,
  type StateHandler,
  type TransitionHandler,
  type State,
  type Scheduler,
} from "../index.js";
export interface OvenContext {
  remainingSeconds: number;
  power: number;
}
export interface OvenError extends ErrorInfo {
  readonly code: "OVEN_CONFIGURATION" | "OVEN_HARDWARE" | "OVEN_AUDIO";
  readonly component?: string;
}
export interface OvenHardware {
  redPowerLightOn: StateHandler<OvenContext, OvenError>;
  chamberLightOn: StateHandler<OvenContext, OvenError>;
  chamberLightOff: StateHandler<OvenContext, OvenError>;
  heatingLightOn: StateHandler<OvenContext, OvenError>;
  heatingLightOff: StateHandler<OvenContext, OvenError>;
  heaterOn: StateHandler<OvenContext, OvenError>;
  heaterOff: StateHandler<OvenContext, OvenError>;
  openDoor: StateHandler<OvenContext, OvenError>;
  closeDoor: StateHandler<OvenContext, OvenError>;
  showRemainingTime: StateHandler<OvenContext, OvenError>;
  startSound?: TransitionHandler<OvenContext, OvenError>;
  stopSound?: TransitionHandler<OvenContext, OvenError>;
  finishedSound?: TransitionHandler<OvenContext, OvenError>;
}
export const start = controlEvent("Start");
export const stop = controlEvent("Stop / clear");
export const openDoorRequest = controlEvent("Open door");
export const closeDoorRequest = controlEvent("Close door");
export const addTime = controlEvent("Add thirty seconds");
export const cyclePower = controlEvent("Cycle power");
export const second = controlEvent("One second elapsed", { everyMs: 1000 });
export const displayUpdate = syncEvent<OvenContext>("Controller completed");
export interface Microwave {
  readonly control: StateMachine<OvenContext, OvenError>;
  readonly display: StateMachine<OvenContext, OvenError>;
  readonly powerOn: State<OvenContext, OvenError>;
  readonly doorOpen: State<OvenContext, OvenError>;
  readonly cooking: State<OvenContext, OvenError>;
}
export interface OvenConfiguration {
  readonly initialSeconds?: number;
  readonly scheduler?: Scheduler;
}
export function createMicrowave(
  hardware: OvenHardware,
  configuration: OvenConfiguration = {},
): Result<Microwave, OvenError | FsmError> {
  const initialSeconds = configuration.initialSeconds ?? 60;
  if (
    !Number.isSafeInteger(initialSeconds) ||
    initialSeconds < 0 ||
    initialSeconds > 5999
  )
    return failure({
      code: "OVEN_CONFIGURATION",
      message: "Set an initial time from zero to 5999 seconds.",
    });
  const time = controlValue<OvenContext>("Remaining time", "remainingSeconds");
  const power = controlValue<OvenContext>("Power level", "power");
  const always = condition<OvenContext>("Always");
  const timeRemains = condition("Time remains", time.greaterThan(0));
  const lastSecond = condition("Last second", time.equals(1));
  const moreTime = condition("More than one second", time.greaterThan(1));
  const allowed = guard<OvenContext>("Allowed");
  const locked = guard<OvenContext>("Door locked while cooking", false);
  const withinCapacity = guard("Time within oven capacity", time.atMost(5969));

  const redOn = stateAction("Red power light on", hardware.redPowerLightOn);
  const lampOn = stateAction("Chamber light on", hardware.chamberLightOn);
  const lampOff = stateAction("Chamber light off", hardware.chamberLightOff);
  const heatOn = stateAction("Heating light on", hardware.heatingLightOn);
  const heatOff = stateAction("Heating light off", hardware.heatingLightOff);
  const heaterOn = stateAction("Heater on", hardware.heaterOn);
  const heaterOff = stateAction("Heater off", hardware.heaterOff);
  const doorOpened = stateAction("Open door", hardware.openDoor);
  const doorClosed = stateAction("Close door", hardware.closeDoor);
  const digits = stateAction("Show remaining time", hardware.showRemainingTime);

  const addThirtySeconds = controlAction("Add thirty seconds", time.add(30));
  const countSecond = controlAction("Count one second", time.subtract(1));
  const clearTime = controlAction("Clear time", time.set(0));
  const changePower = controlAction("Cycle power", power.cycle([100, 70, 40]));
  const startSound = transitionAction("Start sound", hardware.startSound);
  const stopSound = transitionAction("Stop sound", hardware.stopSound);
  const finishedSound = transitionAction(
    "Finished sound",
    hardware.finishedSound,
  );

  const powerOn = state<OvenContext, OvenError>("Power on");
  const doorOpen = state("Door open", {
    entry: [doorOpened],
    exit: [doorClosed],
  });
  const cooking = state("Cooking", {
    entry: [heaterOn],
    exit: [heaterOff],
    events: [second],
  });

  // The compiler knows each six-column row is a Transition object.
  // prettier-ignore
  const controlTable = transitionTable<OvenContext, OvenError>("Microwave control", [
    // FROM                          EVENT              CONDITION     GUARD            TO          TRANSITION ACTIONS
    [powerOn,                      start,            timeRemains, allowed,        cooking,  [startSound]],
    [cooking,                      openDoorRequest,  always,      locked,         doorOpen, []],
    [powerOn,                      openDoorRequest,  always,      allowed,        doorOpen, []],
    [doorOpen,                     closeDoorRequest, always,      allowed,        powerOn,  []],
    [cooking,                      stop,             always,      allowed,        powerOn,  [stopSound]],
    [powerOn,                      stop,             always,      allowed,        null,     [clearTime]],
    [doorOpen,                     stop,             always,      allowed,        null,     [clearTime]],
    [[powerOn, doorOpen, cooking], addTime,          always,      withinCapacity, null,     [addThirtySeconds]],
    [[powerOn, doorOpen, cooking], cyclePower,       always,      allowed,        null,     [changePower]],
    [cooking,                      second,           moreTime,    allowed,        null,     [countSecond]],
    [cooking,                      second,           lastSecond,  allowed,        powerOn,  [countSecond, finishedSound]],
  ]);

  const refreshDigits = stateEvent("Refresh digits", displayUpdate, [digits]);
  const poweredDisplay = state("Power red only", {
    entry: [redOn, lampOff, heatOff, digits],
    events: [refreshDigits],
  });
  const openDisplay = state("Door chamber light", {
    entry: [redOn, lampOn, heatOff, digits],
    events: [refreshDigits],
  });
  const cookingDisplay = state("Cooking lights", {
    entry: [redOn, lampOn, heatOn, digits],
    events: [refreshDigits],
  });
  const controllerPowered = syncCondition(
    "Controller powered",
    displayUpdate,
    powerOn,
  );
  const controllerOpen = syncCondition(
    "Controller door open",
    displayUpdate,
    doorOpen,
  );
  const controllerCooking = syncCondition(
    "Controller cooking",
    displayUpdate,
    cooking,
  );
  // prettier-ignore
  const displayTable=transitionTable<OvenContext,OvenError>("Microwave display",[
    // FROM                              EVENT          CONDITION          GUARD    TO              ACTIONS
    [[openDisplay,cookingDisplay],       displayUpdate, controllerPowered, allowed, poweredDisplay, []],
    [[poweredDisplay,cookingDisplay],    displayUpdate, controllerOpen,    allowed, openDisplay,    []],
    [[poweredDisplay,openDisplay],       displayUpdate, controllerCooking, allowed, cookingDisplay, []],
  ]);
  const display = stateMachine("Microwave display", {
    initial: poweredDisplay,
    table: displayTable,
    context: { remainingSeconds: initialSeconds, power: 100 },
    scheduler: configuration.scheduler,
  });
  if (!display.ok) return display;
  const control = stateMachine("Microwave controller", {
    initial: powerOn,
    table: controlTable,
    context: { remainingSeconds: initialSeconds, power: 100 },
    scheduler: configuration.scheduler,
    sync: [syncLink("Controller -> display", displayUpdate, display.value)],
  });
  if (!control.ok) return control;
  return success(
    Object.freeze({
      control: control.value,
      display: display.value,
      powerOn,
      doorOpen,
      cooking,
    }),
  );
}
