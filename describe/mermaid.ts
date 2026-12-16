/**
 * A UML state diagram of a machine, in Mermaid's stateDiagram-v2 syntax.
 *
 *   console.log(toMermaid(oven.describe()));   // paste into any Mermaid viewer
 */
import type { Description } from "./description.js";
import { arrowLabel } from "./label.js";

/** A UML state diagram in Mermaid syntax: `stateDiagram-v2`. */
export function toMermaid(machine: Description): string {
  const ids = new Map(machine.states.map((subject, index) => [subject.name, `s${index}`]));
  const id = (name: string): string => ids.get(name) ?? quote(name);
  const lines = ["stateDiagram-v2", `  [*] --> ${id(machine.initial)}`];
  for (const subject of machine.states) {
    lines.push(`  state ${quote(subject.name)} as ${id(subject.name)}`);
    // UML writes a state's own behaviour inside its box: "entry / heater on".
    for (const behaviour of subject.entry) lines.push(`  ${id(subject.name)} : entry / ${behaviour}`);
    for (const behaviour of subject.exit) lines.push(`  ${id(subject.name)} : exit / ${behaviour}`);
    if (subject.final) lines.push(`  ${id(subject.name)} --> [*]`);
  }
  for (const rule of machine.transitions) {
    for (const source of rule.from) {
      // An internal transition is written inside the box too; an external one is an arrow.
      if (rule.to === null) lines.push(`  ${id(source)} : ${arrowLabel(rule)}`);
      else lines.push(`  ${id(source)} --> ${id(rule.to)} : ${arrowLabel(rule)}`);
    }
  }
  return lines.join("\n");
}

function quote(name: string): string {
  return JSON.stringify(name);
}
