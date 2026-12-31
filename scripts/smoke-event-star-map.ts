/**
 * The night sky an event wears when it has no cover photo.
 *
 * What is pinned here is what makes the picture mean something: gold is people you already know,
 * a star never moves once it is on the map, and connecting with someone only ever lights or adds
 * one. The rest is what keeps it cheap and legible: nothing leaves the frame, no lines cross, a
 * list of a hundred cards stays small, and the title over it can always be read.
 *
 * Run over many made-up event ids rather than a few chosen ones, because every id draws its own
 * shape and a bad one would only ever be seen by the person whose event it is.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { EventCard } from "../src/components/events/event-card";
import { EventStarMap } from "../src/components/events/event-star-map";
import { contrastRatio, hslToHex } from "../src/lib/contrast";
import {
  FIGURE_MAX,
  FIGURE_MIN,
  STAR_MAP_SHAPES,
  eventStarMap,
  type StarMap,
  type StarMapShape,
} from "../src/lib/events/star-map";
import { eventSky, eventSkyColors } from "../src/lib/events/theme";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const IDS = Array.from({ length: 400 }, (_, i) => `event-${i}-${(i * 7919).toString(36)}`);
const SHAPES = Object.keys(STAR_MAP_SHAPES) as StarMapShape[];
type P = { x: number; y: number };

const at = (p: P) => `${p.x},${p.y}`;
const gold = (m: StarMap) => m.lit + m.field.filter((s) => s.gold).length;
const side = (a: P, b: P, c: P) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const crosses = (a: P, b: P, c: P, d: P) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

/** The first id for which `bad` says something, or null when every id is fine. */
function firstBad(bad: (id: string) => string | null): string | null {
  for (const id of IDS) {
    const why = bad(id);
    if (why) return `${id}: ${why}`;
  }
  return null;
}
function checkAll(label: string, bad: (id: string) => string | null) {
  const found = firstBad(bad);
  check(label, found === null, found ?? "");
}

