/**
 * The solar system art (public/brand/solar-system) is all there and light enough for an empty
 * card, and the component keeps its layering and still pose. Pure: no database, no network.
 * Run: npx tsx scripts/smoke-solar-system.ts
 */
import "./lib/css-modules-stub";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { K, ROLL, shadePose, SolarSystem } from "../src/components/brand/solar-system";

const DIR = join("public", "brand", "solar-system");
const NAMES = ["sun", "earth", "moon", "mars", "jupiter", "saturn", "saturn-ring", "neptune"];

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
    failures++;
  }
}

const files = existsSync(DIR) ? readdirSync(DIR).sort() : [];
check("exactly the eight images", files.join() === NAMES.map((n) => `${n}.webp`).sort().join(), files.join(", "));
const kb = files.reduce((sum, f) => sum + statSync(join(DIR, f)).size, 0) / 1024;
check(`images total ${kb.toFixed(1)} KB, within 60`, kb > 0 && kb <= 60);

const html = renderToStaticMarkup(React.createElement(SolarSystem));
const at = (s: string) => [...html.matchAll(new RegExp(`solar-system/${s}\\.webp`, "g"))].map((m) => m.index);
check("hidden from screen readers", /^<span[^>]*aria-hidden="true"/.test(html));
check("no text", html.replace(/<[^>]+>/g, "") === "");
const [sun] = at("sun");
for (const p of ["earth", "moon", "mars", "jupiter", "saturn", "saturn-ring", "neptune"]) {
  // the moon has a far and near half inside each copy of Earth
  const want = p === "moon" ? 2 : 1;
  check(`${p}: far copy under the sun, near copy over it`,
    at(p).filter((i) => i < sun).length === want && at(p).filter((i) => i > sun).length === want);
}
check("earth's arm rests at its start angle", html.includes("rotate(322deg)"));

// Both sizes can be on screen at once (Refresh pressed on an empty sky), and a hidden copy's
// gradient would take the other's orbit lines with it.
const small = renderToStaticMarkup(React.createElement(SolarSystem, { small: true }));
const lineId = (s: string) => /<linearGradient id="([^"]+)"/.exec(s)?.[1];
check("each size draws its orbit lines from its own gradient",
  lineId(html) !== lineId(small) && [html, small].every((s) => s.split(`url(#${lineId(s)})`).length === 6));

const css = readFileSync("src/components/brand/solar-system.module.css", "utf8");
const stops = [...css.matchAll(/([\d.]+)%\s*\{\s*transform:\s*rotate\(([-\d.]+)deg\);\s*opacity:\s*([\d.]+)/g)];
check("the night side has 25 stops", stops.length === 25);
check("shadePose matches the keyframes", stops.every(([, pct, angle, opacity]) => {
  const pose = shadePose(Number(pct) * 3.6);
  return Math.abs(pose.angle - Number(angle)) < 0.05 && Math.abs(pose.opacity - Number(opacity)) < 0.005;
}));
check("the square starts at the left edge, whatever the text alignment", /\.square\s*\{[^}]*\bleft:\s*0;/.test(css));
check("the full size hides on short screens and on short upright phones",
  /@media \(max-height: 480px\), \(max-width: 767px\) and \(max-height: 620px\)\s*\{\s*\.sky:not\(\.small\)\s*\{\s*display: none;/.test(css));
check("the drawing's box is a block, so auto margins centre it", /\.sky\s*\{[^}]*\bdisplay: block;/.test(css));
const squash = K.toFixed(4);
const unsquash = (1 / K).toFixed(4);
check("the stylesheet's roll and tilt match the component",
  css.includes(`rotate(${ROLL}deg) scaleY(${squash})`) &&
    css.split(`scaleY(${unsquash}) rotate(${-ROLL}deg)`).length === 3);

const flow = readFileSync("src/components/graph/graph-canvas-flow.tsx", "utf8");
const from = flow.indexOf("data.summary.total === 0 ?");
const to = flow.indexOf(") : constellationFilterOn &&");
const branch = flow.slice(from, to);
check("shown once, only when there are no contacts at all",
  from > -1 && to > from && flow.split("<SolarSystem").length === 2 && branch.includes("<SolarSystem"));
check("only the no-contacts card moves down on phones",
  flow.split("max-md:translate-y-[22px]").length === 2 &&
    /data\.summary\.total === 0 && "max-md:translate-y-\[22px\]"/.test(flow));

const chart = readFileSync("src/components/graph/network-graph.tsx", "utf8");
check("the refresh progress card shows the small one, only while refreshing",
  chart.split("<SolarSystem").length === 2 && /\{refreshing && \(\s*<div[^>]*>\s*<SolarSystem small /.test(chart));

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
