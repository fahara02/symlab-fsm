/**
 * The checks a definition must pass.
 *
 * Each check returns the problems it found, as sentences; the builders collect them
 * all, so every mistake is reported at once.
 */
import type { ErrorInfo } from "../../core/result.js";
import { State } from "../../model/behaviour.js";
import { isOwn } from "../../model/definition.js";
import type { Event } from "../../model/events/event.js";
import { type AnyTransition, Transition } from "../../model/transitions/transition.js";
import { signalEventsOf } from "../engine/plan.js";
import { statesOf } from "./states-of.js";

/**
 * Everything wrong with the initial state and the transitions, each problem once.
 * `moreStates` are states the machine has besides those its transitions name (a
 * follower's paired states): they must have names of their own too. `pairedInitial`
 * says the initial state is a follower's pair, already checked as one.
 */
export function definitionProblems<C, E extends ErrorInfo>(
  initial: State<C, E>,
  transitions: readonly AnyTransition<C, E>[],
  moreStates: readonly State<C, E>[] = [],
  pairedInitial = false,
): string[] {
  const problems: string[] = [];
  problems.push(...initialProblems(initial, pairedInitial));
  const firstPlace = new Map<unknown, number>();
  transitions.forEach((rule, index) => {
    const earlier = firstPlace.get(rule);
    if (earlier !== undefined) problems.push(`Transition ${index + 1} repeats transition ${earlier + 1}.`);
    else if (!isOwn(rule, Transition)) problems.push(`Transition ${index + 1} is not one made by from(...).on(...).`);
    else problems.push(...rule.problems);
    if (earlier === undefined) firstPlace.set(rule, index);
  });
  // Names are compared across the parts that are themselves sound, so every mistake is reported in one pass.
  const sound = transitions.filter(
    (rule): rule is AnyTransition<C, E> => isOwn(rule, Transition) && rule.problems.length === 0,
  );
  if (isOwn(initial, State)) problems.push(...sameNameProblems(initial, sound, moreStates));
  problems.push(...shadowedTransitionProblems(sound));
  return [...new Set(problems)];
}

type OpenRules<C, E extends ErrorInfo> = Map<State<C, E>, Map<Event<unknown>, AnyTransition<C, E>>>;

/**
 * A rule after an unconditional rule for the same state and event can never fire: the
 * first one always wins. That is always a mistake in a definition.
 */
function shadowedTransitionProblems<C, E extends ErrorInfo>(transitions: readonly AnyTransition<C, E>[]): string[] {
  const problems: string[] = [];
  const unconditional: OpenRules<C, E> = new Map();
  for (const rule of transitions) {
    const trigger = rule.trigger as Event<unknown>;
    const shadowed = shadowedSources(unconditional, rule, trigger);
    if (shadowed.length > 0) problems.push(shadowedProblem(rule, shadowed, unconditional, trigger));
    rememberUnconditional(unconditional, rule, trigger);
  }
  return problems;
}

/** Sources of `rule` already covered by an unconditional rule for the same event. */
function shadowedSources<C, E extends ErrorInfo>(
  unconditional: OpenRules<C, E>,
  rule: AnyTransition<C, E>,
  trigger: Event<unknown>,
): State<C, E>[] {
  return rule.sources.filter((source) => unconditional.get(source)?.has(trigger));
}

function shadowedProblem<C, E extends ErrorInfo>(
  rule: AnyTransition<C, E>,
  shadowed: readonly State<C, E>[],
  unconditional: OpenRules<C, E>,
  trigger: Event<unknown>,
): string {
  const from =
    shadowed.length < rule.sources.length ? ` from ${shadowed.map((state) => `"${state.name}"`).join(", ")}` : "";
  const earlier = unconditional.get(shadowed[0] as State<C, E>)?.get(trigger)?.name ?? "another rule";
  return `Transition "${rule.name}" can never fire${from}: "${earlier}" on the same event has no guard.`;
}

function rememberUnconditional<C, E extends ErrorInfo>(
  unconditional: OpenRules<C, E>,
  rule: AnyTransition<C, E>,
  trigger: Event<unknown>,
): void {
  if (rule.guard !== null) return;
  for (const source of rule.sources) {
    let byEvent = unconditional.get(source);
    if (!byEvent) {
      byEvent = new Map<Event<unknown>, AnyTransition<C, E>>();
      unconditional.set(source, byEvent);
    }
    if (!byEvent.has(trigger)) byEvent.set(trigger, rule);
  }
}

/**
 * What is wrong with the initial state: not a state this library made, its own mistakes,
 * or a final state (a follower's initial state is a pair, and its pair check says so).
 */
function initialProblems<C, E extends ErrorInfo>(initial: State<C, E>, paired: boolean): string[] {
  if (!isOwn(initial, State)) return ["`initial` must be a state made by state() (not a copy or a Proxy of one)."];
  if (!initial.final || paired) return [...initial.problems];
  return [
    ...initial.problems,
    `\`initial\` cannot be a final state ("${initial.name}"): the machine would end before it began.`,
  ];
}

/**
 * Names identify events and states in diagrams, logs and the fingerprints of keyed
 * requests, so two different objects may not share one. (Time events are exempt:
 * they are never sent from outside.)
 */
function sameNameProblems<C, E extends ErrorInfo>(
  initial: State<C, E>,
  transitions: readonly AnyTransition<C, E>[],
  moreStates: readonly State<C, E>[],
): string[] {
  const events = signalEventsOf(transitions);
  const states = new Set([...statesOf(initial, transitions), ...moreStates]);
  return [...duplicateNames(events, "events"), ...duplicateNames(states, "states")];
}

function duplicateNames(items: Iterable<{ readonly name: string }>, kind: string): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const item of items) (seen.has(item.name) ? repeated : seen).add(item.name);
  return [...repeated].map((name) => `Two different ${kind} are named "${name}".`);
}
