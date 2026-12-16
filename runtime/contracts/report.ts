/**
 * What a machine reports: each completed step, and its snapshot between steps.
 */
import type { Immutable } from "../../core/data/immutable.js";
import type { ErrorInfo, FsmError, Result } from "../../core/result.js";
import type { State } from "../../model/behaviour.js";
import type { Event } from "../../model/events/event.js";
import type { Transition } from "../../model/transitions/transition.js";

/**
 * idle     created, not started yet
 * running  handling events
 * final    reached a final state; it accepts nothing more
 * stopped  stopped from outside; create a new machine to begin again
 */
export type Status = "idle" | "running" | "final" | "stopped";

/** Why a step happened. */
export type StepKind = "start" | "transition" | "follow";

/**
 * Where in a step something ran or failed.
 *
 *   exit, effect, entry   the UML order of a transition
 *   update                a follower's `onUpdate`, when its state does not change
 *   timer                 arming the new state's time events
 *   time-event            a time event's own step, which failed (listed on the next step)
 *   raise                 an event an action raised, whose own step failed (listed on the next step)
 *   between-steps         more problems came up between two steps than are kept (TOO_MANY_FAILURES)
 *   receipt               saving the answer of a keyed request
 */
export type Phase =
  "entry" | "exit" | "effect" | "update" | "timer" | "time-event" | "raise" | "between-steps" | "receipt";

/** One action of a step, in the order it ran. */
export interface ActionRun {
  readonly action: string;
  readonly phase: Phase;
  /** False when it failed; its error is in `step.failures`. */
  readonly ok: boolean;
}

/**
 * Something that went wrong during a step that still completed: an action that failed
 * (its changes to the data were undone), a time event the clock could not arm, an
 * answer the receipt store could not save, or (listed on the next step, since nobody
 * waited for them) a time event or raised event whose own step failed, or, when more
 * came up between two steps than are kept, one TOO_MANY_FAILURES (phase "between-steps").
 */
export interface Failure<E extends ErrorInfo> {
  /** What failed, by name: `heater on`, `time event "Tick"`, `receipt store`. */
  readonly source: string;
  readonly phase: Phase;
  readonly error: E | FsmError;
}

/** A step, or the reason there was none: what `start()` and `send()` answer. */
export type StepAnswer<C, E extends ErrorInfo = ErrorInfo> = Result<Step<C, E>, E | FsmError>;

/** One completed step: what came in, what the machine did, and what it is now. */
export interface Step<C, E extends ErrorInfo = ErrorInfo> {
  readonly machine: string;
  readonly kind: StepKind;
  readonly event: Event<unknown>;
  readonly payload: unknown;
  readonly from: State<C, E>;
  readonly to: State<C, E>;
  /** The rule that fired; null for a start or a follow step. */
  readonly transition: Transition<C, unknown, E> | null;
  /** Counts completed steps, starting at 1 for the start. */
  readonly revision: number;
  /** Every action that ran, in order: exit, effects, entry (or onUpdate). */
  readonly ran: readonly ActionRun[];
  /** What went wrong while the step still completed. Empty when everything went well. */
  readonly failures: readonly Failure<E>[];
  /** What each following machine did in response. */
  readonly followers: readonly StepAnswer<C, E>[];
  /** True when this answer is a repeat of an earlier request with the same key. */
  readonly replayed: boolean;
}

/** A frozen picture of the machine between steps. */
export interface Snapshot<C, E extends ErrorInfo = ErrorInfo> {
  readonly machine: string;
  readonly state: State<C, E>;
  readonly status: Status;
  readonly context: Immutable<C>;
  readonly revision: number;
  /** How many events are waiting behind the step being performed right now. */
  readonly waiting: number;
}

/** Told about every completed step. A listener cannot change the step; your own error objects in it are passed on as they are. */
export type Listener<C, E extends ErrorInfo> = (step: Step<C, E>) => void;
