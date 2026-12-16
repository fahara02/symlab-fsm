/**
 * A microwave oven, as two UML state machines.
 *
 *   Controller                                   Display (follows the controller)
 *
 *        +-- Open door --> [Door open]            [Idle]      -> standby lights
 *        |  <-- Close door --+                    [Door open] -> door lights
 *    [Idle]                                       [Cooking]   -> cooking lights
 *        |  Start [seconds > 0] / start beep
 *        +--------------------> [Cooking]         after every controller step:
 *           <-- Stop or clear / stop beep ----+                show the time
 *           <-- Tick, last second / done beep
 *
 * This file is the whole appliance policy. It knows nothing about screens, sound
 * cards or Node: the hardware is passed in, so the same oven runs in a browser
 * (example/lab), in Node (example/node.ts) and in tests.
 */
import {
  type Action,
  type ActionHandler,
  actions,
  event,
  every,
  field,
  follower,
  from,
  type FsmError,
  guard,
  machine,
  ok,
  type Result,
  type Scheduler,
  state,
  type State,
  type StateMachine,
} from "../index.js";

/** Everything the oven remembers. */
export interface Oven {
  seconds: number;
  power: number;
}

/** What the appliance can physically do. Each is any function; it may return nothing. */
export interface Hardware {
  readonly heaterOn: ActionHandler<Oven>;
  readonly heaterOff: ActionHandler<Oven>;
  readonly doorOpened: ActionHandler<Oven>;
  readonly doorClosed: ActionHandler<Oven>;
  readonly chamberLightOn: ActionHandler<Oven>;
  readonly chamberLightOff: ActionHandler<Oven>;
  readonly heatingLightOn: ActionHandler<Oven>;
  readonly heatingLightOff: ActionHandler<Oven>;
  readonly showTime: ActionHandler<Oven>;
  readonly startBeep: ActionHandler<Oven>;
  readonly stopBeep: ActionHandler<Oven>;
  readonly doneBeep: ActionHandler<Oven>;
}

// The buttons, and the clock's tick. Events are shared: every oven understands the same ones.
export const start = event("Start");
export const stop = event("Stop or clear");
export const openDoor = event("Open door");
export const closeDoor = event("Close door");
export const addTime = event("+30 s");
export const cyclePower = event("Power");
export const tick = every(1000, "Tick");

/** The two machines of one oven: the controller decides, the display follows. */
export interface Microwave {
  readonly controller: StateMachine<Oven>;
  readonly display: StateMachine<Oven>;
}

/** The display shows at most 99:59, and +30 s adds 30: so +30 s is refused above 99:29. */
const MOST_SECONDS_BEFORE_ADDING = 99 * 60 + 59 - 30;

/** Builds one oven: its controller, and its display following the controller. */
export function createMicrowave(
  hardware: Hardware,
  options: { readonly seconds?: number; readonly scheduler?: Scheduler } = {},
): Result<Microwave, FsmError> {
  const out = actions<Oven, keyof Hardware>(hardware);
  const seconds = field<Oven>("seconds");
  const nextPower = field<Oven>("power").cycle([100, 70, 40]);
  const doorCanOpen = guard<Oven>("door can open while cooking", () => false);

  const idle = state<Oven>("Idle");
  const doorOpen = state<Oven>("Door open", { entry: out.doorOpened, exit: out.doorClosed });
  const cooking = state<Oven>("Cooking", { entry: out.heaterOn, exit: out.heaterOff });

  const controller = machine<Oven>("Controller", {
    initial: idle,
    context: { seconds: options.seconds ?? 60, power: 100 },
    scheduler: options.scheduler,
    transitions: [
      from(idle).on(start).when(seconds.above(0)).do(out.startBeep).to(cooking),
      from(idle).on(openDoor).to(doorOpen),
      from(doorOpen).on(closeDoor).to(idle),
      from(cooking).on(openDoor).when(doorCanOpen),
      from(cooking).on(stop).do(out.stopBeep).to(idle),
      from(idle, doorOpen).on(stop).do(seconds.set(0)),
      from(idle, doorOpen, cooking).on(addTime).when(seconds.atMost(MOST_SECONDS_BEFORE_ADDING)).do(seconds.add(30)),
      from(idle, doorOpen, cooking).on(cyclePower).do(nextPower),
      from(cooking).on(tick).when(seconds.above(1)).do(seconds.subtract(1)),
      from(cooking).on(tick).do(seconds.set(0), out.doneBeep).to(idle),
    ],
  });
  if (!controller.ok) return controller;

  const display = createDisplay(controller.value, { idle, doorOpen, cooking }, out);
  if (!display.ok) return display;
  return ok({ controller: controller.value, display: display.value });
}

/** The display shows, for each controller state, which lights are on, and always the time left. */
function createDisplay(
  controller: StateMachine<Oven>,
  { idle, doorOpen, cooking }: Record<"idle" | "doorOpen" | "cooking", State<Oven>>,
  out: Readonly<Record<keyof Hardware, Action<Oven>>>,
): Result<StateMachine<Oven>, FsmError> {
  const lights = (name: string, chamber: Action<Oven>, heating: Action<Oven>) =>
    state<Oven>(name, { entry: [chamber, heating, out.showTime] });
  return follower<Oven>("Display", {
    of: controller,
    states: [
      [idle, lights("Standby lights", out.chamberLightOff, out.heatingLightOff)],
      [doorOpen, lights("Door lights", out.chamberLightOn, out.heatingLightOff)],
      [cooking, lights("Cooking lights", out.chamberLightOn, out.heatingLightOn)],
    ],
    onUpdate: out.showTime,
  });
}
