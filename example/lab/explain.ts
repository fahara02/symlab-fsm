/**
 * Plain-English explanations of what a machine just did, for the lab's
 * "What just happened" panel. Every sentence uses the names from the model.
 */
import { type ErrorInfo, isFsmError, type Step } from "../../index.js";

/** How the panel colours an explanation. */
export type Tone = "moved" | "stayed" | "refused" | "warning";

/** What the lab's "What just happened" panel shows for one step or refusal. */
export interface Explanation {
  readonly tone: Tone;
  readonly title: string;
  readonly lines: readonly string[];
}

/** Explains a completed step: which rule fired and what ran, in UML order. */
export function explainStep<C>(step: Step<C>): Explanation {
  if (step.kind === "start") {
    return { tone: "moved", title: `Started in “${step.to.name}”`, lines: entryLines(step) };
  }
  const lines = [`“${step.event.name}” arrived while in “${step.from.name}”.`];
  if (step.transition?.guard) lines.push(`Its guard [${step.transition.guard.name}] said yes.`);
  lines.push(...(step.transition?.internal ? internalLines(step) : movingLines(step)));
  lines.push(...failureLines(step), ...followerLines(step));
  return { tone: toneOf(step), title: titleOf(step), lines };
}

function internalLines<C>(step: Step<C>): string[] {
  return [`Internal transition: it stays in “${step.from.name}”, with no exit and no entry.`, ...effectLines(step)];
}

function movingLines<C>(step: Step<C>): string[] {
  return [...exitLines(step), ...effectLines(step), ...entryLines(step)];
}

function toneOf<C>(step: Step<C>): Tone {
  if (step.failures.length > 0) return "warning";
  return step.transition?.internal ? "stayed" : "moved";
}

function titleOf<C>(step: Step<C>): string {
  return step.transition?.internal ? `Stayed in “${step.to.name}”` : `${step.from.name} → ${step.to.name}`;
}

/** Explains why an event was refused; nothing ran. */
export function explainRefusal(event: string, error: ErrorInfo): Explanation {
  const lines = [error.message];
  if (isFsmError(error) && error.code === "GUARD_REJECTED") {
    lines.push("A guard only looks; because it said no, no exit, effect or entry ran.");
  } else if (isFsmError(error) && error.code === "NO_TRANSITION") {
    lines.push("No rule leaves this state on this event, so the machine ignores it.");
  }
  return { tone: "refused", title: `“${event}” was refused`, lines };
}

function exitLines<C>(step: Step<C>): string[] {
  const behaviour = step.from.exit.map((action) => action.name);
  return [`Left “${step.from.name}”${behaviour.length > 0 ? `: exit / ${behaviour.join(", ")}` : "."}`];
}

function effectLines<C>(step: Step<C>): string[] {
  const effects = step.transition?.effects.map((effect) => effect.name) ?? [];
  return effects.length > 0 ? [`Effects, in order: ${effects.join(", ")}.`] : [];
}

function entryLines<C>(step: Step<C>): string[] {
  const behaviour = step.to.entry.map((action) => action.name);
  return [`Entered “${step.to.name}”${behaviour.length > 0 ? `: entry / ${behaviour.join(", ")}` : "."}`];
}

function failureLines<C>(step: Step<C>): string[] {
  return step.failures.map(
    (failure) => `⚠ ${failure.source} failed (${failure.error.message}); the step still completed.`,
  );
}

function followerLines<C>(step: Step<C>): string[] {
  return step.followers.flatMap((answer) => {
    if (!answer.ok) return [`A follower could not follow: ${answer.error.message}`];
    const moved = answer.value.from !== answer.value.to;
    const where = moved ? `moved to “${answer.value.to.name}”` : `stayed in “${answer.value.to.name}”`;
    return [`${answer.value.machine} followed and ${where}.`];
  });
}
