/**
 * A UML state diagram drawn as SVG from `machine.describe()`.
 *
 * Because the picture is drawn from the machine's own description, it can never
 * disagree with the code: add a rule to the model and it appears here.
 *
 *   states       rounded boxes; entry/exit and internal transitions written inside
 *   transitions  curved arrows labelled  event [guard] / effects
 *   start        the filled initial dot, pointing at the initial state
 */
import { arrowLabel, type Description, type StateDescription, type TransitionDescription } from "../../index.js";

/** Where each state's box is centred, in diagram units. */
export type Layout = Readonly<Record<string, readonly [x: number, y: number]>>;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

const MIN_BOX_WIDTH = 190;
/** Width of one character of the 10.5 px monospace text inside boxes and labels. */
const CHARACTER_WIDTH = 6.4;
/** How far apart parallel arrows between the same two states are pulled. */
const FAN_OUT = 150;
const LINE_HEIGHT = 17;
const HEADER_HEIGHT = 34;
const MARGIN = 70;
const NAMESPACE = "http://www.w3.org/2000/svg";

/** One machine's diagram, with a way to show where the machine is and what just fired. */
export class Diagram {
  readonly #svg: SVGSVGElement;

  constructor(host: HTMLElement, machine: Description, layout: Layout) {
    const boxes = new Map(machine.states.map((subject) => [subject.name, boxFor(subject, machine, layout)]));
    this.#svg = element("svg", { class: "diagram", role: "img", "aria-label": `State diagram of ${machine.name}` });
    this.#svg.setAttribute("viewBox", viewBox([...boxes.values()]));
    this.#svg.append(arrowheadDefinition());
    drawInitial(this.#svg, boxes.get(machine.initial));
    machine.transitions.forEach((rule, index) =>
      drawArrows(this.#svg, rule, index, { boxes, rules: machine.transitions }),
    );
    machine.states.forEach((subject) => drawState(this.#svg, subject, boxes.get(subject.name), machine));
    host.replaceChildren(this.#svg);
  }

  /** Lights up the current state and, if a rule just fired, that rule. */
  show(state: string, firedRule: number | null): void {
    for (const node of this.#svg.querySelectorAll("[data-state]")) {
      node.classList.toggle("active", node.getAttribute("data-state") === state);
    }
    for (const node of this.#svg.querySelectorAll("[data-rule]")) {
      const fired = firedRule !== null && node.getAttribute("data-rule") === String(firedRule);
      node.classList.remove("fired");
      if (fired) requestAnimationFrame(() => node.classList.add("fired"));
    }
  }
}

/** A box wide enough for its longest line and tall enough for all of them. */
function boxFor(subject: StateDescription, machine: Description, layout: Layout): Box {
  const [x, y] = layout[subject.name] ?? [0, 0];
  const lines = insideLines(subject, machine).map(([line]) => line);
  const longest = Math.max(subject.name.length * 1.4, ...lines.map((line) => line.length));
  const width = Math.max(MIN_BOX_WIDTH, longest * CHARACTER_WIDTH + 28);
  const height = HEADER_HEIGHT + Math.max(1, lines.length) * LINE_HEIGHT + 10;
  return { x: x - width / 2, y: y - height / 2, width, height };
}

/**
 * The lines UML writes inside a state: entry, exit and internal transitions (with
 * their rule numbers). A follower's state also says which state of the leader it pairs with.
 */
function insideLines(subject: StateDescription, machine: Description): [string, number | null][] {
  const follows = machine.follows;
  const pairedWith = follows?.pairs.find(([, mine]) => mine === subject.name)?.[0];
  const lines: [string, number | null][] = [
    ...(follows && pairedWith ? [[`while ${follows.machine} is ${pairedWith}`, null] as [string, null]] : []),
    ...subject.entry.map((name): [string, null] => [`entry / ${name}`, null]),
    ...subject.exit.map((name): [string, null] => [`exit / ${name}`, null]),
  ];
  machine.transitions.forEach((rule, index) => {
    if (rule.to === null && rule.from.includes(subject.name)) lines.push([arrowLabel(rule), index]);
  });
  return lines;
}

function drawState(svg: SVGSVGElement, subject: StateDescription, box: Box | undefined, machine: Description): void {
  if (!box) return;
  const group = element("g", { class: subject.final ? "state final" : "state", "data-state": subject.name });
  group.append(element("rect", { x: box.x, y: box.y, width: box.width, height: box.height, rx: 14 }));
  group.append(text(subject.name, box.x + box.width / 2, box.y + 22, "state-name"));
  group.append(
    element("line", {
      x1: box.x,
      y1: box.y + HEADER_HEIGHT - 2,
      x2: box.x + box.width,
      y2: box.y + HEADER_HEIGHT - 2,
      class: "divider",
    }),
  );
  insideLines(subject, machine).forEach(([line, rule], row) => {
    const label = text(
      line,
      box.x + 12,
      box.y + HEADER_HEIGHT + 14 + row * LINE_HEIGHT,
      rule === null ? "behaviour" : "internal",
    );
    if (rule !== null) label.setAttribute("data-rule", String(rule));
    group.append(label);
  });
  svg.append(group);
}

/** The boxes and rules every arrow is drawn between. */
interface Scene {
  readonly boxes: ReadonlyMap<string, Box>;
  readonly rules: readonly TransitionDescription[];
}

function drawArrows(svg: SVGSVGElement, rule: TransitionDescription, index: number, scene: Scene): void {
  if (rule.to === null) return;
  for (const source of rule.from) {
    const from = scene.boxes.get(source);
    const to = scene.boxes.get(rule.to);
    if (!from || !to) continue;
    drawArrow(svg, { from, to, label: arrowLabel(rule), index, bend: bendFor(rule, source, index, scene.rules) });
  }
}

interface ArrowPlan {
  readonly from: Box;
  readonly to: Box;
  readonly label: string;
  readonly index: number;
  readonly bend: number;
}

function drawArrow(svg: SVGSVGElement, plan: ArrowPlan): void {
  const start = centre(plan.from);
  const end = centre(plan.to);
  const control = bendPoint(start, end, plan.bend);
  const tail = edgePoint(plan.from, control);
  const head = edgePoint(plan.to, control);
  const group = element("g", { class: "transition", "data-rule": String(plan.index) });
  group.append(
    element("path", {
      d: `M ${tail.x} ${tail.y} Q ${control.x} ${control.y} ${head.x} ${head.y}`,
      "marker-end": "url(#arrowhead)",
    }),
  );
  const middle = { x: (tail.x + 2 * control.x + head.x) / 4, y: (tail.y + 2 * control.y + head.y) / 4 };
  const width = plan.label.length * CHARACTER_WIDTH + 14;
  group.append(
    element("rect", { x: middle.x - width / 2, y: middle.y - 10, width, height: 20, rx: 6, class: "label-back" }),
  );
  group.append(text(plan.label, middle.x, middle.y + 4, "arrow-label"));
  svg.append(group);
}

/** Arrows between the same two states fan out so their labels do not overlap. */
function bendFor(
  rule: TransitionDescription,
  source: string,
  index: number,
  rules: readonly TransitionDescription[],
): number {
  const target = rule.to ?? source;
  const between = (other: TransitionDescription): boolean =>
    other.to !== null &&
    ((other.from.includes(source) && other.to === rule.to) || (other.from.includes(target) && other.to === source));
  const siblings = rules.map((other, position) => (between(other) ? position : -1)).filter((position) => position >= 0);
  const order = siblings.indexOf(index);
  // An arrow's curve is measured from its own direction, so arrows going back the other
  // way bend the opposite way. Flip those, so every arrow between two states gets its own lane.
  const backwards = source > target ? -1 : 1;
  return (order - (siblings.length - 1) / 2) * FAN_OUT * backwards;
}

function bendPoint(start: Point, end: Point, bend: number): Point {
  const length = Math.hypot(end.x - start.x, end.y - start.y) || 1;
  const normal = { x: -(end.y - start.y) / length, y: (end.x - start.x) / length };
  return { x: (start.x + end.x) / 2 + normal.x * bend, y: (start.y + end.y) / 2 + normal.y * bend };
}

/** Where the line from a box's centre towards `toward` crosses the box's edge. */
function edgePoint(box: Box, toward: Point): Point {
  const middle = centre(box);
  const dx = toward.x - middle.x;
  const dy = toward.y - middle.y;
  const scale = Math.min(Math.abs(box.width / 2 / (dx || 1e-9)), Math.abs(box.height / 2 / (dy || 1e-9)));
  return { x: middle.x + dx * scale, y: middle.y + dy * scale };
}

function drawInitial(svg: SVGSVGElement, box: Box | undefined): void {
  if (!box) return;
  const dot = { x: box.x - 46, y: box.y + box.height / 2 };
  svg.append(element("circle", { cx: dot.x, cy: dot.y, r: 8, class: "initial" }));
  svg.append(
    element("path", {
      d: `M ${dot.x + 8} ${dot.y} L ${box.x - 2} ${dot.y}`,
      "marker-end": "url(#arrowhead)",
      class: "initial-arrow",
    }),
  );
}

function arrowheadDefinition(): SVGDefsElement {
  const definitions = element("defs", {});
  const marker = element("marker", {
    id: "arrowhead",
    viewBox: "0 0 10 10",
    refX: 9,
    refY: 5,
    markerWidth: 8,
    markerHeight: 8,
    orient: "auto-start-reverse",
  });
  marker.append(element("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "arrowhead" }));
  definitions.append(marker);
  return definitions;
}

function viewBox(boxes: readonly Box[]): string {
  const left = Math.min(...boxes.map((box) => box.x)) - MARGIN;
  const top = Math.min(...boxes.map((box) => box.y)) - MARGIN;
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + MARGIN;
  const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + MARGIN;
  return `${left} ${top} ${right - left} ${bottom - top}`;
}

function centre(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function text(content: string, x: number, y: number, className: string): SVGTextElement {
  const label = element("text", { x, y, class: className });
  label.textContent = content;
  return label;
}

function element<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const created = document.createElementNS(NAMESPACE, tag);
  for (const [name, value] of Object.entries(attributes)) created.setAttribute(name, String(value));
  return created;
}
