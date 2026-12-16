/**
 * The browser lab, in one command.
 *
 *   npm run lab              build, serve, open the browser, rebuild and reload on every save
 *   npm run lab -- --build   build example/lab/app.js once and stop (used by lab:check)
 *   npm run lab -- --no-open serve without opening a browser
 *
 * The bundle (example/lab/app.js) is generated, so it is not committed.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";

const lab = fileURLToPath(new URL("../example/lab/", import.meta.url));
const flags = new Set(process.argv.slice(2));

const options = {
  entryPoints: [`${lab}main.ts`],
  outfile: `${lab}app.js`,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  sourcemap: true,
  logLevel: "info",
};

if (flags.has("--build")) {
  await build(options);
} else {
  // While serving, the page reloads itself whenever a rebuild finishes.
  const reload = "new EventSource('/esbuild').addEventListener('change', () => location.reload());";
  const watcher = await context({ ...options, banner: { js: reload } });
  await watcher.watch();
  const { port } = await watcher.serve({ servedir: lab, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${port}/`;
  console.log(`\nState Machine Lab: ${url}\nSaving any file rebuilds and reloads the page. Ctrl+C stops.\n`);
  if (!flags.has("--no-open")) openBrowser(url);
}

/** Opens the default browser; if that fails, the printed address still works. */
function openBrowser(url) {
  const commands = { win32: ["cmd", ["/c", "start", "", url]], darwin: ["open", [url]] };
  const [command, args] = commands[process.platform] ?? ["xdg-open", [url]];
  spawn(command, args, { stdio: "ignore", detached: true })
    .on("error", () => undefined)
    .unref();
}
