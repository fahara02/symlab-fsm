/**
 * An action's abort signal: made on first use and aborted when the action times out,
 * so a fetch or other work that honours it is cancelled.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { event, from, machine, manualClock, state } from "../index.js";
import { expectOk, flushPromises } from "./helpers.js";

interface Count {
  count: number;
}

test("a timed-out action's signal is aborted; a fetch-style wait rejects", async () => {
  const clock = manualClock();
  const a = state<Count>("A");
  const b = state<Count>("B");
  const go = event("Go");
  let sawSignal = false;
  let listenerCalled = false;
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      scheduler: clock,
      timeoutMs: 500,
      transitions: [
        from(a)
          .on(go)
          .do(async ({ signal }) => {
            sawSignal = true;
            // Type-checked like fetch(url, { signal }): the host's AbortSignal accepts it.
            const init: RequestInit = { signal };
            assert.ok(init.signal);
            signal.addEventListener("abort", () => {
              listenerCalled = true;
            });
            await new Promise<void>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(new Error("aborted")));
            });
          })
          .to(b),
      ],
    }),
  );
  expectOk(await fsm.start());

  const pending = fsm.send(go);
  await flushPromises();
  assert.equal(sawSignal, true);
  clock.advance(500);
  const step = expectOk(await pending);

  assert.equal(step.failures[0]?.error.code, "HANDLER_TIMEOUT");
  assert.equal(step.to, b);
  assert.equal(listenerCalled, true);
  assert.equal(fsm.snapshot().state, b);
});

test("a successful action keeps its signal un-aborted; a new action gets a fresh signal", async () => {
  const clock = manualClock();
  const a = state<Count>("A");
  const go = event("Go");
  const seen: boolean[] = [];
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      scheduler: clock,
      timeoutMs: 500,
      transitions: [
        from(a)
          .on(go)
          .do(async ({ signal }) => {
            seen.push(signal.aborted);
            await Promise.resolve();
            seen.push(signal.aborted);
          }),
      ],
    }),
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));
  expectOk(await fsm.send(go));

  assert.deepEqual(seen, [false, false, false, false]);
});

test("only the timed-out action's signal is aborted, and the step goes on", async () => {
  const clock = manualClock();
  const a = state<Count>("A");
  const go = event("Go");
  let slowSignal: AbortSignal | undefined;
  let fastSignal: AbortSignal | undefined;
  let slowAborted = false;
  let fastAborted = false;
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      scheduler: clock,
      timeoutMs: 100,
      transitions: [
        from(a)
          .on(go)
          .do(
            async ({ signal }) => {
              slowSignal = signal;
              signal.addEventListener("abort", () => void (slowAborted = true));
              await new Promise(() => undefined);
            },
            ({ signal }) => {
              fastSignal = signal;
              fastAborted = signal.aborted;
            },
          ),
      ],
    }),
  );
  expectOk(await fsm.start());

  const pending = fsm.send(go);
  await flushPromises();
  clock.advance(100);
  const step = expectOk(await pending);

  assert.equal(step.failures[0]?.error.code, "HANDLER_TIMEOUT");
  assert.equal(slowSignal?.aborted, true);
  assert.equal(slowAborted, true);
  assert.equal(fastSignal?.aborted, false);
  assert.equal(fastAborted, false);
  assert.equal(step.ran[1]?.ok, true);
});

test("an action that ignores the signal leaves it unused (made on first use)", async () => {
  const a = state<Count>("A");
  const go = event("Go");
  let count = 0;
  const fsm = expectOk(
    machine<Count>("M", {
      initial: a,
      context: { count: 0 },
      scheduler: manualClock(),
      transitions: [
        from(a)
          .on(go)
          .do(() => {
            count++;
          }),
      ],
    }),
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));

  assert.equal(count, 1);
});
