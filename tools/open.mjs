/**
 * Opens a page of this folder in the default browser.
 *
 *   node tools/open.mjs _oldcode/example/index.html
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const url = pathToFileURL(resolve(process.argv[2] ?? "")).href;
const commands = { win32: ["cmd", ["/c", "start", "", url]], darwin: ["open", [url]] };
const [command, args] = commands[process.platform] ?? ["xdg-open", [url]];
spawn(command, args, { stdio: "ignore", detached: true })
  .on("error", () => undefined)
  .unref();
console.log(`Opened ${url}`);
