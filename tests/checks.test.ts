/**
 * Definition checks: a rule after an unconditional rule for the same event can never
 * fire, and unreachable states are reported by checkReachable() without refusing the
 * half-written machine at build time.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReachable, event, from, guard, machine, state } from "../index.js";
import { expectError, expectOk } from "./helpers.js";

interface Count {
  count: number;
}

test("a rule shadowed by an unconditional rule for the same state and event is refused", () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const last = state<Count>("D");
  const go = event("Go");
  const created = machine<Count>("M", {
    initial: a,
    context: { count: 0 },
    transitions: [from(a).on(go).to(b), from(a).on(go).to(last)],
  });

  const error = expectError(created);
  assert.equal(error.code, "INVALID_DEFINITION");
  assert.match(error.message, /can never fire/);
  assert.match(error.message, /A --Go--> D/);
  assert.match(error.message, /A --Go--> B/);
});

test("a guarded rule before an unconditional fallback is allowed; the reverse order is refused", () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const last = state<Count>("D");
  const go = event("Go");
  const allowed = machine<Count>("M", {
    initial: a,
    context: { count: 0 },
    transitions: [
      from(a)
        .on(go)
        .when(guard("ready", () => true))
        .to(b),
      from(a).on(go).to(last),
    ],
  });
  const refused = machine<Count>("M", {
    initial: a,
    context: { count: 0 },
    transitions: [
      from(a).on(go).to(b),
      from(a)
        .on(go)
        .when(guard("ready", () => true))
        .to(last),
    ],
  });

  assert.equal(allowed.ok, true);
  assert.equal(expectError(refused).code, "INVALID_DEFINITION");
});

test("an unconditional rule on another state or event does not shadow it", () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const third = state<Count>("C");
  const go = event("Go");
  const other = event("Other");
  const built = machine<Count>("M", {
    initial: a,
    context: { count: 0 },
    transitions: [
      from(a).on(go).to(b),
      from(b).on(go).to(a),
      from(a).on(other).to(third),
      from(b)
        .on(other)
        .when(guard("always", () => true))
        .to(third),
    ],
  });

  assert.equal(built.ok, true);
});

test("a machine with an unreachable state still builds and runs; checkReachable reports the state", async () => {
  const start = state<Count>("Start");
  const ok = state<Count>("Ok");
  const island = state<Count>("Island");
  const go = event("Go");
  const stay = event("Stay");
  const built = expectOk(
    machine<Count>("Half-written", {
      initial: start,
      context: { count: 0 },
      transitions: [from(start).on(go).to(ok), from(island).on(stay).to(island)],
    }),
  );

  assert.deepEqual(checkReachable(built.describe()), ["Island"]);
  expectOk(await built.start());
  expectOk(await built.send(go));
  assert.equal(built.snapshot().state, ok);
});

test("checkReachable is empty for a machine whose states all follow from the initial one", () => {
  const a = state<Count>("A");
  const b = state<Count>("B");
  const third = state<Count>("C");
  const go = event("Go");
  const next = event("Next");
  const built = expectOk(
    machine<Count>("Reachable", {
      initial: a,
      context: { count: 0 },
      transitions: [from(a).on(go).to(b), from(b).on(next).to(third), from(third).on(go)],
    }),
  );

  assert.deepEqual(checkReachable(built.describe()), []);
});
