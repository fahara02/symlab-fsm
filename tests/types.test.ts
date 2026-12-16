/**
 * Mistakes TypeScript catches before the code runs.
 *
 * Each `@ts-expect-error` line below MUST fail to compile; if the library ever stops
 * catching that mistake, `tsc` reports the unused directive. The test body also runs,
 * so the file is part of the normal test suite.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  action,
  after,
  type ContextOf,
  type ErrorInfo,
  type ErrorOf,
  event,
  every,
  field,
  finalState,
  follower,
  from,
  machine,
  memoryReceipts,
  type OpenState,
  type PayloadOf,
  state,
  type Step,
} from "../index.js";

interface Order {
  paid: number;
}

test("TypeScript checks payloads, contexts and field names", async () => {
  const pay = event<{ amount: number }>("Pay");
  const cancel = event("Cancel");
  const open = state<Order>("Open");

  const created = machine<Order>("Till", {
    initial: open,
    context: { paid: 0 },
    transitions: [
      from(open)
        .on(pay)
        .do(({ context, payload }) => {
          context.paid += payload.amount;
          // @ts-expect-error -- a payload is read-only
          payload.amount = 0;
        }),
      from(open)
        .on(cancel)
        .when(({ context }) => {
          // @ts-expect-error -- a guard may look but not change the context
          context.paid = 0;
          return true;
        }),
    ],
  });
  assert.ok(created.ok);
  const till = created.value;
  await till.start();

  // @ts-expect-error -- "Pay" carries an amount
  await till.send(pay);
  // @ts-expect-error -- the amount is a number
  await till.send(pay, { amount: "five" });
  // @ts-expect-error -- "Cancel" carries no data
  await till.send(cancel, { amount: 1 });

  // @ts-expect-error -- "total" is not a number field of Order
  field<Order>("total");

  // @ts-expect-error -- the context must match the machine's type
  machine<Order>("Wrong", { initial: open, context: { paid: "none" }, transitions: [] });
});

test("TypeScript checks the UML rules it can see: final states and positive delays", () => {
  const working = state<Order>("Working");
  const finished = finalState<Order>("Finished");
  const tick = every(1000);

  from(working).on(tick).to(finished);
  // @ts-expect-error -- nothing leaves a final state
  from(finished).on(tick).to(working);

  // @ts-expect-error -- a delay must be more than 0
  after(0);
  // @ts-expect-error -- a delay must be more than 0
  every(-250);
  // @ts-expect-error -- a receipt store holds at least one receipt
  memoryReceipts<Step<Order>>(0);
  // @ts-expect-error -- a machine cannot start in a final state: it would end before it began
  void machine<Order>("Over", { initial: finished, context: { paid: 0 }, transitions: [] });
  const leader = machine<Order>("Leader", { initial: working, context: { paid: 0 }, transitions: [] });
  if (leader.ok) {
    // @ts-expect-error -- a follower never ends, so its own state may not be final
    void follower<Order>("Display", { of: leader.value, states: [[working, finished]] });
  }

  const computed = Number("5000");
  assert.ok(after(computed)); // not a literal: checked when the machine is built
});

test("TypeScript keeps actions and guards in their places", () => {
  const working = state<Order>("Working");
  const touch = action<Order>("touch", ({ context }) => void (context.paid += 1));
  const go = event("Go");

  // @ts-expect-error -- an action is not a guard
  from(working).on(go).when(touch);
  from(working)
    .on(go)
    // @ts-expect-error -- a guard must answer yes or no
    .when(() => "yes");
  assert.ok(from(working).on(go).do(touch));
});

test("your own code can use the same types: ContextOf, ErrorOf, PayloadOf, OpenState", () => {
  const pay = event<{ amount: number }>("Pay");
  const open = state<Order>("Open");
  const created = machine<Order>("Till", { initial: open, context: { paid: 0 }, transitions: [from(open).on(pay)] });
  assert.ok(created.ok);
  const till = created.value;

  const total = (data: ContextOf<typeof till>): number => data.paid;
  const amount = (payload: PayloadOf<typeof pay>): number => payload.amount;
  const leave = (from: OpenState<Order>): string => from.name;
  const code = (error: ErrorOf<typeof till>): string => error.code;
  const reasons: ErrorInfo = { code: "X", message: "x" };

  assert.equal(till.name, "Till");
  assert.equal(total({ paid: 3 }), 3);
  assert.equal(amount({ amount: 5 }), 5);
  assert.equal(leave(open), "Open");
  assert.equal(code(reasons), "X");
  // @ts-expect-error -- ContextOf<typeof till> is Order: it has no "total"
  total({ total: 3 });
  // @ts-expect-error -- a final state is not an OpenState
  leave(finalState<Order>("Closed"));
});
