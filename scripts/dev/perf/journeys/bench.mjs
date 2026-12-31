/**
 * Orbit used the way a person uses it, timed, against one or two production builds.
 *
 *   node scripts/dev/perf/journeys/bench.mjs --targets=base=4101,opt=4102 --suite=loads|work \
 *        --profile=desktop|mobile --runs=30 --out=raw.json [--only=a,b] [--warmup=1]
 *
 * With two targets every run visits both, and the order flips each run, so drift in the
 * machine lands on both sides. Every sample is kept (failures too, as `error` rows): the
 * statistics are computed by report.mjs, never here.
 *
 * loads   each route in a fresh browser context (cold), then again in the same one (warm).
 *         `usable` is the first frame where React has attached, the page's own content is
 *         present and no skeleton is visible: a skeleton never counts as loaded.
 * work    one returning user's session: first visits, revisits, search, sort, filter, profiles,
 *         edit, note, reminder add, three quick "done"s, new contact, Ctrl+K.
 *         Per step: `ms` = input event -> first frame with the correct result on screen;
 *         `settled` = last page render or action response caused by the step; `renders` = server
 *         renders and actions it caused; `kb` = their transfer size.
 *
 * Network: `desktop` adds 40 ms of round trip (home broadband to a nearby region) with no
 * bandwidth cap; `mobile` is 150 ms, 1.6 Mbps and 4x CPU slowdown; `slowdesktop` is 200 ms.
 */
import { chromium } from "playwright";
import { flag, sleep, writeJson } from "../../../../latency/lib/stats.mjs";

const TARGETS = flag("targets", "base=4101").split(",").map((t) => { const [name, port] = t.split("="); return { name, base: `https://localhost:${port}`, plain: `http://localhost:${Number(port) + 1000}` }; });
const SUITE = flag("suite", "loads");
const PROFILE = flag("profile", "desktop");
const RUNS = Number(flag("runs", "3"));
const WARMUP = Number(flag("warmup", "1"));
const ONLY = (flag("only", "") || "").split(",").filter(Boolean);
const TIER = flag("tier", "?");
const OUT = flag("out", `.data/tmp/${SUITE}-${PROFILE}.json`);

const PROFILES = {
  desktop: { viewport: { width: 1366, height: 850 }, net: { latency: 40, downloadThroughput: -1, uploadThroughput: -1 }, cpu: 1 },
  slowdesktop: { viewport: { width: 1366, height: 850 }, net: { latency: 200, downloadThroughput: -1, uploadThroughput: -1 }, cpu: 1 },
  mobile: { viewport: { width: 390, height: 844 }, mobile: true, net: { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }, cpu: 4 },
};
const P = PROFILES[PROFILE];

const ROUTES = {
  "/": "h1",
  "/dashboard": "main a[href='/graph'], main a[href='/capture'], main a[href='/contacts']",
  "/contacts": "main li a[href^='/contacts/'], main h2",
  "/contacts/[id]": "main h1",
  "/reminders": "main h1",
  "/chat": "main textarea",
  "/capture": "main textarea, main [contenteditable]",
  "/graph": ".react-flow__node, main canvas, main svg",
  "/radar": "main h1",
  "/meetings": "main h1",
  "/events": "main h1",
  "/knowledge": "main h1",
  "/settings": "main h1",
};

