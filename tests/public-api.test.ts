import assert from "node:assert/strict";
import { test } from "node:test";
import * as publicApi from "../index.js";

/** The runtime surface of v1. Change this list only with a major version. */
const frozenPublicRuntime = [
  "action",
  "actions",
  "after",
  "arrowLabel",
  "checkReachable",
  "describeState",
  "describeTransition",
  "done",
  "err",
  "event",
  "every",
  "field",
  "finalState",
  "follower",
  "from",
  "guard",
  "isFsmError",
  "machine",
  "manualClock",
  "memoryReceipts",
  "not",
  "ok",
  "realClock",
  "state",
  "toMermaid",
  "toTable",
];

test("the v1 public runtime API is frozen", () => {
  assert.deepEqual(Object.keys(publicApi).sort(), frozenPublicRuntime);
});
