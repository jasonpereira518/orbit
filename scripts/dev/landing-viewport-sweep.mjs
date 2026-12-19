// Landing responsive sweep (dev tool, not part of the suite).
//
// Per viewport, scrolls `/` a screen at a time in headless Chrome, saves every frame plus a
// layout probe (horizontal overflow, clipped text), then tiles the frames into one contact
// sheet so a whole page reads at a glance. Compare sheets before and after a landing change.
//
//   node scripts/dev/landing-viewport-sweep.mjs [viewports] [--url http://localhost:3000/]
//        [--out /tmp/landing-sweep] [--reduce]
//
// viewports: comma-separated WxH, default the 17 from the Dec 2026 odd-widths audit.
// --reduce emulates prefers-reduced-motion. Run against a demo-mode dev server.
import { launch } from "./cdp.mjs";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const URL = flag("--url", "http://localhost:3000/");
const OUT = flag("--out", join(tmpdir(), "landing-sweep"));
const reduceMotion = args.includes("--reduce");
const VPS = (args.find((a) => /^\d+x\d+/.test(a)) ??
  "360x740,414x896,540x720,600x960,700x900,820x1180,900x700,1024x768,1100x700,1180x820,1280x600,1366x768,1536x864,1920x1080,2560x1080,2560x1440,3440x1440")
  .split(",")
  .map((s) => s.split("x").map(Number));

const PROBE = `(() => {
  const vw = innerWidth, vh = innerHeight, over = [], textOver = [];
  const label = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 4).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 40) + '"';
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > vh) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
    if (r.right > vw + 2 || r.left < -2) {
      let p = el.parentElement, clipped = false;
      while (p && p !== document.documentElement) {
        const ps = getComputedStyle(p);
        if (/(hidden|clip)/.test(ps.overflowX) || /(hidden|clip)/.test(ps.overflow)) { const pr = p.getBoundingClientRect(); if (pr.right <= vw + 2 && pr.left >= -2) { clipped = true; break; } }
        p = p.parentElement;
      }
      if (!clipped) over.push({ el: label(el), left: Math.round(r.left), right: Math.round(r.right) });
    }
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (hasText && el.scrollWidth > el.clientWidth + 2 && cs.overflowX === 'visible' && cs.display !== 'inline') textOver.push({ el: label(el), sw: el.scrollWidth, cw: el.clientWidth });
  }
  return { over: over.slice(0, 12), textOver: textOver.slice(0, 12) };
})()`;

const HEADS = `(() => [...document.querySelectorAll('h1, h2, h3')].map(h => { const cs = getComputedStyle(h), r = h.getBoundingClientRect(); const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2; return { t: h.textContent.trim().slice(0, 50), fs: cs.fontSize, lines: Math.round(r.height / lh), w: Math.round(r.width) }; }))()`;

async function sheet(key, cols = 6, tile = 300) {
  const dir = join(OUT, key);
  const files = readdirSync(dir).filter((f) => f.endsWith(".jpg")).sort();
  const html = `<html><body style="margin:0;background:#888;font:12px sans-serif">
<div style="display:grid;grid-template-columns:repeat(${cols},${tile}px);gap:4px;padding:4px">
${files.map((f) => `<div><div style="color:#fff">${key} #${f}</div><img src="file://${dir}/${f}" style="width:${tile}px;display:block"></div>`).join("")}
</div></body></html>`;
  const page = join(OUT, `${key}.sheet.html`);
  writeFileSync(page, html);
  const width = cols * (tile + 4) + 8;
  const cdp = await launch({ width, height: 800, extraArgs: ["--allow-file-access-from-files"] });
  try {
    await cdp.goto("file://" + page);
    await cdp.sleep(800);
    const h = await cdp.evaluate("document.documentElement.scrollHeight");
    const r = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 70, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: h, scale: 1 } });
    writeFileSync(join(OUT, `${key}.sheet.jpg`), Buffer.from(r.data, "base64"));
  } finally {
    await cdp.close();
  }
}

const report = {};
for (const [w, h] of VPS) {
  const key = `${w}x${h}`;
  mkdirSync(join(OUT, key), { recursive: true });
  const cdp = await launch({ width: w, height: h, mobile: w < 768, reduceMotion });
  try {
    await cdp.goto(URL);
    await cdp.sleep(3500);
    const base = await cdp.evaluate(`({ vw: innerWidth, vh: innerHeight, sh: document.documentElement.scrollHeight, sw: document.documentElement.scrollWidth, rootPx: getComputedStyle(document.documentElement).fontSize })`);
    const heads = await cdp.evaluate(HEADS);
    const frames = [];
    const step = Math.round(h * 0.9);
    for (let y = 0, i = 0; y < base.sh && i < 45; y += step, i++) {
      await cdp.evaluate(`window.scrollTo(0, ${y})`);
      await cdp.sleep(900);
      const sy = await cdp.evaluate(`scrollY`);
      const probe = await cdp.evaluate(PROBE);
      const r = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 55 });
      writeFileSync(join(OUT, key, `${String(i).padStart(2, "0")}.jpg`), Buffer.from(r.data, "base64"));
      frames.push({ i, y: sy, ...probe });
      base.sh = Math.max(base.sh, await cdp.evaluate(`document.documentElement.scrollHeight`));
    }
    report[key] = { base, heads, frames, errors: cdp.consoleErrors.slice(0, 5) };
    const count = (k) => frames.reduce((n, f) => n + f[k].length, 0);
    console.log(key, "frames", frames.length, "sh", base.sh, "sw", base.sw, "root", base.rootPx, "over", count("over"), "textOver", count("textOver"));
  } catch (e) {
    console.log(key, "ERR", e.message);
  } finally {
    await cdp.close();
  }
  await sheet(key);
}
writeFileSync(join(OUT, `report-${VPS[0].join("x")}.json`), JSON.stringify(report, null, 1));
console.log("frames and sheets in", OUT);
process.exit(0);
