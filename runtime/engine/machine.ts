/**
 * The running machine.
 *
 * Everything a machine is asked to do (start, stop, an event, a time event, a step of
 * the machine it follows) goes into one queue (runtime/engine/queue.ts) and is done one
 * at a time, to completion. A step is never interrupted by another, so no step can see
 * another one half done, and the snapshot only changes when a step completes.
 *
 * An event runs in the UML order:
 *
 *   choose the transition (runtime/engine/select.ts; guards see frozen data)
 *     -> exit actions -> the transition's effects -> entry actions
 *     -> the old state's time events are cancelled, the new state's armed
 *        (a time event due meanwhile belongs to the old visit and is skipped)
 *     -> record the step -> followers take their step -> listeners are told
 *     -> a final state stops the followers
 *
 * An internal transition (no `.to(...)`) runs only its effects: no exit, no entry.
 * A transition to the same state (`.to(itself)`) leaves and re-enters it.
 *
 * What can go wrong, and what happens then:
 *
 *   a guard fails, or every guard says no   the event is refused; nothing has run
 *   an action fails, throws or times out    its changes are undone (runtime/engine/work.ts);
 *                                           the step completes and `step.failures` says so
 *   the clock cannot arm a time event       listed in `step.failures`; the step completes
 *   a keyed request is repeated             it runs once (runtime/receipts/once.ts)
 *   anything else throws (a library bug)    that request gets INTERNAL_ERROR; the queue goes on
 */
import { digest, fingerprint } from "../../core/data/fingerprint.js";
import type { Immutable } from "../../core/data/immutable.js";
import {
  done,
  type ErrorInfo,
  type FsmError,
  fsmError,
  type FsmErrorCode,
  isFsmError,
  ok,
  type Result,
} from "../../core/result.js";
import { EMPTY } from "../../core/support/empty.js";
import { andThen, type Eventually, isPending, isThenable } from "../../core/support/eventually.js";
import { inWords } from "../../core/support/in-words.js";
import { handleRejection } from "../../core/support/settled.js";
import type { Action, State } from "../../model/behaviour.js";
import { Event, type SignalEvent } from "../../model/events/event.js";
import type { TimeEvent } from "../../model/events/time-event.js";
import { nameOrFallback } from "../../model/name-or-fallback.js";
import type { AnyTransition } from "../../model/transitions/transition.js";
import type { Description } from "../../describe/description.js";
import type { ReceiptStore } from "../contracts/receipt-store.js";
import type { Failure, Listener, Phase, Snapshot, Status, Step, StepAnswer, StepKind } from "../contracts/report.js";
import type { Scheduler } from "../contracts/scheduler.js";
import type { SendArguments, StateMachine } from "../contracts/state-machine.js";
import type { Deadline } from "../time/deadline.js";
import { StateTimers, timeEventLabel } from "../time/state-timers.js";
import { defaultReceipts } from "../receipts/memory-receipts.js";
import { runOnce } from "../receipts/once.js";
import type { Command } from "./commands.js";
import type { RaiseChannel, StepScope } from "./draft-scope.js";
import { type FollowerLink, type FollowPairing, type Notice, stepFollowers } from "./follow.js";
import type { Plan } from "./plan.js";
import { WorkQueue } from "./queue.js";
import { readRequest } from "./request.js";
import { selectTransition } from "./select.js";
import { StepWork } from "./work.js";

/** Everything a machine is built from, already checked by runtime/build/. */
export interface MachineParts<C, E extends ErrorInfo> {
  readonly name: string;
  readonly initial: State<C, E>;
  /** A frozen copy of the starting data. */
  readonly data: Immutable<C>;
  /** The transitions, indexed (runtime/engine/plan.ts); shared by machines built from the same list. */
  readonly plan: Plan<C, E>;
  readonly scheduler: Scheduler;
  readonly timeoutMs: number;
  /** The store for keyed requests; when not given, an in-memory one is made on first use. */
  readonly receipts: ReceiptStore<Step<C, E>> | undefined;
  /** Builds the description; called once, the first time `describe()` is asked. */
  readonly describe: () => Description;
}

