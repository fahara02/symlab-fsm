/** Compiler integration tests use real bundles/processes, not mocked IDs. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtemp,
  writeFile,
  readFile,
  open,
  unlink,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { compile } from "./build.mjs";
const api = fileURLToPath(new URL("../index.ts", import.meta.url)).replaceAll(
  "\\",
  "/",
);
const source = `import {state,controlEvent,condition,guard,transitionTable,stateMachine} from ${JSON.stringify(api)};
const a=state("A"),b=state("B"),go=controlEvent("Go"),yes=condition("Yes"),allowed=guard("Allowed");
const table=transitionTable("Example",[[a,go,yes,allowed,b,[]]]);
const machine=stateMachine("Example",{initial:a,table,context:{}});
if(machine.ok){await machine.value.start();const moved=await machine.value.send(go);const graph=machine.value.describe();
console.log(JSON.stringify({ok:moved.ok,compiled:graph.ok&&graph.value.objects.every(x=>x.compiled),ids:graph.ok?graph.value.objects.map(x=>String(x.id)):[]}));}
`;
test("invalid compiler arguments return Results before any filesystem action", async () => {
  for (const options of [
    undefined,
    null,
    {},
    { entry: 42, outfile: "ignored" },
  ]) {
    const result = await compile(options);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "COMPILER_FAILED");
  }
});
test("manifest IDs persist, compile raw rows, and execute in Node without a DOM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fsm-compiler-"));
  try {
    const entry = join(dir, "entry.ts"),
      outfile = join(dir, "app.mjs"),
      manifest = join(dir, "ids.json");
    await writeFile(entry, source);
    const first = await compile({ entry, outfile, manifest });
    assert.equal(first.ok, true, JSON.stringify(first));
    const output = JSON.parse(
      execFileSync(process.execPath, [outfile], { encoding: "utf8" }),
    );
    assert.equal(output.ok, true);
    assert.equal(output.compiled, true);
    assert.equal(new Set(output.ids).size, output.ids.length);
    assert.ok(output.ids.every((id) => BigInt(id) % 2n === 0n));
    const before = await readFile(manifest, "utf8");
    assert.equal((await compile({ entry, outfile, manifest })).ok, true);
    assert.equal(await readFile(manifest, "utf8"), before);
    await writeFile(
      entry,
      source + '\nconst extra=state("Additional state");\n',
    );
    assert.equal((await compile({ entry, outfile, manifest })).ok, true);
    assert.ok(
      BigInt(JSON.parse(await readFile(manifest, "utf8")).next) >
        BigInt(first.value.highWater),
    );
    const lock = await open(manifest + ".lock", "wx");
    await lock.close();
    const blocked = await compile({ entry, outfile, manifest });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, "COMPILER_BUSY");
    await unlink(manifest + ".lock");
    const concurrent = await Promise.all([
      compile({ entry, outfile, manifest }),
      compile({ entry, outfile: join(dir, "second.mjs"), manifest }),
    ]);
    assert.equal(concurrent.filter((result) => result.ok).length, 1);
    assert.equal(
      concurrent.find((result) => !result.ok).error.code,
      "COMPILER_BUSY",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("compiler refuses nonliteral/malformed rows and corrupt ID authorities", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fsm-compiler-invalid-"));
  try {
    const entry = join(dir, "bad.ts"),
      outfile = join(dir, "bad.mjs"),
      manifest = join(dir, "ids.json");
    await writeFile(
      entry,
      source.replace("[a,go,yes,allowed,b,[]]", "[a,go,yes,allowed,b,[],42]"),
    );
    const malformed = await compile({ entry, outfile, manifest });
    assert.equal(malformed.ok, false);
    assert.equal(malformed.error.code, "COMPILER_FAILED");
    await writeFile(entry, source);
    await writeFile(
      manifest,
      '{"version":1,"next":"8","sites":{"broken":{"id":"4","rows":["4"]}}}',
    );
    assert.equal((await compile({ entry, outfile, manifest })).ok, false);
    for (const next of ["0", "3"]) {
      await writeFile(
        manifest,
        JSON.stringify({ version: 1, next, sites: {} }),
      );
      assert.equal((await compile({ entry, outfile, manifest })).ok, false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("namespace and barrel imports compile into the same canonical object API", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fsm-compiler-imports-"));
  try {
    const entry = join(dir, "entry.ts"),
      outfile = join(dir, "app.mjs"),
      manifest = join(dir, "ids.json");
    await writeFile(
      join(dir, "barrel.ts"),
      `export {state as namedState} from ${JSON.stringify(api)};`,
    );
    await writeFile(
      entry,
      `import * as fsm from ${JSON.stringify(api)};import {namedState} from "./barrel.js";
      const a=namedState("A"),table=fsm.transitionTable("Table",[]);const machine=fsm.stateMachine("M",{initial:a,table,context:{}});
      function shadow(fsm: {transitionTable:(s:string)=>string}) { return fsm.transitionTable("text"); }
      function named(transitionTable:(s:string)=>string) { return transitionTable("text"); }
      if(shadow({transitionTable:x=>x})!=="text"||named(x=>x)!=="text")process.exitCode=2;
      console.log(JSON.stringify(machine.ok&&machine.value.describe().value.objects.every(x=>x.compiled)));`,
    );
    const result = await compile({ entry, outfile, manifest });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(
      execFileSync(process.execPath, [outfile], { encoding: "utf8" }).trim(),
      "true",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
