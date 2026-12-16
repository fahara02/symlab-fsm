# UML semantics: what this library follows, and what it decides

This note maps UML state machine concepts onto the library and says, for each
choice UML leaves open, which way the library goes. References are to the OMG
Unified Modeling Language 2.5.1 specification (formal/17-12-05,
<https://www.omg.org/spec/UML/2.5.1/PDF>), clause 14 (State Machines) and 13
(Common Behavior), and, for comparison only, to W3C SCXML
(<https://www.w3.org/TR/scxml/>).

The library implements **flat** state machines: one region, no composite states,
no history, no orthogonal regions. Two cooperating machines (a follower) cover
many cases that would otherwise need regions.

## Concepts

| UML concept                       | Where in UML 2.5.1       | In this library                                         |
| --------------------------------- | ------------------------ | ------------------------------------------------------- |
| State, entry and exit behaviour   | §14.2.3.4                | `state(name, { entry, exit })`                          |
| Final state                       | §14.5.2.5                | `finalState(name)`: the machine ends there              |
| Transition label                  | §14.2.4.8, §14.5.11.6    | `from(s).on(e).when(g).do(a).to(t)`                     |
| Guard (a Boolean constraint)      | §14.5.11.6               | `guard(name, test)`, or any function returning boolean  |
| Effect behaviour                  | §14.2.3.8                | `action(name, run)`, or any function                    |
| Internal vs external transition   | §14.2.3.8.1              | no `.to(...)` = internal; `.to(itself)` = external self |
| Signal event                      | §13.3.3                  | `event(name)`, `event<Payload>(name)`                   |
| Relative time event               | §13.3.3.4                | `after(ms)`, `every(ms)`                                |
| Run-to-completion step            | §14.2.3.9.1              | the machine's queue (runtime/engine/queue.ts)           |
| Enabled transitions               | §14.2.3.9.2              | runtime/engine/select.ts                                |
| Firing order: exit, effect, entry | §14.2.3.9.6, §14.2.3.4.5 | runtime/engine/machine.ts `#fire` and `#move`           |

## Decisions where UML leaves a choice

**Which enabled transition fires.** UML defines priority through the state
hierarchy (§14.2.3.9.4) and leaves the choice among transitions of the same
priority open. This library is flat, so all transitions out of the current state
have the same priority; it takes **the first enabled rule in the order the rules
were written**. Behaviour is therefore reproducible. (SCXML also uses document
order, §3.13.)

**When guards are asked.** Guards of the rules for the current state and event
are asked in written order and selection stops at the first yes. A guard may be
asked even if its rule does not fire, so guards must only look. UML requires
guards to be free of side effects (§14.5.11.6); this library enforces it as far
as JavaScript allows: guards receive frozen data, so a guard that tries to
change it fails instead (HANDLER_THREW; writing to frozen data throws in
strict-mode code, which every ES module and class is).

**A guard that fails.** If a guard throws or answers something other than a
boolean, selection stops and the event is refused. Nothing has run.

**An action that fails.** UML does not say what happens when a behaviour fails
at run time. Here: the step **completes** (the transition is not halted), the
failure is listed in `step.failures`, and that action's changes to the machine's
data are **undone**, because each action works on its own draft of the data
(runtime/engine/work.ts). Effects outside the machine (a beep, a database write)
cannot be undone by a library; they are reported, never retried.

**Internal and external self-transitions.** UML distinguishes them
(§14.2.3.8.1): an internal transition runs its effect without exit or entry; an
external self-transition exits and re-enters the state. Here, a rule without
`.to(...)` is internal (its state's time events keep running); `.to(itself)` is
external (its time events restart).

**Final states.** UML gives a final state no behaviour of its own (no entry, no
exit) and no outgoing transitions (§14.5.2.5). Here `finalState(name)` takes a
name only: work done on finishing belongs to the transition that leads into it,
as an effect. A transition out of one is a **compile error** (`from()` accepts
only open states) as well as a definition error at run time.

**Time events.** UML's relative time event fires a duration after the state is
entered (§13.3.3.4). Here a time event is armed on entry and cancelled on exit.
Each visit to a state is numbered; a firing that belongs to an earlier visit is
ignored, even if the machine has left and come back. `every(ms)` is aimed at entry + n × period and
re-armed the moment its clock fires (not when its step runs), so late ticks do not
add up. Beats missed while the computer slept give one tick, not a burst. Each firing is one event occurrence with its own
step; while a tick's step waits in the queue, further firings are counted rather
than queued, so a slow step delays ticks but never makes a backlog that grows in
memory. Delays are milliseconds on the machine's `Scheduler`; the real clock is
`setTimeout`, which promises no exact timing.

**Run to completion.** One step at a time (§14.2.3.9.1). Events sent during a
step wait in the queue; an action can `raise()` an event, which runs after the
current step. The snapshot changes only when a step completes (or `stop()` records
the new status), so no observer ever sees a step half done.

## Library additions (not UML)

- **Followers.** A follower mirrors another machine's state through declared
  pairs, and copies its data after each step. It may have rules of its own; the
  next step it follows wins. This is a coordination pattern between two
  machines, not UML orthogonal regions, and not a transaction across both.
- **Keyed requests.** `send(event, payload, { key })` runs a request at most
  once (runtime/receipts/once.ts). A refused request is not remembered, so it
  can be tried again.
- **Timeouts.** A guard or action that does not finish within `timeoutMs` is a
  failure, so one stuck call cannot stop the machine.
- **Plain data.** The machine's data and payloads must be plain data
  (core/data/plain.ts), so they can be copied, frozen, fingerprinted and stored.

## Limits

- Flat machines only: no composite states, history, regions, deferred events,
  entry/exit points or completion transitions.
- One JavaScript process: the queue orders the work of one machine. Several
  processes need a shared `ReceiptStore` (atomic claims) and their own
  coordination.
- TypeScript checks what it can see (payload types, final states, positive delay
  literals, guards that answer booleans). It cannot prove a handler pure, an
  effect successful, or every state reachable.
- A killed process, an out-of-memory crash or a host shutdown cannot be turned
  into a Result. Durable outcomes need durable storage outside the library.
