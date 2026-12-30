/**
 * The link picture: what an app shows when someone shares an Orbit link (docs/brand.md,
 * "Link picture").
 *
 * What it holds: the file is the size and weight link previews accept, every public page in
 * the sitemap carries it with an absolute address and a description, each page keeps its own
 * title and words, and none of it reaches the waitlist, which must not describe the app.
 *
 * Database tier only because the pricing and contact pages import `@/db`; nothing is written.
 * Run: npx tsx scripts/smoke-share-card.ts
 */
import "./smoke/_env";
import "./lib/css-modules-stub";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import sharp from "sharp";

const APP_BASE = "https://app.orbit-example.test";
process.env.APP_BASE_URL = APP_BASE;

const TITLE = "Orbit — Personal Networking Intelligence";
/** Link previews drop a heavier picture; WhatsApp's limit is the lowest. */
const MAX_BYTES = 300 * 1024;

type PageModule = { metadata?: Metadata; generateMetadata?: () => Promise<Metadata> };
const DOCS = () => import("../src/app/(site)/(docs)/layout");
/** Each page, after the layout that speaks for it. The page wins, one whole field at a time, as in Next. */
const PAGES: Record<string, Array<() => Promise<PageModule>>> = {
  "/": [() => import("../src/app/(site)/page")],
  "/pricing": [() => import("../src/app/(clerk)/(marketing)/pricing/page")],
  "/connect": [() => import("../src/app/(site)/connect/page")],
  "/contact": [DOCS, () => import("../src/app/(site)/(docs)/contact/page")],
  "/privacy": [DOCS, () => import("../src/app/(site)/(docs)/privacy/page")],
  "/terms": [DOCS, () => import("../src/app/(site)/(docs)/terms/page")],
};

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

type Picture = { url: string; width: number; height: number; alt: string };
function pictureOf(meta: Metadata): Picture | undefined {
  const images = meta.openGraph?.images;
  return (Array.isArray(images) ? images[0] : images) as Picture | undefined;
}

async function main() {
  console.log("Every public page carries the picture");
  const { default: sitemap } = await import("../src/app/sitemap");
  const listed = sitemap().map((entry) => entry.url.slice(APP_BASE.length)).sort();
  check("this test covers every page in the sitemap", listed.join() === Object.keys(PAGES).sort().join(), listed);

  const files = new Set<string>();
  for (const [path, segments] of Object.entries(PAGES)) {
    let meta: Metadata = {};
    for (const load of segments) {
      const segment = await load();
      meta = { ...meta, ...(segment.generateMetadata ? await segment.generateMetadata() : segment.metadata) };
    }
    const picture = pictureOf(meta);
    check(`${path} has an absolute picture address`, picture?.url?.startsWith(`${APP_BASE}/brand/`) === true, picture);
    check(`${path} describes the picture and gives its size`, Boolean(picture?.alt) && picture?.width === 1200 && picture?.height === 630, picture);
    check(`${path} asks for the large preview`, (meta.twitter as { card?: string } | undefined)?.card === "summary_large_image", meta.twitter);
    // Next fills these from the page itself. Set here, all six pages would share one title.
    check(`${path} leaves the preview's title and words to the page`, Boolean(meta.openGraph) && !meta.openGraph?.title && !meta.openGraph?.description);
    if (picture?.url) files.add(picture.url.slice(APP_BASE.length));
  }

  console.log("\nThe file itself");
  check("all pages share one picture", files.size === 1, [...files]);
  for (const file of files) {
    const onDisk = join("public", file);
    check(`${onDisk} exists`, existsSync(onDisk));
    if (!existsSync(onDisk)) continue;
    const info = await sharp(onDisk).metadata();
    check("it is a 1200 by 630 JPEG", info.format === "jpeg" && info.width === 1200 && info.height === 630, info.format);
    check("it is light enough for every app", statSync(onDisk).size <= MAX_BYTES, statSync(onDisk).size);
  }

  console.log("\nThe waitlist stays unbranded");
  const interest = await import("../src/app/(site)/interest/page");
  const waitlist = await interest.generateMetadata({ searchParams: Promise.resolve({}) });
  const notice = (await import("../src/app/(site)/interest/privacy/page")) as PageModule;
  check("/interest keeps its own picture", JSON.stringify(waitlist.openGraph?.images ?? "").includes("ticket-image"), waitlist.openGraph);
  check("/interest never shows the app's picture", files.size > 0 && ![...files].some((f) => JSON.stringify(waitlist).includes(f)));
  check("/interest/privacy has no picture", !notice.metadata?.openGraph && !notice.metadata?.twitter);
  // Tags in a layout above the waitlist, or a picture file by convention, would reach it too.
  for (const layout of ["src/app/layout.tsx", "src/app/(site)/layout.tsx"]) {
    check(`${layout} sets no link picture`, !/openGraph|twitter:|SHARE_CARD/.test(readFileSync(layout, "utf8")));
  }
  const byName = readdirSync("src/app", { recursive: true, encoding: "utf8" }).filter((f) => /(opengraph|twitter)-image/.test(f));
  check("no picture is attached by file name", byName.length === 0, byName);

  console.log("\nThe title");
  check("the app's default title", readFileSync("src/app/layout.tsx", "utf8").includes(`default: "${TITLE}"`));
  check("the page-title test looks for the same one", readFileSync("e2e/07-a11y.spec.ts", "utf8").includes(`"${TITLE}"`));

  console.log(failures ? `\n${failures} failure(s)` : "\nAll good.");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