function main() {
  console.log("\none event, one sky");
  {
    const input = { id: "abc", guests: 42, known: 11, shape: "card" as const };
    check("the same event draws the same sky", JSON.stringify(eventStarMap(input)) === JSON.stringify(eventStarMap(input)));
    const shapes = new Set(IDS.map((id) => eventStarMap({ id, guests: 0, known: 0, shape: "card" }).figure.map(at).join(" ")));
    check("different events draw different ones", shapes.size === IDS.length, `${shapes.size} of ${IDS.length}`);
  }

  console.log("\ngold is people you know");
  {
    const map = (guests: number, known: number, shape: StarMapShape = "card") => eventStarMap({ id: "gold", guests, known, shape });
    check("nobody known, no gold", gold(map(42, 0)) === 0);
    check("no guest list draws the faint shape alone", map(0, 0).figure.length === FIGURE_MIN && map(0, 0).field.length === 0 && gold(map(0, 0)) === 0);
    const wrong = Array.from({ length: 31 }, (_, k) => k).filter((k) => gold(map(40, k)) !== k);
    check("one gold star for each person you know", wrong.length === 0, wrong.join(","));
    check("the shape grows from 7 to 14 and stops", map(40, 7).figure.length === 7 && map(40, 8).figure.length === 8 && map(90, 60).figure.length === FIGURE_MAX);
    // 8 guests, 2 known: 2 gold and 5 faint in the shape, and 1 white star around it.
    check("every guest is one star", map(8, 2).figure.length + map(8, 2).field.length === 8);
    check("a big event stops at the cap", map(5000, 3).field.length === STAR_MAP_SHAPES.card.maxField && map(5000, 3, "hero").field.length === STAR_MAP_SHAPES.hero.maxField);
    const crowd = map(5000, 2500);
    const share = crowd.field.filter((s) => s.gold).length / crowd.field.length;
    check("past the cap, gold keeps its share of the room", share > 0.4 && share < 0.6, share.toFixed(2));
    const odd = map(3, 9);
    check("more known than guests still draws", odd.lit === 9 && odd.figure.length === 9);
    const junk = eventStarMap({ id: "junk", guests: -4, known: Number.NaN, shape: "card" });
    check("a nonsense count draws the faint shape", junk.lit === 0 && junk.figure.length === FIGURE_MIN && junk.field.length === 0);
  }

  console.log("\nstars never move");
  for (const shape of SHAPES) {
    checkAll(`${shape}: connecting with one more person moves nothing`, (id) => {
      if (Number(id.split("-")[1]) >= 60) return null;
      for (let k = 0; k < 20; k++) {
        const a = eventStarMap({ id, guests: 40, known: k, shape });
        const b = eventStarMap({ id, guests: 40, known: k + 1, shape });
        if (a.figure.some((p, i) => at(p) !== at(b.figure[i]))) return `the shape moved at ${k}`;
        if (a.links.some((l, i) => l.join() !== b.links[i].join())) return `a line moved at ${k}`;
        const before = new Set(a.field.map(at));
        if (b.field.some((s) => !before.has(at(s)))) return `a guest moved at ${k}`;
        if (a.field.some((s) => s.gold && !b.field.some((t) => t.gold && at(t) === at(s)))) return `a gold star went out at ${k}`;
      }
      return null;
    });
    checkAll(`${shape}: another guest arriving moves nothing`, (id) => {
      const a = eventStarMap({ id, guests: 20, known: 4, shape });
      const b = eventStarMap({ id, guests: 21, known: 4, shape });
      return a.field.every((s, i) => at(s) === at(b.field[i])) && b.field.length === a.field.length + 1 ? null : "the sky moved";
    });
  }

  console.log("\nthe drawing holds together");
  for (const shape of SHAPES) {
    const { width, height, figureWidth, figureHeight, minGap } = STAR_MAP_SHAPES[shape];
    const full = (id: string) => eventStarMap({ id, guests: 5000, known: 5000, shape });
    checkAll(`${shape}: all 14 stars find a place`, (id) => (full(id).figure.length === FIGURE_MAX && full(id).links.length === FIGURE_MAX - 1 ? null : `${full(id).figure.length} stars`));
    checkAll(`${shape}: the shape stays in its frame, glow and all`, (id) => {
      const p = full(id).figure.find((s) => s.x < 10 || s.y < 10 || s.x > figureWidth - 10 || s.y > figureHeight - 10);
      return p ? at(p) : null;
    });
    checkAll(`${shape}: guests stay in the sky`, (id) => {
      const p = full(id).field.find((s) => s.x < 0 || s.y < 0 || s.x > width || s.y > height);
      return p ? at(p) : null;
    });
    checkAll(`${shape}: no two stars of the shape touch`, (id) => {
      const s = full(id).figure;
      for (let i = 0; i < s.length; i++) for (let j = 0; j < i; j++) if (Math.hypot(s[i].x - s[j].x, s[i].y - s[j].y) < minGap) return `${at(s[i])} and ${at(s[j])}`;
      return null;
    });
    checkAll(`${shape}: no lines cross`, (id) => {
      const { figure: s, links } = full(id);
      for (let i = 0; i < links.length; i++) for (let j = 0; j < i; j++) if (crosses(s[links[i][0]], s[links[i][1]], s[links[j][0]], s[links[j][1]])) return `${links[i]} and ${links[j]}`;
      return null;
    });
    checkAll(`${shape}: each star joins one already there`, (id) => (full(id).links.every(([from, to], i) => to === i + 1 && from < to) ? null : "out of order"));
    checkAll(`${shape}: the faint shape is not a huddle`, (id) => {
      const xs = eventStarMap({ id, guests: 0, known: 0, shape }).figure.map((p) => p.x);
      const span = (Math.max(...xs) - Math.min(...xs)) / figureWidth;
      return span < 0.38 ? `only ${Math.round(span * 100)}% wide` : null;
    });
  }

  console.log("\nthe sky carries white text, in the event's colour");
  {
    let worst = 99;
    let where = "";
    for (let h = 0; h < 360; h += 5) for (const s of [0.05, 0.4, 0.7, 1]) for (const l of [0.1, 0.5, 0.9]) {
      const color = hslToHex({ h, s, l });
      for (const c of eventSkyColors(color)) {
        const r = contrastRatio("#ffffff", c);
        if (r < worst) [worst, where] = [r, `${color} -> ${c}`];
      }
    }
    // A blend of colours that each clear the floor clears it too, so the parts are enough.
    check("white clears 4.5:1 on every colour in every sky", worst >= 4.5, `${worst.toFixed(2)} at ${where}`);
    check("two colours, two skies", eventSky("#7c3aed") !== eventSky("#0f9d74"));
    check("an unusable colour still has a sky", eventSky("nonsense").includes("linear-gradient("));
  }

  console.log("\nthe markup is small and quiet");
  {
    const html = (el: React.ReactElement) => renderToStaticMarkup(el);
    const size = (id: string, shape: "card" | "hero", guests: number, known: number) => html(React.createElement(EventStarMap, { id, color: "#7c3aed", guests, known, shape })).length;
    const biggest = (shape: "card" | "hero") => Math.max(...IDS.slice(0, 40).map((id) => size(id, shape, 5000, 2500)));
    check("a full card is at most 3.5 KB", biggest("card") <= 3500, `${biggest("card")} bytes`);
    check("a full event page header is at most 12 KB", biggest("hero") <= 12_000, `${biggest("hero")} bytes`);
    const card = html(React.createElement(EventStarMap, { id: "a", color: "#7c3aed", guests: 42, known: 11, shape: "card" }));
    check("hidden from screen readers: the counts are already in words", card.includes('aria-hidden="true"'));
    check("cards on the list never move", !card.includes("event-star-light"));
    const hero = html(React.createElement(EventStarMap, { id: "a", color: "#7c3aed", guests: 42, known: 11, shape: "hero" }));
    check("each gold star on the event page has its own turn", (hero.match(/class="event-star-light"/g) ?? []).length === 11 && hero.includes("--i:10"));
    check("nothing lights up when nobody is known", !html(React.createElement(EventStarMap, { id: "a", color: "#7c3aed", guests: 42, known: 0, shape: "hero" })).includes("event-star-light"));
  }

  console.log("\nonly events without a photo get one");
  {
    const event = {
      id: "e1", title: "Supper Club", startsAt: null, endsAt: null, timezone: null, venue: null, city: null, url: null,
      role: "attended" as const, source: "manual" as const, themeColor: "#7c3aed", discoveredVia: null, rsvpStatus: null,
      attendeeCount: 42, connectedCount: 11,
    };
    const card = (coverImageUrl: string | null) =>
      // Under a router, as on every page: the card's link prefetches through one.
      renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, React.createElement(EventCard, { event: { ...event, coverImageUrl } })));
    check("no photo: a star map", card(null).includes("data-star-map"));
    check("a photo: the photo, and no star map", card("https://img.test/a.jpg").includes("https://img.test/a.jpg") && !card("https://img.test/a.jpg").includes("data-star-map"));
  }

  console.log("\nmotion");
  {
    const css = readFileSync("src/app/theme.css", "utf8").replace(/\r\n/g, "\n");
    const from = css.indexOf("@keyframes event-star-light");
    const block = css.slice(from, css.indexOf("/* end event star maps */"));
    const ms = (name: string) => Number(block.match(new RegExp(`${name}:\\s*(\\d+)ms`))?.[1]);
    check("stars light in under a second, the last one included", ms("--star-time") + ms("--star-step") * (FIGURE_MAX - 1) < 1000, `${ms("--star-time") + ms("--star-step") * (FIGURE_MAX - 1)}ms`);
    check("only for people who have not asked for less motion", block.includes("@media (prefers-reduced-motion: no-preference)") && block.indexOf("animation:") > block.indexOf("@media (prefers-reduced-motion: no-preference)"));
    // The map is imported by the Recommended tab, which runs in the browser.
    const source = readFileSync("src/lib/events/star-map.ts", "utf8");
    check("star-map.ts stays client-safe", !/@\/db|next\/|from "react"/.test(source));
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll event star map checks passed.");
}

main();
