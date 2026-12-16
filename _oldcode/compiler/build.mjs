/**
 * Build adapter only: Node + esbuild + Babel's TypeScript parser.
 * None of these dependencies enters the FSM runtime.
 *
 * exclusive manifest lock -> allocate even IDs -> persist high-water mark
 *        -> source wrappers with literal IDs -> esbuild -> release lock
 *
 * IDs are never recycled, including after failed builds. Runtime-generated
 * instances use the disjoint odd-ID namespace (see definitions/identity.ts).
 */
import { open, readFile, rename, mkdir, unlink } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";
const traverse = traverseModule.default ?? traverseModule;

const root = fileURLToPath(new URL("../", import.meta.url));
const identity = fileURLToPath(
  new URL("../definitions/identity.ts", import.meta.url),
).replaceAll("\\", "/");
const api = resolve(root, "index");
const factories = new Set([
  "state",
  "stateAction",
  "stateEvent",
  "transitionAction",
  "controlAction",
  "event",
  "controlEvent",
  "syncEvent",
  "condition",
  "guard",
  "controlValue",
  "syncCondition",
  "syncLink",
  "transitionTable",
  "stateMachine",
]);
const ok = (value) => ({ ok: true, value, error: null, trace: [] });
const fail = (code, message) => ({
  ok: false,
  value: null,
  error: { source: "fsm", code, message },
  trace: [{ phase: "configuration" }],
});

function visit(node, action) {
  if (!node || typeof node !== "object") return;
  if (typeof node.type === "string") action(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "tokens" || key === "comments") continue;
    if (Array.isArray(value)) for (const child of value) visit(child, action);
    else if (value && typeof value === "object") visit(value, action);
  }
}

/** Resolve lexical imports; a shadowing parameter is not an FSM factory. */
function importedCalls(ast) {
  const starts = new Set();
  traverse(ast, {
    CallExpression(path) {
      const callee = path.node.callee;
      const name =
        callee.type === "Identifier"
          ? callee.name
          : callee.type === "MemberExpression" &&
              callee.object.type === "Identifier"
            ? callee.object.name
            : null;
      const binding = name ? path.scope.getBinding(name) : null;
      if (
        binding &&
        ["ImportSpecifier", "ImportNamespaceSpecifier"].includes(
          binding.path.node.type,
        )
      )
        starts.add(path.node.start);
    },
  });
  return starts;
}

async function exportedFactory(path, name, seen = new Set()) {
  const modulePath = resolve(path).replace(/\.(?:ts|js)$/u, "");
  if (modulePath === api) return factories.has(name) ? name : null;
  if (seen.has(modulePath + ":" + name)) return null;
  seen.add(modulePath + ":" + name);
  let source;
  try {
    source = await readFile(modulePath + ".ts", "utf8");
  } catch {
    return null;
  }
  const ast = parse(source, { sourceType: "module", plugins: ["typescript"] });
  for (const statement of ast.program.body) {
    if (
      statement.type === "ExportAllDeclaration" &&
      (statement.source.value.startsWith(".") ||
        isAbsolute(statement.source.value))
    ) {
      const found = await exportedFactory(
        resolve(dirname(modulePath), statement.source.value),
        name,
        seen,
      );
      if (found) return found;
    }
    if (
      statement.type === "ExportNamedDeclaration" &&
      (statement.source?.value.startsWith(".") ||
        isAbsolute(statement.source?.value ?? ""))
    )
      for (const specifier of statement.specifiers) {
        if (
          specifier.type === "ExportSpecifier" &&
          specifier.exported.name === name
        ) {
          const found = await exportedFactory(
            resolve(dirname(modulePath), statement.source.value),
            specifier.local.name,
            seen,
          );
          if (found) return found;
        }
      }
  }
  return null;
}