/** Everything about a finished step that `#complete` records. */
interface StepRecord<C, E extends ErrorInfo> {
  readonly kind: StepKind;
  readonly event: Event<unknown>;
  readonly payload: unknown;
  readonly from: State<C, E>;
  readonly to: State<C, E>;
  readonly transition: AnyTransition<C, E> | null;
  readonly work: StepWork<C, E>;
}

/** The event shown to the entry actions that run when a machine starts. */
const started = new Event<unknown>("Machine started");

/** Why a request is refused, by the machine's status, when it is not running. */
const NOT_RUNNING = Object.freeze({
  idle: "NOT_STARTED",
  final: "FINAL_STATE",
  stopped: "STOPPED",
} as const);

/** Why `start()` is refused, by the machine's status: a machine starts once. */
const START_REFUSED = Object.freeze({
  running: "ALREADY_STARTED",
  final: "FINAL_STATE",
  stopped: "STOPPED",
} as const);

/** At most this many problems found between steps are kept for the next step; the rest are counted. */
const MAX_FAILURES_BETWEEN_STEPS = 100; // constant: part of the engine's no-leak guarantee

/** A running state machine. Build one with `machine()` or `follower()` (runtime/build/). */
export class Machine<C, E extends ErrorInfo> implements StateMachine<C, E> {
  readonly name: string;
  #status: Status = "idle";
  #state: State<C, E>;
  /** The machine's own data: always plain, always frozen. Actions change drafts of it. */
  #data: Immutable<C>;
  #revision = 0;
  #snapshot: Snapshot<C, E>;
  /**
   * Problems found between steps, listed on the next step: a time event or raised event whose
   * own step failed, an `every` event that could not be re-armed.
   */
  readonly #failuresBetweenSteps: Failure<E>[] = [];
  /** How many problems between steps did not fit (only the first MAX_FAILURES_BETWEEN_STEPS are kept). */
  #droppedBetweenSteps = 0;
  /** The transitions, indexed by state and event: looked up, never searched, on each event. */
  readonly #plan: Plan<C, E>;
  readonly #describe: () => Description;
  #description: Description | undefined;
  readonly #deadline: Deadline;
  readonly #timers: StateTimers;
  #receipts: ReceiptStore<Step<C, E>> | undefined;
  /** A digest of this machine's model (names of its states, events, guards, actions), made on the first keyed request. */
  #modelDigest: string | undefined;
  readonly #queue: WorkQueue<Command<C, E>>;
  /**
   * The followers, as a list replaced (never changed in place) when one joins or leaves. A step
   * tells the followers listed when it completes; one that joins or leaves changes the next list only.
   */
  #followers: readonly FollowerLink<C, E>[] = EMPTY;
  /** For a follower: how it stops following when it stops (so the machine it follows keeps nothing of it). */
  #unfollow: (() => void) | undefined;
  /** One entry per subscription (the same function twice is two subscriptions). */
  readonly #listeners = new Map<symbol, Listener<C, E>>();
  /**
   * The listeners as a frozen list, rebuilt when a step completes: (un)subscribing during a step's
   * actions changes who hears that step; doing it inside a listener changes the next step.
   */
  #listening: readonly Listener<C, E>[] = EMPTY;
  /** Set when a listener joins or leaves: the next step rebuilds `#listening`. */
  #listenersChanged = false;
  /** How actions raise events: checked at once, queued only if the action succeeds. */
  readonly #raising: RaiseChannel;

