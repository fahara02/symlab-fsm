/**
 * Choosing which transition fires.
 *
 * Only the transitions leaving the current state on this event are looked at (the
 * machine indexes them once, by state and event). Their guards are asked in the order
 * the transitions were written, and the first one whose guard says yes (or that has no
 * guard) is chosen. Nothing has run yet: if none is chosen, the machine is exactly as it was.
 *
 *   no transition for this event in this state   -> NO_TRANSITION
 *   every guard said no                          -> GUARD_REJECTED, listing those guards
 *   a guard failed or threw                      -> that error; nothing runs
 *
 * Guards must only look, never change anything: they may be asked even when their
 * transition does not fire. They are shown the machine's frozen data, so a guard that
 * tries to change it fails (HANDLER_THREW, in strict-mode code: every module) instead of changing it.
 */
import type { Immutable } from "../../core/data/immutable.js";
import { type ErrorInfo, type FsmError, fsmError, ok, type Result } from "../../core/result.js";
import { type Eventually, isPending } from "../../core/support/eventually.js";
import type { Guard, GuardScope, State } from "../../model/behaviour.js";
import type { Event } from "../../model/events/event.js";
import type { AnyTransition } from "../../model/transitions/transition.js";
import type { Deadline } from "../time/deadline.js";
import { askGuard, type Place } from "./call-safely.js";

/** An event arriving at a machine: where the machine is, and what it carries. */
export interface Arrival<C, E extends ErrorInfo> {
  readonly machine: string;
  readonly state: State<C, E>;
  /** The machine's data, frozen. */
  readonly data: Immutable<C>;
  readonly event: Event<unknown>;
  readonly payload: unknown;
}

/** The chosen transition, or why there is none. */
type Choice<C, E extends ErrorInfo> = Result<AnyTransition<C, E>, E | FsmError>;

/** One selection in progress: the transitions to ask, where, and the guards that said no so far. */
interface Asking<C, E extends ErrorInfo> {
  readonly candidates: readonly AnyTransition<C, E>[];
  readonly arrival: Arrival<C, E>;
  readonly place: Place;
  readonly deadline: Deadline;
  readonly rejectedBy: string[];
}

/**
 * Picks which of `candidates` (the transitions for this state and event) fires,
 * without running anything. Guards that answer at once are asked without waiting.
 */
export function selectTransition<C, E extends ErrorInfo>(
  candidates: readonly AnyTransition<C, E>[],
  arrival: Arrival<C, E>,
  deadline: Deadline,
): Eventually<Choice<C, E>> {
  const place = { machine: arrival.machine, state: arrival.state.name, event: arrival.event.name };
  if (candidates.length === 0) {
    return fsmError("NO_TRANSITION", `"${arrival.state.name}" has no rule for "${arrival.event.name}".`, place);
  }
  return askGuardsFrom(0, { candidates, arrival, place, deadline, rejectedBy: [] });
}

/** Asks the guards from candidate number `first` on, in order, until one says yes. */
function askGuardsFrom<C, E extends ErrorInfo>(first: number, asking: Asking<C, E>): Eventually<Choice<C, E>> {
  for (const [index, candidate] of asking.candidates.entries()) {
    if (index < first) continue;
    const guard = candidate.guard;
    if (guard === null) return ok(candidate);
    const answer = askGuard(guard, guardScope(candidate, asking.arrival), asking.place, asking.deadline);
    // A guard that answers later: wait for it, then carry on from the next candidate.
    if (isPending(answer)) {
      return answer.then((late) => decide(late, candidate, guard, asking) ?? askGuardsFrom(index + 1, asking));
    }
    const decided = decide(answer, candidate, guard, asking);
    if (decided) return decided;
  }
  return refused(asking);
}

/** What a guard is shown: the arrival, with the frozen data, and where the transition would go. */
function guardScope<C, E extends ErrorInfo>(
  candidate: AnyTransition<C, E>,
  arrival: Arrival<C, E>,
): GuardScope<C, unknown> {
  return {
    context: arrival.data,
    payload: arrival.payload as Immutable<unknown>,
    event: arrival.event,
    from: arrival.state,
    to: candidate.target ?? arrival.state,
    machine: arrival.machine,
  };
}

/** What a guard's answer means: this transition fires, the selection fails, or (null) ask the next one. */
function decide<C, E extends ErrorInfo>(
  answer: Result<boolean, E | FsmError>,
  candidate: AnyTransition<C, E>,
  guard: Guard<C, unknown, E>,
  asking: Asking<C, E>,
): Choice<C, E> | null {
  if (!answer.ok) return answer;
  if (answer.value) return ok(candidate);
  asking.rejectedBy.push(guard.name);
  return null;
}

/** GUARD_REJECTED, naming every guard that said no, in the order they were asked. */
function refused<C, E extends ErrorInfo>({ arrival, place, rejectedBy }: Asking<C, E>): Choice<C, E> {
  const who = rejectedBy.map((name) => `"${name}"`).join(", ");
  const message = `"${arrival.event.name}" was refused in "${arrival.state.name}": ${who} said no.`;
  return fsmError("GUARD_REJECTED", message, { ...place, rejectedBy: Object.freeze(rejectedBy) });
}