async function transform(source, path, manifest) {
  const ast = parse(source, { sourceType: "module", plugins: ["typescript"] });
  const imports = new Map(),
    namespaces = new Map();
  for (const node of ast.program.body)
    if (node.type === "ImportDeclaration") {
      const imported = resolve(dirname(path), node.source.value).replace(
        /\.(?:ts|js)$/u,
        "",
      );
      if (
        !node.source.value.startsWith(".") &&
        !node.source.value.includes(":")
      )
        continue;
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportSpecifier") {
          const kind = await exportedFactory(imported, specifier.imported.name);
          if (kind) imports.set(specifier.local.name, kind);
        } else if (specifier.type === "ImportNamespaceSpecifier") {
          const members = new Map();
          for (const name of factories) {
            const kind = await exportedFactory(imported, name);
            if (kind) members.set(name, kind);
          }
          if (members.size) namespaces.set(specifier.local.name, members);
        }
      }
    }
  if (!imports.size && !namespaces.size) return ok(source);
  const lexicalImports = importedCalls(ast);
  const calls = [];
  visit(ast, (node) => {
    if (node.type !== "CallExpression" || !lexicalImports.has(node.start))
      return;
    const callee = node.callee;
    const kind =
      callee.type === "Identifier"
        ? imports.get(callee.name)
        : callee.type === "MemberExpression" &&
            !callee.computed &&
            callee.object.type === "Identifier"
          ? namespaces.get(callee.object.name)?.get(callee.property.name)
          : undefined;
    if (kind) calls.push({ node, kind });
  });
  if (!calls.length) return ok(source);
  // The generated import must not shadow user source.
  let helper = "__fsmDefinition";
  while (source.includes(helper)) helper += "_";
  const edits = [];
  for (const { node, kind } of calls.sort(
    (a, b) => a.node.start - b.node.start,
  )) {
    let rowCount = 0;
    if (kind === "transitionTable") {
      const rows = node.arguments[1];
      if (
        rows?.type !== "ArrayExpression" ||
        rows.elements.some(
          (row) => row?.type !== "ArrayExpression" || row.elements.length !== 6,
        )
      )
        return fail(
          "COMPILER_FAILED",
          "A compiled transition table requires literal six-column rows.",
        );
      rowCount = rows.elements.length;
    }
    const key = JSON.stringify([
      relative(root, path).replaceAll("\\", "/"),
      node.start,
      node.end,
      kind,
      source.slice(node.start, node.end),
    ]);
    let entry = manifest.sites[key];
    if (!entry) {
      const allocate = () => {
        manifest.next = (BigInt(manifest.next) + 2n).toString();
        return manifest.next;
      };
      entry = {
        id: allocate(),
        rows: Array.from({ length: rowCount }, allocate),
      };
      manifest.sites[key] = entry;
    }
    if (entry.rows.length !== rowCount)
      return fail(
        "COMPILER_FAILED",
        "The ID manifest does not match its source table.",
      );
    edits.push({
      at: node.start,
      text: `${helper}(${entry.id}n,[${entry.rows.map((id) => id + "n").join(",")}],()=>`,
    });
    edits.push({ at: node.end, text: ")" });
  }
  let output = source;
  // Insert from right to left so source locations remain exact; nested factories work.
  for (const edit of edits.sort((a, b) => b.at - a.at))
    output = output.slice(0, edit.at) + edit.text + output.slice(edit.at);
  return ok(
    `import { __atDefinition as ${helper} } from ${JSON.stringify(identity)};\n` +
      output,
  );
}

