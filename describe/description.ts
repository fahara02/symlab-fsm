/**
 * A machine as names only: the description types, and how one state or one transition
 * becomes names. Plain data, so it can be logged, stored or sent to a page; mermaid.ts
 * and table.ts draw it.
 */
import type { ErrorInfo } from "../core/result.js";
import type { State } from "../model/behaviour.js";
import { TimeEvent } from "../model/events/time-event.js";
import type { Transition } from "../model/transitions/transition.js";

/** A state, by name: its entry and exit behaviour, and whether it is final. */
export interface StateDescription {
  readonly name: string;
  readonly final: boolean;
  readonly entry: readonly string[];
  readonly exit: readonly string[];
}

/** A rule, by name: from where, on which event, under which guard, doing what, to where. */
export interface TransitionDescription {
  readonly from: readonly string[];
  readonly event: string;
  /** "after 1000 ms", "every 1000 ms", or null for a signal event. */
  readonly time: string | null;
  readonly guard: string | null;
  readonly effects: readonly string[];
  /** null for an internal transition (the machine stays where it is). */
  readonly to: string | null;
}

/** A whole machine, by name: plain data that can be logged, stored or sent to a page. */
export interface Description {
  readonly name: string;
  readonly initial: string;
  readonly states: readonly StateDescription[];
  readonly transitions: readonly TransitionDescription[];
  /** For a follower: which machine it follows and how its states pair with that machine's. */
  readonly follows: { readonly machine: string; readonly pairs: readonly (readonly [string, string])[] } | null;
}

/** A state as names only: what diagrams and tables show. */
export function describeState<C, E extends ErrorInfo>(subject: State<C, E>): StateDescription {
  return Object.freeze({
    name: subject.name,
    final: subject.final,
    entry: Object.freeze(subject.entry.map((behaviour) => behaviour.name)),
    exit: Object.freeze(subject.exit.map((behaviour) => behaviour.name)),
  });
}

/** A rule as names only, with its time trigger written out ("every 1000 ms", "after wait time"). */
export function describeTransition<C, P, E extends ErrorInfo>(rule: Transition<C, P, E>): TransitionDescription {
  const trigger = rule.trigger;
  const time = trigger instanceof TimeEvent ? describeTime(trigger) : null;
  return Object.freeze({
    from: Object.freeze(rule.sources.map((source) => source.name)),
    event: trigger.name,
    time,
    guard: rule.guard?.name ?? null,
    effects: Object.freeze(rule.effects.map((effect) => effect.name)),
    to: rule.target?.name ?? null,
  });
}

/** A time event as words: "every 1000 ms", "after 500 ms", or "after wait time" for a function. */
function describeTime(trigger: TimeEvent): string {
  if (trigger.repeats) return `every ${trigger.delayMs} ms`;
  return trigger.delayName === null ? `after ${trigger.delayMs} ms` : `after ${trigger.delayName}`;
}
