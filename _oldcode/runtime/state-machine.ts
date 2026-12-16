/**
 * Flat run-to-completion engine, shared by Node and browser clients.
 *
 * send -> FIFO -> current state's candidates -> canExecute(same Signal) for EACH
 *                                                |
 *                                      first enabled row, table order
 *                                                |
 *                         exit -> transition effects -> entry -> sync -> observers
 *
 * No user code runs for disabled transitions except their pure predicates.
 * Public snapshots are refused during a macrostep; action failures are reports.
 */
import { NamedDefinition, reflectDefinition } from "../definitions/identity.js";
import {
  Event,
  EventObject,
  ControlEvent,
  SyncEvent,
  Signal,
  lifecycleStarted,
  lifecycleStopped,
  type SyncPayload,
} from "../definitions/events.js";
import { State, StateEvent } from "../definitions/state.js";
import { StateAction, TransitionAction } from "../definitions/actions.js";
import { Condition, Guard } from "../definitions/predicates.js";
import { Transition } from "../definitions/transition.js";
import {
  compileGraph,
  type Candidate,
  type CompiledGraph,
  type GraphDescription,
} from "../compiler/graph.js";
import {
  copyData,
  type EmptyContext,
  type Immutable,
  type MaybePromise,
  type Value,
} from "../definitions/data.js";
import type {
  Raise,
  PredicateHandler,
  StateHandler,
  TransitionHandler,
} from "../definitions/scopes.js";
import type { SyncLink } from "../definitions/sync.js";
import {
  fault,
  success,
  traced,
  normalizeResult,
  validResult,
  type ErrorInfo,
  type FsmError,
  type Result,
  type ErrorFrame,
  type ResultFailure,
} from "../result.js";
import {
  benchmark,
  type BenchmarkOptions,
  type BenchmarkResult,
  type BenchmarkSample,
} from "../benchmark.js";
import { stateEffects, transitionEffects } from "./effects.js";
import { hostScheduler } from "./scheduler.js";
import { memoryReceiptStore, type ReceiptStore } from "./receipts.js";
import type {
  ActionReport,
  Bindings,
  Cancel,
  Configuration,
  Dispatch,
  Lifecycle,
  LinkLifecycleReport,
  Listener,
  Scheduler,
  SendArguments,
  SendOptions,
  Snapshot,
  StateMachine,
  Status,
  SyncReport,
} from "./contracts.js";

type Command<C extends object, E extends ErrorInfo> =
  | {
      kind: "event";
      signal: Signal;
      options: SendOptions;
      activation?: number;
      context?: C;
      complete?: (result: Result<Dispatch<C, E>, E | FsmError>) => void;
      resolve: (result: Result<Dispatch<C, E>, E | FsmError>) => void;
    }
  | {
      kind: "start" | "stop";
      capture: boolean;
      resolve: (result: Result<Lifecycle<C, E>, E | FsmError>) => void;
    }
  | {
      kind: "acquire" | "release";
      source: object;
      capture: boolean;
      resolve: (result: Result<Lifecycle<C, E>, E | FsmError>) => void;
    }
  | {
      kind: "bindings";
      patch: Bindings<C, E>;
      resolve: (result: Result<void>) => void;
    };
interface Consumed<C extends object, E extends ErrorInfo> {
  readonly revision: number;
  readonly fingerprint: string;
  readonly result: Result<Dispatch<C, E>, E | FsmError>;
}

/** Adapter collections cannot omit entries or substitute accessors for records. */
function denseEvery<T>(
  items: readonly T[],
  check: (item: T) => boolean,
): boolean {
  if (!Array.isArray(items)) return false;
  for (let index = 0; index < items.length; index++) {
    const descriptor = Reflect.getOwnPropertyDescriptor(items, String(index));
    if (!descriptor || !("value" in descriptor) || !check(descriptor.value))
      return false;
  }
  return true;
}

