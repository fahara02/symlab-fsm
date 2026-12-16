/**
 * What a running machine offers.
 *
 *   start, stop, send     requests, handled one at a time, in order
 *   snapshot, subscribe   watching it
 *   describe              its structure, for diagrams and tables
 */
import type { ErrorInfo, FsmError, Result } from "../../core/result.js";
import type { SignalEvent } from "../../model/events/event.js";
import type { Description } from "../../describe/description.js";
import type { Listener, Snapshot, StepAnswer } from "./report.js";

/** Options for one `send`. */
export interface SendOptions {
  /** Makes the request safe to repeat (README section 8). A non-empty string. */
  readonly key?: string;
}

/**
 * What `send` takes after the event: the data (when the event carries any), then the options.
 * Unlike `raise` (PayloadArgument), the data slot stays, as `undefined`, so options can follow it.
 */
export type SendArguments<P> = [P] extends [void]
  ? [payload?: undefined, options?: SendOptions]
  : [payload: P, options?: SendOptions];

/** A running machine: what it can be asked, and how it can be watched. */
export interface StateMachine<C, E extends ErrorInfo = ErrorInfo> {
  readonly name: string;
  /** Enters the initial state and starts any machines following this one. */
  start(): Promise<StepAnswer<C, E>>;
  /** Stops time events and refuses further events. Following machines stop too. */
  stop(): Promise<Result<void, FsmError>>;
  /**
   * Hands the machine an event. Events are handled one at a time, in the order sent.
   *   send(start)                         an event without data
   *   send(paid, order)                   an event with data
   *   send(start, undefined, { key })     options always come after the data slot
   */
  send<P>(event: SignalEvent<P>, ...rest: SendArguments<P>): Promise<StepAnswer<C, E>>;
  /** The machine as it was after its last completed step. Never shows a step half done. */
  snapshot(): Snapshot<C, E>;
  /** Calls `listener` after every completed step. Returns a function that unsubscribes. */
  subscribe(listener: Listener<C, E>): () => void;
  /** The machine's structure, for diagrams, tables and documentation. */
  describe(): Description;
}

/** The data type of a machine, for your own functions: `ContextOf<typeof oven>`. */
export type ContextOf<M> = M extends StateMachine<infer C, infer _E> ? C : never;

/** The error type a machine's handlers may return: `ErrorOf<typeof oven>`. */
export type ErrorOf<M> = M extends StateMachine<infer _C, infer E> ? E : never;
