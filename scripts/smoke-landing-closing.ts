/**
 * The landing page's closing ask, with sign-ups open and closed. Open, one button creates an
 * account and a quiet line takes an email. Closed, the button leads to the waitlist, which is the
 * same thing as that line, so the line goes. Whichever it is, the words ship in the server HTML,
 * and someone signed in is offered the app.
 *
 * Then the stars that go on from it into the footer's word: every one of them comes off the rings,
 * lands in a letter by the end of the page, and is the same every time, so that scrolling back up
 * shows the same sky.
 *
 * Also that the page can know: `force-static` keeps it static although it asks Clerk with a
 * `no-store` fetch, and `revalidate` has it ask again.
 *
 * Run: npx tsx scripts/smoke-landing-closing.ts
 */
import "./lib/css-modules-stub";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LANDINGS,
  WORD_SHAPE,
  fallen,
  fallers,
  letterStars,
  onTheWay,
} from "../src/components/landing/closing-letters";
import { LandingClosing } from "../src/components/landing/landing-closing";
import { checker } from "./smoke/check";

const t = checker();
const render = (props: { signUpsClosed?: boolean; signedIn?: boolean }) =>
  renderToStaticMarkup(React.createElement(LandingClosing, { clerkOn: true, demoMode: false, signedIn: false, ...props }));
/** The solid button: where it leads and what it says. */
const button = (html: string) => {
  const [, href, label] = /<a class="[^"]*bg-\[#e8f3f1\][^"]*" href="([^"]+)">([^<]+)/.exec(html) ?? [];
  return `${label} > ${href}`;
};

const open = render({});
const closed = render({ signUpsClosed: true });
t.check("open: it creates an account", button(open) === "Create your free account > /sign-up", button(open));
t.check("open: and there is a line for an email", open.includes("waitlist-email"));
t.check("closed: it leads to the waitlist", button(closed) === "Join the waitlist > /interest", button(closed));
t.check("closed: and nothing asks for an email twice, or sends anyone to /sign-up", !/waitlist-email|\/sign-up/.test(closed));
for (const signUpsClosed of [false, true]) {
  const html = render({ signedIn: true, signUpsClosed });
  t.check(`signed in, ${signUpsClosed ? "closed" : "open"}: it opens the app`, button(html) === "Open app > /dashboard", button(html));
}
t.check("no em dash", !open.includes("\u2014"));

for (const [width, w, h] of [[1024, 1440, 810], [342, 390, 844], [192, 320, 300]]) {
  const small = w < 768;
  const height = width / WORD_SHAPE;
  // Two upright bars in place of the letters.
  const inside = (x: number, y: number) => y > 4 && y < height - 4 && (x / width) % 0.5 > 0.1 && (x / width) % 0.5 < 0.3;
  const ringed = Array.from({ length: 1200 }, (_, i) => ({ turn: i / 47, tint: "255,255,255" }));
  const plan = () => fallers(letterStars(inside, width, height, small), ringed, { w, h, small });
  const stars = plan();
  const word = new Set(stars.map((s) => s.to));
  const mean = (list: number[]) => list.reduce((sum, v) => sum + v, 0) / list.length;
  const when = (part: (row: number) => boolean) => mean(stars.filter((s) => part(s.to.row)).map((s) => s.at));

  t.check(`${width}: all the word's stars are in its letters`, word.size > 100 && [...word].every((s) => inside(s.x, s.y)), String(word.size));
  t.check(`${width}: and some are bright`, [...word].filter((s) => s.big).length >= 4);
  t.check(`${width}: every star of the rings goes on, once as itself`, stars.filter((s) => s.first).length === ringed.length && new Set(stars.map((s) => s.from)).size === ringed.length);
  t.check(`${width}: none has left when the rings are finished`, [...stars, ...LANDINGS].every((s) => fallen(s, 0) === 0));
  t.check(`${width}: all are down at the end of the page`, [...stars, ...LANDINGS].every((s) => fallen(s, 1) === 1));
  t.check(`${width}: the letters fill from their feet up`, when((row) => row > 0.8) < when((row) => row < 0.2));
  t.check(`${width}: the dot of the i comes last`, stars.every((s) => s.at + s.span < LANDINGS[1].at + LANDINGS[1].span));
  t.check(`${width}: it is the same sky every time`, JSON.stringify(plan()) === JSON.stringify(stars));
  const [a, b] = [{ x: 10, y: 20 }, { x: 300, y: 900 }];
  const ends = [0, 1].map((k) => stars.every((s) => { const at = onTheWay(a, b, s, k), to = k ? b : a; return Math.hypot(at.x - to.x, at.y - to.y) < 0.01; }));
  t.check(`${width}: each starts where it was and lands where it should`, ends[0] && ends[1]);
}
t.check("no word, no stars", fallers([], [{ turn: 0, tint: "255,255,255" }], { w: 1, h: 1, small: false }).length === 0);

const css = readFileSync("src/components/landing/closing.css", "utf8");
t.check("the word's room in the page has the word's shape", css.includes(`aspect-ratio: ${WORD_SHAPE};`));

const page = readFileSync("src/app/(site)/page.tsx", "utf8");
t.check("the page stays static while it asks Clerk", /^export const dynamic = "force-static";$/m.test(page));
t.check("and asks again within the hour", Number(/^export const revalidate = (\d+);$/m.exec(page)?.[1] ?? Infinity) <= 3600);
t.done("landing closing");
process.exit(0);
