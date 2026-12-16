/**
 * Describing a machine: its structure as names, drawn as a UML diagram and as a table.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  after,
  event,
  every,
  field,
  finalState,
  follower,
  from,
  machine,
  state,
  toMermaid,
  toTable,
} from "../index.js";
import { expectOk } from "./helpers.js";

interface Count {
  count: number;
}

test("a machine describes itself as a UML diagram and as a table", () => {
  const count = field<Count>("count");
  const start = event("Start");
  const stop = event("Stop");
  const tick = every(1000, "Tick");
  const idle = state<Count>("Idle");
  const running = state<Count>("Running", { entry: function lampOn() {}, exit: function lampOff() {} });
  const worker = expectOk(
    machine<Count>("Timer", {
      initial: idle,
      context: { count: 0 },
      transitions: [
        from(idle).on(start).when(count.atMost(9)).to(running),
        from(running).on(tick).do(count.add(1)),
        from(running).on(stop).do(count.set(0)).to(idle),
      ],
    }),
  );

  assert.equal(
    toMermaid(worker.describe()),
    [
      "stateDiagram-v2",
      "  [*] --> s0",
      '  state "Idle" as s0',
      '  state "Running" as s1',
      "  s1 : entry / lamp on",
      "  s1 : exit / lamp off",
      "  s0 --> s1 : Start [count <= 9]",
      "  s1 : Tick (every 1000 ms) / count + 1",
      "  s1 --> s0 : Stop / count = 0",
    ].join("\n"),
  );
  assert.equal(
    toTable(worker.describe()),
    [
      "FROM     EVENT                 GUARD       EFFECTS    TO",
      "Idle     Start                 count <= 9  -          Running",
      "Running  Tick (every 1000 ms)  -           count + 1  (stays)",
      "Running  Stop                  -           count = 0  Idle",
    ].join("\n"),
  );
});

test("a time event without a name shows its timing once", () => {
  const waiting = state("Waiting");
  const done = state("Done");
  const built = expectOk(
    machine("M", { initial: waiting, context: {}, transitions: [from(waiting).on(after(1000)).to(done)] }),
  );

  const table = toTable(built.describe());

  assert.match(table, /after 1000 ms/);
  assert.doesNotMatch(table, /after 1000 ms \(after 1000 ms\)/);
});

test("a final state ends in [*] in the diagram, and a follower describes how its states pair", () => {
  const open = state("Open");
  const done = finalState("Done");
  const job = expectOk(
    machine("Job", { initial: open, context: {}, transitions: [from(open).on(event("Finish")).to(done)] }),
  );
  const shown = state("Shown");
  const view = expectOk(follower("View", { of: job, states: [[open, shown]], transitions: [] }));

  assert.match(toMermaid(job.describe()), /s1 --> \[\*\]/);
  assert.deepEqual(view.describe().follows, { machine: "Job", pairs: [["Open", "Shown"]] });
});