const INIT = `(() => {
  const BUSY = '[data-slot="skeleton"], main [aria-busy="true"], [role="dialog"] .animate-spin';
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const busy = () => [...document.querySelectorAll(BUSY)].some(vis);
  const m = (window.__p = { fcp: null, lcp: null, cls: 0, lt: [], ev: [], usable: null, hydrated: null, busy, vis });
  const obs = (type, cb, o = {}) => { try { new PerformanceObserver((l) => l.getEntries().forEach(cb)).observe({ type, buffered: true, ...o }); } catch {} };
  obs("paint", (e) => { if (e.name === "first-contentful-paint") m.fcp = e.startTime; });
  obs("largest-contentful-paint", (e) => { m.lcp = e.startTime; });
  let win = 0, first = 0, last = 0;
  obs("layout-shift", (e) => {
    if (e.hadRecentInput) return;
    if (win && e.startTime - last < 1000 && e.startTime - first < 5000) win += e.value; else { win = e.value; first = e.startTime; }
    last = e.startTime; m.cls = Math.max(m.cls, win);
  });
  obs("longtask", (e) => m.lt.push([e.startTime, e.duration]));
  obs("event", (e) => { if (e.interactionId) m.ev.push([e.startTime, e.duration]); }, { durationThreshold: 16 });
  const hydrated = () => [document.querySelector("main"), ...document.querySelectorAll("main *, h1, a, button")].slice(0, 60).some((el) => el && Object.keys(el).some((k) => k.startsWith("__reactFiber")));
  m.watch = (sel) => (function poll() {
    if (m.hydrated == null && document.body && hydrated()) m.hydrated = performance.now();
    if (m.hydrated != null && [...document.querySelectorAll(sel)].some(vis) && !busy()) { m.usable = performance.now(); return; }
    requestAnimationFrame(poll);
  })();
  // A step's clock starts at the input event itself, read from the event, not from the driver.
  let t0 = null;
  const mark = (e) => { if (m.arm) { t0 = e.timeStamp; if (!m.armLast) m.arm = false; } };
  for (const t of ["pointerdown", "keydown", "popstate"]) addEventListener(t, mark, { capture: true, passive: true });
  m.step = (pred, last) => {
    t0 = null; m.arm = true; m.armLast = last;
    const fn = new Function("p", "return (" + pred + ")");
    m.result = null;
    const started = performance.now();
    let feedback = null;
    const url = location.href;
    (function poll() {
      const now = performance.now();
      if (t0 != null) {
        if (feedback == null && (location.href !== url || busy() || document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]'))) feedback = now - t0;
        let ok = false; try { ok = fn(m); } catch {}
        if (ok) { m.arm = false; m.result = { ms: now - t0, feedback: feedback ?? now - t0 }; return; }
      }
      if (now - started < 20000) requestAnimationFrame(poll);
    })();
  };
})();`;

const samples = [];
const rec = (row) => samples.push({ tier: TIER, profile: PROFILE, ...row });

async function open(browser, target) {
  const context = await browser.newContext({ viewport: P.viewport, isMobile: !!P.mobile, hasTouch: !!P.mobile, deviceScaleFactor: 1, ignoreHTTPSErrors: true });
  await context.addInitScript(INIT);
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, ...P.net });
  if (P.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: P.cpu });
  await cdp.send("Performance.enable");
  // Server work the page asks for: documents, RSC renders, Server Actions.
  const net = { open: 0, last: 0, log: [] };
  const ids = new Map();
  cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
    const h = Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const action = request.method === "POST" && h["next-action"];
    const rsc = request.url.includes("_rsc=");
    if (!action && !rsc) return;
    const kind = action ? "action" : h["next-router-prefetch"] || h["next-router-segment-prefetch"] ? "prefetch" : "render";
    ids.set(requestId, { kind, t: Date.now(), path: new URL(request.url).pathname });
    if (kind !== "prefetch") net.open++;
  });
  const done = (bytes) => (e) => {
    const r = ids.get(e.requestId);
    if (!r) return;
    ids.delete(e.requestId);
    r.end = Date.now(); r.kb = bytes(e) / 1024;
    if (r.kind !== "prefetch") { net.open--; net.last = r.end; }
    net.log.push(r);
  };
  cdp.on("Network.loadingFinished", done((e) => e.encodedDataLength ?? 0));
  cdp.on("Network.loadingFailed", done(() => 0));
  return { context, page, cdp, net, base: target.base, target: target.name };
}

// ---- loads ----------------------------------------------------------------------------
async function measureLoad(s, path, sel) {
  await s.page.goto(s.base + path, { waitUntil: "commit" });
  await s.page.evaluate((x) => window.__p.watch(x), sel);
  await s.page.waitForFunction(() => window.__p.usable != null, null, { timeout: 45_000, polling: 50 });
  // LCP, late shifts and ambient requests land just after.
  await s.page.waitForLoadState("load");
  await sleep(P.mobile ? 900 : 450);
  const heap = (await s.cdp.send("Performance.getMetrics")).metrics.find((x) => x.name === "JSHeapUsedSize")?.value ?? 0;
  return s.page.evaluate((heap) => {
    const m = window.__p, nav = performance.getEntriesByType("navigation")[0], rs = performance.getEntriesByType("resource");
    const sum = (xs) => xs.reduce((a, r) => a + (r.transferSize || 0), 0) / 1024;
    const js = rs.filter((r) => /\.js(\?|$)/.test(r.name));
    return {
      ttfb: nav.responseStart, doc_end: nav.responseEnd, fcp: m.fcp, lcp: m.lcp, cls: m.cls,
      tbt: m.lt.filter(([t]) => t < m.usable + 300).reduce((a, [, d]) => a + Math.max(0, d - 50), 0),
      hydrated: m.hydrated, usable: m.usable, requests: rs.length + 1, html_kb: nav.encodedBodySize / 1024,
      total_kb: sum(rs) + nav.transferSize / 1024, js_kb: sum(js), heap_mb: heap / 1048576,
    };
  }, heap);
}

