/** Ten-state, forty-row job workflow. Routing uses object identity in both engines. */
import {
  state,
  stateAction,
  controlEvent,
  condition,
  guard,
  controlValue,
  controlAction,
  transitionTable,
  stateMachine,
  success,
  type State,
  type Result,
  type FsmError,
} from "../index.js";
import { compileGraph } from "../compiler/graph.js";
export interface Work {
  count: number;
  checksum: number;
}
export const advance = controlEvent("Advance"),
  retry = controlEvent("Retry"),
  pulse = controlEvent("Pulse"),
  cancel = controlEvent("Cancel");
const enter = stateAction<Work>("Record entry", ({ context }) => {
  context.checksum = (context.checksum + 17) % 65521;
  return success(undefined);
});
export const queued = state("Queued", { entry: [enter] }),
  validated = state("Validated", { entry: [enter] }),
  reserved = state("Reserved", { entry: [enter] }),
  prepared = state("Prepared", { entry: [enter] }),
  running = state("Running", { entry: [enter] }),
  checking = state("Checking", { entry: [enter] }),
  persisting = state("Persisting", { entry: [enter] }),
  notifying = state("Notifying", { entry: [enter] }),
  archiving = state("Archiving", { entry: [enter] }),
  complete = state("Complete", { entry: [enter] });
const states = [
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
] as const;
const count = controlValue<Work>("Count", "count"),
  record = controlAction("Record delivery", count.add(1));
const ready = condition<Work>("Nonnegative counter", ({ context }) =>
  success(context.count >= 0),
);
const permitted = guard<Work>("Checksum valid", ({ context }) =>
  success(context.checksum >= 0),
);
export function workflowTable() {
  // Each comparison has its own table/cache. Both share exactly the same objects.
  // prettier-ignore
  const table=transitionTable("Job pipeline",[
    // FROM        EVENT     CONDITION GUARD      TO           ACTIONS
    [queued    , advance, ready, permitted, validated , [record]],
    [queued    , retry  , ready, permitted, queued    , [record]],
    [queued    , pulse  , ready, permitted, null      , [record]],
    [queued    , cancel , ready, permitted, queued    , [record]],
    [validated , advance, ready, permitted, reserved  , [record]],
    [validated , retry  , ready, permitted, validated , [record]],
    [validated , pulse  , ready, permitted, null      , [record]],
    [validated , cancel , ready, permitted, queued    , [record]],
    [reserved  , advance, ready, permitted, prepared  , [record]],
    [reserved  , retry  , ready, permitted, reserved  , [record]],
    [reserved  , pulse  , ready, permitted, null      , [record]],
    [reserved  , cancel , ready, permitted, queued    , [record]],
    [prepared  , advance, ready, permitted, running   , [record]],
    [prepared  , retry  , ready, permitted, prepared  , [record]],
    [prepared  , pulse  , ready, permitted, null      , [record]],
    [prepared  , cancel , ready, permitted, queued    , [record]],
    [running   , advance, ready, permitted, checking  , [record]],
    [running   , retry  , ready, permitted, running   , [record]],
    [running   , pulse  , ready, permitted, null      , [record]],
    [running   , cancel , ready, permitted, queued    , [record]],
    [checking  , advance, ready, permitted, persisting, [record]],
    [checking  , retry  , ready, permitted, checking  , [record]],
    [checking  , pulse  , ready, permitted, null      , [record]],
    [checking  , cancel , ready, permitted, queued    , [record]],
    [persisting, advance, ready, permitted, notifying , [record]],
    [persisting, retry  , ready, permitted, persisting, [record]],
    [persisting, pulse  , ready, permitted, null      , [record]],
    [persisting, cancel , ready, permitted, queued    , [record]],
    [notifying , advance, ready, permitted, archiving , [record]],
    [notifying , retry  , ready, permitted, notifying , [record]],
    [notifying , pulse  , ready, permitted, null      , [record]],
    [notifying , cancel , ready, permitted, queued    , [record]],
    [archiving , advance, ready, permitted, complete  , [record]],
    [archiving , retry  , ready, permitted, archiving , [record]],
    [archiving , pulse  , ready, permitted, null      , [record]],
    [archiving , cancel , ready, permitted, queued    , [record]],
    [complete  , advance, ready, permitted, queued    , [record]],
    [complete  , retry  , ready, permitted, complete  , [record]],
    [complete  , pulse  , ready, permitted, null      , [record]],
    [complete  , cancel , ready, permitted, queued    , [record]],
  ]);
  return table;
}
export function workflow(useSwitch = false) {
  const table = workflowTable();
  const compiled = compileGraph(table, queued);
  if (!compiled.ok) return compiled;
  if (useSwitch) {
    // Benchmark-only seam into the internal graph; this is NOT a second client API.
    // Selection, Result validation, predicates, FIFO, effects, snapshots, and receipts
    // remain identical. Only Map(currentState.id) vs switch(currentState) differs.
    const rows = compiled.value.description.outgoing;
    const candidates = (at: State<Work>) =>
      rows.find((row) => row.state === at)!.candidates;
    const groups = states.map(candidates);
    compiled.value.candidates = (at) => {
      switch (at) {
        case queued:
          return groups[0]!;
        case validated:
          return groups[1]!;
        case reserved:
          return groups[2]!;
        case prepared:
          return groups[3]!;
        case running:
          return groups[4]!;
        case checking:
          return groups[5]!;
        case persisting:
          return groups[6]!;
        case notifying:
          return groups[7]!;
        case archiving:
          return groups[8]!;
        case complete:
          return groups[9]!;
        default:
          return [];
      }
    };
  }
  return stateMachine("Job pipeline", {
    initial: queued,
    table,
    context: { count: 0, checksum: 0 },
  });
}
export const workload = [
  advance,
  pulse,
  advance,
  retry,
  advance,
  pulse,
  advance,
  advance,
  advance,
  retry,
  advance,
  advance,
  advance,
  advance,
  cancel,
] as const;
