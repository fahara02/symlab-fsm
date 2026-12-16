/**
 * The machine most guarantee tests attack: two states, a counter, and an effect to vary.
 */
import {
  action,
  type ActionHandler,
  after,
  event,
  from,
  machine,
  manualClock,
  type OpenState,
  type ReceiptStore,
  type Scheduler,
  state,
  type StateMachine,
  type Step,
} from "../../index.js";
import { expectOk } from "../helpers.js";

/** The data of the two-state machine. */
export interface Count {
  count: number;
  extra?: unknown;
}

export const go = event("Go");
export const back = event("Back");
export const bump = event<{ by: number }>("Bump");

/** A two-state machine (A <-> B) with a counter. `effect` runs on A -> B; a timer leads back after 1 s. */
export function twoStates(
  settings: {
    effect?: ActionHandler<Count>;
    scheduler?: Scheduler;
    timeoutMs?: number;
    receipts?: ReceiptStore<Step<Count>>;
  } = {},
): { readonly pair: StateMachine<Count>; readonly stateA: OpenState<Count>; readonly stateB: OpenState<Count> } {
  const stateA = state<Count>("A");
  const stateB = state<Count>("B");
  const tick = after(1000, "Tick");
  const created = machine<Count>("Pair", {
    initial: stateA,
    context: { count: 0 },
    scheduler: settings.scheduler ?? manualClock(),
    timeoutMs: settings.timeoutMs,
    receipts: settings.receipts,
    transitions: [
      from(stateA)
        .on(go)
        .do(action<Count>("effect", settings.effect ?? (() => undefined)))
        .to(stateB),
      from(stateB).on(back).to(stateA),
      from(stateB).on(tick).to(stateA),
      from(stateA, stateB)
        .on(bump)
        .do(({ context, payload }) => {
          context.count += payload.by;
        }),
    ],
  });
  return { pair: expectOk(created), stateA, stateB };
}