async function loads(browser, profileIds) {
  const routes = Object.entries(ROUTES).filter(([r]) => !ONLY.length || ONLY.includes(r));
  for (let run = -WARMUP; run < RUNS; run++) {
    for (const [route, sel] of routes) {
      const order = run % 2 ? [...TARGETS].reverse() : TARGETS;
      for (const t of order) {
        const path = route === "/contacts/[id]" ? profileIds[t.name] : route;
        if (!path) continue;
        const s = await open(browser, t);
        for (const cache of ["cold", "warm"]) {
          try {
            const metrics = await measureLoad(s, path, sel);
            if (run >= 0) rec({ target: t.name, step: route, cache, run, ...metrics });
          } catch (e) { rec({ target: t.name, step: route, cache, run, error: String(e.message).split("\n")[0] }); }
        }
        await s.context.close();
      }
    }
  }
}

// ---- work -----------------------------------------------------------------------------
const onPath = (path) => `location.pathname === ${JSON.stringify(path)} && !p.busy()`;
const ROWS = `[...document.querySelectorAll('main [data-contact-id]')].filter(p.vis)`;
const PROFILE_READY = `/^\\/contacts\\/[0-9a-f-]{36}$/.test(location.pathname) && !p.busy() && [...document.querySelectorAll('main h1')].some(p.vis)`;
const NAV_READY = {
  "/dashboard": `${onPath("/dashboard")} && [...document.querySelectorAll("main a[href='/graph']")].some(p.vis)`,
  "/contacts": `${onPath("/contacts")} && ${ROWS}.length > 0`,
  "/chat": `${onPath("/chat")} && [...document.querySelectorAll('main textarea')].some(p.vis)`,
};

