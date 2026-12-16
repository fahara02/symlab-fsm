# UML semantics and implementation profile

Research checked against OMG UML 2.5.1 and the primary sources below. This note
describes the object-based flat FSM in `definitions/`, `compiler/` and `runtime/`.
It is shared by Node and browser clients and does not claim complete UML or SCXML
conformance.

## Objects and the transition table

UML's label is `trigger [guard] / effect`; a guard is a Boolean constraint without
side effects. See [UML §§14.2.4.8 and 14.5.11.6](https://www.omg.org/spec/UML/2.5.1/PDF).

The library's source language is a typed six-column row:

```text
[State | State[], Event, Condition, Guard, State | null, TransitionAction[]]
```

Every column holds definition objects, not routing strings or arbitrary functions.
The compiler materializes a `Transition` object for each row. Names are labels;
immutable compiler IDs and validated object references establish identity.
State and transition actions have different roles and different callback scopes.
Application code may organize these objects in convenience maps; runtime binding
maps are keyed by the objects themselves.

`Condition` and `Guard` are separate objects with the same Boolean Result
contract. A definition may contain a literal Boolean, a callback, or the default
true predicate. Action objects may omit their handler. Optional callbacks do not
create a second table syntax or a string-name registry.

The extra condition is a library extension: UML does not require independent
applicability and guard objects. SCXML uses `cond` for a guard condition; see
[SCXML §3.5](https://www.w3.org/TR/scxml/#transition).

## Selection

UML enables transitions through active sources, matching triggers and true guards;
see [§14.2.3.9.2](https://www.omg.org/spec/UML/2.5.1/PDF). The implementation uses:

1. Capture one immutable `Signal` from an Event object and its typed payload.
2. Obtain the current State's outgoing candidate objects from the compiled index.
3. Ask **every** candidate `canExecute` about that same Signal. A transition
   checks event identity, then Condition, then Guard, with short-circuiting inside
   that candidate. A false predicate disables that row, not every other row.
4. Remember the first enabled candidate in table order, but finish querying the
   current State's remaining candidates. A predicate error aborts selection before
   effects, including an error found after an earlier enabled candidate.
5. Execute exactly one selected candidate. If none is enabled, return a traced
   transition error Result without executing transition effects.

UML's hierarchy defines a partial priority order, not a universal sibling order;
see [§14.2.3.9.4](https://www.omg.org/spec/UML/2.5.1/PDF). Querying all outgoing
objects, selecting the first enabled table row, and aborting on any predicate
error are explicit runtime policies. SCXML's document-order selection is a useful
comparison, not a claim of language compatibility:
[SCXML §3.13](https://www.w3.org/TR/scxml/#SelectingTransitions).

Predicates must be observational. Their readonly context view cannot prove
purity, prevent mutation of nested captured objects, or prevent a callback from
performing external I/O. Such effects violate the predicate contract even when
the type checker accepts them.

## Lifecycle and reactions

UML specifies one event-processing step at a time, exit/effect/entry order, and a
target becoming active before its entry behavior. Initialization enters an
initial configuration. See
[UML §§14.2.3.9.1, 14.2.3.9.6 and 14.2.3.4.5](https://www.omg.org/spec/UML/2.5.1/PDF).

Creation validates and compiles definitions without invoking application handlers.
`start()` activates the configured initial State and runs its entry actions.
For an external row, execution cancels the source activation's timers, awaits
source exit, awaits ordered transition actions, makes the target internally
current, then awaits target entry. Completed state is synchronized and observers
are notified before another event step is dispatched.

A target of `null` denotes an internal transition: effects execute without exit
or entry. A non-null target equal to the source is an external self-transition and
runs both hooks. This matches the internal/external distinction in
[UML §14.2.3.8.1](https://www.omg.org/spec/UML/2.5.1/PDF).

### StateEvent profile

A `stateEvent` is a state-owned reaction object containing an Event and
StateActions. Compilation appends it after that State's explicit table rows.
Its `canExecute` matches event identity; its actions run in phase `event` without
exit/re-entry. It is a selectable alternative, not an extra callback that always
runs alongside an enabled table transition.

This reaction shorthand and its priority are library choices. It is not UML
`doActivity`, a second parallel region, or a completion transition. A regular
internal table row should be used when the reaction requires explicit Condition
and Guard objects. All candidates still see the identical Signal before one is
selected.

Final states have no entry/exit behavior or outgoing transitions under
[UML §14.5.2.5](https://www.omg.org/spec/UML/2.5.1/PDF). Compilation additionally
rejects state-owned reactions and timed events on a final State. Completion
effects belong to the incoming transition.

## Effects and Results

Action Results describe external work; they are never eligibility predicates.
An exit, transition-action, entry or reaction action can return a domain error
without disabling the chosen row, selecting another row, faulting the FSM or
preventing subsequent actions. Optional reports preserve the action object,
phase, Result and resulting state. No automatic compensation, rollback or retry
of external effects occurs. This failure policy is an application profile, not a
UML guarantee about failed database or device operations.

The public protocol is `Result<T, E>`, with `ok`, `value`, `error` and a separate
library-owned `trace`. On success `error` is null; on failure `value` is null.
Application error types extend `ErrorInfo`; their codes and values are retained,
rather than translated into the closed set of library `FsmError` codes. Predicate
handlers return Boolean Results; action handlers return value Results.
Thrown or rejected callbacks become typed library failures without arbitrary
exception text. Invalid Result envelopes are reported as boundary errors.

An error during predicate selection returns before transition effects; an action
error remains an action report. Therefore an operation's successful transition
Result is not evidence that every external effect succeeded. Request reports
when the caller needs to reconcile those outcomes.

## Timers and synchronization

Timed `controlEvent` objects belong to a State's `events` list. One-shot `afterMs`
and periodic `everyMs` scheduling arm after entry reaches its stable wait point.
A due event enters the normal FIFO and transition-selection path. UML describes
relative TimeEvents and their wait-point start in
[§13.3.3.4](https://www.omg.org/spec/UML/2.5.1/PDF); this library's millisecond
adapter is a limited executable profile.

Exit cancels that activation's timers. Activation generations also invalidate
already queued callbacks, including exit and return to the same State. Periodic
scheduling resumes after the preceding delivery finishes; it is not a promise of
fixed-rate real-time execution. The default adapter uses standard host timers and
exposes no Node/browser timer-handle type. Hosts may delay callbacks; Node makes
no exact timing guarantee:
[Node timers](https://nodejs.org/api/timers.html#scheduling-timers).

A `SyncLink` delivers completed source snapshots as its `SyncEvent` and arranges
target startup. The payload carries source identity, State, copied context and
revision. `syncCondition` tests the declared source-state identity. Source/event
revision bookkeeping suppresses repeated or stale deliveries. Links must be
acyclic; target failure is reported without rewinding the completed source.
This is a library coordination protocol, not UML orthogonal regions or a
transaction spanning two machines.

## JavaScript atomicity and compile-time limits

A FIFO consumer serializes events, timers, raised events and binding-map updates.
Public `snapshot()` reports `MACHINE_BUSY` during a macrostep rather than exposing
partial state; the internal target is active before entry. A handler uses its
scope's queued `raise()` instead of awaiting a nested `send()` on its own machine,
which would wait behind the still-running handler.

These guarantees apply to operations submitted through that machine. Awaited
handlers yield to unrelated JavaScript tasks. A callback can retain and later
misuse its context reference; other workers/processes and external devices are
not locked by the queue. Neither TypeScript readonly declarations nor frozen
snapshot envelopes form a transaction, security boundary or cross-process mutex.

TypeScript checks object roles and tuple columns in typed source. Runtime graph
validation checks references, IDs, roles, final-state constraints and bindings
before handlers run. Neither stage proves application callback behavior,
side-effect freedom, authorization, reachability of every dynamic branch, or
success of external I/O. Untyped JavaScript, unsafe assertions and hostile
adapter behavior still require runtime validation and domain policy.

The build compiler reserves definition IDs under a shared manifest lock and
emits literal IDs; runtime instances use a distinct allocation namespace within
their JavaScript realm/session. Worker globals and separate processes do not
share that runtime counter. Uniqueness depends on the configured identity
authority: separate or rewound manifests cannot safely be combined, and
development allocation is not a durable global identity guarantee. ID allocation
does not prove FSM semantics.

Result-based exception containment covers ordinary catchable callback/adapter
failures. It cannot turn out-of-memory termination, a killed process, abrupt host
shutdown or an unavailable event loop into a returned Result. An unfinished
Promise is not a durable receipt. Host/process failures require external
recovery and persistence.

## Lookup, durability and benchmarks

The compiled index is `current State ID -> outgoing candidates`. If the whole
graph has `T` transitions and the current State owns `d` candidates, dispatch
queries `d`, not all `T`. It does **not** use the earlier state/event bucket
shortcut: every current-State candidate must consume the same Signal. Predicate
callbacks and action execution add their own costs. Source-State lists expand
into alternative source entries; they do not introduce simultaneous regions.

The local receipt store claims a key before execution, joins/replays a matching
fingerprint, retains failed outcomes, rejects conflicting data and refuses new
keys at capacity without silent eviction. Its scope is local to the configured
store. A durable ReceiptStore adapter must atomically claim and persist outcomes
across its own failure boundaries. Receipt replay alone cannot make external I/O
exactly once. Domain stores retain authority; use compare-and-set writes,
transactions/outboxes and idempotent effects where required.

The benchmark helper measures a caller-supplied scenario using a monotonic
high-resolution duration clock, separately configurable warm-up and measured
iterations, and setup outside the timed interval. Clock principles are defined
in [W3C High Resolution Time Level 2 §6](https://www.w3.org/TR/2019/REC-hr-time-2-20191121/#sec-monotonic-clock);
[Node performance APIs](https://nodejs.org/api/perf_hooks.html#performancenow)
provide a corresponding host implementation. Tests may inject a clock instead
of asserting machine-specific timing thresholds.

Ten-state switch comparisons must match event sequences, predicates, action
counts and observable results. Distinguish graph construction from dispatch and
small out-degree from dense current-state candidate sets. Async queueing, payload
copying and Result validation cannot be omitted from one side without naming the
comparison's limits. Record runtime/OS and sample counts; tiny-sample percentiles
are descriptive rather than reliable tail estimates.

A local microbenchmark does not establish production throughput or durable
correctness. Representative workloads matter beyond synthetic scores, as
explained by the [V8 team's performance methodology](https://v8.dev/blog/real-world-performance).
The two-machine microwave example illustrates flat control/display coordination;
it is not a hardware safety controller.

## Scope and sources

Supported scope is flat named objects, typed Signal delivery, predicates/effects,
entry/exit, internal/external/self transitions, state reactions, terminal states,
host timers and explicit sync links. Composite/orthogonal regions, history,
submachines, choice/fork/join pseudostates, deferred events, completion cascades,
`doActivity` and protocol state machines require additional semantics and are not
inferred from this interface.

- [OMG UML 2.5.1 publication record](https://www.omg.org/spec/UML/2.5.1/About-UML)
  and [normative PDF](https://www.omg.org/spec/UML/2.5.1/PDF), inspected chapters 13–14.
- [W3C SCXML Recommendation](https://www.w3.org/TR/scxml/), §§3.5, 3.13 and Appendix D.
- [W3C High Resolution Time Level 2](https://www.w3.org/TR/2019/REC-hr-time-2-20191121/), §6.
- [Node performance APIs](https://nodejs.org/api/perf_hooks.html) and
  [timers](https://nodejs.org/api/timers.html).
- [V8 performance methodology](https://v8.dev/blog/real-world-performance).
