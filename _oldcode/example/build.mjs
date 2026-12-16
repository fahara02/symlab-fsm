/** Standalone browser artifact. The very same compiler also targets Node. */
import { compile } from "../compiler/build.mjs";
import { fileURLToPath } from "node:url";
const result = await compile({
  entry: fileURLToPath(new URL("./main.ts", import.meta.url)),
  outfile: fileURLToPath(new URL("./app.js", import.meta.url)),
  platform: "browser",
  format: "iife",
});
console.log(JSON.stringify(result));
if (!result.ok) process.exitCode = 1;
