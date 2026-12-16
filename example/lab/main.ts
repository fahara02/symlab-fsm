/**
 * The browser lab: the microwave model (../microwave.ts) with the page as its hardware,
 * and the machines' insides drawn beside it.
 *
 * Nothing here decides anything about the oven. Buttons only send events; the rules,
 * guards and effects all live in the model. This file turns hardware calls into
 * pixels and sound, and shows every step the machines take.
 */
import {
  describeTransition,
  type Description,
  type ErrorInfo,
  type Event,
  isFsmError,
  manualClock,
  type StateMachine,
  type Step,
} from "../../index.js";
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
} from "../microwave.js";
import { Diagram } from "./diagram.js";
import { explainRefusal, explainStep, type Explanation } from "./explain.js";
import { Beeper } from "./sound.js";

const buttons: Record<string, Event> = { start, stop, addTime, cyclePower };
const clock = manualClock();
const beeper = new Beeper();

function find<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`The lab page is missing ${selector}.`);
  return found;
}

/** The page as the oven's hardware: each call sets one visible property of the oven. */
function pageHardware(oven: HTMLElement): Hardware {
  const show = (part: string, on: boolean) => () => void (oven.dataset[part] = on ? "on" : "off");
  return {
    heaterOn: show("heater", true),
    heaterOff: show("heater", false),
    doorOpened: () => void (oven.dataset.door = "open"),
    doorClosed: () => void (oven.dataset.door = "closed"),
    chamberLightOn: show("lamp", true),
    chamberLightOff: show("lamp", false),
    heatingLightOn: show("heating", true),
    heatingLightOff: show("heating", false),
    showTime: ({ context }) => showTime(context),
    startBeep: beeper.start,
    stopBeep: beeper.stop,
    doneBeep: beeper.done,
  };
}

function showTime(context: Oven): void {
  const minutes = String(Math.floor(context.seconds / 60)).padStart(2, "0");
  find("#digits").textContent = `${minutes}:${String(context.seconds % 60).padStart(2, "0")}`;
  find("#power-readout").textContent = `${context.power}%`;
}

// ---------------------------------------------------------------------------------
// Panels: rules, code, explanation, log
// ---------------------------------------------------------------------------------

/** The rules as a table: one row per transition, numbered like the diagram. */
function renderRules(machine: Description): void {
  const rows = machine.transitions.map((rule, index) => {
    const row = document.createElement("tr");
    row.dataset.rule = String(index);
    const cells = [
      String(index + 1),
      rule.from.join(", "),
      rule.time ? `${rule.event} · ${rule.time}` : rule.event,
      rule.guard ?? "—",
      rule.effects.join(", ") || "—",
      rule.to ?? "stays",
    ];
    for (const content of cells) row.append(Object.assign(document.createElement("td"), { textContent: content }));
    return row;
  });
  find("#rules tbody").replaceChildren(...rows);
}

/** The same rules written the way the model's source writes them. */
function renderCode(machine: Description): void {
  const lines = machine.transitions.map((rule, index) => {
    const line = document.createElement("span");
    line.dataset.rule = String(index);
    const guard = rule.guard ? `.when(${rule.guard})` : "";
    const effects = rule.effects.length > 0 ? `.do(${rule.effects.join(", ")})` : "";
    const target = rule.to ? `.to(${rule.to})` : "";
    line.textContent = `from(${rule.from.join(", ")}).on(${rule.event})${guard}${effects}${target}\n`;
    return line;
  });
  find("#code").replaceChildren(...lines);
}

/** Marks the rule that fired (green) or the rules whose guards said no (red). */
function markRules(fired: number | null, refused: readonly number[]): void {
  for (const node of document.querySelectorAll<HTMLElement>("#rules tr[data-rule], #code [data-rule]")) {
    const index = Number(node.dataset.rule);
    node.classList.toggle("fired", index === fired);
    node.classList.toggle("refused", refused.includes(index));
  }
}

function renderExplanation(explanation: Explanation): void {
  const panel = find("#explanation");
  panel.dataset.tone = explanation.tone;
  find("#explanation-title").textContent = explanation.title;
  const items = explanation.lines.map((line) => Object.assign(document.createElement("li"), { textContent: line }));
  find("#explanation-lines").replaceChildren(...items);
}

function log(kind: Explanation["tone"], text: string): void {
  const item = Object.assign(document.createElement("li"), { textContent: text });
  item.dataset.tone = kind;
  const list = find("#log");
  list.prepend(item);
  while (list.children.length > 40) list.lastElementChild?.remove();
}

// ---------------------------------------------------------------------------------
// The lab
// ---------------------------------------------------------------------------------

