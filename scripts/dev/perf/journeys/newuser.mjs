/**
 * A brand-new person's first session, timed: empty database, first page, quick setup, the empty
 * dashboard, every main page with nothing in it, first contact, first reminder, first search.
 *
 *   node scripts/dev/perf/journeys/newuser.mjs --builds=base,opt --runs=10 --out=raw.json [--port=4111]
 *
 * Every run gets its own server process on a fresh copy of the empty account, because a second
 * run on the same database would no longer be a new user. The first request therefore also pays
 * the server's cold start, reported apart (`server boot`, `first page (cold server)`).
 * Sign-up itself (Clerk) cannot run here: see the audit's limitations.
 */
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import { flag, sleep, writeJson } from "../../../../latency/lib/stats.mjs";

const BUILDS = flag("builds", "base").split(",");
const RUNS = Number(flag("runs", "3"));
const PORT = Number(flag("port", "4111"));
const OUT = flag("out", ".data/tmp/newuser.json");
const samples = [];

async function boot(build) {
  const t = performance.now();
  const child = spawn(process.execPath, ["scripts/dev/perf/journeys/serve.mjs", `--build=${build}`, "--tier=new", `--port=${PORT}`], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => (log += d)); child.stderr.on("data", (d) => (log += d));
  while (!log.includes("ready build=")) { if (child.exitCode != null) throw new Error(`server exited: ${log.slice(-300)}`); await sleep(25); }
  return { child, ms: performance.now() - t };
}

const busy = `[...document.querySelectorAll('[data-slot="skeleton"], main [aria-busy="true"]')].some((e) => e.getBoundingClientRect().height > 0)`;

async function run(browser, build, n) {
  const rec = (step, ms, extra = {}) => samples.push({ target: build, tier: "new", profile: "desktop", step, run: n, ms, ...extra });
  const { child, ms } = await boot(build);
  rec("server boot (copy + start)", ms);
  const base = `https://localhost:${PORT}`;
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: -1, uploadThroughput: -1 });
  const step = async (name, act, ready) => {
    const t = performance.now();
    await act();
    await page.waitForFunction(ready, null, { polling: "raf" });
    rec(name, performance.now() - t);
    await sleep(500);
  };
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const heading = (re) => `[...document.querySelectorAll('h1,h2,h3')].some((h) => ${re}.test(h.innerText) && h.getBoundingClientRect().height > 0)`;
  let at = "start";
  const go = async (name, act, ready) => { at = name; await step(name, act, ready); };
  try {
    await go("first page (cold server)", () => page.goto(`${base}/`, { waitUntil: "commit" }), `!!document.querySelector('h1, main') && document.readyState !== 'loading'`);
    await go("open app -> welcome", () => page.goto(`${base}/dashboard`, { waitUntil: "commit" }), `location.pathname === '/onboarding' && ${heading("/Welcome to Orbit/")}`);
    await sleep(800);
    await page.getByText("I agree", { exact: true }).click();
    await go("start quick setup", () => button("Set up quickly").click(), heading("/Where can Orbit find you/"));
    await go("no LinkedIn", () => button("I don’t use LinkedIn").click(), `[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Skip About you')`);
    await go("skip About you", () => button("Skip About you").click(), heading("/Add your first people/"));
    await go("skip people", () => button("I’ll add people later").click(), heading("/Here’s what Orbit can do|Bring in the people you email/"));
    await go("finish -> empty dashboard", () => button("Skip to the dashboard").click(), `location.pathname === '/dashboard' && !${busy} && ${heading("/Your orbit is empty/")}`);
    await sleep(1200);
    for (const path of ["/contacts", "/reminders", "/capture", "/chat", "/graph", "/radar", "/meetings", "/knowledge", "/events", "/settings"]) {
      const link = page.locator(path === "/capture" ? "a[href='/capture']" : `aside a[href='${path}'], nav a[href='${path}']`).locator("visible=true").first();
      if (!(await link.count())) continue;
      await link.hover(); await sleep(120);
      await go(`first visit ${path}`, () => link.click({ noWaitAfter: true }), `location.pathname === ${JSON.stringify(path)} && !${busy} && !!document.querySelector('main h1, main h2, main textarea')`);
    }
    await page.goto(`${base}/contacts/new`); await page.waitForFunction(`!${busy}`); await sleep(900);
    await page.getByLabel("Full name").fill("Priya Firstcontact");
    await page.getByPlaceholder("jason@orbit.com").fill("priya.first@example.com");
    await go("add first contact", () => button("Add contact").click(), `/^\\/contacts\\/[0-9a-f-]{36}$/.test(location.pathname) && !${busy} && ${heading("/Priya Firstcontact/")}`);
    await go("contact is on the list", () => page.goto(`${base}/contacts`, { waitUntil: "commit" }), `!!document.body && document.querySelector('main')?.innerText.includes('Priya Firstcontact')`);
    rec("check: persisted", 0, { ok: true });
  } catch (e) {
    samples.push({ target: build, tier: "new", step: at, run: n, error: String(e.message).split("\n")[0].slice(0, 200) });
    if (flag("shots")) await page.screenshot({ path: `.data/tmp/new-${build}-${n}.png` }).catch(() => {});
  } finally {
    await context.close();
    child.kill();
    await new Promise((r) => (child.exitCode != null ? r() : child.once("exit", r)));
    await sleep(300);
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (let n = 0; n < RUNS; n++) for (const b of n % 2 ? [...BUILDS].reverse() : BUILDS) await run(browser, b, n);
} finally {
  await browser.close();
  writeJson(OUT, { suite: "newuser", tier: "new", profile: "desktop", runs: RUNS, targets: BUILDS, browser: `Chrome ${browser.version()}`, node: process.version, at: new Date().toISOString(), samples });
}
for (const e of samples.filter((s) => s.error)) console.log("  ", e.target, e.step, e.run, e.error);