/** One manifest is the identity authority for all builds that exchange definitions. */
export async function compile(options) {
  let lock;
  let manifest, manifestPath, lockPath;
  const persist = async () => {
    const temp = manifestPath + ".tmp";
    const file = await open(temp, "w");
    try {
      await file.writeFile(JSON.stringify(manifest, null, 2) + "\n");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, manifestPath);
  };
  try {
    if (
      !options ||
      typeof options.entry !== "string" ||
      !options.entry.trim() ||
      typeof options.outfile !== "string" ||
      !options.outfile.trim() ||
      (options.manifest !== undefined &&
        (typeof options.manifest !== "string" || !options.manifest.trim())) ||
      (options.platform !== undefined &&
        !["node", "browser"].includes(options.platform))
    )
      return fail(
        "COMPILER_FAILED",
        "Supply valid entry, output and compiler configuration.",
      );
    manifestPath = resolve(
      options.manifest ?? resolve(root, "compiler/ids.json"),
    );
    lockPath = manifestPath + ".lock";
    await mkdir(dirname(manifestPath), { recursive: true });
    try {
      lock = await open(lockPath, "wx");
    } catch (error) {
      return fail(
        error?.code === "EEXIST" ? "COMPILER_BUSY" : "COMPILER_FAILED",
        "Cannot acquire the compiler ID manifest.",
      );
    }
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT")
        return fail("COMPILER_FAILED", "Cannot read the compiler ID manifest.");
      manifest = { version: 1, next: "2", sites: {} };
    }
    const seen = new Set(["1", "2"]);
    if (
      manifest.version !== 1 ||
      typeof manifest.next !== "string" ||
      !/^[0-9]+$/u.test(manifest.next) ||
      BigInt(manifest.next) < 2n ||
      BigInt(manifest.next) % 2n !== 0n ||
      !manifest.sites ||
      typeof manifest.sites !== "object"
    )
      return fail("COMPILER_FAILED", "Invalid compiler ID manifest.");
    for (const site of Object.values(manifest.sites))
      for (const id of [site.id, ...site.rows]) {
        if (
          typeof id !== "string" ||
          !/^[0-9]+$/u.test(id) ||
          BigInt(id) % 2n !== 0n ||
          BigInt(id) < 4n ||
          BigInt(id) > BigInt(manifest.next) ||
          seen.has(id)
        )
          return fail(
            "COMPILER_FAILED",
            "Invalid or reused compiler definition ID.",
          );
        seen.add(id);
      }
    let transformFailure = null;
    const result = await build({
      entryPoints: [resolve(options.entry)],
      outfile: resolve(options.outfile),
      bundle: true,
      platform: options.platform ?? "node",
      format: options.format ?? "esm",
      target: "es2022",
      legalComments: "none",
      logLevel: "silent",
      write: false,
      metafile: true,
      plugins: [
        {
          name: "fsm-definition-compiler",
          setup(builder) {
            builder.onLoad({ filter: /\.ts$/ }, async (args) => {
              try {
                const source = await readFile(args.path, "utf8"),
                  compiled = await transform(source, args.path, manifest);
                if (!compiled.ok) {
                  transformFailure = compiled;
                  return { errors: [{ text: compiled.error.message }] };
                }
                return {
                  contents: compiled.value,
                  loader: "ts",
                  resolveDir: dirname(args.path),
                };
              } catch {
                return { errors: [{ text: "Cannot compile the FSM source." }] };
              }
            });
          },
        },
      ],
    });
    await persist(); // Reserve IDs durably before publishing any executable output.
    const { writeFile } = await import("node:fs/promises");
    await mkdir(dirname(resolve(options.outfile)), { recursive: true });
    for (const output of result.outputFiles)
      await writeFile(output.path, output.contents);
    if (transformFailure) return transformFailure;
    return ok({
      outfile: resolve(options.outfile),
      highWater: manifest.next,
      sites: Object.keys(manifest.sites).length,
    });
  } catch (error) {
    // Failed attempts still retire allocated numbers; they are never handed out again.
    if (manifest && lock)
      try {
        await persist();
      } catch {
        return fail(
          "COMPILER_FAILED",
          "Cannot persist the compiler ID reservation.",
        );
      }
    const diagnostics = Array.isArray(error?.errors)
      ? error.errors.map((item) => String(item.text))
      : [error instanceof Error ? error.message : "Compiler operation failed."];
    const result = fail(
      "COMPILER_FAILED",
      "The FSM build failed. Check source types and literal table rows.",
    );
    return { ...result, error: { ...result.error, diagnostics } };
  } finally {
    if (lock)
      try {
        await lock.close();
        await unlink(lockPath);
      } catch {
        return fail(
          "COMPILER_FAILED",
          "Cannot release the compiler ID manifest lock.",
        );
      }
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const [entry, outfile, platform = "node", manifest] = process.argv.slice(2);
  const result =
    entry && outfile
      ? await compile({
          entry,
          outfile,
          platform,
          manifest,
          format: platform === "browser" ? "iife" : "esm",
        })
      : fail(
          "COMPILER_FAILED",
          "Usage: node compiler/build.mjs entry.ts output.js [node|browser] [manifest.json]",
        );
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
