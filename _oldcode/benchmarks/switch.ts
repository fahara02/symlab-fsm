/**
 * Independent, readable switch implementation of the same restricted job workload.
 * It implements FIFO, condition/guard Results, state/effect order and action reports.
 * It omits unused general-library features: configuration updates, timers, sync,
 * subscriptions and request receipts. This measures generality overhead honestly.
 */
import {
  workflowTable,
  queued,
  validated,
  reserved,
  prepared,
  running,
  checking,
  persisting,
  notifying,
  archiving,
  complete,
  advance,
  retry,
  pulse,
  cancel,
  type Work,
} from "./fixture.js";
import { compileGraph } from "../compiler/graph.js";
import { lifecycleStarted, type ControlEvent } from "../definitions/events.js";
import { Transition } from "../definitions/transition.js";
import { stateEffects, transitionEffects } from "../runtime/effects.js";
import { success, fault, type Result } from "../result.js";
import type { State, SendOptions, ActionReport } from "../index.js";

export function switchWorkflow() {
  const graph = compileGraph(workflowTable(), queued);
  if (!graph.ok) return graph;
  const groups = graph.value.description.outgoing.map((row) => ({
    state: row.state,
    rows: row.candidates as readonly Transition<Work>[],
  }));
  const rows = (state: State<Work>) =>
    groups.find((group) => group.state === state)!.rows;
  const a = rows(queued),
    b = rows(validated),
    c = rows(reserved),
    d = rows(prepared),
    e = rows(running),
    f = rows(checking),
    g = rows(persisting),
    h = rows(notifying),
    i = rows(archiving),
    j = rows(complete);
  let current = queued,
    started = false,
    busy = false,
    head = 0;
  const context: Work = { count: 0, checksum: 0 };
  type Outcome = {
    readonly to: State<Work>;
    readonly actions: readonly ActionReport<Work>[];
  };
  const queue: {
    event: ControlEvent;
    capture: boolean;
    resolve: (result: Result<Outcome>) => void;
  }[] = [];
  const raise = () => fault("UNKNOWN_EVENT");
  const execute = async (
    event: ControlEvent,
    capture: boolean,
  ): Promise<Result<Outcome>> => {
    if (!started) return fault("NOT_STARTED");
    const signal = event.capture(undefined);
    if (!signal.ok) return signal;
    let candidates: readonly Transition<Work>[];
    switch (current) {
      case queued:
        candidates = a;
        break;
      case validated:
        candidates = b;
        break;
      case reserved:
        candidates = c;
        break;
      case prepared:
        candidates = d;
        break;
      case running:
        candidates = e;
        break;
      case checking:
        candidates = f;
        break;
      case persisting:
        candidates = g;
        break;
      case notifying:
        candidates = h;
        break;
      case archiving:
        candidates = i;
        break;
      case complete:
        candidates = j;
        break;
      default:
        return fault("UNKNOWN_STATE");
    }
    const row =
      event === advance
        ? candidates[0]
        : event === retry
          ? candidates[1]
          : event === pulse
            ? candidates[2]
            : event === cancel
              ? candidates[3]
              : undefined;
    if (!row) return fault("UNKNOWN_EVENT");
    const to = row.target ?? current,
      scope = { context, signal: signal.value, from: current, to };
    const eligible = await row.canExecute(signal.value, scope);
    if (!eligible.ok) return eligible;
    if (!eligible.value.enabled)
      return fault(
        eligible.value.reason === "guard"
          ? "GUARD_REJECTED"
          : "CONDITION_REJECTED",
      );
    const actions: ActionReport<Work>[] = [];
    if (row.target) {
      const exit = await stateEffects(
        current.exit,
        { context, state: current, phase: "exit", signal: signal.value, raise },
        {},
        capture,
      );
      if (!exit.ok) return exit;
      actions.push(...exit.value);
    }
    const effects = await transitionEffects(
      row.actions,
      { ...scope, transition: row, raise },
      {},
      capture,
    );
    if (!effects.ok) return effects;
    actions.push(...effects.value);
    if (row.target) {
      current = to;
      const entry = await stateEffects(
        to.entry,
        { context, state: to, phase: "entry", signal: signal.value, raise },
        {},
        capture,
      );
      if (!entry.ok) return entry;
      actions.push(...entry.value);
    }
    return success({ to, actions });
  };
  const drain = async (): Promise<Result<void>> => {
    if (busy) return success(undefined);
    busy = true;
    try {
      while (head < queue.length) {
        const command = queue[head++]!;
        try {
          command.resolve(await execute(command.event, command.capture));
        } catch {
          command.resolve(fault("INTERNAL_ERROR"));
        }
      }
      return success(undefined);
    } finally {
      queue.length = 0;
      head = 0;
      busy = false;
    }
  };
  return success({
    async start(): Promise<Result<void>> {
      if (started) return success(undefined);
      started = true;
      const signal = lifecycleStarted.capture(undefined);
      if (!signal.ok) return signal;
      const entered = await stateEffects(
        queued.entry,
        { context, state: queued, phase: "entry", signal: signal.value, raise },
        {},
        false,
      );
      return entered.ok ? success(undefined) : entered;
    },
    send(
      event: ControlEvent,
      _payload?: void,
      options?: SendOptions,
    ): Promise<Result<Outcome>> {
      return new Promise((resolve) => {
        queue.push({
          event,
          capture: options?.reportActions ?? false,
          resolve,
        });
        void drain();
      });
    },
    snapshot(): Result<{
      readonly state: State<Work>;
      readonly context: Readonly<Work>;
    }> {
      return busy
        ? fault("MACHINE_BUSY")
        : success({ state: current, context: { ...context } });
    },
    async stop(): Promise<Result<void>> {
      started = false;
      return success(undefined);
    },
  });
}
