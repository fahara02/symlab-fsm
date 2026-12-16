/**
 * The settings for building a machine or a follower.
 */
import type { ErrorInfo } from "../../core/result.js";
import type { ActionLike, OpenState, State } from "../../model/behaviour.js";
import type { Transition } from "../../model/transitions/transition.js";
import type { ReceiptStore } from "./receipt-store.js";
import type { Step } from "./report.js";
import type { Scheduler } from "./scheduler.js";
import type { StateMachine } from "./state-machine.js";

/** Told when a listener throws or rejects; its own failures are ignored. */
export type ListenerErrorHandler<C, E extends ErrorInfo = ErrorInfo> = (error: unknown, step: Step<C, E>) => unknown;

/** Settings shared by every machine. */
export interface CommonOptions<C, E extends ErrorInfo = ErrorInfo> {
  /** Defaults to the real clock. Use `manualClock()` in tests. */
  readonly scheduler?: Scheduler;
  /**
   * Where keyed requests are kept. Default: an in-memory store for 10 000 answers, made on
   * the first keyed request, that forgets day-old answers to make room. Share one store
   * between copies of the same machine.
   */
  readonly receipts?: ReceiptStore<Step<C, E>>;
  /**
   * The longest a guard or action may take, in milliseconds (default 30 000). A slower
   * action is a HANDLER_TIMEOUT failure and the step goes on, so one stuck call cannot
   * stop the machine. `Infinity` waits for ever. Measured on the machine's scheduler.
   */
  readonly timeoutMs?: number;
  /**
   * How many events may wait behind a running step before `send()` refuses with
   * QUEUE_FULL. Default: no limit (`Infinity`). `snapshot().waiting` shows the gauge.
   */
  readonly maxWaiting?: number;
  /** Told when a subscribed listener throws or rejects. Its own errors are ignored. */
  readonly onListenerError?: ListenerErrorHandler<C, E>;
}

/** A stopped machine saved as plain data, to pick up where it left off in a new process. */
export interface Restore<C> {
  /** The name of the state the machine was in. */
  readonly state: string;
  /** The machine's data then, checked as strictly as any input. */
  readonly context: C;
  /** The last completed step's revision; the next step continues from it. */
  readonly revision: number;
}

/** What `machine()` needs: where to start, the data to start with, and the rules. */
export interface MachineOptions<C, E extends ErrorInfo> extends CommonOptions<C, E> {
  readonly initial: OpenState<C, E>;
  /** The data the machine owns. Must be plain data: see core/data/plain.ts. */
  readonly context: C;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each rule may carry a different payload type
  readonly transitions: readonly Transition<C, any, E>[];
  /** Pick up a stopped machine here instead of starting in `initial`: no entry actions, time events armed afresh. */
  readonly restore?: Restore<C>;
}

/** A follower mirrors another machine: "while it is in A, I am in X". */
export interface FollowerOptions<C, E extends ErrorInfo> extends CommonOptions<C, E> {
  /** The machine to follow. Create followers before starting it. */
  readonly of: StateMachine<C, E>;
  /** Pairs of [its state, my state]. Its initial state must be listed. */
  readonly states: readonly (readonly [theirs: State<C, E>, mine: OpenState<C, E>])[];
  /** Runs after every step of the followed machine that does not change my state. */
  readonly onUpdate?: ActionLike<C, unknown, E> | readonly ActionLike<C, unknown, E>[];
  /** Rules of its own, for events sent to the follower. The next step it follows wins. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each rule may carry a different payload type
  readonly transitions?: readonly Transition<C, any, E>[];
}
