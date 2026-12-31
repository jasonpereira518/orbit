/**
 * Evidence for one slow workflow: a request waterfall (text), screenshots and a Playwright trace.
 * For looking, not for timing: tracing itself slows the page.
 *
 *   node scripts/dev/perf/journeys/trace.mjs --targets=base=4101,final=4102 --out=.data/raw/traces
 *
 * Needs servers started by serve.mjs. Workflows: open Chat directly, first click on Capture, add a
 * contact. Open a trace with `npx playwright show-trace <file>`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { flag, sleep } from "../../../../latency/lib/stats.mjs";

const TARGETS = flag("targets", "base=4101").split(",").map((t) => t.split("="));
const OUT = flag("out", ".data/raw/traces");
mkdirSync(OUT, { recursive: true });

const link = (page, path) => page.locator(`a[href='${path}']`).locator("visible=true").first();
const press = async (el) => { await el.hover(); await sleep(120); await el.click({ noWaitAfter: true }); };

const ONLY = flag("only", "").split(",").filter(Boolean);
const FLOWS = {
  "chat-direct": { at: null, act: (page, base) => page.goto(`${base}/chat`, { waitUntil: "commit" }) },
  "capture-first-click": { at: "/dashboard", act: (page) => press(link(page, "/capture")) },
  "add-contact": {
    at: "/contacts/new",
    prepare: async (page) => {
      await page.getByLabel("Full name").fill("Trace Example");
      await page.getByPlaceholder("jason@orbit.com").fill("trace@example.com");
    },
    act: (page) => page.getByRole("button", { name: "Add contact", exact: true }).click({ noWaitAfter: true }),
  },
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
for (const [name, port] of TARGETS) for (const [flow, { at, prepare, act }] of Object.entries(FLOWS).filter(([f]) => !ONLY.length || ONLY.includes(f))) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: -1, uploadThroughput: -1 });
  const base = `https://localhost:${port}`;
  try {
    if (at) { await page.goto(base + at); await sleep(2500); }
    if (prepare) await prepare(page);
    await context.tracing.start({ screenshots: true, snapshots: false });
    const rows = [], seen = new Map(), t0 = Date.now();
    page.on("request", (r) => seen.set(r, Date.now() - t0));
    page.on("requestfinished", async (r) => {
      const end = Date.now() - t0, u = new URL(r.url()), h = r.headers();
      const kind = h["next-action"] ? "action" : u.searchParams.has("_rsc") ? "page data" : r.resourceType();
      rows.push([seen.get(r) ?? 0, end, kind, u.pathname]);
    });
    await act(page, base);
    for (const wait of [150, 350, 1000]) { await sleep(wait); await page.screenshot({ path: `${OUT}/${flow}.${name}.${wait}.jpg`, type: "jpeg", quality: 55, scale: "css" }); }
    await sleep(1800);
    await context.tracing.stop({ path: `${OUT}/${flow}.${name}.zip` });
    rows.sort((a, b) => a[0] - b[0]);
    const scale = Math.max(...rows.map((r) => r[1]), 1) / 60;
    writeFileSync(`${OUT}/${flow}.${name}.txt`, [`${flow}, ${name}: ${rows.length} requests. Milliseconds from the action.`, "",
      ...rows.map(([s, e, k, p]) => `${String(s).padStart(5)} ${String(e).padStart(5)}  ${" ".repeat(Math.round(s / scale))}${"█".repeat(Math.max(1, Math.round((e - s) / scale)))}`.padEnd(75) + ` ${k.padEnd(9)} ${p}`), ""].join("\n"));
    console.log(flow, name, rows.length, "requests");
  } catch (e) { console.log(flow, name, "FAILED", String(e.message).split("\n")[0]); }
  await context.close();
}
await browser.close();
