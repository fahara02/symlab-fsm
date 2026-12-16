# Changelog

All notable changes to `@fhr-den/symlab-fsm` are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-17

Two changes can affect a machine that worked on 1.0, so this is a major version. Most code needs no edits: see
“Moving from 1.0” below.

### Changed (breaking)

- **A rule that can never fire is refused.** If an earlier rule for the same state and event has no guard, a later one
  is dead. `machine()` and `follower()` now answer `INVALID_DEFINITION` and name both rules.
- **`context` inside an action is a copy-on-write view,** not a plain copy. Reading and changing it works as before.
  But it is a Proxy, so `structuredClone(context)`, `postMessage(context)`, storing it in IndexedDB and
  `Object.freeze` on part of it now fail, and are listed as `HANDLER_THREW`.

### Added

- `restore: { state, context, revision }` picks a stopped machine up in a new process, without running entry actions.
- `machine.can(event, payload?)` asks whether `send` would be accepted, without running anything.
- `after(({ context }) => context.waitMs)` reads its delay from the data on entry.
- `signal` in an action's scope is aborted when the action times out: pass it to `fetch`.
- `maxWaiting` refuses events with `QUEUE_FULL` when the line is too long; `snapshot().waiting` shows its length.
- `onListenerError` is told when a subscribed listener throws or rejects.
- `checkReachable(machine.describe())` lists states that nothing leads to.
- `Scheduler` may have a `now`, which lets `every` keep its beat.

### Fixed

- `every(ms)` no longer drifts. `every(50)` gave 77 ticks in 5 seconds on Windows; it now gives 100. After a long sleep
  there is one tick, not a burst, and setting the computer's clock back does not stall it.

### Performance

- An event costs what its action touches, not the size of the data. Beside a list of 10,000 items, a counter took 48 ms
  per event and now takes about 0.01 ms. Small machines cost the same as before.

### Moving from 1.0

- If `machine()` now fails with “can never fire”, delete the rule it names, or put a guard on the earlier one. The rule
  was not doing anything.
- To send data out of an action, build a plain object from it: `postMessage({ id: context.id })`, or
  `JSON.parse(JSON.stringify(context.order))` for a whole part. `snapshot().context`, and what guards and listeners see,
  are plain frozen data as before.
- If you implement `StateMachine` yourself, for a test double, add `can`, and `waiting` in the snapshot.

## [1.0.0] - 2026-12-16

### Added

- Stable v1 public API exported from `@fhr-den/symlab-fsm`: builders, `machine`, `follower`, description helpers,
  clocks, receipt stores, and typed `Result`/`FsmError` contracts.
- MIT license and `license` package metadata.
- Release documentation: support and versioning policy, `CHANGELOG.md`, `SECURITY.md`, and `CONTRIBUTING.md`.
- Public runtime API freeze test.
- CI quality gate on Node 22 and 24, including packed-tarball smoke tests in a clean consumer project.

### Changed

- Prepublish builds emit ESM JavaScript, declarations and source maps under `dist/`.
- README quick start imports from the published package entry point.
- Package metadata now includes repository, homepage, bugs, keywords, engines, and `sideEffects: false`.

## [0.1.1] - 2026-12-16

### Added

- MIT license and package license metadata.
- Package metadata cleanup for the public npm registry.

## [0.1.0] - 2026-12-16

### Added

- Initial scoped release as `@fhr-den/symlab-fsm`.
- UML state machine engine with six runtime guarantees, five-minute microwave example, browser teaching lab,
  TypeScript checks and quality tooling.
