/**
 * What an action is given while it runs: the step, and a draft of the data made on its
 * first look at `context` (runtime/engine/work.ts keeps or discards the draft).
 *
 * It is a class, not an object literal, so every scope has the same shape: the
 * JavaScript engine keeps such objects fast.
 */
import { type Draft, openDraft } from "../../core/data/draft.js";
import type { Immutable } from "../../core/data/immutable.js";
import type { DataError } from "../../core/data/plain.js";
import { done, type FsmError, fsmError, ok, type Result } from "../../core/result.js";
import { EMPTY } from "../../core/support/empty.js";
import type { ActionScope, Raise } from "../../model/behaviour.js";
import type { Event } from "../../model/events/event.js";
import { nameOrFallback } from "../../model/name-or-fallback.js";
import type { AbortSignal } from "../../model/signal.js";
import { createSignal, type SignalControl } from "./abort-signal.js";
import type { Request } from "./request.js";

/**
 * How actions raise events: `check` refuses an event the machine does not know, at once;
 * `queue` adds a checked event to the machine's queue (runtime/engine/machine.ts).
 */
export interface RaiseChannel {
  check(event: Event<unknown>, payload: unknown): Result<Request, FsmError>;
  queue(request: Request): void;
}

/** What every action of one step is shown, before its own draft of the data is added. */
export type StepScope<C> = Omit<ActionScope<C, unknown>, "context" | "raise" | "signal"> & {
  readonly raising: RaiseChannel;
};

/** An action's scope, whose `context` is a draft made on first use. */
export class DraftScope<C> implements ActionScope<C, unknown> {
  readonly payload: StepScope<C>["payload"];
  readonly event: StepScope<C>["event"];
  readonly from: StepScope<C>["from"];
  readonly to: StepScope<C>["to"];
  readonly machine: string;
  readonly #data: Immutable<C>;
  readonly #raising: RaiseChannel;
  #raised: Request[] | undefined;
  #raise: Raise | undefined;
  /** Made on first use, like the draft: an action that ignores the signal pays nothing. */
  #signal: SignalControl | undefined;
  /** Set once the action has finished: a raise kept and called later is refused. */
  #closed = false;
  #opened: Draft<C> | undefined;

  constructor(scope: StepScope<C>, data: Immutable<C>) {
    this.payload = scope.payload;
    this.event = scope.event;
    this.from = scope.from;
    this.to = scope.to;
    this.machine = scope.machine;
    this.#raising = scope.raising;
    this.#data = data;
  }

  /** A copy-on-write draft of the data, opened the first time it is asked for. */
  get context(): C {
    this.#opened ??= openDraft<C>(this.#data);
    return this.#opened.value;
  }

  /** The draft proxy, if the action looked at the data. */
  get draft(): C | undefined {
    return this.#opened?.value;
  }

  /** Aborted when this action times out; made on first use. */
  get signal(): AbortSignal {
    this.#signal ??= createSignal();
    return this.#signal.signal;
  }

  /**
   * Raises an event: refused at once if the machine does not know it; queued only if the
   * action succeeds. Made on first use, like the draft: most actions never raise.
   */
  get raise(): Raise {
    this.#raise ??= (event, ...payload) => {
      if (this.#closed) {
        const raised = nameOrFallback(event, "?");
        const message = `raise("${raised}") was called after the action for "${this.event.name}" had finished; "${raised}" was not queued.`;
        return fsmError("INVALID_REQUEST", message, { machine: this.machine, event: raised });
      }
      const checked = this.#raising.check(event as Event<unknown>, payload[0]);
      if (!checked.ok) return checked;
      (this.#raised ??= []).push(checked.value);
      return done;
    };
    return this.#raise;
  }

  /** The events the action raised, checked and waiting for the action to succeed. */
  get raised(): readonly Request[] {
    return this.#raised ?? EMPTY;
  }

  /** Seals what the action changed, or returns the untouched sealed data when it looked at none. */
  seal(): Result<Immutable<C>, DataError> {
    return this.#opened?.seal("context") ?? ok(this.#data);
  }

  /** Aborts the signal of an action that timed out, if it asked for one. */
  abort(): void {
    this.#signal?.abort();
  }

  /** The action has finished: from now on, `raise` refuses. */
  close(): void {
    this.#closed = true;
  }
}