class Lab {
  readonly #controller: StateMachine<Oven>;
  readonly #display: StateMachine<Oven>;
  readonly #controllerDiagram: Diagram;
  readonly #displayDiagram: Diagram;

  constructor(controller: StateMachine<Oven>, display: StateMachine<Oven>) {
    this.#controller = controller;
    this.#display = display;
    this.#controllerDiagram = new Diagram(find("#controller-diagram"), controller.describe(), {
      Idle: [0, 0],
      Cooking: [520, 0],
      "Door open": [0, 320],
    });
    this.#displayDiagram = new Diagram(find("#display-diagram"), display.describe(), {
      "Standby lights": [0, 0],
      "Door lights": [0, 150],
      "Cooking lights": [0, 300],
    });
    renderRules(controller.describe());
    renderCode(controller.describe());
  }

  /** A button press: send the event, then explain what happened (or why nothing did). */
  async press(trigger: Event): Promise<void> {
    const state = this.#controller.snapshot().state.name;
    const answer = await this.#controller.send(trigger);
    if (answer.ok) return;
    this.#showRefusal(trigger.name, state, answer.error);
  }

  /** Called for every completed controller step, whether a button or the clock caused it. */
  observe(step: Step<Oven>): void {
    const fired = step.transition ? this.#ruleIndex(step) : null;
    markRules(fired, []);
    this.#controllerDiagram.show(step.to.name, fired);
    this.#displayDiagram.show(this.#display.snapshot().state.name, null);
    find("#controller-state").textContent = step.to.name;
    find("#display-state").textContent = this.#display.snapshot().state.name;
    const quietTick = step.event.name === "Tick" && step.from === step.to;
    if (!quietTick) renderExplanation(explainStep(step));
    log(
      step.failures.length > 0 ? "warning" : "moved",
      `#${step.revision} ${step.event.name}: ${step.from.name} → ${step.to.name}`,
    );
  }

  /** The door handle: opens a closed door, closes an open one. The cooking lock is the model's guard. */
  async toggleDoor(): Promise<void> {
    const isOpen = this.#controller.snapshot().state.name === "Door open";
    await this.press(isOpen ? closeDoor : openDoor);
  }

  #showRefusal(event: string, state: string, error: ErrorInfo): void {
    const rejectedBy = isFsmError(error) ? (error.rejectedBy ?? []) : [];
    const refused = this.#controller
      .describe()
      .transitions.map((rule, index) =>
        rule.from.includes(state) && rule.event === event && rejectedBy.includes(rule.guard ?? "") ? index : -1,
      )
      .filter((index) => index >= 0);
    markRules(null, refused);
    renderExplanation(explainRefusal(event, error));
    log("refused", `${event} refused in ${state}`);
  }

  #ruleIndex(step: Step<Oven>): number {
    if (step.transition === null) return -1;
    const fired = JSON.stringify(describeTransition(step.transition));
    return this.#controller.describe().transitions.findIndex((rule) => JSON.stringify(rule) === fired);
  }
}

// ---------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------

function wireControls(lab: Lab): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-event]")) {
    const trigger = buttons[button.dataset.event ?? ""];
    if (trigger) button.addEventListener("click", () => void lab.press(trigger));
  }
  find("#door").addEventListener("click", () => void lab.toggleDoor());
  const sound = find<HTMLButtonElement>("#sound");
  sound.addEventListener("click", async () => {
    const on = await beeper.toggle();
    sound.setAttribute("aria-pressed", String(on));
    sound.textContent = on ? "Sound on" : "Sound off";
  });
}

/** Time moves with the page's clock while "Play" is on; "+1 s" moves it by hand. */
function wireClock(): void {
  const play = find<HTMLButtonElement>("#play");
  const speed = find<HTMLSelectElement>("#speed");
  let running = true;
  const readout = () => (find("#clock-readout").textContent = `${(clock.now / 1000).toFixed(1)} s`);
  setInterval(() => {
    if (running) clock.advance(100 * Number(speed.value));
    readout();
  }, 100);
  play.addEventListener("click", () => {
    running = !running;
    play.setAttribute("aria-pressed", String(running));
    play.textContent = running ? "Pause time" : "Play time";
  });
  find("#step").addEventListener("click", () => clock.advance(1000));
}

/** Builds the oven with the page as its hardware and starts it. */
async function main(): Promise<void> {
  const oven = createMicrowave(pageHardware(find("#oven")), { scheduler: clock });
  if (!oven.ok) {
    find("#explanation-title").textContent = oven.error.message;
    return;
  }
  const lab = new Lab(oven.value.controller, oven.value.display);
  oven.value.controller.subscribe((step) => lab.observe(step));
  wireControls(lab);
  wireClock();
  await oven.value.controller.start();
}

void main();
