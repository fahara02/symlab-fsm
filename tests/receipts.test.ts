/**
 * Safe-to-repeat requests: the same key never runs twice.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  event,
  field,
  finalState,
  from,
  machine,
  manualClock,
  memoryReceipts,
  type ReceiptStore,
  type Scheduler,
  state,
  type Step,
} from "../index.js";
import { expectError, expectOk, flushPromises } from "./helpers.js";

interface Till {
  total: number;
}

const pay = event<{ amount: number }>("Pay");

function till(receipts?: ReceiptStore<Step<Till>>) {
  const total = field<Till>("total");
  const open = state<Till>("Open");
  return expectOk(
    machine<Till>("Till", {
      initial: open,
      context: { total: 0 },
      receipts,
      transitions: [
        from(open)
          .on(pay)
          .do(({ context, payload }) => {
            context.total += payload.amount;
          }),
        from(open).on(event("Reset")).do(total.set(0)),
      ],
    }),
  );
}

test("the same key with the same data is replayed, not run again", async () => {
  const shop = till();
  expectOk(await shop.start());

  const first = expectOk(await shop.send(pay, { amount: 5 }, { key: "order-1" }));
  const again = expectOk(await shop.send(pay, { amount: 5 }, { key: "order-1" }));

  assert.equal(shop.snapshot().context.total, 5);
  assert.equal(first.replayed, false);
  assert.equal(again.replayed, true);
  assert.equal(again.revision, first.revision);
});

test("the same key with different data is a conflict", async () => {
  const shop = till();
  expectOk(await shop.start());
  expectOk(await shop.send(pay, { amount: 5 }, { key: "order-1" }));

  const error = expectError(await shop.send(pay, { amount: 7 }, { key: "order-1" }));

  assert.equal(error.code, "IDEMPOTENCY_CONFLICT");
  assert.equal(shop.snapshot().context.total, 5);
});

test("a full receipt store says so before anything runs, instead of forgetting a receipt", async () => {
  const shop = till(memoryReceipts(1));
  expectOk(await shop.start());
  expectOk(await shop.send(pay, { amount: 1 }, { key: "a" }));

  const error = expectError(await shop.send(pay, { amount: 1 }, { key: "b" }));

  assert.equal(error.code, "RECEIPTS_FULL");
  assert.equal(shop.snapshot().context.total, 1);
});

test("a receipt store that throws is reported, not passed on as a crash", async () => {
  const broken: ReceiptStore<Step<Till>> = {
    run: () => Promise.reject(new Error("disk full")),
  };
  const shop = till(broken);
  expectOk(await shop.start());

  const error = expectError(await shop.send(pay, { amount: 1 }, { key: "a" }));

  assert.equal(error.code, "RECEIPT_STORE_FAILED");
  assert.equal(error.message, "The receipt store failed: disk full");
});

test("two different models that share a name and a store do not replay each other's steps", async () => {
  const store: ReceiptStore<Step<unknown>> = memoryReceipts();
  const start = state("P");
  const next = state("Q");
  const elsewhere = state("R");
  const go = event("Go");
  const first = expectOk(
    machine("Same", { initial: start, context: {}, receipts: store, transitions: [from(start).on(go).to(next)] }),
  );
  const second = expectOk(
    machine("Same", { initial: start, context: {}, receipts: store, transitions: [from(start).on(go).to(elsewhere)] }),
  );
  expectOk(await first.start());
  expectOk(await second.start());
  expectOk(await first.send(go, undefined, { key: "k" }));

  const other = await second.send(go, undefined, { key: "k" });

  assert.equal(expectError(other).code, "IDEMPOTENCY_CONFLICT");
  assert.equal(second.snapshot().state.name, "P");
});

test("copies of one model share their answers through one store", async () => {
  const store: ReceiptStore<Step<unknown>> = memoryReceipts();
  const start = state("P");
  const next = state("Q");
  const go = event("Go");
  const transitions = [from(start).on(go).to(next)];
  const one = expectOk(machine("Copy", { initial: start, context: {}, receipts: store, transitions }));
  const two = expectOk(machine("Copy", { initial: start, context: {}, receipts: store, transitions }));
  expectOk(await one.start());
  expectOk(await two.start());
  expectOk(await one.send(go, undefined, { key: "k" }));

  const replayed = expectOk(await two.send(go, undefined, { key: "k" }));

  assert.equal(replayed.replayed, true);
});

test("the in-memory store forgets the claim of a step that rejected, so the key can be used again", async () => {
  const store: ReceiptStore<number> = memoryReceipts(1);
  await assert.rejects(Promise.resolve(store.run("k", "f", () => Promise.reject(new Error("broken")))));
  const again = await store.run("k", "f", () => Promise.resolve({ ok: true as const, value: 1 }));

  assert.equal(expectOk(again).replayed, false);
});

test("a request refused for a clock that throws holds no slot: once the clock works, the store has room", async () => {
  let broken = true;
  const store: ReceiptStore<number> = memoryReceipts(1, {
    keepForMs: 1000,
    now: () => {
      if (broken) throw new Error("no clock");
      return 0;
    },
  });
  const refused = await store.run("first", "f", () => Promise.resolve({ ok: true as const, value: 1 }));
  assert.equal(expectError(refused).code, "RECEIPT_STORE_FAILED");
  broken = false;

  const next = await store.run("second", "f", () => Promise.resolve({ ok: true as const, value: 2 }));

  assert.equal(expectOk(next).replayed, false);
});

test("a store whose clock cannot be read refuses before anything runs, so a key never runs twice", async () => {
  let runs = 0;
  const store: ReceiptStore<number> = memoryReceipts(5, { now: () => Number.NaN });
  const step = (): Promise<{ ok: true; value: number }> => {
    runs++;
    return Promise.resolve({ ok: true, value: runs });
  };

  const first = await store.run("k", "f", step);
  const second = await store.run("k", "f", step);

  assert.equal(expectError(first).code, "RECEIPT_STORE_FAILED");
  assert.equal(expectError(second).code, "RECEIPT_STORE_FAILED");
  assert.equal(runs, 0);
});

test("a full store with a keep time forgets the oldest claim first", async () => {
  let now = 0;
  const store: ReceiptStore<string> = memoryReceipts(2, { keepForMs: 100, now: () => now });
  const answer = (value: string) => (): Promise<{ ok: true; value: string }> => Promise.resolve({ ok: true, value });
  expectOk(await store.run("first", "f", answer("first")));
  now = 50;
  expectOk(await store.run("second", "f", answer("second")));
  now = 200;

  expectOk(await store.run("third", "f", answer("third")));

  assert.equal(expectOk(await store.run("second", "f", answer("again"))).replayed, true);
  assert.equal(expectOk(await store.run("first", "f", answer("again"))).replayed, false);
});

test("a store with settings that cannot work refuses with the reason; no settings at all is fine", async () => {
  const step = (): Promise<{ ok: true; value: number }> => Promise.resolve({ ok: true, value: 1 });
  const negative: ReceiptStore<number> = memoryReceipts(5, { keepForMs: -1 });
  const noClock: ReceiptStore<number> = memoryReceipts(5, { now: 5 as never });
  const plain: ReceiptStore<number> = memoryReceipts(5, null);

  assert.match(expectError(await negative.run("k", "f", step)).message, /keep time/);
  assert.match(expectError(await noClock.run("k", "f", step)).message, /`now` must be a function/);
  expectOk(await plain.run("k", "f", step));
});

test("a keyed request that ended the machine is replayed on retry, not refused as FINAL_STATE", async () => {
  const open = state("Open");
  const paid = finalState("Paid");
  const pay = event<{ amount: number }>("Pay");
  const till = expectOk(machine("Till", { initial: open, context: {}, transitions: [from(open).on(pay).to(paid)] }));
  expectOk(await till.start());
  const first = expectOk(await till.send(pay, { amount: 5 }, { key: "order-1" }));

  const retry = expectOk(await till.send(pay, { amount: 5 }, { key: "order-1" }));

  assert.equal(first.to.name, "Paid");
  assert.equal(retry.replayed, true);
  assert.equal(retry.to.name, "Paid");
  assert.equal(expectError(await till.send(pay, { amount: 5 }, { key: "order-2" })).code, "FINAL_STATE");
});

test("a store whose options cannot be read says so, not that the keep time is wrong", async () => {
  const options = {
    keepForMs: 10,
    get now(): never {
      throw new Error("no clock here");
    },
  };
  const store: ReceiptStore<number> = memoryReceipts(5, options);

  const answer = await store.run("k", "f", () => Promise.resolve({ ok: true as const, value: 1 }));

  assert.match(expectError(answer).message, /options could not be read \(no clock here\)/);
});

test("a keyed request is replayed after stop() too; a new key is told the machine has stopped, even when the store is full", async () => {
  const open = state("Open");
  const counted = event("Count");
  let runs = 0;
  const store: ReceiptStore<Step<unknown>> = memoryReceipts(1);
  const counter = expectOk(
    machine("Counter", {
      initial: open,
      context: {},
      receipts: store,
      transitions: [
        from(open)
          .on(counted)
          .do(() => void runs++),
      ],
    }),
  );
  expectOk(await counter.start());
  expectOk(await counter.send(counted, undefined, { key: "first" }));
  expectOk(await counter.stop());

  const retry = expectOk(await counter.send(counted, undefined, { key: "first" }));
  const fresh = await counter.send(counted, undefined, { key: "second" });

  assert.equal(retry.replayed, true);
  assert.equal(runs, 1);
  assert.equal(expectError(fresh).code, "STOPPED");
});

test("a store whose own error can be read only once still gives the caller the step it ran, with the problem listed", async () => {
  let reads = 0;
  const failingAfterRunning: ReceiptStore<Step<unknown>> = {
    run: async (_key, _fingerprint, execute) => {
      await execute();
      const error = {
        code: "DB_DOWN",
        get message(): string {
          reads++;
          if (reads > 1) throw new Error("gone");
          return "the database is down";
        },
      };
      return { ok: false, error } as never; // a store breaking its contract, as a database driver might
    },
  };
  const open = state("Open");
  const counted = event("Count");
  let runs = 0;
  const counter = expectOk(
    machine("Counter", {
      initial: open,
      context: {},
      receipts: failingAfterRunning,
      transitions: [
        from(open)
          .on(counted)
          .do(() => void runs++),
      ],
    }),
  );
  expectOk(await counter.start());

  const step = expectOk(await counter.send(counted, undefined, { key: "k" }));

  assert.equal(runs, 1);
  assert.equal(step.failures.at(-1)?.phase, "receipt");
  assert.equal(step.failures.at(-1)?.error.code, "RECEIPT_STORE_FAILED");
});

test("a clock whose cancel fires the timer does not make the store look late", async () => {
  const firesOnCancel: Scheduler = {
    schedule(_delayMs, fire) {
      return () => fire();
    },
  };
  const open = state("Open");
  const counted = event("Count");
  const counter = expectOk(
    machine("Counter", {
      initial: open,
      context: {},
      scheduler: firesOnCancel,
      transitions: [
        from(open)
          .on(counted)
          .do(() => undefined),
      ],
    }),
  );
  expectOk(await counter.start());

  const step = expectOk(await counter.send(counted, undefined, { key: "k" }));

  assert.deepEqual(step.failures, []);
});

test("a store deadline from an earlier arming never fires, even when the clock cannot cancel it", async () => {
  const clock = manualClock();
  const cannotCancel: Scheduler = {
    schedule(delayMs, fire) {
      clock.schedule(delayMs, fire);
      return () => {
        throw new Error("this clock cannot cancel");
      };
    },
  };
  let save = (): void => undefined;
  const slowSaver: ReceiptStore<Step<unknown>> = {
    run: async (_key, _fingerprint, execute) => {
      const result = await execute();
      await new Promise<void>((saved) => {
        save = saved;
      });
      return { ok: true, value: { replayed: false, result } };
    },
  };
  const open = state("Open");
  const counted = event("Count");
  const counter = expectOk(
    machine("Counter", {
      initial: open,
      context: {},
      scheduler: cannotCancel,
      timeoutMs: 1000,
      receipts: slowSaver,
      transitions: [
        from(open)
          .on(counted)
          .do(() => new Promise<void>((done) => clock.schedule(600, done))),
      ],
    }),
  );
  expectOk(await counter.start());

  const sent = counter.send(counted, undefined, { key: "k" });
  await flushPromises();
  clock.advance(600);
  await flushPromises();
  clock.advance(400);
  await flushPromises();
  save();

  assert.deepEqual(expectOk(await sent).failures, []);
});
