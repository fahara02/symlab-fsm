/**
 * The run-to-completion queue on its own: order, one at a time, and no stopping.
 *
 * An internal part, so it is imported directly rather than through index.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkQueue } from "../../runtime/engine/queue.js";
import { flushPromises } from "../helpers.js";

test("work is done one piece at a time, in the order it arrived", async () => {
  const log: string[] = [];
  const queue = new WorkQueue<string>(
    async (work) => {
      log.push(`begin ${work}`);
      await flushPromises();
      log.push(`end ${work}`);
    },
    () => undefined,
  );

  queue.push("a");
  queue.push("b");
  await flushPromises();
  await flushPromises();
  await flushPromises();

  assert.deepEqual(log, ["begin a", "end a", "begin b", "end b"]);
});

test("work that throws is rescued, and the queue carries on", async () => {
  const done: string[] = [];
  const rescued: string[] = [];
  const queue = new WorkQueue<string>(
    async (work) => {
      if (work === "bad") throw new Error("bug");
      done.push(work);
    },
    (work) => void rescued.push(work),
  );

  queue.push("bad");
  queue.push("good");
  await flushPromises();

  assert.deepEqual(rescued, ["bad"]);
  assert.deepEqual(done, ["good"]);
});

test("even a rescue that throws does not stop the queue", async () => {
  const done: string[] = [];
  const queue = new WorkQueue<string>(
    async (work) => {
      if (work === "bad") throw new Error("bug");
      done.push(work);
    },
    () => {
      throw new Error("rescue broke too");
    },
  );

  queue.push("bad");
  queue.push("good");
  await flushPromises();

  assert.deepEqual(done, ["good"]);
});
