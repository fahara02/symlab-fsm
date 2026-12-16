/**
 * A machine's plan: its transitions, indexed once for fast lookup.
 *
 *   transitions by state, then by event   an event is looked up, never searched for
 *   time events by state                  armed on entry without scanning the transitions
 *   the events that may be sent           to refuse others (and time events) before they queue
 *
 * Machines built from the same list of transitions share one plan, so a thousand
 * machines running one model pay for one index. The builders hand in a frozen copy of
 * the list (runtime/build/rules-of.ts): a list changed later gets a new copy, and a new plan.
 */
import type { ErrorInfo } from "../../core/result.js";
import { EMPTY } from "../../core/support/empty.js";
import type { State } from "../../model/behaviour.js";
import type { Event } from "../../model/events/event.js";
import { TimeEvent } from "../../model/events/time-event.js";
import type { AnyTransition } from "../../model/transitions/transition.js";

/** A machine's transitions, indexed for lookup by state and event. */
export interface Plan<C, E extends ErrorInfo> {
  /** The events that may be sent: every signal event this machine has a transition for. Time events come from its clock. */
  readonly events: ReadonlySet<Event<unknown>>;
  /** The transitions leaving `state` on `event`, in the order they were written (empty if none). */
  transitionsFor(state: State<C, E>, event: Event<unknown>): readonly AnyTransition<C, E>[];
  /** The time events to arm on entering `state` (empty if none). */
  timeEventsOf(state: State<C, E>): readonly TimeEvent[];
}

type TransitionIndex<C, E extends ErrorInfo> = ReadonlyMap<
  State<C, E>,
  ReadonlyMap<Event<unknown>, readonly AnyTransition<C, E>[]>
>;

/** Plans already made, by the frozen copy of the transitions they were made from. */
const plans = new WeakMap<object, Plan<unknown, ErrorInfo>>();

/** The plan for a frozen list of transitions (runtime/build/rules-of.ts): made once, shared by every machine built from it. */
export function planFor<C, E extends ErrorInfo>(rules: readonly AnyTransition<C, E>[]): Plan<C, E> {
  const earlier = plans.get(rules) as Plan<C, E> | undefined;
  if (earlier) return earlier;
  const plan = makePlan(rules);
  plans.set(rules, plan as Plan<unknown, ErrorInfo>);
  return plan;
}

/** The events a list of rules can be sent: their signal events (time events come from the clock). */
export function signalEventsOf<C, E extends ErrorInfo>(
  transitions: readonly AnyTransition<C, E>[],
): ReadonlySet<Event<unknown>> {
  return new Set(
    transitions
      .map((transition) => transition.trigger as Event<unknown>)
      .filter((trigger) => !(trigger instanceof TimeEvent)),
  );
}

function makePlan<C, E extends ErrorInfo>(transitions: readonly AnyTransition<C, E>[]): Plan<C, E> {
  const index = indexTransitions(transitions);
  const timeEvents = timeEventsByState(index);
  return Object.freeze({
    events: signalEventsOf(transitions),
    transitionsFor: (state: State<C, E>, event: Event<unknown>) => index.get(state)?.get(event) ?? EMPTY,
    timeEventsOf: (state: State<C, E>) => timeEvents.get(state) ?? EMPTY,
  });
}

/** Transitions by source state, then by event, each list in the order the transitions were written. */
function indexTransitions<C, E extends ErrorInfo>(transitions: readonly AnyTransition<C, E>[]): TransitionIndex<C, E> {
  const index = new Map<State<C, E>, Map<Event<unknown>, AnyTransition<C, E>[]>>();
  for (const transition of transitions) {
    const trigger = transition.trigger as Event<unknown>;
    for (const source of transition.sources) {
      const byEvent = index.get(source) ?? new Map<Event<unknown>, AnyTransition<C, E>[]>();
      index.set(source, byEvent);
      const list = byEvent.get(trigger);
      if (list) list.push(transition);
      else byEvent.set(trigger, [transition]);
    }
  }
  return index;
}

/** Each state's time events, each listed once however many of its transitions use it. */
function timeEventsByState<C, E extends ErrorInfo>(
  index: TransitionIndex<C, E>,
): ReadonlyMap<State<C, E>, readonly TimeEvent[]> {
  const found = new Map<State<C, E>, readonly TimeEvent[]>();
  for (const [source, byEvent] of index) {
    const timeEvents = [...byEvent.keys()].filter((trigger): trigger is TimeEvent => trigger instanceof TimeEvent);
    if (timeEvents.length > 0) found.set(source, Object.freeze(timeEvents));
  }
  return found;
}
