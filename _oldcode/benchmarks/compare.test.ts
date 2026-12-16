import assert from "node:assert/strict";
import test from "node:test";
import { parity } from "./compare.js";
test("ten-state forty-row switch and indexed engines preserve states, context and action traces", async () => {
  const result = await parity();
  assert.equal(result.ok, true, JSON.stringify(result));
});
