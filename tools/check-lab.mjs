/**
 * Clicks through the browser lab like a visitor would, and checks what it shows.
 *
 *   npm run lab:check            (or: node tools/check-lab.mjs [screenshot folder])
 *
 * Serves the library folder on a local port, opens example/lab/index.html in the
 * installed Chrome (headless), then: starts cooking, tries the door (refused), steps
 * the clock by hand, and stops. Any console error fails the check. Screenshots are
 * written to the folder given (default: the system temp folder).
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const shots = process.argv[2] ?? tmpdir();
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
  ".md": "text/plain",
};

const server = createServer(async (request, response) => {
  const path = normalize(join(root, decodeURIComponent(new URL(request.url, "http://lab").pathname)));
  if (!path.startsWith(root)) return void response.writeHead(403).end();
  try {
    response
      .writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" })
      .end(await readFile(path));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/example/lab/index.html`;

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const problems = [];
page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
page.on("pageerror", (error) => problems.push(error.message));

const expectText = async (selector, expected) => {
  const actual = (await page.textContent(selector))?.trim();
  if (!actual?.includes(expected)) problems.push(`${selector}: expected "${expected}", saw "${actual}"`);
};
const shot = (name) => page.screenshot({ path: join(shots, `fsm-lab-${name}.png`), fullPage: true });

await page.goto(url);
await page.waitForSelector("#controller-diagram svg");
await expectText("#controller-state", "Idle");
await shot("1-start");

await page.click("#play"); // pause time so the story is deterministic
await page.click("[data-event=start]");
await expectText("#controller-state", "Cooking");
await expectText("#explanation-title", "Idle → Cooking");
await shot("2-cooking");

await page.click("#door");
await expectText("#explanation-title", "was refused");
await expectText("#explanation-lines", "door can open while cooking");
await shot("3-refused");

await page.click("#step");
await page.waitForTimeout(200);
await expectText("#digits", "00:59");
await page.click("[data-event=stop]");
await expectText("#controller-state", "Idle");
await page.click("#door");
await expectText("#controller-state", "Door open");
await shot("4-door-open");

await browser.close();
server.close();
if (problems.length > 0) {
  console.error(`Lab check failed:\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log(`Lab check passed. Screenshots in ${shots}`);
}
