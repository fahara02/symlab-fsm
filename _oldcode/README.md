# Shared FSM

A flat TypeScript FSM for **Node servers and browsers**, with zero runtime package
dependencies. Application code defines named objects, state behavior, a readable
table and configuration. The library handles validation, current-state routing,
FIFO delivery, timers, synchronization, receipts and Result tracing.

The host adapters are examples, not dependencies of the engine:

- [Microwave model](example/microwave.ts): three control states and a separate
  lamp/digits FSM, with no DOM, audio, process or networking dependency.
- [Node adapter](example/node.ts): runs that same model using native timers.
- [Browser adapter](example/main.ts): renders hardware outputs in HTML/CSS.
- [UML research](docs/uml-research.md): official sources and explicit policies.

## One client API

Import lowercase factories from `index.js`. Definition classes are exported as
types only. Rows contain objects; names are diagnostic labels, never routing keys.

```ts
import {
  state,
  controlEvent,
  condition,
  guard,
  transitionTable,
  stateMachine,
} from "./index.js";

interface Job {
  attempts: number;
}
const begin = controlEvent("Begin");
const reset = controlEvent("Reset");
const idle = state<Job>("Idle");
const running = state<Job>("Running");
const ready = condition<Job>("Ready");
const allowed = guard<Job>("Allowed");

// prettier-ignore
const table = transitionTable("Job", [
  // FROM    EVENT  CONDITION GUARD    TO       TRANSITION ACTIONS
  [idle,     begin, ready,    allowed, running, []],
  [running,  reset, ready,    allowed, idle,    []],
]);

const created = stateMachine("Worker", {
  initial: idle,
  table,
  context: { attempts: 0 },
});
if (!created.ok) return created;
const started = await created.value.start();
if (!started.ok) return started;
return created.value.send(begin);
```

Each row is exactly `[from, event, condition, guard, to, actions]`.
`from` accepts a State or a readonly State list; `to: null` means an internal
transition. The library creates one named Transition object per row. There is no
per-row constructor, JSON alternative or string registry.

State actions and transition actions are different nominal types. A Condition
cannot occupy the Guard column, nor a Guard the Condition column. TypeScript
rejects those mistakes; machine creation also validates JavaScript input.

## Selection and lifecycle

```text
event object + immutable payload
             |
             v
            FIFO -> outgoing[current State ID] -> EACH canExecute(same Signal)
                                                       |
                                           event identity -> condition -> guard
                                                       |
                                           first enabled row in table order
                                                       |
                                     exit -> transition effects -> activate -> entry
                                                       |
                                         completed snapshot -> sync -> observers
```

Only the current state's outgoing objects are queried: O(d), where d is its
outgoing candidate count. All candidates see the same immutable Signal. False
conditions/guards disable their own row and allow later rows. A predicate error
aborts selection before effects, even when an earlier candidate was enabled.
Predicates must be pure; the engine does not infer their intent from source text.

Exactly one row executes. External self-transitions run exit/entry. Internal
transitions and state-event reactions avoid reentry. `start()` enters the initial
state. Final states cannot have entry/exit/event behaviors or outgoing rows.
Stopped machines are terminal; create a new instance for a new lifecycle.

## State behavior, context and bindings

```ts
const heaterOn = stateAction("Heater on", hardware.heaterOn);
const heaterOff = stateAction("Heater off", hardware.heaterOff);
const second = controlEvent("Second", { everyMs: 1000 });
const cooking = state("Cooking", {
  entry: [heaterOn],
  exit: [heaterOff],
  events: [second],
});
const startSound = transitionAction("Start sound", hardware.startSound);
const refresh = stateEvent("Refresh digits", displayUpdate, [showDigits]);
```

State entry/exit/event effects receive StateScope. Transition effects receive
TransitionScope, including from/to/transition. Optional handlers default to no-op
actions or true predicates. Timed ControlEvents support `afterMs` or `everyMs`.
StateEvent declares an event reaction without inventing another state.

`controlValue<Context>(name, key)` provides `add`, `subtract`, `set`, `cycle`,
`greaterThan`, `equals` and `atMost`. These are library operations, not repeated
application event/action subclasses.

Applications may bind handlers on creation or replace them through FIFO methods:
`setStateActions`, `setActions`, `setConditions`, `setGuards`. Maps use actual
definition objects as keys. Objects may be grouped in ordinary named collections.

The engine owns a copy of plain-data context. Snapshots and payloads are deeply
immutable copies. Accessors, cycles, sparse arrays, nested undefined, nonfinite
numbers and class instances are rejected. Unit events may omit their root payload.
Application actions receive mutable context; predicates receive a readonly view.

