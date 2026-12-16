/**
 * How a rule is written on a diagram's arrow: `event [guard] / effects`, the UML label.
 */
import type { TransitionDescription } from "./description.js";

/** UML's arrow label: `event [guard] / effect, effect`. */
export function arrowLabel(rule: TransitionDescription): string {
  const trigger = triggerText(rule);
  const condition = rule.guard ? ` [${rule.guard}]` : "";
  const effects = rule.effects.length > 0 ? ` / ${rule.effects.join(", ")}` : "";
  return trigger + condition + effects;
}

/** The event that triggers a rule, with its timing for a time event: `Tick (every 1000 ms)`. */
export function triggerText(rule: TransitionDescription): string {
  return rule.time && rule.time !== rule.event ? `${rule.event} (${rule.time})` : rule.event;
}
