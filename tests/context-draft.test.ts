/**
 * Copy-on-write context drafts: an action changes only what it touches, untouched
 * sealed parts are shared, failed actions leave nothing behind, and the data never
 * holds a Proxy.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { event, from, machine, state } from "../index.js";
import { expectError, expectOk } from "./helpers.js";

interface Row {
  id: number;
  v: number;
}

interface DraftContext {
  count: number;
  list: Row[];
  meta?: { a: number };
  extra?: unknown;
  copy?: unknown;
  self?: unknown;
  optional?: number;
}

const go = event("Go");
const again = event("Again");

function machineWith(effect: (context: DraftContext) => void, context: DraftContext) {
  const a = state<DraftContext>("A");
  return expectOk(
    machine<DraftContext>("Draft", {
      initial: a,
      context,
      transitions: [
        from(a)
          .on(go)
          .do(({ context: draft }) => effect(draft)),
        from(a)
          .on(again)
          .do(({ context: draft }) => void draft.count++),
      ],
    }),
  );
}

test("changing one field copies only that object; an untouched large list is shared and sealed", async () => {
  const list: Row[] = Array.from({ length: 10_000 }, (_, id) => ({ id, v: id }));
  const fsm = machineWith((context) => void context.count++, { count: 0, list });
  expectOk(await fsm.start());
  const before = fsm.snapshot();

  expectOk(await fsm.send(go));
  const after = fsm.snapshot();

  assert.equal(after.context.count, 1);
  assert.equal(after.context.list, before.context.list, "the untouched list is shared, not copied");
  assert.equal(Object.isFrozen(after.context.list), true);
  assert.equal(Object.isFrozen(after.context.list[0]), true);
});

test("nested objects and arrays are copied when changed; push, splice and delete work", async () => {
  const fsm = machineWith(
    (context) => {
      context.meta!.a = 2;
      context.list[0]!.v = 10;
      context.list.push({ id: 2, v: 20 });
      context.list.splice(1, 1);
      delete context.optional;
    },
    {
      count: 0,
      list: [
        { id: 0, v: 0 },
        { id: 1, v: 1 },
      ],
      meta: { a: 1 },
      optional: 5,
    },
  );
  expectOk(await fsm.start());

  expectOk(await fsm.send(go));

  const snapshot = fsm.snapshot();
  assert.deepEqual(snapshot.context.meta, { a: 2 });
  assert.deepEqual(snapshot.context.list, [
    { id: 0, v: 10 },
    { id: 2, v: 20 },
  ]);
  assert.equal("optional" in snapshot.context, false);
  assert.equal(Object.isFrozen(snapshot.context.meta), true);
  assert.equal(Object.isFrozen(snapshot.context.list), true);
  assert.equal(Object.isFrozen(snapshot.context.list[0]), true);
});

test("assigned objects are copied in and frozen; an outside object is never frozen or shared", async () => {
  const outside = { nested: { v: 1 } };
  const fsm = machineWith(
    (context) => {
      context.extra = outside;
    },
    { count: 0, list: [] },
  );
  expectOk(await fsm.start());

  expectOk(await fsm.send(go));
  outside.nested.v = 99;

  assert.deepEqual(fsm.snapshot().context.extra, { nested: { v: 1 } });
  assert.notEqual(fsm.snapshot().context.extra, outside);
  assert.equal(Object.isFrozen(fsm.snapshot().context.extra), true);
  assert.equal(Object.isFrozen(outside), false);
  assert.equal(Object.isFrozen(outside.nested), false);
});

test("a draft proxy assigned to another field is unwrapped: the machine's data never holds a Proxy", async () => {
  const result: { proxy?: unknown } = {};
  const fsm = machineWith(
    (context) => {
      const meta = context.meta!;
      result.proxy = meta;
      context.copy = meta;
      context.meta!.a = 7;
    },
    { count: 0, list: [], meta: { a: 1 } },
  );
  expectOk(await fsm.start());

  expectOk(await fsm.send(go));

  const snapshot = fsm.snapshot();
  assert.deepEqual(snapshot.context.meta, { a: 7 });
  assert.deepEqual(snapshot.context.copy, { a: 7 });
  assert.equal(Object.isFrozen(snapshot.context.copy), true);
  (result.proxy as { a: number }).a = 1000;
  assert.deepEqual(snapshot.context.meta, { a: 7 });
});

test("a failed action's copy-on-write changes are undone, and the next event still works", async () => {
  const fsm = machineWith(
    (context) => {
      context.list.push({ id: 9, v: 9 });
      context.meta!.a = 100;
      throw new Error("half done");
    },
    { count: 0, list: [{ id: 0, v: 0 }], meta: { a: 1 } },
  );
  expectOk(await fsm.start());

  const step = expectOk(await fsm.send(go));

  assert.equal(step.failures[0]?.error.code, "HANDLER_THREW");
  assert.deepEqual(fsm.snapshot().context.list, [{ id: 0, v: 0 }]);
  assert.deepEqual(fsm.snapshot().context.meta, { a: 1 });
  expectOk(await fsm.send(again));
  assert.equal(fsm.snapshot().context.count, 1);
});

test("non-plain values assigned by an action are refused with their exact path and leave the data as it was", async () => {
  const cases: readonly (readonly [string, (context: DraftContext) => void])[] = [
    ["context.extra is a Date", (context) => void (context.extra = new Date(0))],
    ["context.extra is undefined", (context) => void (context.extra = undefined)],
    ["context.self refers back to itself", (context) => void (context.self = context)],
  ];
  for (const [expected, effect] of cases) {
    const fsm = machineWith(effect, { count: 0, list: [], meta: { a: 1 } });
    expectOk(await fsm.start());

    const step = expectOk(await fsm.send(go));

    assert.equal(step.failures[0]?.error.code, "INVALID_DATA");
    assert.match(step.failures[0]?.error.message ?? "", new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(fsm.snapshot().context.count, 0);
    assert.deepEqual(fsm.snapshot().context.meta, { a: 1 });
  }
});

test("an array hole created by an action is refused; shrinking length works", async () => {
  const holey = machineWith(
    (context) => {
      delete context.list[1];
    },
    {
      count: 0,
      list: [
        { id: 0, v: 0 },
        { id: 1, v: 1 },
        { id: 2, v: 2 },
      ],
    },
  );
  expectOk(await holey.start());
  const failed = expectOk(await holey.send(go));
  assert.equal(failed.failures[0]?.error.code, "INVALID_DATA");
  assert.match(failed.failures[0]?.error.message ?? "", /list/);

  const shrinking = machineWith(
    (context) => {
      context.list.length = 1;
    },
    {
      count: 0,
      list: [
        { id: 0, v: 0 },
        { id: 1, v: 1 },
      ],
    },
  );
  expectOk(await shrinking.start());
  expectOk(await shrinking.send(go));
  assert.deepEqual(shrinking.snapshot().context.list, [{ id: 0, v: 0 }]);
});

test("a Proxy kept by an action cannot change the data after its step", async () => {
  let kept: DraftContext | undefined;
  const fsm = machineWith(
    (context) => {
      context.count = 5;
      kept = context;
    },
    { count: 0, list: [], meta: { a: 1 } },
  );
  expectOk(await fsm.start());
  expectOk(await fsm.send(go));

  kept!.count = 1234;
  kept!.meta!.a = 99;

  assert.equal(fsm.snapshot().context.count, 5);
  assert.equal(fsm.snapshot().context.meta!.a, 1);
  assert.equal(Object.isFrozen(fsm.snapshot().context), true);
});

test("reading the context without changing it leaves the same sealed data in place", async () => {
  let read = 0;
  const fsm = machineWith(
    (context) => {
      read += context.count + context.list.length;
    },
    { count: 2, list: [{ id: 0, v: 0 }], meta: { a: 1 } },
  );
  expectOk(await fsm.start());
  const before = fsm.snapshot();

  expectOk(await fsm.send(go));

  assert.equal(read, 3);
  assert.equal(fsm.snapshot().context, before.context);
});

test("assigned invalid nested values report the exact place and never freeze outside data", async () => {
  const outside = { level: 1 };
  const fsm = machineWith(
    (context) => {
      context.extra = { outside, when: new Date(0) };
    },
    { count: 0, list: [] },
  );
  expectOk(await fsm.start());

  const step = expectOk(await fsm.send(go));

  assert.match(step.failures[0]?.error.message ?? "", /context\.extra\.when is a Date/);
  assert.equal(Object.isFrozen(outside), false);
  assert.equal(
    expectError(await machine("M", { initial: state("A"), context: new Date() as never, transitions: [] })).code,
    "INVALID_DEFINITION",
  );
});