## Universal Result, extensible errors

```ts
interface StorageError extends ErrorInfo {
  readonly code: "STORAGE_OFFLINE";
  readonly retryAfterMs: number;
}
const unavailable: Result<string, StorageError> = failure({
  code: "STORAGE_OFFLINE",
  message: "Storage is offline",
  retryAfterMs: 1000,
});

type Result<T, E extends ErrorInfo = FsmError> =
  | { ok: true; value: T; error: null; trace: readonly ErrorFrame[] }
  | { ok: false; value: null; error: E; trace: readonly ErrorFrame[] };
```

Instantiate behavior and machines with `<Context, StorageError>` when needed.
Their operational errors are `StorageError | FsmError`. Custom codes and payloads
retain their type and original error object. Trace frames are carried separately
on the Result envelope, adding phase/state/event/action/definition ID information.
There is no catch-all public unknown error payload.

Every async library operation returns `Promise<Result<...>>`. Handlers return a
Result or Promise of Result. Returned envelopes are validated, including dense
trace frames; successful predicate values must be booleans. Thrown/rejected client
callbacks become `CALLBACK_THROWN`. The core contains no throw statements.

Action failure belongs to that action. The permitted transition continues through
remaining effects and entry; it does not retry, roll back or choose another row.
Use `send(event, payload, { reportActions: true })` or `start(true)` for action
Results. Automatically started/stopped targets retain their lifecycle reports in
`Lifecycle.links`. Timer-adapter failures are explicit `runtime` diagnostics on
completed Dispatch/Lifecycle results; `snapshot().lastError` also records them.

An external effect can partly succeed before failing. TypeScript cannot guarantee
handler correctness, pure predicates, memory allocation or survival of process
termination. These limits cannot be converted into compile-time guarantees.

## Concurrency and synchronization

One consumer serializes external events, raised events, timer events, handler
changes and sync lifecycle ownership. No macrosteps interleave. `snapshot()` and
listener registration/removal return `MACHINE_BUSY` during a step. Subscribe at
startup. Never await a nested `send()` to the same machine from an action: use
`scope.raise(event, payload)` to enqueue it after the current step.

Timers arm after entry, cancel on exit, and carry an activation generation. Stale
callbacks cannot mutate a later activation. Periodic events rearm after completion
without reentering their owning state. Scheduler failures never masquerade as an
action failure. A later periodic rearm failure is recorded in `lastError`.

```text
controller completion -> SyncLink -> immutable SyncEvent -> target FIFO
                                            |
                                  copy context, check revision
                                            |
                                  target's own transition table
```

`syncLink(name, event, target)` starts the target and sends the initial snapshot,
then every accepted source completion. `syncCondition` compares source State IDs
from the actual State objects. Revisions, ordering and duplicate suppression are
library work. Links must be acyclic; failed target work is reported without
rewinding the completed source. Shared targets stop only after their final
automatic owner releases them; manually started targets retain their lifecycle.

The queue protects one JavaScript instance. Worker threads, Node processes,
replicas, databases and external devices need their own transaction authority.
No DOM or Node handles appear in public core contracts. A Scheduler adapter can
replace native `globalThis.setTimeout`/`clearTimeout` on either host.

## Idempotency and durability

```ts
await machine.send(begin, undefined, { key: requestKey });
```

Same key/event/canonical payload joins or replays once; changed data returns
`IDEMPOTENCY_CONFLICT`. Replay never rewinds current state or repeats effects.
Receipt capacity exhaustion is explicit; no silent eviction occurs. Configure a
capacity appropriate to the process lifecycle.

The default receipt store is local to the machine. Supply `receipts` and an
explicit `receiptScope` for a durable adapter. It must atomically claim commands,
retain uncertain outcomes, and restore object references using the compiled
definition graph. A cached Result cannot by itself provide exactly-once device or
database I/O. Use durable domain keys, not runtime instance IDs, for stored scope.

## Compiler and identity boundaries

There are two distinct preparation steps:

1. The **build adapter** parses factory calls, exclusively locks `compiler/ids.json`,
   allocates monotonic bigint IDs and emits literals for declarations and raw rows.
   It supports named, namespace and direct barrel reexports. Build dependencies
   are esbuild and Babel's parser/lexical traversal; neither enters the runtime bundle.