async function session(browser, target, run) {
  const s = await open(browser, target);
  const { page, net } = s;
  const pause = (ms = 700) => sleep(ms);
  const quiet = async (floor, max = 6000) => { const t = Date.now(); while (Date.now() - t < max && (net.open > 0 || Date.now() - Math.max(net.last, floor) < 450)) await sleep(40); };
  const wanted = (n) => !ONLY.length || ONLY.some((o) => n.startsWith(o));
  /** One timed step. `settle` waits for the network to go quiet and reports what it carried. */
  const step = async (name, act, pred, { last = false, settle = true } = {}) => {
    if (!wanted(name)) { await act(); await pause(900); return; }
    const from = net.log.length, t = Date.now();
    try {
      await page.evaluate(([p, l]) => window.__p.step(p, l), [pred, last]);
      await act();
      await page.waitForFunction(() => window.__p.result != null, null, { polling: 30, timeout: 15_000 });
      const { ms, feedback } = await page.evaluate(() => window.__p.result);
      if (settle) await quiet(t);
      const work = net.log.slice(from).filter((r) => r.kind !== "prefetch" && r.t >= t);
      const pre = net.log.slice(from).filter((r) => r.kind === "prefetch" && r.t >= t);
      if (run >= 0) rec({ target: target.name, step: name, run, at: t, ms, feedback, settled: work.length ? Math.max(...work.map((r) => r.end)) - t : null, renders: work.length, actions: work.filter((r) => r.kind === "action").length, prefetches: pre.length, kb: work.reduce((a, r) => a + r.kb, 0), calls: work.map((r) => [r.kind, r.path, r.t - t, r.end - t]) });
    } catch (e) {
      rec({ target: target.name, step: name, run, error: String(e.message).split("\n")[0].slice(0, 160) });
    }
  };
  /** Point, rest `dwell` ms (a deliberate click), press. */
  const click = async (loc, dwell = 120) => { const el = loc.first(); await el.scrollIntoViewIfNeeded(); await el.hover(); await sleep(dwell); await el.click({ noWaitAfter: true }); };
  const nav = (path) => page.locator(path === "/capture" ? "a[href='/capture']" : `nav a[href='${path}'], aside a[href='${path}']`).locator("visible=true");
  // Slowest interaction so far (a lab stand-in for INP). A page load empties the browser's list, so
  // it is read before each one.
  let inp = null;
  const readInp = async () => { inp = await page.evaluate((m) => window.__p.ev.reduce((a, [, d]) => Math.max(a ?? 0, d), m), inp); };
  const goNav = (name, path, dwell) => step(name, () => click(nav(path), dwell), NAV_READY[path] ?? `${onPath(path)} && [...document.querySelectorAll('main h1')].some(p.vis)`);

  try {
    await page.goto(`${s.base}/dashboard`);
    await page.waitForFunction(() => !window.__p.busy() && document.querySelector("main a[href='/graph']"), null, { timeout: 30_000 });
    await quiet(Date.now()); await pause(600);

    for (const path of ["/contacts", "/reminders", "/capture", "/chat", "/settings", "/graph", "/radar", "/events"]) { await goNav(`nav first ${path}`, path); await pause(250); }
    await goNav("nav revisit /dashboard", "/dashboard"); await pause(250);
    await goNav("nav revisit /contacts", "/contacts"); await pause(250);
    await goNav("nav quick /reminders", "/reminders", 0); await pause(250);
    await goNav("nav revisit /contacts 2", "/contacts"); await pause(400);

    const search = page.getByRole("textbox", { name: "Search contacts" });
    await search.click();
    await step("search contacts", () => page.keyboard.type("kathe", { delay: 45 }), `${ROWS}.length > 0 && ${ROWS}.every((r) => /kathe/i.test(r.textContent)) && !p.busy()`, { last: true });
    await step("search clear", async () => { await search.press("Control+A"); await search.press("Backspace"); }, `${ROWS}.length > 0 && ${ROWS}.some((r) => !/kathe/i.test(r.textContent)) && !p.busy()`, { last: true });
    await step("sort menu open", () => click(page.getByRole("button", { name: /^Sort:/ })), `!!document.querySelector('[role=menu],[role=listbox]')`, { settle: false });
    const firstRow = await page.evaluate(() => document.querySelector("main [data-contact-id]")?.dataset.contactId);
    await step("sort by closeness", () => page.getByText("Closeness", { exact: true }).locator("visible=true").last().click({ noWaitAfter: true }), `!p.busy() && document.querySelector('main [data-contact-id]')?.dataset.contactId !== ${JSON.stringify(firstRow)}`);
    const firstClose = await page.evaluate(() => document.querySelector("main [data-contact-id]")?.dataset.contactId);
    await click(page.getByRole("button", { name: "Gone quiet" }));
    await step("filter gone quiet", () => page.getByText("90+ days", { exact: true }).locator("visible=true").last().click({ noWaitAfter: true }), `!p.busy() && document.querySelector('main [data-contact-id]')?.dataset.contactId !== ${JSON.stringify(firstClose)}`);

    await step("filters cleared by nav", () => click(nav("/contacts")), `${NAV_READY["/contacts"]} && !location.search`);
    const row = (i) => page.locator("main [data-contact-id]").nth(i).locator("a[data-row-link]");
    await step("open profile", () => click(row(3 + ((run + 9) % 9))), PROFILE_READY); await pause(500);
    await step("back to list", () => page.evaluate(() => history.back()), NAV_READY["/contacts"]); await pause(400);
    await step("open second profile", () => click(row(14 + ((run + 9) % 9))), PROFILE_READY); await pause(500);

    const company = `Bench Co ${run + 100}`;
    await step("edit sheet open", () => click(page.getByRole("button", { name: "Edit", exact: true })), `[...document.querySelectorAll('[role=dialog] input')].some(p.vis)`, { settle: false });
    const sheet = page.getByRole("dialog");
    await sheet.getByPlaceholder("Company", { exact: true }).first().fill(company);
    await step("edit save", () => sheet.getByRole("button", { name: "Save", exact: true }).click({ noWaitAfter: true }), `!document.querySelector('[role=dialog]') && document.querySelector('main').innerText.includes(${JSON.stringify(company)})`); await pause(400);

    const note = `Benchmark note ${target.name} ${run + 100}`;
    await step("log sheet open", () => click(page.getByRole("button", { name: "Log interaction" })), `[...document.querySelectorAll('[role=dialog] textarea')].some(p.vis)`, { settle: false });
    await page.getByRole("dialog").locator("textarea").first().fill(note);
    await step("log note save", () => page.getByRole("dialog").getByRole("button", { name: "Log interaction", exact: true }).click({ noWaitAfter: true }), `document.querySelector('main').innerText.includes(${JSON.stringify(note)})`); await pause(400);

    await step("palette open", () => page.keyboard.press("Control+k"), `[...document.querySelectorAll('[role=dialog] input')].some(p.vis)`, { settle: false });
    await step("palette search", () => page.keyboard.type("grace", { delay: 45 }), `[...document.querySelectorAll('[role=dialog] [role=option], [role=dialog] [cmdk-item], [role=dialog] div')].some((e) => /^Grace [A-Z]/.test(e.innerText || ''))`, { last: true });
    await page.keyboard.press("Escape"); await pause(400);

    await goNav("nav to reminders", "/reminders"); await pause(300);
    const title = `Bench reminder ${run + 100}`;
    await step("reminder dialog open", () => click(page.getByRole("button", { name: "New reminder" })), `[...document.querySelectorAll('[role=dialog] input')].some(p.vis)`, { settle: false });
    await page.getByRole("dialog").getByRole("textbox").first().fill(title);
    await step("reminder add", () => page.getByRole("dialog").getByRole("button", { name: "Add reminder" }).click({ noWaitAfter: true }), `!document.querySelector('[role=dialog]') && document.querySelector('main').innerText.includes(${JSON.stringify(title)})`); await pause(400);
    // Add two more off the clock, so three can be ticked off in a row without eating the seed.
    for (const extra of [2, 3]) {
      await page.getByRole("button", { name: "New reminder" }).first().click();
      await page.getByRole("dialog").getByRole("textbox").first().fill(`${title} #${extra}`);
      await page.getByRole("dialog").getByRole("button", { name: "Add reminder" }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" }); await pause(600);
    }
    await quiet(Date.now());
    const doneBtn = (t) => page.getByRole("button", { name: `Mark “${t}” done`, exact: true });
    await step("reminders done x3", async () => { for (const t of [title, `${title} #2`, `${title} #3`]) { await doneBtn(t).click({ noWaitAfter: true }); await sleep(120); } }, `![...document.querySelectorAll('main button')].some((b) => (b.getAttribute('aria-label') || '').includes(${JSON.stringify(title)}))`);

    await readInp();
    await page.goto(`${s.base}/contacts/new`);
    await page.waitForFunction(() => !window.__p.busy()); await quiet(Date.now());
    const person = `Benchia Tester${String.fromCharCode(65 + ((run + 26) % 26))}${"abcdefghij"[(run + 30) % 10]}`;
    await page.getByLabel("Full name").fill(person);
    await page.getByPlaceholder("jason@orbit.com").fill(`bench.${target.name}.${run + 100}@example.com`);
    await step("create contact", () => page.getByRole("button", { name: "Add contact", exact: true }).click({ noWaitAfter: true }), `${PROFILE_READY} && [...document.querySelectorAll('main h1')].some((h) => h.innerText.includes(${JSON.stringify(person)}))`);

    // The change is really stored: a fresh load of the page shows it.
    const url = page.url();
    await readInp();
    await page.goto(url); await page.waitForFunction(() => !window.__p.busy() && document.querySelector("main h1"));
    const persisted = await page.evaluate((n) => document.querySelector("main h1").innerText.includes(n), person);
    if (run >= 0) rec({ target: target.name, step: "check: contact persisted", run, ok: persisted, inp });
  } catch (e) {
    rec({ target: target.name, step: "SESSION", run, error: String(e.message).split("\n")[0].slice(0, 200) });
    if (flag("shots")) await page.screenshot({ path: `.data/tmp/fail-${target.name}-${run}.png` }).catch(() => {});
  } finally {
    await s.context.close();
  }
}

// Every target has to answer before the first run: a late server would cost whole sessions.
for (const t of TARGETS) {
  const until = Date.now() + 180_000;
  while (!(await fetch(`${t.plain}/api/health`).then((r) => r.ok, () => false))) {
    if (Date.now() > until) throw new Error(`${t.name} never answered on ${t.base}`);
    await sleep(500);
  }
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
const t0 = Date.now();
const save = () => writeJson(OUT, { suite: SUITE, tier: TIER, profile: PROFILE, runs: RUNS, targets: TARGETS, browser: `Chrome ${browser.version()}`, node: process.version, at: new Date().toISOString(), samples });
try {
  if (SUITE === "loads") {
    const ids = {};
    for (const t of TARGETS) ids[t.name] = [...(await (await fetch(`${t.plain}/contacts`)).text()).matchAll(/data-contact-id="([0-9a-f-]{36})"/g)].map((m) => `/contacts/${m[1]}`)[3] ?? null;
    await loads(browser, ids);
  } else {
    for (let run = 0 - WARMUP; run < RUNS; run++) for (const t of run % 2 ? [...TARGETS].reverse() : TARGETS) await session(browser, t, run);
  }
} finally {
  await browser.close();
  save();
}
const errors = samples.filter((x) => x.error);
console.log(`${samples.length} samples, ${errors.length} errors, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
for (const e of errors.slice(0, 12)) console.log("  ", e.target, e.step, e.run, e.error);