  constructor(parts: MachineParts<C, E>) {
    this.name = parts.name;
    this.#state = parts.initial;
    this.#data = parts.data;
    this.#plan = parts.plan;
    this.#describe = parts.describe;
    this.#deadline = { scheduler: parts.scheduler, ms: parts.timeoutMs };
    this.#timers = new StateTimers(
      parts.scheduler,
      (event, visit) => this.#queue.push({ kind: "time", event, visit }),
      (failure) => this.#noteBetweenSteps(failure),
    );
    this.#receipts = parts.receipts;
    this.#queue = new WorkQueue(
      (command) => this.#perform(command),
      (command, thrown) => this.#rescue(command, thrown),
    );
    this.#raising = {
      check: (event, payload) => readRequest(this.name, this.#plan.events, event, [payload]),
      queue: (request) =>
        this.#queue.push({
          kind: "send",
          request,
          reply: (answer) => this.#noteUnanswered(answer, `raised event "${request.event.name}"`, "raise"),
        }),
    };
    this.#snapshot = this.#takeSnapshot();
  }

  /**
   * The longest a guard or action may take here, in ms (Infinity: no limit). A follower of a
   * machine that has a limit must have one too (runtime/build/build-follower.ts, waitProblems).
   */
  get timeoutMs(): number {
    return this.#deadline.ms;
  }

  // -------------------------------------------------------------------------------
  // Public API: start, stop and send go through the queue; the rest read
  // -------------------------------------------------------------------------------

  start(): Promise<StepAnswer<C, E>> {
    return new Promise((reply) => this.#queue.push({ kind: "start", reply }));
  }

  stop(): Promise<Result<void, FsmError>> {
    return new Promise((reply) => this.#queue.push({ kind: "stop", reply }));
  }

  send<P>(event: SignalEvent<P>, ...rest: SendArguments<P>): Promise<StepAnswer<C, E>> {
    const request = readRequest(this.name, this.#plan.events, event, rest);
    if (!request.ok) return Promise.resolve(request);
    return new Promise((reply) => this.#queue.push({ kind: "send", request: request.value, reply }));
  }

  snapshot(): Snapshot<C, E> {
    return this.#snapshot;
  }

  subscribe(listener: Listener<C, E>): () => void {
    const subscription = Symbol("subscription");
    this.#listeners.set(subscription, listener);
    this.#listenersChanged = true;
    return () => {
      if (!this.#listeners.delete(subscription)) return;
      this.#listenersChanged = true;
      // Let go now (a step telling listeners loops over its own copy); the next step rebuilds the list.
      this.#listening = EMPTY;
    };
  }

  describe(): Description {
    // Built on first use: most machines are never described, so most never pay for it.
    this.#description ??= this.#describe();
    return this.#description;
  }

  // -------------------------------------------------------------------------------
  // Followers joining (for follower() only, not through the queue)
  // -------------------------------------------------------------------------------

  /** Whether a follower may still be added: only before this machine starts. */
  acceptsFollowers(): Result<void> {
    if (this.#status === "idle") return done;
    return fsmError("FOLLOW_INVALID", `Create followers of "${this.name}" before starting it.`, { machine: this.name });
  }

  /**
   * Called by `follower()`: registers `follower`, which takes a step by `pairing` after each
   * of this machine's steps, until either of them stops.
   */
  addFollower(follower: Machine<C, E>, pairing: FollowPairing<C, E>): Result<void> {
    const ready = this.acceptsFollowers();
    if (!ready.ok) return ready;
    const link: FollowerLink<C, E> = {
      follow: (notice) => new Promise((reply) => follower.#queue.push({ kind: "follow", pairing, notice, reply })),
      stop: () => follower.stop(),
    };
    this.#followers = Object.freeze([...this.#followers, link]);
    follower.#unfollow = () => {
      this.#followers = Object.freeze(this.#followers.filter((other) => other !== link));
    };
    return done;
  }

  // -------------------------------------------------------------------------------
  // The queue: one command at a time, each to completion
  // -------------------------------------------------------------------------------

  async #perform(command: Command<C, E>): Promise<void> {
    switch (command.kind) {
      case "start":
        command.reply(await this.#start());
        return;
      case "stop":
        command.reply(await this.#stop());
        return;
      case "send":
        command.reply(await this.#receive(command.request.event, command.request.payload, command.request.key));
        return;
      case "time":
        await this.#onTimeEvent(command.event, command.visit);
        return;
      case "follow":
        command.reply(await this.#followStep(command.pairing, command.notice));
        return;
      default:
        assertEveryCommandHandled(command);
    }
  }

  /** A command threw: a bug in the library. Whoever asked is told; the queue goes on. */
  #rescue(command: Command<C, E>, thrown: unknown): void {
    const message = `"${this.name}" failed unexpectedly: ${inWords(thrown)}. Please report this.`;
    const failure = fsmError("INTERNAL_ERROR", message, {
      machine: this.name,
      state: nameOrFallback(this.#state, "(unreadable)"),
    });
    if ("reply" in command) {
      command.reply(failure);
      return;
    }
    // A time event has nobody waiting: its failure is listed on the next step instead.
    this.#noteBetweenSteps({ source: timeEventLabel(command.event), phase: "time-event", error: failure.error });
  }

  // -------------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------------

  async #start(): Promise<StepAnswer<C, E>> {
    if (this.#status !== "idle") return this.#statusError(START_REFUSED[this.#status]);
    if (this.#unfollow !== undefined) {
      return fsmError("FOLLOW_INVALID", `"${this.name}" is a follower: it starts with the machine it follows.`, {
        machine: this.name,
      });
    }
    return this.#begin(this.#state, started);
  }

  /** Enters the first state: its entry actions run, and its time events are armed. */
  #begin(first: State<C, E>, cause: Event<unknown>): Promise<StepAnswer<C, E>> {
    this.#status = "running";
    this.#state = first;
    const scope = this.#stepScope(cause, undefined, first, first);
    return this.#step(
      { kind: "start", event: cause, payload: undefined, from: first, to: first, transition: null },
      (work) => andThen(work.run(scope, [first.entry, "entry"]), () => work.addFailures(this.#arrive(first))),
    );
  }

  async #stop(): Promise<Result<void, FsmError>> {
    // A machine that has ended is already at rest: it stays "final" (later sends say FINAL_STATE).
    if (this.#status === "stopped" || this.#status === "final") return done;
    this.#status = "stopped";
    this.#timers.leave();
    this.#snapshot = this.#takeSnapshot();
    // A follower that stops leaves the machine it follows, so nothing keeps it alive.
    this.#unfollow?.();
    this.#unfollow = undefined;
    for (const follower of this.#followers) await follower.stop();
    return done;
  }

  // -------------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------------

  async #receive(event: Event<unknown>, payload: unknown, key: string | undefined): Promise<StepAnswer<C, E>> {
    // A keyed request asks the store first: a retry of a request that ended or stopped the
    // machine is still answered with the first answer. Only a new request needs it running.
    if (key !== undefined) return this.#once(key, event, payload);
    return this.#stepIfRunning(event, payload);
  }

  /** The step for an event, if the machine is running; why not, if it is not. */
  #stepIfRunning(event: Event<unknown>, payload: unknown): Promise<StepAnswer<C, E>> {
    const notReady = this.#notRunning();
    return notReady ? Promise.resolve(notReady) : this.#handle(event, payload);
  }

  /**
   * A keyed request runs at most once (runtime/receipts/once.ts). A new key on a machine
   * that is not running is told why (STOPPED, FINAL_STATE...), even when the store is full.
   */
  async #once(key: string, event: Event<unknown>, payload: unknown): Promise<StepAnswer<C, E>> {
    this.#receipts ??= defaultReceipts();
    this.#modelDigest ??= digest(fingerprint(this.describe()));
    const request = { machine: this.name, model: this.#modelDigest, key, event, payload };
    const answer = await runOnce(this.#receipts, request, () => this.#stepIfRunning(event, payload), this.#deadline);
    const storeFull = !answer.ok && isFsmError(answer.error) && answer.error.code === "RECEIPTS_FULL";
    return storeFull ? (this.#notRunning() ?? answer) : answer;
  }

  /** Handles an event: choose the transition that fires (nothing runs yet), then fire it. */
  async #handle(event: Event<unknown>, payload: unknown): Promise<StepAnswer<C, E>> {
    const arrival = { machine: this.name, state: this.#state, data: this.#data, event, payload };
    const picked = selectTransition(this.#plan.transitionsFor(this.#state, event), arrival, this.#deadline);
    const chosen = isPending(picked) ? await picked : picked;
    if (!chosen.ok) return chosen;
    return this.#fire(chosen.value, event, payload);
  }

  /** Runs a chosen transition in UML order. An internal one runs only its effects: no exit, no entry. */
  #fire(transition: AnyTransition<C, E>, event: Event<unknown>, payload: unknown): Promise<StepAnswer<C, E>> {
    const from = this.#state;
    const to = transition.target ?? from;
    const scope = this.#stepScope(event, payload, from, to);
    return this.#step({ kind: "transition", event, payload, from, to, transition }, (work) =>
      transition.internal
        ? work.run(scope, [transition.effects, "effect"])
        : this.#move(work, scope, to, transition.effects),
    );
  }

  /** Leaves the current state for `to`, in UML order: exit, effects, entry; then its time events change over. */
  #move(
    work: StepWork<C, E>,
    scope: StepScope<C>,
    to: State<C, E>,
    effects: readonly Action<C, unknown, E>[],
  ): Eventually<void> {
    const leaving = this.#state;
    const running = work.run(scope, [leaving.exit, "exit"], [effects, "effect"], [to.entry, "entry"]);
    // The old visit ends only once the step's actions have run; if the library fails before then,
    // the state and its timers stay as they were.
    // A time event that falls due meanwhile carries the old visit and is skipped as stale.
    return andThen(running, () => {
      this.#timers.leave();
      this.#state = to;
      work.addFailures(this.#arrive(to));
    });
  }

  // -------------------------------------------------------------------------------
  // Time events
  // -------------------------------------------------------------------------------

  /**
   * A time event fell due. If it was armed during an earlier visit to a state (the machine
   * has left since, maybe come back), or the machine is no longer running, it is skipped.
   * Nobody waits for its answer.
   */
  async #onTimeEvent(event: TimeEvent, visit: number): Promise<void> {
    if (visit !== this.#timers.visit || this.#status !== "running") return;
    this.#timers.stepStarting(event);
    this.#noteUnanswered(await this.#handle(event, undefined), timeEventLabel(event), "time-event");
  }

  /**
   * Nobody waits for the answer to a time event or a raised event, so a failure (not a
   * plain "no") is listed on the next step instead of being lost.
   */
  #noteUnanswered(answer: StepAnswer<C, E>, source: string, phase: Phase): void {
    if (!answer.ok && !isRefusal(answer.error)) this.#noteBetweenSteps({ source, phase, error: answer.error });
  }

  /** Keeps a problem found between steps for the next step, up to MAX_FAILURES_BETWEEN_STEPS. */
  #noteBetweenSteps(failure: Failure<E>): void {
    const roomLeft = this.#failuresBetweenSteps.length < MAX_FAILURES_BETWEEN_STEPS;
    if (roomLeft) this.#failuresBetweenSteps.push(Object.freeze(failure));
    else this.#droppedBetweenSteps++;
  }

  /** Arms a state's time events (or ends the machine in a final state). Returns what failed. */
  #arrive(entered: State<C, E>): readonly Failure<E>[] {
    if (entered.final) {
      this.#status = "final";
      return EMPTY;
    }
    return this.#timers.enter(this.#plan.timeEventsOf(entered));
  }

  // -------------------------------------------------------------------------------
  // Following another machine
  // -------------------------------------------------------------------------------

  /** This follower's step, taken because the machine it follows took one. */
  async #followStep(pairing: FollowPairing<C, E>, notice: Notice<C, E>): Promise<StepAnswer<C, E>> {
    const mine = pairing.pairs.get(notice.state) ?? this.#state;
    if (this.#status === "idle") {
      this.#data = notice.data;
      return this.#begin(mine, pairing.event);
    }
    const notReady = this.#notRunning();
    if (notReady) return notReady;
    this.#data = notice.data;
    const from = this.#state;
    const scope = this.#stepScope(pairing.event, undefined, from, mine);
    return this.#step(
      { kind: "follow", event: pairing.event, payload: undefined, from, to: mine, transition: null },
      (work) => (mine === from ? work.run(scope, [pairing.onUpdate, "update"]) : this.#move(work, scope, mine, EMPTY)),
    );
  }

  // -------------------------------------------------------------------------------
  // Recording a step
  // -------------------------------------------------------------------------------

  /**
   * Every step, the same way: start its work from the machine's data (with any problem
   * found between steps), run it, wait only if something is still running, then record it.
   */
  async #step(
    record: Omit<StepRecord<C, E>, "work">,
    run: (work: StepWork<C, E>) => Eventually<void>,
  ): Promise<StepAnswer<C, E>> {
    const work = this.#newWork();
    const running = run(work);
    if (isPending(running)) await running;
    return this.#complete({ ...record, work });
  }

  /** A step's work starts from the machine's data, and lists any problem found between steps. */
  #newWork(): StepWork<C, E> {
    const work = new StepWork<C, E>(this.#data, this.#deadline);
    work.addFailures(this.#failuresBetweenSteps.splice(0));
    if (this.#droppedBetweenSteps > 0) {
      const count = this.#droppedBetweenSteps;
      const message = `${count} more ${count === 1 ? "problem" : "problems"} between steps ${count === 1 ? "was" : "were"} not kept.`;
      const dropped = fsmError("TOO_MANY_FAILURES", message, { machine: this.name });
      work.addFailures([Object.freeze({ source: "between steps", phase: "between-steps", error: dropped.error })]);
      this.#droppedBetweenSteps = 0;
    }
    return work;
  }

  /** Records the finished step, lets followers follow, then tells listeners. */
  async #complete({ kind, event, payload, from, to, transition, work }: StepRecord<C, E>): Promise<StepAnswer<C, E>> {
    this.#revision++;
    this.#data = work.data;
    this.#snapshot = this.#takeSnapshot();
    const told = stepFollowers(this.#followers, { state: this.#state, data: this.#data });
    const followers = isPending(told) ? await told : told;
    const step: Step<C, E> = Object.freeze({
      machine: this.name,
      kind,
      event,
      payload,
      from,
      to,
      transition,
      revision: this.#revision,
      ran: Object.freeze(work.ran),
      failures: Object.freeze(work.failures),
      followers,
      replayed: false,
    });
    // The list is rebuilt only after a change, once per step: subscribing costs the same whatever the count.
    if (this.#listenersChanged) {
      this.#listening = Object.freeze([...this.#listeners.values()]);
      this.#listenersChanged = false;
    }
    for (const listener of this.#listening) tell(listener, step);
    // A follower starts and stops with the machine it follows: a final state ends them both.
    // Not awaited: a follower whose step waits on this machine must not hold this step up.
    if (this.#state.final) for (const follower of this.#followers) void follower.stop();
    return Object.freeze(ok(step));
  }

  /** What every action of this step is shown, before its own draft of the data is added. */
  #stepScope(event: Event<unknown>, payload: unknown, from: State<C, E>, to: State<C, E>): StepScope<C> {
    const raising = this.#raising;
    return { payload: payload as Immutable<unknown>, event, from, to, machine: this.name, raising };
  }

  #takeSnapshot(): Snapshot<C, E> {
    return Object.freeze({
      machine: this.name,
      state: this.#state,
      status: this.#status,
      context: this.#data,
      revision: this.#revision,
    });
  }

  /** Why a step cannot happen now (the machine is not running), or null when it can. */
  #notRunning(): Result<never, FsmError> | null {
    return this.#status === "running" ? null : this.#statusError(NOT_RUNNING[this.#status]);
  }

  /** Why the machine's status does not allow the request. Only the one message needed is built. */
  #statusError(code: "NOT_STARTED" | "ALREADY_STARTED" | "FINAL_STATE" | "STOPPED"): Result<never, FsmError> {
    const where = { machine: this.name, state: this.#state.name };
    switch (code) {
      case "NOT_STARTED":
        return fsmError(code, `"${this.name}" has not been started.`, where);
      case "ALREADY_STARTED":
        return fsmError(code, `"${this.name}" is already started.`, where);
      case "FINAL_STATE":
        return fsmError(code, `"${this.name}" has reached its final state "${this.#state.name}".`, where);
      case "STOPPED":
        return fsmError(code, `"${this.name}" has been stopped.`, where);
    }
  }
}

/** Makes a forgotten case a compile error: adding a kind of command without handling it fails `tsc`. */
function assertEveryCommandHandled(command: never): void {
  void command;
}

/** The answers that are a plain "no" for an event nobody waits for, not a failure to list. */
const REFUSAL_CODES = Object.freeze([
  "NO_TRANSITION",
  "GUARD_REJECTED",
  "FINAL_STATE",
  "STOPPED",
] as const satisfies readonly FsmErrorCode[]);

/**
 * A plain "no" for an event nobody waits for: no transition, a guard said no, or the
 * machine has ended or stopped (an event raised on the step into a final state).
 */
function isRefusal(error: ErrorInfo): boolean {
  return isFsmError(error) && (REFUSAL_CODES as readonly FsmErrorCode[]).includes(error.code);
}

/** A listener is an observer; if it throws (now or later, as an async function), the step it observed still stands. */
function tell<C, E extends ErrorInfo>(listener: Listener<C, E>, step: Step<C, E>): void {
  try {
    const returned: unknown = listener(step);
    if (isThenable(returned)) handleRejection(returned);
  } catch {
    // Deliberately ignored: a broken observer must not break the machine it watches.
  }
}