2. **Machine creation** reflects explicit kinds/IDs/references, validates behavior,
   materializes Transition objects and builds the outgoing index once. The cache
   is derived immutable graph data, never domain state. Dynamic handlers are not
   evaluated during preparation. Tables are not scanned globally on dispatch.

The build adapter is not a TypeScript typechecker; run `tsc` first. It requires
literal six-column row arrays. Native reflection reads explicit metadata; it does
not evaluate function source, infer semantics from names or use eval.

Even IDs >= 4 belong to persisted compiler declaration sites. IDs 1/2 are reserved
lifecycle events. Odd IDs belong to runtime instances/development definitions.
Repeated server factories cannot receive an unbounded set of object IDs at build
time: later instances use a process-wide monotonic odd counter. Their identity is
unique within that realm, **not persistent or globally unique across processes**.
Deliveries reuse definitions and allocate no new definition IDs.

The manifest is the compiler uniqueness authority. Share it across related builds;
never rewind/reset it while retaining artifacts. Failed builds retire allocated
numbers. Concurrent builds return `COMPILER_BUSY`; a stale lock requires operator
inspection rather than automatic theft. Independent manifests are independent
authorities, not a distributed uniqueness guarantee. Source edits can allocate
new declaration IDs; they are not domain/business identifiers.

## Run and verify

From the repository root:

```powershell
# Node, no browser globals or DOM
node --import tsx backend/med_node/src/shared/fsm/example/node.ts

# Install the optional, isolated build tools (not runtime dependencies)
npm --prefix backend/med_node/src/shared/fsm/compiler ci

# Standalone HTML/CSS example: then open example/index.html
node backend/med_node/src/shared/fsm/example/build.mjs

# Same compiler, Node target
node backend/med_node/src/shared/fsm/compiler/build.mjs backend/med_node/src/shared/fsm/example/node.ts output/fsm-node.mjs node

# Actual ten-state comparison; raw measurements are retained
node --import tsx backend/med_node/src/shared/fsm/benchmarks/compare.ts output/fsm-benchmark.json
```

Node tests cover RTC ordering, concurrent dispatch, configuration changes, native
timers, stale callbacks, sync ownership races, action/domain errors, malformed
Results, object identity, receipt conflicts and the microwave door policy. Compile
`type-contract.test.ts` with strict tsc to verify rejected column/payload types.
`compiler/build.test.mjs` exercises real bundles, manifest persistence and locking.

## Measured performance

The workload has ten states, forty rows, four outgoing candidates per state,
conditions, guards, context effects and state entry actions. Three measurements:

- indexed routing with the complete asynchronous engine;
- object switch routing with that same engine, isolating routing cost;
- an [independent switch implementation](benchmarks/switch.ts), supporting this
  workload's FIFO/predicates/effects but omitting unused general-library features.

State, context and ordered action parity is checked over 300 deliveries first.
Measurements use warmup, rotating case order, nine batches of 10,000 deliveries,
and 2,000 individually timed deliveries. Batch-average percentiles are labelled
separately from individual latency; the latter includes clock overhead.

[Before](benchmarks/before.json) and [after](benchmarks/after.json) retain actual
Node v24.14.0 / Windows x64 / Intel Core 5 210H results. The original indexed median
was 3.534 µs per dispatch; the final run is recorded in `after.json`. Immutable
shared boolean/unit Results remove common allocations and validation work while
untrusted callback outputs retain full checks. A WeakSet-based experiment regressed
performance and was removed. Switch routing is comparable; the narrower standalone
switch is faster. No claim is made that a general FSM inherently beats a switch.

## Source layout

| Directory/file       | Responsibility                                                           |
| -------------------- | ------------------------------------------------------------------------ |
| `definitions/`       | Named object types, handlers, six-column language and control operations |
| `compiler/graph.ts`  | Reflection, validation, immutable graph/index preparation                |
| `compiler/build.mjs` | Optional Node build tooling and persistent declaration IDs               |
| `runtime/`           | FIFO engine, effects, scheduler contracts and receipts                   |
| `result.ts`          | Universal Result, domain error preservation and trace validation         |
| `benchmark.ts`       | Result-returning scenario measurement with an injectable clock           |
| `example/`           | Shared model plus separate Node/browser hardware adapters                |
| `benchmarks/`        | Ten-state fixture, independent switch, parity and measured evidence      |

The table compiler is a small language boundary; commands and named behavior
objects keep routing separate from effects. Scheduler/receipt/hardware ports keep
host and persistence choices outside the engine. This is a flat FSM, not a full
UML statechart interpreter: composite/orthogonal states, history and submachines
are intentionally outside its scope.
