/**
 * One step at a time: snapshots never show a step half done.
 *
 * Each test is an attack from the library review, kept so it can never come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReceiptStore, Step } from "../../index.js";
import { expectOk, flushPromises } from "../helpers.js";
import { bump, type Count, go, twoStates } from "./fixture.js";

test("during a slow step, the snapshot shows the last completed step", async () => {
  let seen: number | undefined;
  const holder: { pair?: ReturnType<typeof twoStates>["pair"] } = {};
  const { pair } = twoStates({
    effect: async ({ context }) => {
      context.count = 50;
      await flushPromises();
      seen = holder.pair!.snapshot().context.count;
    },
  });
  holder.pair = pair;
  expectOk(await pair.start());

  expectOk(await pair.send(go));

  assert.equal(seen, 0);
  assert.equal(pair.snapshot().context.count, 50);
});

test("events sent together run one at a time, in the order they were sent", async () => {
  const seen: number[] = [];
  const { pair } = twoStates();
  pair.subscribe((step) => {
    const sent = (step.payload as { by?: number } | undefined)?.by;
    if (sent !== undefined) seen.push(sent);
  });
  expectOk(await pair.start());

  await Promise.all([1, 2, 3, 4, 5].map((by) => pair.send(bump, { by })));

  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  assert.equal(pair.snapshot().context.count, 15);
});

test("stop() takes its turn in the queue: what was sent before runs, what comes after is refused", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());

  const before = pair.send(bump, { by: 1 });
  const stopped = pair.stop();
  const after = pair.send(bump, { by: 2 });

  expectOk(await before);
  expectOk(await stopped);
  assert.equal((await after).ok, false);
  assert.equal(pair.snapshot().context.count, 1);
});

test("a receipt store that answers before its step has finished still cannot let another event in", async () => {
  const log: string[] = [];
  let finish = (): void => undefined;
  const hasty: ReceiptStore<Step<Count>> = {
    run: async (_key, _fingerprint, execute) => {
      void execute();
      return {
        ok: true,
        value: { replayed: false, result: { ok: false, error: { code: "EARLY", message: "early" } } },
      };
    },
  };
  const { pair } = twoStates({
    receipts: hasty,
    effect: async () => {
      log.push("slow begins");
      await new Promise<void>((done) => {
        finish = done;
      });
      log.push("slow ends");
    },
  });
  expectOk(await pair.start());

  const keyed = pair.send(go, undefined, { key: "k" });
  await flushPromises();
  const poke = pair.send(bump, { by: 1 }).then(() => log.push("poke runs"));
  await flushPromises();
  finish();
  await Promise.all([keyed, poke]);

  assert.deepEqual(log, ["slow begins", "slow ends", "poke runs"]);
});

test("a listener cannot change the step the caller receives: the step and everything in it are frozen", async () => {
  const { pair } = twoStates();
  pair.subscribe((step) => {
    for (const failure of step.failures) assert.equal(Object.isFrozen(failure), true);
    assert.equal(Object.isFrozen(step), true);
    assert.equal(Object.isFrozen(step.followers), true);
  });
  expectOk(await pair.start());

  const answer = await pair.send(go);

  assert.equal(Object.isFrozen(answer), true);
});

test("a replayed answer, and an answer with a receipt problem listed, are frozen all the way down", async () => {
  const { pair } = twoStates();
  expectOk(await pair.start());
  expectOk(await pair.send(bump, { by: 1 }, { key: "k" }));
  const replayed = await pair.send(bump, { by: 1 }, { key: "k" });
  const failingAfter: ReceiptStore<Step<Count>> = {
    run: async (_key, _fingerprint, execute) => {
      await execute();
      return { ok: false, error: { code: "DB_DOWN", message: "the database is down" } } as never;
    },
  };
  const other = twoStates({ receipts: failingAfter }).pair;
  expectOk(await other.start());
  const withProblem = await other.send(bump, { by: 1 }, { key: "k" });

  for (const answer of [replayed, withProblem]) {
    assert.equal(Object.isFrozen(answer), true);
    const step = expectOk(answer);
    assert.equal(Object.isFrozen(step), true);
    assert.equal(Object.isFrozen(step.failures), true);
    assert.equal(Object.isFrozen(step.ran), true);
    assert.equal(Object.isFrozen(step.followers), true);
    for (const run of step.ran) assert.equal(Object.isFrozen(run), true);
    for (const failure of step.failures) {
      assert.equal(Object.isFrozen(failure), true);
      assert.equal(Object.isFrozen(failure.error), true);
    }
  }
  assert.equal(expectOk(replayed).replayed, true);
  assert.equal(expectOk(withProblem).failures.at(-1)?.phase, "receipt");
});
