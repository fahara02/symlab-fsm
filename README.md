<p align="center">
  <img src="assets/logo.png" alt="Symlab FSM" width="240" />
</p>

<h1 align="center">Symlab FSM</h1>

<p align="center">
  <strong>State machines, the UML way.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fhr-den/symlab-fsm"><img src="https://img.shields.io/npm/v/@fhr-den/symlab-fsm?style=for-the-badge&color=0bb5e0" alt="npm version" /></a>
  <a href="https://fahara02.github.io/symlab-fsm/"><img src="https://img.shields.io/badge/demo-live-0f2f56?style=for-the-badge&logo=githubpages&logoColor=white" alt="Live microwave lab" /></a>
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-0f2f56?style=for-the-badge" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/guarantees-6%20attack--tested-0bb5e0?style=for-the-badge" alt="Six attack-tested guarantees" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f2f56?style=for-the-badge" alt="MIT license" /></a>
</p>

> [!TIP]
> **New here?** Open the [live microwave lab](https://fahara02.github.io/symlab-fsm/) first: press a button, watch the
> machine decide, and see the fired UML rule turn green.

## Quick start

### 1. Install

```sh
npm install @fhr-den/symlab-fsm
```

### 2. Open the live lab or build your first machine

- Try the [microwave lab](https://fahara02.github.io/symlab-fsm/) in your browser.
- Follow [Your first machine](#1-your-first-machine) below for a complete first model.

A small, dependency-free TypeScript library for **flat UML state machines**, in Node and in the browser.
You write the model the way a UML diagram reads; the library runs it, checks it, and draws it back for you.

```ts
from(idle).on(start).when(seconds.above(0)).do(startBeep).to(cooking);
//   source    trigger     [guard]            / effect        target
```

- **Readable models.** One line per rule, in UML order. Plain functions are actions and guards.
- **Six guarantees, tested by attack.** Nothing throws, it always keeps working, action faults don't halt a
  transition, refused events and failed actions leave the data as it was, keyed requests run once, and every step
  runs to completion.
- **Checked while you type.** TypeScript enforces final states, positive delays, payload types, and guards that
  see read-only data.
- **Fast and lean.** About 3 µs per event and 6 KB per machine; at least as fast as the library it replaced.
- **Explains itself.** `describe()` gives the structure; `toMermaid` and `toTable` turn it into a diagram and a table.
- **Zero runtime dependencies.** The engine never touches the DOM, Node handles or the network.

## 🎛️ See it live

<a href="https://fahara02.github.io/symlab-fsm/">
  <img src="assets/lab-preview.jpg" alt="State Machine Lab — live microwave oven, controller and display UML diagrams, fired rules and explanation" width="100%" />
</a>

<p align="center"><sub><strong><a href="https://fahara02.github.io/symlab-fsm/">Open the State Machine Lab ↗</a></strong> — a live microwave oven driven by two machines, with diagrams, rules and decisions drawn in the browser.</sub></p>

## Contents

1. [Your first machine](#1-your-first-machine)
2. [The vocabulary: UML and this library](#2-the-vocabulary-uml-and-this-library)
3. [The six guarantees](#3-the-six-guarantees)
4. [How a step runs](#4-how-a-step-runs)
5. [Errors, failures and timeouts](#5-errors-failures-and-timeouts)
6. [Time](#6-time)
7. [One machine following another](#7-one-machine-following-another)
8. [Requests that are safe to repeat](#8-requests-that-are-safe-to-repeat)
9. [What TypeScript checks for you](#9-what-typescript-checks-for-you)
10. [Seeing the machine](#10-seeing-the-machine)
11. [Testing a machine](#11-testing-a-machine)
12. [The examples and the lab](#12-the-examples-and-the-lab)
13. [Quality tools, speed and memory](#13-quality-tools-speed-and-memory)
14. [Design decisions and limits](#14-design-decisions-and-limits)
15. [How the code is organised](#15-how-the-code-is-organised)
16. [Where else to look](#16-where-else-to-look)
17. [Versioning and support](#17-versioning-and-support)

## 1. Your first machine

A door that can be opened, closed and locked:

```ts
import { event, from, guard, machine, state } from "@fhr-den/symlab-fsm";

interface Door {
  locked: boolean;
}

const open = event("Open");
const close = event("Close");
const lock = event("Lock");

const closed = state<Door>("Closed");
const opened = state<Door>("Open");
const unlocked = guard<Door>("unlocked", ({ context }) => !context.locked);

const door = machine<Door>("Door", {
  initial: closed,
  context: { locked: false },
  transitions: [
    from(closed).on(open).when(unlocked).to(opened),
    from(opened).on(close).to(closed),
    from(closed)
      .on(lock)
      .do(({ context }) => void (context.locked = true)),
  ],
});
if (!door.ok) throw new Error(door.error.message); // a definition mistake, listed in full

await door.value.start();
await door.value.send(lock);
const tried = await door.value.send(open);
if (!tried.ok) console.log(tried.error.message); // "Open" was refused in "Closed": "unlocked" said no.
```

That is the whole pattern: **events** say what can happen, **states** say where the machine can be, and each
**transition** (we also call it a rule) says what happens when an event arrives in a state.

## 2. The vocabulary: UML and this library

| UML                                       | This library                                                |
| ----------------------------------------- | ----------------------------------------------------------- |
| state, with `entry /` and `exit /`        | `state("Cooking", { entry: heaterOn, exit: heaterOff })`    |
| final state                               | `finalState("Done")`: the machine ends there; no behaviour  |
| signal event                              | `event("Start")`, or with data: `event<Order>("Paid")`      |
| time event                                | `after(5000)` once, `every(1000)` repeatedly                |
| guard `[ ... ]`                           | `guard("name", test)`, `not(guard)`, or any `() => boolean` |
| effect `/ ...`                            | any function, or `action("name", run)`; `actions(hardware)` |
| transition `source --e [g] / a--> target` | `from(source).on(e).when(g).do(a).to(target)`               |
| internal transition (no exit, no entry)   | the same rule without `.to(...)`                            |
| self-transition (exit, then entry)        | `.to(itself)`                                               |
| one rule from several states              | `from(idle, doorOpen).on(stop)`                             |

**Names.** Diagrams, logs and errors use names. A plain function is named after itself (`heaterOn` becomes
"heater on"), and `actions(hardware)` names a whole object of handlers after its keys.

**Numbers in the context.** `field<Oven>("seconds")` gives ready-named actions and guards: `add`, `subtract`,
`set`, `cycle`, `above`, `atMost`, `equals`. They read in a diagram as `seconds + 30` or `[seconds > 0]`.

## 3. The six guarantees

Every Symlab library keeps the same six guarantees. Each guarantee has its own attack-test file in
[tests/guarantees/](tests/guarantees): the attacks of every review, kept so they can never come back.

| Guarantee                    | Promise                                                                                                                         | How FSM keeps it                                                                                | Tests                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------- |
| **Nothing throws**           | A failure is reported through the library's typed error/result channel; an unexpected fault never escapes as an uncaught crash. | every operation returns a `Result`, whatever the clock, the store, a handler or the caller does | `nothing-throws.test.ts`          |
| **Always keeps working**     | After any contained fault the next operation runs normally; pending work is not stranded and nothing waits for ever.            | after any fault the next event runs normally; `timeoutMs` bounds waits                          | `keeps-working.test.ts`           |
| **Action faults don't halt** | A failing action, listener or callback is reported, and the surrounding step, stream or cleanup still completes.                | a failing exit, effect or entry action is listed in `step.failures`; the transition completes   | `action-faults-dont-halt.test.ts` |
| **Atomic**                   | Refused or failed work changes nothing shared and never exposes a half-finished result.                                         | a refused event changes nothing; a failed action's changes to the data are undone               | `atomic.test.ts`                  |
| **Idempotent**               | Repeating a request, flush, stop or cleanup has the same effect as doing it once; safe-to-repeat work runs once.                | a keyed request runs at most once, even across copies of a machine that share one store         | `idempotent.test.ts`              |
| **One step at a time**       | Operations run in order and complete before the next starts; snapshots never show half a step.                                  | events queue and run to completion; the snapshot never shows a step half done                   | `one-step-at-a-time.test.ts`      |

## 4. How a step runs

Every request (start, stop, an event, a step of a followed machine) joins one queue and runs to completion:

```mermaid
flowchart LR
  E["event"] --> C["checked"]
  C --> Q["queue"]
  Q --> R["choose rule"]
  R --> X["exit"]
  X --> F["effects"]
  F --> N["entry"]
  N --> T["time events"]
  T --> D["record step"]
  D --> L["followers & listeners"]
```

```text
event ──► checked ──► queue ──► choose the rule ──► exit ──► effects ──► entry ──►
          (plain data,          (rules for this
           known event)          state and event)

      ──► time events ──► record ──► followers ──► listeners
          (the old state's                (a final state
           cancelled, the new              stops them)
           state's armed)
```

**Choosing.** Only the rules leaving the current state on this event are looked at (they are indexed once, when
the machine is built). Their guards are asked **in the order the rules are written**, and the first rule whose
guard says yes (or that has no guard) fires. Guards see frozen data. Until a rule is chosen nothing has run, so a
refused event leaves the machine exactly as it was.

**Each action on its own draft.** An action changes a draft of the data. If it succeeds, the draft (checked to be
plain data, and frozen) becomes the machine's data; if it fails, the draft is thrown away. The draft is made on the
action's first look at `context`, so an action that never looks costs nothing.

**Internal and self transitions.** A rule without `.to(...)` runs only its effects: no exit, no entry, and the
state's time events keep running. `.to(itself)` leaves and re-enters, restarting them.

**Raising events from an action.** `scope.raise(event)` queues an event to run after the current step. It is checked
at once (an event the machine does not know is refused there and then), and queued only if the action succeeds: an
action that fails takes its raised events with it, like its other changes. A `raise` kept and called after its action
has finished is refused (`INVALID_REQUEST`), never silently lost. A raised event runs as its own step with nobody
waiting for it, so if it fails (not a plain "no"), the failure is listed on the next step, phase `raise`, as a failed
time event is. A plain "no" includes a machine that has ended or been stopped: an event raised on the step into a
final state is simply not run. An action that awaits `send(...)` or `stop()` on its own machine would wait for itself,
and so would a follower's action that awaits `send(...)` or `stop()` on the machine it follows (that machine waits for
its followers): the timeout frees it and the step reports `HANDLER_TIMEOUT`. Use `raise` (or `void machine.stop()`) on
your own machine, and `void leader.send(...)` (not awaited) from a follower.

**Snapshots.** `machine.snapshot()` is the frozen state after the last completed step (before `start()` too). The
only other change is `stop()`, which records the new status.

## 5. Errors, failures and timeouts

Every operation returns a `Result`:

```ts
const sent = await oven.send(openDoor);
if (sent.ok) console.log(sent.value.to.name);
else console.log(sent.error.code, sent.error.message);
```

| Code                                                            | Meaning                                                                                                                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_DEFINITION`                                            | `machine()` or `follower()` found mistakes; the message lists all of them                                                                                      |
| `FOLLOW_INVALID`                                                | `follower()` came after its machine started, or a follower was started                                                                                         |
| `INVALID_REQUEST`, `INVALID_DATA`, `UNKNOWN_EVENT`              | the request itself is wrong; the message names the place                                                                                                       |
| `NOT_STARTED`, `ALREADY_STARTED`, `STOPPED`, `FINAL_STATE`      | the machine cannot take this request now                                                                                                                       |
| `NO_TRANSITION`, `GUARD_REJECTED`                               | no rule fits; `error.rejectedBy` lists the guards that said no                                                                                                 |
| `HANDLER_THREW`, `HANDLER_TIMEOUT`, `INVALID_HANDLER_RESULT`    | a guard (refusal) or an action (listed failure) went wrong                                                                                                     |
| `IDEMPOTENCY_CONFLICT`, `RECEIPTS_FULL`, `RECEIPT_STORE_FAILED` | a keyed request could not be handled                                                                                                                           |
| `QUEUE_FULL`                                                    | more than `maxWaiting` events are already waiting; this one was not taken                                                                                      |
| `TIMER_FAILED`                                                  | the clock could not arm a time event or a deadline: listed on the step for a time event or an action; a guard's refuses the event; a store's fails the request |
| `TOO_MANY_FAILURES`                                             | more problems between steps than a step lists (the first 100 are kept)                                                                                         |
| `INTERNAL_ERROR`                                                | a bug in the library: the request is answered, the queue goes on                                                                                               |

`isFsmError(error)` tells the library's errors from yours, so fields like `rejectedBy` can be read safely.

**A guard that fails refuses the event** before anything runs.

**An action that fails does not halt the transition.** The step completes; the failure is listed, with your error
object unchanged; that action's changes to the data are undone. Real-world effects (a beep, a database write)
cannot be taken back by a library, so they are reported, never retried. `step.ran` lists every action in order:

```ts
const step = await oven.send(start);
if (step.ok) {
  for (const run of step.value.ran) console.log(run.phase, run.action, run.ok ? "ok" : "failed");
  for (const failure of step.value.failures) console.warn(failure.source, failure.error.message);
}
```

**Timeouts.** A guard or action that takes longer than `timeoutMs` (default 30 000 ms, measured on the machine's
clock) fails with `HANDLER_TIMEOUT`, and the machine moves on. Only guards and actions that return a promise are
timed; one that answers at once cannot hang.

**Stopping the work, too.** A timed-out action keeps running unless it is told. Pass it the `signal` from its scope:

```ts
async function loadMenu({ context, signal }) {
  const answer = await fetch(menuUrl, { signal }); // cancelled on HANDLER_TIMEOUT
  context.menu = await answer.json();
}
```

**A listener that throws** cannot hurt the machine, so nothing is listed on the step. To hear about it, give
`onListenerError: (error, step) => ...` in the options.

**A line that grows too long.** `snapshot().waiting` says how many events wait behind the running step. With
`maxWaiting: 100`, `send` refuses the next one with `QUEUE_FULL` instead of letting the line grow.

**Plain data.** The context and payloads must be plain data (numbers, strings, booleans, null, arrays, plain
objects, at most 64 levels deep). Anything else (a Date, a class, a getter, a `__proto__` key, a Proxy that throws)
is refused with its path: `payload.items[2] is a Date`. An object an action puts into the data is copied in, so the
machine's data never holds a Proxy or an object outside code can still change, and outside objects are never frozen.

> [!NOTE]
> Inside an action, `context` is a view that copies only what you change. Read and write it like any object, but do not
> hand it to `structuredClone`, `postMessage` or IndexedDB, which refuse a Proxy. Build a plain object from it instead.

## 6. Time

```ts
const tick = every(1000, "Tick");
from(cooking).on(tick).when(seconds.above(1)).do(seconds.subtract(1)),
from(cooking).on(tick).do(seconds.set(0), doneBeep).to(idle),
```

A time event is armed when its source state is entered and cancelled when the state is left. A timer that fires
after the machine has left, even if it has come back since, is ignored. The machine asks a `Scheduler` for time
(`realClock` by default). In tests and in the lab, `manualClock()` only moves when `advance(ms)` is called; an
error thrown by a callback of your own comes back out of `advance`, after the clock has reached its time.

A delay can come from the data. It is read once, when the state is entered:

```ts
from(sailing).on(after(({ context }) => context.travelMs, "Arrived")).to(alongside),
```

`every` keeps its beat: the tenth tick of `every(1000)` is due ten seconds after entry, however late the ninth was. If
the computer slept through some, you get one tick and then the beat again, not all the missed ones at once. A clock of
your own needs a `now` for this.

### Picking up where you left off

Save three things from the snapshot, and a new process can carry on:

```ts
const { state, context, revision } = order.snapshot();
await save({ state: state.name, context, revision }); // all plain data

// Later, somewhere else, with the same rules:
const order = machine("Order", { initial, context: empty, transitions, restore: await load() });
await order.value.start(); // no entry actions; time events start their wait again
```

## 7. One machine following another

Some machines mirror another one: a display that follows a controller, or a status light that follows a job.

```ts
const display = follower<Oven>("Display", {
  of: controller,
  states: [
    [idle, standbyLights],
    [cooking, cookingLights],
  ],
  onUpdate: showTime, // runs after every controller step that does not change the display's state
  transitions: [from(standbyLights).on(dim).to(dimLights)], // rules of its own (optional)
});
```

The follower starts and stops with the machine it follows, copies its data after every step, and moves to the paired
state with exit and entry. Its own rules handle events sent to it; the next step it follows wins. Create followers
before starting the machine they follow. A follower never ends on its own account, so none of its states (paired or
reached by its own rules) may be a final state; when the machine it follows reaches a final state, its followers stop
with it. A follower can also be stopped on its own (a view that closes): it then leaves the machine it follows, which
keeps nothing of it. A follower's action must not await `send` or `stop()` on the machine it follows (see section 4).
A machine waits for its followers' steps, so a follower's `timeoutMs` must be finite when the machine it follows has a
limit.

## 8. Requests that are safe to repeat

```ts
await till.send(pay, { amount: 5 }, { key: "order-1042" });
await till.send(pay, { amount: 5 }, { key: "order-1042" }); // replayed: step.replayed === true
```

- The same key with the same request replays the first answer, even if the first is still running, provided it
  finishes within the waiting copy's `timeoutMs`; otherwise that copy gets `RECEIPT_STORE_FAILED` and can retry (the
  request still runs once).
- The same data with its keys in another order is the same request.
- Different data, or another machine (another name, or another model under the same name, told apart by the names of
  its states, events, guards and actions), with the same key is `IDEMPOTENCY_CONFLICT`. Copies of one model share
  their answers. Across processes, a step holds definitions (states, events, the transition), not plain data: a shared
  store keeps what it needs to hand back an equal `Step`, for example the step's names and data, and rebuilds the step
  from the model it was given.
- A refused request is not remembered, so it can be tried again.
- A full store says so (`RECEIPTS_FULL`) before anything runs. The store a machine makes for itself holds 10 000
  answers and forgets the oldest one claimed over a day ago to make room: more than 10 000 keyed requests within one
  day are refused with `RECEIPTS_FULL`, and later ones find room again. Your own in-memory store takes the same
  settings: `memoryReceipts(50_000, { keepForMs: 3_600_000 })`; without a keep time it keeps every answer and, once
  full, refuses new keys. A store that cannot read its clock refuses before anything runs, so no keyed request can run
  twice.
- The store's deadline (`timeoutMs`) times the store's own work, not the step it runs for you. If the clock cannot
  arm it, the request fails at once with `TIMER_FAILED` and the store is not asked: nothing waits for ever.
- If the answer cannot be saved after the step ran, the caller still gets the step, with the problem listed.

A store does all of this in one atomic call, `run(key, fingerprint, execute)`. That is what makes a store shared by
several copies of a machine safe: the first claim wins and every other copy waits for its answer. For a database,
insert the key with a unique constraint (that insert is the claim), run `execute`, then save the answer.

## 9. What TypeScript checks for you

The library moves every rule it can into the type system, so a mistake is red in the editor, not a bug at run time:

| Mistake                                               | Caught by                                 |
| ----------------------------------------------------- | ----------------------------------------- |
| a transition out of a final state: `from(done)`       | `from()` accepts only `OpenState`s        |
| a follower paired into a final state                  | a pair's own state must be an `OpenState` |
| a zero or negative delay: `after(0)`, `every(-5)`     | `Positive<N>` on literal numbers          |
| a missing, extra or wrongly typed payload in `send`   | `SendArguments<P>`                        |
| a guard that changes the data, or answers non-boolean | `GuardScope` (frozen) and `GuardHandler`  |
| an action where a guard belongs                       | distinct `Action` and `Guard` types       |
| a field that is not a number: `field<Order>("name")`  | `NumberKey<C>`                            |

Your own code can use the same types: `ContextOf<typeof oven>`, `ErrorOf<typeof oven>`, `PayloadOf<typeof paid>`,
`OpenState<C>`, `Positive<N>`, `Immutable<T>`, `NumberKey<C>`. [tests/types.test.ts](tests/types.test.ts) proves each
check: every `@ts-expect-error` line must fail to compile, or `tsc` fails.

## 10. Seeing the machine

```ts
console.log(toTable(controller.describe()));
console.log(toMermaid(controller.describe())); // paste into any Mermaid viewer
```

```text
FROM                      EVENT                 GUARD                        EFFECTS                 TO
Idle                      Start                 seconds > 0                  start beep              Cooking
Idle                      Open door             -                            -                       Door open
Door open                 Close door            -                            -                       Idle
Cooking                   Open door             door can open while cooking  -                       (stays)
Cooking                   Stop or clear         -                            stop beep               Idle
Idle, Door open           Stop or clear         -                            seconds = 0             (stays)
Idle, Door open, Cooking  +30 s                 seconds <= 5969              seconds + 30            (stays)
Idle, Door open, Cooking  Power                 -                            cycle power 100/70/40   (stays)
Cooking                   Tick (every 1000 ms)  seconds > 1                  seconds - 1             (stays)
Cooking                   Tick (every 1000 ms)  -                            seconds = 0, done beep  Idle
```

`describe()` returns names only, so it can be logged, stored or sent to a web page; the lab draws its diagrams from
it. It is built on first use, so machines that are never described never pay for it.

To grey out a button, ask first. `can` chooses a rule exactly as `send` does, and runs nothing:

```ts
const allowed = await oven.can(start);
button.disabled = !allowed.ok;
button.title = allowed.ok ? "" : allowed.error.message; // "Start" was refused in "Idle": "seconds > 0" said no.
```

The answer is true now. Another event may come first, so `send` still decides.

In a test, `checkReachable(oven.describe())` lists the states that no rule leads to. Expect `[]`.

## 11. Testing a machine

Pass recording hardware and a manual clock, then tell the story in the test:

```ts
const clock = manualClock();
const { hardware, journal } = recordingHardware(); // example/microwave.test.ts: records every output, in order
const oven = createMicrowave(hardware, { seconds: 3, scheduler: clock });
if (!oven.ok) throw new Error(oven.error.message);
const { controller } = oven.value;
await controller.start();
await controller.send(start);
clock.advance(3000); // three ticks fall due
await flushPromises(); // their steps run (tests/helpers.ts: one turn of the event loop)
assert.equal(controller.snapshot().state.name, "Idle");
```

See [example/microwave.test.ts](example/microwave.test.ts) and the behaviour tests in [tests/](tests): one file per
topic, each test named as a sentence.

## 12. The examples and the lab

Everything runs from this folder with npm. Once:

```sh
cd symlab-fsm
npm install
```

| Command                | What it does                                                                   |
| ---------------------- | ------------------------------------------------------------------------------ |
| `npm start`            | opens the browser lab; saving any file rebuilds and reloads the page           |
| `npm run example`      | the same oven in a terminal: cooks for three seconds, prints rules and diagram |
| `npm test`             | every test                                                                     |
| `npm run bench`        | how fast a step is                                                             |
| `npm run bench:memory` | how much memory a machine takes, and whether a long run leaks                  |
| `npm run check`        | the whole quality gate (below)                                                 |

The microwave's whole policy is [example/microwave.ts](example/microwave.ts): two machines, ten rules, no wrappers.
The same model runs with recording hardware (tests), terminal hardware (`npm run example`) and the page as hardware
(`npm start`).

**The lab** shows the oven beside its machines: live UML diagrams with the active state and the fired arrow, the
rules table with the fired rule in green and refused rules in red, a plain-English "What just happened" panel, an
event log, and a clock you can pause and step. [Try it live ↗](https://fahara02.github.io/symlab-fsm/)

## 13. Quality tools, speed and memory

All development tools live in [tools/](tools) and never enter the runtime. `npm run check` runs them all in order:

| Command                 | What it checks                                                           |
| ----------------------- | ------------------------------------------------------------------------ |
| `npm run typecheck`     | strict TypeScript, stricter than the server's settings                   |
| `npm run lint`          | the readability rules below                                              |
| `npm run check:imports` | every folder group imports only from the groups below it; no file cycles |
| `npm run format:check`  | Prettier layout (`npm run format` fixes it)                              |
| `npm test`              | behaviour, guarantee, example and compile-time type tests                |
| `npm run bench:memory`  | footprint, and the leak checks: any growth over 1 MB fails the gate      |
| `npm run lab:check`     | clicks through the lab in headless Chrome; fails on console errors       |

The lint is about **how easily a newcomer can read the code**, not style trivia:

| Rule                                                                     | Why                                  |
| ------------------------------------------------------------------------ | ------------------------------------ |
| functions of at most 40 lines                                            | a function fits on one screen        |
| files of at most 450 lines of code (blank and comment lines not counted) | a file reads in one sitting          |
| complexity at most 8, nesting at most 3                                  | logic stays flat enough to follow    |
| at most 4 parameters                                                     | more than that become a named object |
| no nested ternaries, no `else` after return                              | one decision per line                |
| names of at least 2 characters (a, b, x, y, `_` excepted)                | names say what things are            |
| JSDoc on every export, explicit return types                             | the public surface explains itself   |
| no `any`, no `!` assertions                                              | types stay honest                    |
| one import line per module                                               | imports read cleanly                 |
| a group imports only from the groups below it                            | no tangles: see section 15           |

**Speed** ([benchmarks/microwave.bench.ts](benchmarks/microwave.bench.ts); warm-up, nine interleaved samples, see
[benchmarks/measure.ts](benchmarks/measure.ts)). Each event moves the controller and its following display; the
hardware does nothing, so this is the library's own cost. Node 24, Windows, an Intel Core 5 laptop, µs per event:

| Workload                                    | Median | Minimum |
| ------------------------------------------- | -----: | ------: |
| internal transitions (+30 s, then clear)    |   2.85 |    2.67 |
| external transitions (open, close the door) |   2.83 |    2.70 |
| refusals (Start while the door is open)     |   1.86 |    1.77 |
| power cycling                               |   2.85 |    2.63 |

**Data of any size.** An event costs what its action touches, not what the machine holds. One counter beside a list,
version 2 against version 1 on the same machine in the same minutes, µs per event:

| The action                         |  1.0 | 2.0 |
| ---------------------------------- | ---: | --: |
| ignores the data                   |  3.8 | 4.0 |
| adds to a counter                  |  6.9 | 7.3 |
| adds to a counter, beside 10 items | 26.3 | 7.8 |
| edits one of 100 items             |  178 |  46 |
| reads all 100 items                |  172 |  70 |

Speed comes from: rules indexed once per model and shared, guards and actions that answer at once handled without
waiting, and data copied only where it changes.

**Memory** ([benchmarks/memory.bench.ts](benchmarks/memory.bench.ts)). No leak is acceptable, so the leak checks
are part of `npm run check`: any of them growing the heap by more than 1 MB fails it.

| Measure                                                                   | Result                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| one more machine, model shared                                            | 5.8 KB                                                                   |
| one microwave, whole model built each time                                | 27 KB (controller + display)                                             |
| leak check: one million events, one at a time                             | heap change under the 1 MB limit; measured about 0 KB, none that grows   |
| leak check: 100 bursts of 10 000 events sent at once                      | heap change under the 1 MB limit; measured about 0 KB, none that grows   |
| leak check: 100 000 listeners added and removed                           | heap change under the 1 MB limit; measured 35-65 KB, none that grows     |
| leak check: 20 000 calls of a handler that never answers, each timed out  | heap change under the 1 MB limit; measured under 100 KB, none that grows |
| leak check: 20 000 async handlers stuck on a promise, each timed out      | once that promise is gone, every byte is released (the heap shrinks)     |
| leak check: 20 000 followers made and stopped on their own                | under the 1 MB limit; measured about 90-300 KB, none that grows          |
| leak check: 20 000 asks through not() of one promise that never settles   | one subscription per promise: none that grows                            |
| leak check: 100 000 steps, a listener returning one pending promise       | one subscription per promise: none that grows                            |
| leak check: 20 000 asks of a store returning one pending promise          | one subscription, dropped when given up on: none that grows              |
| leak check: a Promise subclass, another realm's promise, a plain thenable | through an action, guard, not(), store and listener: none that grows     |
| release check: an unsubscribed listener, machine idle                     | let go at once, with no further step                                     |
| leak check: 300 000 ticks fall due while one tick's step hangs            | counted, not queued: measured about 8-12 KB, none that grows             |
| one kept receipt (kept on purpose, up to capacity)                        | about 0.1 KB (40-140 bytes, by the store's table size)                   |

Compare runs on the same computer; numbers from different computers do not compare.

### ⚡ Benchmark results

Measured on Node `v24.14.0` (`win32 x64`) with `npm run bench` and `npm run bench:memory`.

Speed (microseconds per event; each event also moves or updates the display):

| Workload                                 |  Median |     Min |
| ---------------------------------------- | ------: | ------: |
| Internal transitions (+30 s, then clear) | 3.38 µs | 3.14 µs |
| External transitions (open, close door)  | 3.76 µs | 3.05 µs |
| Refusals (Start while the door is open)  | 2.18 µs | 1.99 µs |
| Power cycling                            | 3.43 µs | 3.12 µs |

Memory (`npm run bench:memory`):

| Measurement                              |                           Result |
| ---------------------------------------- | -------------------------------: |
| One machine, shared model (10,000 built) |               5.8 KB per machine |
| One microwave, own model (10,000 built)  | 27.0 KB per controller + display |
| 1,000,000 events, one at a time          |             −18.2 KB heap change |
| 100,000 listeners, unsubscribed          |              53.2 KB heap change |
| One kept keyed request                   |               0.1 KB per request |

Numbers are indicative single-run measurements and vary with host load.

## 14. Design decisions and limits

[docs/uml.md](docs/uml.md) maps every UML concept to the library, with references to the UML 2.5.1 specification,
and explains each choice UML leaves open. In short:

- **Flat machines.** No nested (composite) states, parallel regions or history. Two cooperating machines, one
  following the other, cover many cases.
- **First matching rule wins.** Rules are tried in written order, so behaviour is reproducible.
- **Guards must only look.** They may be asked even when their rule does not fire; they see frozen data.
- **Names are unique within a machine.** Two different events (or states) with one name are a definition mistake:
  names identify them in diagrams, logs and the fingerprints of keyed requests.
- **Dead rules are refused.** A rule after an unguarded one for the same state and event could never fire, so the machine
  is not built, and the message names both.
- **One process.** The queue protects one JavaScript instance. Several processes need a shared `ReceiptStore`
  (atomic claims) and their own coordination.
- **No undo of effects outside the machine.** A failed action's data changes are undone; its effects on the world
  are reported, never retried.

## 15. How the code is organised

**Layers.** The groups are `core/support/`, `core/` (its own files), `core/data/`, `model/`, `describe/`, and each
folder of `runtime/`. Each group imports only from the groups below it, never from one beside it or above it. When two
groups seem to need each other, what they share moves down into a lower group. The lint and `npm run check:imports`
both enforce this, and the check also refuses any import cycle between files:

```text
runtime/build/                          makes machines: checks a definition, then builds it
runtime/engine/                         runs machines: the queue, steps, choosing and firing transitions
runtime/receipts/                       safe-to-repeat requests (they need the clock, for deadlines)
runtime/time/                           clocks, time events and deadlines
runtime/contracts/                      what all of runtime shares: step reports, options, scheduler and store contracts
describe/                               a machine as names, drawn as a Mermaid diagram or a table
model/                                  the UML vocabulary you write: events, states and behaviour, transitions
core/data/                              plain data: checking, copying and freezing it
core/                                   Results and the library's errors
core/support/                           needs nothing: small helpers (lists, promises, words)
```

**Definitions that need each other live together.** States, actions, guards and the scopes they are shown refer to
each other, so they are one file (`model/behaviour.ts`); results and the library's errors are one file
(`core/result.ts`). Everywhere else, a file holds one idea and is named after it:

| Group                | Files                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `core/`              | `result` (Results and the library's errors)                                                                           |
| `core/data/`         | `plain` (seal, clone), `walk` (the checks), `immutable`, `fingerprint`                                                |
| `core/support/`      | `article`, `eventually`, `in-words`, `list`, `shape`, `positive`, `empty`, `delay`, `settled`                         |
| `model/`             | `definition` (the shared base), `behaviour` (states, actions, guards), `naming`, `name-or-fallback`, `field`          |
| `model/events/`      | `event` (signal events), `time-event` (`after`, `every`)                                                              |
| `model/transitions/` | `transition` (the UML arrow), `from` (where it starts)                                                                |
| `describe/`          | `description`, `machine-description`, `label`, `mermaid`, `table`                                                     |
| `runtime/contracts/` | `state-machine`, `report`, `options`, `scheduler`, `receipt-store`                                                    |
| `runtime/time/`      | `try-schedule`, `real-clock`, `manual-clock`, `state-timers`, `deadline`                                              |
| `runtime/receipts/`  | `once` (keyed requests), `ask-store`, `memory-receipts`                                                               |
| `runtime/engine/`    | `machine`, `expose`, `queue`, `commands`, `request`, `plan`, `select`, `work`, `draft-scope`, `call-safely`, `follow` |
| `runtime/build/`     | `build-machine`, `build-follower`, `construct`, `rules-of`, `checks`, `states-of`, `settings`, `build-result`         |

**The same order inside every file**, so a reader always knows where to look:

1. A header comment: what the file is for, often with a small diagram or example.
2. Imports, one line per module: `core` sorted by path (data, result, support), then `model`, then
   `describe`, then the `runtime` folders in layer order (contracts, time, receipts, engine, build). Within a
   group they are sorted by path; the file's own folder comes last (so in `model/behaviour.ts`,
   `./events/event.js` comes before `./definition.js`).
3. The types the file's main export needs.
4. The main exports: what other files use.
5. Private helpers, in the order they are first used.

Inside a class: its fields, then the constructor, then getters, then public methods, then private methods. Larger
files group their parts under `// ---` section headings (the machine: public API, followers joining, queue,
lifecycle, events, time events, following, recording a step). Module-level state and constants (a cache, a registry, a
list of codes) sit just above the first function that uses them.

## 16. Where else to look

| Path          | What it holds                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`    | the public API, as a table of contents                                                                                                      |
| `example/`    | the microwave model, its tests, the Node adapter and the browser lab                                                                        |
| `tests/`      | one file per behaviour; `guarantees/` (one file per guarantee); `internals/` (parts tested directly); `types.test.ts` (compile-time checks) |
| `benchmarks/` | speed and memory measurements, and how they are measured                                                                                    |
| `docs/`       | `uml.md`: UML concepts, the library's choices, and its limits                                                                               |
| `tools/`      | lint, format and typecheck settings, the lab server and the lab check                                                                       |

## 17. Versioning and support

**Version 2 is the current one.** Moving from 1.0 is a short read in the [changelog](./CHANGELOG.md). The public API is
what `index.ts` exports. Applications should import from the package entry
point, `@fhr-den/symlab-fsm`; files under `dist/` other than that entry point are internal.

- **Package format:** ESM only (`"type": "module"`), with TypeScript declarations and source maps in `dist/`.
- **Runtime:** zero runtime dependencies; works in modern JavaScript hosts without DOM or Node APIs. Node 22+ is
  supported for development, tests and the release checks.
- **Browsers:** the microwave lab is checked in Chrome; the engine itself uses no DOM, Node handles or network APIs.
- **TypeScript:** published declarations are built and checked with TypeScript 5.7; strict mode is recommended.
- **Semantic Versioning:** patch releases fix bugs and documentation without changing the API; minor releases add
  backwards-compatible API; breaking changes require a new major version and a migration note.
- **Release gate:** CI runs the full check on Node 22 and 24, packs the package, and smoke-tests the packed tarball in
  a clean project before release.
- **Security:** report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).

## 📄 License

MIT © fahara02. See [LICENSE](./LICENSE).