class Engine<C extends object, E extends ErrorInfo>
  extends NamedDefinition
  implements StateMachine<C, E>
{
  #queue: Command<C, E>[] = [];
  #head = 0;
  #busy = false;
  #state: State<C, E>;
  #context: C;
  #status: Status = "idle";
  #revision = 0;
  #activation = 0;
  #lastError: E | FsmError | null = null;
  #timers = new Set<Cancel>();
  #bindings: Bindings<C, E>;
  #listeners = new Set<Listener<C, E>>();
  #scheduler: Scheduler;
  #receipts: ReceiptStore<Dispatch<C, E>, E | FsmError>;
  #receiptScope: string;
  #linkOwners = new Set<object>();
  #autoStarted = false;
  #links: readonly SyncLink<C, E>[];
  #consumed = new WeakMap<object, Map<bigint, Consumed<C, E>>>();
  #graph: CompiledGraph<C, E>;
  constructor(
    name: string,
    graph: CompiledGraph<C, E>,
    configuration: Configuration<C, E>,
    context: C,
  ) {
    super("machine", name);
    this.#graph = graph;
    this.#state = configuration.initial;
    this.#context = context;
    this.#bindings = configuration.bindings ?? {};
    this.#scheduler = configuration.scheduler ?? hostScheduler;
    this.#receipts =
      configuration.receipts ??
      memoryReceiptStore(configuration.receiptCapacity);
    this.#receiptScope = configuration.receiptScope ?? name;
    this.#links = Object.freeze([...(configuration.sync ?? [])]);
  }
  static validateLinks<C extends object, E extends ErrorInfo>(
    configuration: Configuration<C, E>,
  ): Result<void> {
    const visit = (target: StateMachine<C, E>, stack: Set<object>): boolean => {
      if (!(target instanceof Engine) || stack.has(target)) return false;
      const engine = target as Engine<C, E>,
        next = new Set(stack);
      next.add(target);
      return engine.#links.every((link) => visit(link.target, next));
    };
    for (const link of configuration.sync ?? []) {
      const info = reflectDefinition(link);
      if (
        !info.ok ||
        info.value.kind !== "syncLink" ||
        !link.definitionValid.ok ||
        !(link.target instanceof Engine)
      )
        return fault("INVALID_CONFIGURATION");
      const target = link.target as Engine<C, E>;
      if (!target.#graph.ownsEvent(link.event))
        return fault("INVALID_CONFIGURATION");
      if (!visit(link.target, new Set())) return fault("SYNC_CYCLE");
    }
    return success(undefined);
  }
  snapshot(): Result<Snapshot<C, E>> {
    return this.#busy ? fault("MACHINE_BUSY") : this.#view();
  }
  describe(): Result<GraphDescription<C, E>> {
    return success(this.#graph.description);
  }
  start(reportActions = false): Promise<Result<Lifecycle<C, E>, E | FsmError>> {
    return new Promise((resolve) => {
      this.#queue.push({ kind: "start", capture: reportActions, resolve });
      void this.#drain();
    });
  }
  stop(reportActions = false): Promise<Result<Lifecycle<C, E>, E | FsmError>> {
    return new Promise((resolve) => {
      this.#queue.push({ kind: "stop", capture: reportActions, resolve });
      void this.#drain();
    });
  }
  send<P extends Value>(
    event: Event<P>,
    ...args: SendArguments<P>
  ): Promise<Result<Dispatch<C, E>, E | FsmError>> {
    try {
      const options = args[1] ?? {};
      if (event instanceof SyncEvent)
        return Promise.resolve(fault("INVALID_EVENT"));
      const prepared = this.#prepare(event, args[0]);
      if (!prepared.ok) return Promise.resolve(prepared);
      if (
        (options.key !== undefined &&
          (typeof options.key !== "string" || !options.key.trim())) ||
        (options.reportActions !== undefined &&
          typeof options.reportActions !== "boolean")
      )
        return Promise.resolve(fault("INVALID_EVENT"));
      return this.#enqueue(prepared.value, { ...options });
    } catch {
      return Promise.resolve(fault("INVALID_EVENT"));
    }
  }
  subscribe(listener: Listener<C, E>): Result<() => Result<void>> {
    if (this.#busy) return fault("MACHINE_BUSY");
    if (typeof listener !== "function") return fault("INVALID_CONFIGURATION");
    this.#listeners.add(listener);
    return success(() => {
      if (this.#busy) return fault("MACHINE_BUSY");
      this.#listeners.delete(listener);
      return success(undefined);
    });
  }
  setActions(
    actions: ReadonlyMap<TransitionAction<C, E>, TransitionHandler<C, E>>,
  ): Promise<Result<void>> {
    return this.#update({ actions });
  }
  setStateActions(
    stateActions: ReadonlyMap<StateAction<C, E>, StateHandler<C, E>>,
  ): Promise<Result<void>> {
    return this.#update({ stateActions });
  }
  setConditions(
    conditions: ReadonlyMap<Condition<C, E>, PredicateHandler<C, E>>,
  ): Promise<Result<void>> {
    return this.#update({ conditions });
  }
  setGuards(
    guards: ReadonlyMap<Guard<C, E>, PredicateHandler<C, E>>,
  ): Promise<Result<void>> {
    return this.#update({ guards });
  }
  async benchmark(
    test:
      | readonly Event<void>[]
      | ((
          machine: StateMachine<C, E>,
          sample: BenchmarkSample,
        ) => MaybePromise<Result<Value, E | FsmError>>),
    options: BenchmarkOptions<E>,
  ): Promise<Result<BenchmarkResult, E | FsmError>> {
    if (this.#busy) return fault("MACHINE_BUSY");
    return benchmark(async (sample) => {
      if (typeof test === "function") return test(this, sample);
      for (const event of test) {
        const result = await this.send(event);
        if (!result.ok) return result;
      }
      return success(undefined);
    }, options);
  }
  #view(): Result<Snapshot<C, E>> {
    const copied = copyData(this.#context);
    if (!copied.ok) return fault("INVALID_CONTEXT");
    return success(
      Object.freeze({
        state: this.#state,
        status: this.#status,
        context: copied.value,
        revision: this.#revision,
        lastError: this.#lastError,
      }),
    );
  }
  #prepare(event: EventObject, payload: Value): Result<Signal> {
    if (!event || !this.#graph.ownsEvent(event)) return fault("UNKNOWN_EVENT");
    return event.capture(payload);
  }
  #enqueue(
    signal: Signal,
    options: SendOptions,
    activation?: number,
    context?: C,
    complete?: (result: Result<Dispatch<C, E>, E | FsmError>) => void,
  ): Promise<Result<Dispatch<C, E>, E | FsmError>> {
    return new Promise((resolve) => {
      this.#queue.push({
        kind: "event",
        signal,
        options,
        activation,
        context,
        complete,
        resolve,
      });
      void this.#drain();
    });
  }
  #raise: Raise = (event, ...args) => {
    const prepared = this.#prepare(event, args[0]);
    if (!prepared.ok) return prepared;
    void this.#enqueue(prepared.value, {});
    return success(undefined);
  };
  #update(patch: Bindings<C, E>): Promise<Result<void>> {
    try {
      const checked = checkBindings(this.#graph, patch);
      if (!checked.ok) return Promise.resolve(checked);
      return new Promise((resolve) => {
        this.#queue.push({ kind: "bindings", patch: checked.value, resolve });
        void this.#drain();
      });
    } catch {
      return Promise.resolve(fault("INVALID_CONFIGURATION"));
    }
  }
  #configure(patch: Bindings<C, E>): Result<void> {
    this.#bindings = {
      actions: new Map([
        ...(this.#bindings.actions ?? []),
        ...(patch.actions ?? []),
      ]),
      stateActions: new Map([
        ...(this.#bindings.stateActions ?? []),
        ...(patch.stateActions ?? []),
      ]),
      conditions: new Map([
        ...(this.#bindings.conditions ?? []),
        ...(patch.conditions ?? []),
      ]),
      guards: new Map([
        ...(this.#bindings.guards ?? []),
        ...(patch.guards ?? []),
      ]),
    };
    return success(undefined);
  }
  // One consumer owns the command head until every queued command is settled.
  async #drain(): Promise<Result<void>> {
    if (this.#busy) return success(undefined);
    this.#busy = true;
    try {
      while (this.#head < this.#queue.length) {
        const command = this.#queue[this.#head++]!;
        try {
          if (command.kind === "bindings")
            command.resolve(this.#configure(command.patch));
          else if (command.kind === "event") {
            const result = await this.#dispatch(command);
            if (!result.ok && result.error.code !== "TIMER_CANCELLED")
              this.#lastError = result.error;
            command.resolve(result);
            command.complete?.(result);
          } else if (command.kind === "acquire" || command.kind === "release")
            command.resolve(
              await this.#ownership(
                command.kind,
                command.source,
                command.capture,
              ),
            );
          else {
            if (command.kind === "start") this.#autoStarted = false;
            command.resolve(
              await this.#lifecycle(command.kind, command.capture),
            );
          }
        } catch {
          command.resolve(
            fault("INTERNAL_ERROR", {
              phase: "dispatch",
              machine: this.name,
              state: this.#state.name,
            }),
          );
        }
      }
      return success(undefined);
    } finally {
      this.#queue.length = 0;
      this.#head = 0;
      this.#busy = false;
    }
  }
  async #dispatch(
    command: Extract<Command<C, E>, { kind: "event" }>,
  ): Promise<Result<Dispatch<C, E>, E | FsmError>> {
    if (
      command.activation !== undefined &&
      command.activation !== this.#activation
    )
      return fault("TIMER_CANCELLED");
    const sync = command.signal.sync;
    if (sync) {
      const previous = this.#consumed
        .get(sync.source)
        ?.get(command.signal.event.id);
      if (previous && previous.revision >= sync.revision) {
        if (
          previous.revision === sync.revision &&
          previous.fingerprint === command.signal.fingerprint
        )
          return previous.result.ok
            ? success({ ...previous.result.value, replayed: true })
            : previous.result;
        return fault("STALE_SYNC");
      }
    }
    let result: Result<Dispatch<C, E>, E | FsmError>;
    if (command.options.key) {
      try {
        const fingerprint =
          this.#graph.description.id.toString() +
          ":" +
          command.signal.event.id.toString() +
          ":" +
          command.signal.fingerprint;
        const receipt = normalizeResult(
          await this.#receipts.run(
            JSON.stringify([this.#receiptScope, command.options.key]),
            fingerprint,
            () => this.#execute(command.signal, true, command.context),
          ),
        );
        if (!receipt.ok) return receipt;
        if (
          !validResult(receipt.value.result) ||
          typeof receipt.value.replayed !== "boolean"
        )
          return fault("RECEIPT_STORE_FAILED");
        if (!receipt.value.result.ok) return receipt.value.result;
        const outcome = receipt.value.result.value;
        if (!this.#validReceipt(outcome)) return fault("RECEIPT_STORE_FAILED");
        result = success(
          Object.freeze({
            ...outcome,
            replayed: receipt.value.replayed,
            actions: command.options.reportActions ? outcome.actions : [],
          }),
        );
      } catch {
        return fault("RECEIPT_STORE_FAILED");
      }
    } else
      result = await this.#execute(
        command.signal,
        command.options.reportActions ?? false,
        command.context,
      );
    if (sync) {
      let received = this.#consumed.get(sync.source);
      if (!received) this.#consumed.set(sync.source, (received = new Map()));
      received.set(command.signal.event.id, {
        revision: sync.revision,
        fingerprint: command.signal.fingerprint,
        result,
      });
    }
    return result;
  }
  #validReceipt(outcome: Dispatch<C, E>): boolean {
    if (
      !outcome ||
      !this.#graph.ownsState(outcome.from) ||
      !this.#graph.ownsState(outcome.to) ||
      !(outcome.signal instanceof Signal) ||
      !this.#graph.ownsEvent(outcome.signal.event) ||
      !this.#graph.candidates(outcome.from).includes(outcome.transition) ||
      outcome.transition.event !== outcome.signal.event ||
      !Number.isSafeInteger(outcome.revision) ||
      outcome.revision < 1 ||
      outcome.changed !== (outcome.from !== outcome.to) ||
      typeof outcome.replayed !== "boolean"
    )
      return false;
    const target =
      outcome.transition instanceof Transition
        ? (outcome.transition.target ?? outcome.from)
        : outcome.from;
    if (outcome.to !== target) return false;
    const unit = (result: Result<void, E | FsmError>) =>
      validResult(result) && (!result.ok || result.value === undefined);
    return (
      denseEvery(
        outcome.actions,
        (report) =>
          !!report &&
          this.#graph.ownsDefinition(report.action) &&
          ["entry", "exit", "event", "effect"].includes(report.phase) &&
          validResult(report.result),
      ) &&
      denseEvery(
        outcome.sync,
        (report) =>
          !!report &&
          this.#links.includes(report.link) &&
          validResult(report.result) &&
          (!report.result.ok ||
            (report.link.target as Engine<C, E>).#validReceipt(
              report.result.value,
            )),
      ) &&
      denseEvery(outcome.observers, unit) &&
      denseEvery(outcome.runtime, unit)
    );
  }
  // Selection is pure. Only after every candidate is checked do effects begin.
  async #execute(
    signal: Signal,
    capture: boolean,
    context?: C,
  ): Promise<Result<Dispatch<C, E>, E | FsmError>> {
    if (this.#status === "idle") return fault("NOT_STARTED");
    if (this.#status === "stopped") return fault("ALREADY_STOPPED");
    if (this.#status === "final") return fault("FINAL_STATE");
    const from = this.#state,
      candidates = this.#graph.candidates(from),
      working = context ?? this.#context;
    let selected: Candidate<C, E> | null = null,
      matched = false,
      applicable = false,
      selectionError: ResultFailure<E | FsmError> | null = null;
    const disabled: ErrorFrame[] = [];
    // Do not break at the first match: every outgoing object consumes this Signal.
    for (const candidate of candidates) {
      const to =
        candidate instanceof Transition ? (candidate.target ?? from) : from;
      const decision =
        candidate instanceof Transition
          ? await candidate.canExecute(
              signal,
              { context: working, signal, from, to },
              this.#bindings,
            )
          : await candidate.canExecute(signal);
      if (!decision.ok) {
        selectionError ??= decision;
        continue;
      }
      if (decision.value.reason !== "event") matched = true;
      if (decision.value.reason === "guard" || decision.value.enabled)
        applicable = true;
      if (decision.value.enabled && !selected) selected = candidate;
      if (
        !decision.value.enabled &&
        candidate instanceof Transition &&
        decision.value.reason !== "event"
      ) {
        const predicate =
          decision.value.reason === "guard"
            ? candidate.guard
            : candidate.condition;
        disabled.push({
          phase: decision.value.reason === "guard" ? "guard" : "condition",
          machine: this.name,
          state: from.name,
          event: signal.event.name,
          action: predicate.name,
          definitionId: predicate.id,
        });
      }
    }
    if (selectionError)
      return traced(selectionError, {
        phase: "dispatch",
        machine: this.name,
        state: from.name,
        event: signal.event.name,
      });
    if (!selected) {
      const rejected = fault(
        !matched
          ? "NO_TRANSITION"
          : applicable
            ? "GUARD_REJECTED"
            : "CONDITION_REJECTED",
        {
          phase: "dispatch",
          machine: this.name,
          state: from.name,
          event: signal.event.name,
        },
      );
      return {
        ...rejected,
        trace: Object.freeze([...rejected.trace, ...disabled]),
      };
    }
    if (context) this.#context = context;
    const runtime: Result<void>[] = [],
      reports: ActionReport<C, E>[] = [],
      record = capture || this.#listeners.size > 0;
    const to =
      selected instanceof Transition ? (selected.target ?? from) : from;
    if (selected instanceof Transition) {
      if (selected.target !== null) {
        const cancelled = this.#cancelTimers();
        if (!cancelled.ok) runtime.push(cancelled);
        const exited = await stateEffects(
          from.exit,
          {
            context: working,
            state: from,
            phase: "exit",
            signal,
            raise: this.#raise,
          },
          this.#bindings,
          record,
        );
        if (!exited.ok) return exited;
        reports.push(...exited.value);
      }
      const effects = await transitionEffects(
        selected.actions,
        {
          context: working,
          from,
          to,
          transition: selected,
          signal,
          raise: this.#raise,
        },
        this.#bindings,
        record,
      );
      if (!effects.ok) return effects;
      reports.push(...effects.value);
      if (selected.target !== null) {
        this.#state = to;
        const entered = await stateEffects(
          to.entry,
          {
            context: working,
            state: to,
            phase: "entry",
            signal,
            raise: this.#raise,
          },
          this.#bindings,
          record,
        );
        if (!entered.ok) return entered;
        reports.push(...entered.value);
        this.#status = to.final ? "final" : "running";
        const armed = this.#armTimers();
        if (!armed.ok) runtime.push(armed);
      }
    } else {
      const effects = await stateEffects(
        selected.actions,
        {
          context: working,
          state: from,
          phase: "event",
          signal,
          raise: this.#raise,
        },
        this.#bindings,
        record,
      );
      if (!effects.ok) return effects;
      reports.push(...effects.value);
    }
    this.#revision++;
    const synchronized = await this.#synchronize(record);
    const sync = synchronized.ok ? synchronized.value : [];
    const notice: Dispatch<C, E> = Object.freeze({
      signal,
      from,
      to,
      transition: selected,
      revision: this.#revision,
      changed: from !== to,
      replayed: false,
      actions: Object.freeze(reports),
      sync,
      observers: [],
      runtime: Object.freeze(runtime),
    });
    const observers: Result<void, E | FsmError>[] = [];
    for (const observer of [...this.#listeners]) {
      try {
        observers.push(normalizeResult(await observer(notice)));
      } catch {
        observers.push(
          fault("CALLBACK_THROWN", { phase: "observer", machine: this.name }),
        );
      }
    }
    return success(
      Object.freeze({
        ...notice,
        actions: capture ? notice.actions : [],
        observers: Object.freeze(observers),
      }),
    );
  }
  async #lifecycle(
    kind: "start" | "stop",
    capture: boolean,
  ): Promise<Result<Lifecycle<C, E>, E | FsmError>> {
    const runtime: Result<void>[] = [],
      links: LinkLifecycleReport<C, E>[] = [];
    if (kind === "start") {
      if (this.#status === "stopped") return fault("ALREADY_STOPPED");
      if (this.#status !== "idle") {
        const snapshot = this.#view();
        return snapshot.ok
          ? success({
              snapshot: snapshot.value,
              actions: [],
              sync: [],
              runtime: [],
              links: [],
            })
          : snapshot;
      }
      const acquired: Engine<C, E>[] = [];
      for (const link of this.#links) {
        const target = link.target as Engine<C, E>,
          result = await target.#acquireLink(this, capture);
        if (capture)
          links.push(Object.freeze({ link, operation: "start", result }));
        if (!result.ok) {
          for (const previous of acquired)
            await previous.#releaseLink(this, capture);
          return traced(result, {
            phase: "sync",
            machine: this.name,
            event: link.event.name,
          });
        }
        for (const diagnostic of result.value.runtime)
          runtime.push(
            traced(diagnostic, {
              phase: "sync",
              machine: this.name,
              event: link.event.name,
            }),
          );
        acquired.push(target);
      }
      this.#status = this.#state.final ? "final" : "running";
      const signal = lifecycleStarted.capture(undefined);
      if (!signal.ok) return signal;
      const entered = await stateEffects(
        this.#state.entry,
        {
          context: this.#context,
          state: this.#state,
          phase: "entry",
          signal: signal.value,
          raise: this.#raise,
        },
        this.#bindings,
        capture,
      );
      if (!entered.ok) return entered;
      const armed = this.#armTimers();
      if (!armed.ok) runtime.push(armed);
      const synced = await this.#synchronize(capture);
      if (!synced.ok) return synced;
      const snapshot = this.#view();
      return snapshot.ok
        ? success({
            snapshot: snapshot.value,
            actions: entered.value,
            sync: synced.value,
            runtime: Object.freeze(runtime),
            links: Object.freeze(links),
          })
        : snapshot;
    }
    const cancelled = this.#cancelTimers();
    if (!cancelled.ok) runtime.push(cancelled);
    let actions: readonly ActionReport<C, E>[] = [];
    if (this.#status === "running") {
      const signal = lifecycleStopped.capture(undefined);
      if (!signal.ok) return signal;
      const exited = await stateEffects(
        this.#state.exit,
        {
          context: this.#context,
          state: this.#state,
          phase: "exit",
          signal: signal.value,
          raise: this.#raise,
        },
        this.#bindings,
        capture,
      );
      if (!exited.ok) return exited;
      actions = exited.value;
    }
    this.#status = "stopped";
    let releaseError: ResultFailure<E | FsmError> | null = null;
    for (const link of this.#links) {
      const released = await (link.target as Engine<C, E>).#releaseLink(
        this,
        capture,
      );
      if (capture)
        links.push(
          Object.freeze({ link, operation: "stop", result: released }),
        );
      if (!released.ok) releaseError ??= released;
      else runtime.push(...released.value.runtime);
    }
    if (releaseError)
      return traced(releaseError, { phase: "sync", machine: this.name });
    const snapshot = this.#view();
    return snapshot.ok
      ? success({
          snapshot: snapshot.value,
          actions,
          sync: [],
          runtime: Object.freeze(runtime),
          links: Object.freeze(links),
        })
      : snapshot;
  }
  async #acquireLink(
    source: object,
    capture: boolean,
  ): Promise<Result<Lifecycle<C, E>, E | FsmError>> {
    return new Promise((resolve) => {
      this.#queue.push({ kind: "acquire", source, capture, resolve });
      void this.#drain();
    });
  }
  async #releaseLink(
    source: object,
    capture: boolean,
  ): Promise<Result<Lifecycle<C, E>, E | FsmError>> {
    return new Promise((resolve) => {
      this.#queue.push({ kind: "release", source, capture, resolve });
      void this.#drain();
    });
  }
  /**
   * target FIFO: acquire -> automatic owner set -> explicit start claims manual
   *                release -> last automatic owner? -> terminal stop
   */
  async #ownership(
    kind: "acquire" | "release",
    source: object,
    capture: boolean,
  ): Promise<Result<Lifecycle<C, E>, E | FsmError>> {
    if (kind === "acquire") {
      const idle = this.#status === "idle",
        started = await this.#lifecycle("start", capture);
      if (started.ok) {
        this.#linkOwners.add(source);
        if (idle) this.#autoStarted = true;
      }
      return started;
    }
    this.#linkOwners.delete(source);
    if (this.#autoStarted && this.#linkOwners.size === 0) {
      this.#autoStarted = false;
      return this.#lifecycle("stop", capture);
    }
    const snapshot = this.#view();
    return snapshot.ok
      ? success({
          snapshot: snapshot.value,
          actions: [],
          sync: [],
          runtime: [],
          links: [],
        })
      : snapshot;
  }
  async #synchronize(
    capture: boolean,
  ): Promise<Result<readonly SyncReport<C, E>[]>> {
    const reports: SyncReport<C, E>[] = [];
    for (const link of this.#links) {
      const context = copyData(this.#context);
      if (!context.ok) {
        reports.push({
          link,
          result: fault("INVALID_CONTEXT", {
            phase: "sync",
            machine: this.name,
          }),
        });
        continue;
      }
      const payload: SyncPayload<C> = {
        source: this,
        state: this.#state,
        context: context.value,
        revision: this.#revision,
      };
      const result = await (link.target as Engine<C, E>).#receiveSync(
        link.event,
        payload,
        capture,
      );
      reports.push(
        Object.freeze({
          link,
          result: traced(result, {
            phase: "sync",
            machine: this.name,
            state: this.#state.name,
            event: link.event.name,
          }),
        }),
      );
    }
    return success(Object.freeze(reports));
  }
  #receiveSync(
    event: SyncEvent<C>,
    payload: SyncPayload<C>,
    capture: boolean,
  ): Promise<Result<Dispatch<C, E>, E | FsmError>> {
    if (!this.#graph.ownsEvent(event))
      return Promise.resolve(fault("UNKNOWN_EVENT"));
    const signal = event.capture(payload);
    if (!signal.ok) return Promise.resolve(signal);
    const context = copyData(payload.context, false);
    if (!context.ok) return Promise.resolve(fault("INVALID_CONTEXT"));
    return this.#enqueue(
      signal.value,
      { reportActions: capture },
      undefined,
      context.value as C,
    );
  }
  #cancelTimers(): Result<void> {
    this.#activation++;
    const timers = [...this.#timers];
    this.#timers.clear();
    let failed: ResultFailure<FsmError> | null = null;
    for (const cancel of timers) {
      try {
        const result = normalizeResult(cancel());
        if (!result.ok) {
          this.#lastError = result.error;
          failed ??= fault("SCHEDULER_FAILED", {
            phase: "timer",
            machine: this.name,
          });
        }
      } catch {
        failed ??= fault("SCHEDULER_FAILED", {
          phase: "timer",
          machine: this.name,
        });
        this.#lastError = failed.error;
      }
    }
    return failed ?? success(undefined);
  }
  #armTimers(): Result<void> {
    if (this.#status !== "running") return success(undefined);
    let failed: ResultFailure<FsmError> | null = null;
    for (const event of this.#state.events)
      if (event instanceof ControlEvent && event.timing) {
        const scheduled = this.#schedule(event, this.#activation);
        if (!scheduled.ok) failed ??= scheduled;
      }
    return failed ?? success(undefined);
  }
  #schedule(event: ControlEvent, activation: number): Result<void> {
    const timing = event.timing;
    if (!timing) return success(undefined);
    try {
      let cancel: Cancel | undefined;
      let fired = false;
      const scheduled = normalizeResult(
        this.#scheduler.schedule(timing.everyMs ?? timing.afterMs!, () => {
          fired = true;
          if (cancel) this.#timers.delete(cancel);
          if (activation !== this.#activation || this.#status !== "running")
            return;
          const signal = event.capture(undefined);
          if (!signal.ok) {
            this.#lastError = signal.error;
            return;
          }
          void this.#enqueue(signal.value, {}, activation, undefined, () => {
            if (
              timing.everyMs !== undefined &&
              activation === this.#activation &&
              this.#status === "running"
            )
              this.#schedule(event, activation);
          });
        }),
      );
      if (!scheduled.ok || typeof scheduled.value !== "function") {
        const failed = fault("SCHEDULER_FAILED", {
          phase: "timer",
          machine: this.name,
          state: this.#state.name,
        });
        this.#lastError = failed.error;
        return failed;
      }
      cancel = scheduled.value;
      if (!fired) this.#timers.add(cancel);
      return success(undefined);
    } catch {
      const failed = fault("SCHEDULER_FAILED", {
        phase: "timer",
        machine: this.name,
        state: this.#state.name,
      });
      this.#lastError = failed.error;
      return failed;
    }
  }
}
function checkBindings<C extends object, E extends ErrorInfo>(
  graph: CompiledGraph<C, E>,
  bindings: Bindings<C, E>,
): Result<Bindings<C, E>> {
  try {
    const check = <K extends NamedDefinition, H>(
      map: ReadonlyMap<K, H> | undefined,
      kind: string,
    ): Result<ReadonlyMap<K, H>> => {
      const copied = new Map(map);
      for (const [key, handler] of copied) {
        const info = reflectDefinition(key);
        if (
          !info.ok ||
          info.value.kind !== kind ||
          !graph.ownsDefinition(key) ||
          typeof handler !== "function"
        )
          return fault("INVALID_CONFIGURATION");
      }
      return success(copied);
    };
    // ControlAction is also a transition effect; accept both roles in this map.
    const transitionMap = new Map(bindings.actions);
    for (const [key, handler] of transitionMap) {
      const info = reflectDefinition(key);
      if (
        !info.ok ||
        !["transitionAction", "controlAction"].includes(info.value.kind) ||
        !graph.ownsDefinition(key) ||
        typeof handler !== "function"
      )
        return fault("INVALID_CONFIGURATION");
    }
    const stateActions = check(bindings.stateActions, "stateAction"),
      conditions = check(bindings.conditions, "condition"),
      guards = check(bindings.guards, "guard");
    if (!stateActions.ok) return stateActions;
    if (!conditions.ok) return conditions;
    if (!guards.ok) return guards;
    return success({
      actions: transitionMap,
      stateActions: stateActions.value,
      conditions: conditions.value,
      guards: guards.value,
    });
  } catch {
    return fault("INVALID_CONFIGURATION");
  }
}
export function stateMachine<C extends object, E extends ErrorInfo = never>(
  name: string,
  configuration: Configuration<C, E>,
): Result<StateMachine<C, E>> {
  try {
    const graph = compileGraph(configuration.table, configuration.initial);
    if (!graph.ok) return graph;
    const context = copyData(configuration.context, false);
    if (!context.ok || !context.value || typeof context.value !== "object")
      return fault("INVALID_CONTEXT");
    const bindings = checkBindings(graph.value, configuration.bindings ?? {});
    if (!bindings.ok) return bindings;
    if (
      configuration.scheduler &&
      typeof configuration.scheduler.schedule !== "function"
    )
      return fault("INVALID_CONFIGURATION");
    if (
      configuration.receipts &&
      (typeof configuration.receipts.run !== "function" ||
        !configuration.receiptScope?.trim())
    )
      return fault("INVALID_CONFIGURATION");
    if (
      configuration.receiptCapacity !== undefined &&
      (!Number.isSafeInteger(configuration.receiptCapacity) ||
        configuration.receiptCapacity < 1)
    )
      return fault("INVALID_CONFIGURATION");
    const links = Engine.validateLinks(configuration);
    if (!links.ok) return links;
    const engine = new Engine(
      name,
      graph.value,
      { ...configuration, bindings: bindings.value },
      context.value as C,
    );
    if (!engine.definitionValid.ok) return engine.definitionValid;
    return success(engine);
  } catch {
    return fault("INVALID_CONFIGURATION", { phase: "configuration" });
  }
}
