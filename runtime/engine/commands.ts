/**
 * The work a machine's queue holds, one kind per way a step can begin:
 *
 *   start, stop   the lifecycle
 *   send          an event someone sent (or an action raised)
 *   time          a time event that fell due, for the state visit it was armed in
 *   follow        a step of the machine this one follows
 *
 * Each carries the function that answers whoever asked; a time event has nobody waiting.
 */
import type { ErrorInfo, FsmError, Result } from "../../core/result.js";
import type { State } from "../../model/behaviour.js";
import type { Event } from "../../model/events/event.js";
import type { TimeEvent } from "../../model/events/time-event.js";
import type { AnyTransition } from "../../model/transitions/transition.js";
import type { StepAnswer, StepKind } from "../contracts/report.js";
import type { FollowPairing, Notice } from "./follow.js";
import type { Request } from "./request.js";
import type { StepWork } from "./work.js";

/** One piece of work in a machine's queue. */
export type Command<C, E extends ErrorInfo> =
  | { readonly kind: "start"; readonly reply: (answer: StepAnswer<C, E>) => void }
  | { readonly kind: "stop"; readonly reply: (answer: Result<void, FsmError>) => void }
  | { readonly kind: "send"; readonly request: Request; readonly reply: (answer: StepAnswer<C, E>) => void }
  | { readonly kind: "time"; readonly event: TimeEvent; readonly visit: number }
  | {
      readonly kind: "follow";
      readonly pairing: FollowPairing<C, E>;
      readonly notice: Notice<C, E>;
      readonly reply: (answer: StepAnswer<C, E>) => void;
    };

/** Makes a forgotten case a compile error: adding a kind of command without handling it fails `tsc`. */
export function assertEveryCommandHandled(command: never): void {
  void command;
}

/** Everything about a finished step that the engine records. */
export interface StepRecord<C, E extends ErrorInfo> {
  readonly kind: StepKind;
  readonly event: Event<unknown>;
  readonly payload: unknown;
  readonly from: State<C, E>;
  readonly to: State<C, E>;
  readonly transition: AnyTransition<C, E> | null;
  readonly work: StepWork<C, E>;
}
