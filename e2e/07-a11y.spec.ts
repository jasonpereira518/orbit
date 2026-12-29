import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createContact, ensureOnboarded, untilHydrated } from "./helpers";

/**
 * Accessibility and layout gate for every page (see A11Y_RESPONSIVE_AUDIT.md).
 *
 * Each route, at a phone width and a laptop width:
 *   - axe-core with the WCAG 2.0/2.1/2.2 A and AA rules; any `serious` or `critical`
 *     violation fails the build. `moderate`/`minor` findings are printed, not failed.
 *   - no horizontal overflow, of the document or of the app's own scroll column.
 * Then the flows the audit found broken, held in place:
 *   - every app page has its own title (how a screen reader hears a navigation at all),
 *   - the first Tab reaches "Skip to content",
 *   - a form in a popover (New reminder) fits a 360x640 phone, its submit button reachable,
 *   - Chat still has a usable composer at 200% zoom (1280x900 shown at 640x450).
 *
 * Reduced motion is on throughout: scroll-reveal fades are otherwise caught mid-animation
 * and read as low-contrast text.
 */
test.use({ reducedMotion: "reduce" });

// Playwright shards whole files unless a file's tests may run apart. This one holds ~66 of the
// suite's ~77 tests, so without this one CI shard gets nearly all of them and the rest sit idle.
// Each test loads its own route; the shared setup is the `beforeAll` below, which runs in
// whichever worker takes a test. Still one worker per shard, so nothing runs concurrently.
test.describe.configure({ mode: "parallel" });

const MARKETING = ["/", "/interest", "/privacy", "/terms", "/contact", "/connect", "/pricing", "/upgrade"];
const APP = [
  "/dashboard",
  "/contacts",
  "/contacts/new",
  "/contacts/duplicates",
  "/capture",
  "/chat",
  "/graph",
  "/meetings",
  "/reminders",
  "/recruiters",
  "/recruiters/new",
  "/recruiters/compose",
  "/knowledge",
  "/radar",
  "/events",
  "/settings",
];
const ADMIN = ["/admin", "/admin/users", "/admin/billing/costs", "/admin/growth", "/admin/health"];
// The landscape tablet runs the marketing pages only: it is where the landing page switches
// to its side-by-side hero and timeline layouts (theme.css hero-split, hiw-pin).
const WIDTHS = [
  { name: "phone", width: 360, height: 780, touch: true, marketingOnly: false },
  { name: "laptop", width: 1280, height: 900, touch: false, marketingOnly: false },
  { name: "landscape tablet", width: 900, height: 700, touch: false, marketingOnly: true },
] as const;
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const BLOCKING = new Set(["serious", "critical"]);

/** Settled enough to judge: hydrated, data in, skeletons gone. */
async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  await expect(page.locator('[data-slot="skeleton"]').first()).toBeHidden({ timeout: 30_000 }).catch(() => {});
}

async function audit(page: Page, route: string) {
  const analyze = () =>
    new AxeBuilder({ page })
      .withTags(WCAG)
      // The Next.js dev overlay is not the app.
      .exclude("nextjs-portal")
      .analyze();
  let results = await analyze();
  if (results.violations.some((v) => BLOCKING.has(v.impact ?? ""))) {
    // axe reads the colour an element has RIGHT NOW, and opacity blends into the foreground, so
    // text caught mid-fade reports a contrast failure (#7e807e on #fbfbf9 on /capture?mode=imports)
    // that is gone a moment later. A real violation is still there a second on; only that run counts.
    await page.waitForTimeout(1_000);
    results = await analyze();
  }
  const blocking = results.violations.filter((v) => BLOCKING.has(v.impact ?? ""));
  const advisory = results.violations.filter((v) => !BLOCKING.has(v.impact ?? ""));
  for (const v of advisory) console.log(`  [${v.impact}] ${route} ${v.id}: ${v.nodes.length} node(s)`);
  const report = blocking
    .map(
      (v) =>
        `${v.impact} ${v.id} — ${v.help}\n` +
        v.nodes
          .slice(0, 5)
          .map((n) => `    ${n.target.join(" ")}\n      ${(n.failureSummary ?? "").split("\n").join("\n      ")}`)
          .join("\n")
    )
    .join("\n");
  expect(blocking.map((v) => v.id), `serious/critical axe violations on ${route}:\n${report}`).toEqual([]);
}

async function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const column = document.getElementById("app-main-scroll");
    return {
      document: doc.scrollWidth - doc.clientWidth,
      column: column ? column.scrollWidth - column.clientWidth : 0,
    };
  });
}

let contactPath = "";

test.beforeAll(async ({ browser }) => {
  // Each route compiles on first visit under `next dev`, and a transient hiccup there times the
  // shared setup out (90s) and fails whichever test the worker ran first: run 42543935285 showed
  // it as "/events phone, 0ms". Try the setup twice so one hiccup is not a flaky test; a setup
  // that is really broken fails both attempts.
  test.setTimeout(400_000);
  for (let attempt = 1; ; attempt++) {
    const page = await browser.newPage();
    try {
      await ensureOnboarded(page);
      await createContact(page, "Amara Okonkwo-Lindqvist", "Lagos, Nigeria");
      contactPath = new URL(page.url()).pathname;
      return;
    } catch (error) {
      if (attempt === 2) throw error;
    } finally {
      await page.close();
    }
  }
});

for (const size of WIDTHS) {
  test.describe(`${size.name} (${size.width}px)`, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    // `/capture?mode=imports` is the old /imports page, now a tab: audited here (not in APP, whose
    // routes must each have their own title, and this one shares Capture's).
    const routes = size.marketingOnly
      ? MARKETING
      : [...MARKETING, ...APP, "/capture?mode=imports", "contact profile", ...ADMIN];
    for (const route of routes) {
      test(`axe + overflow: ${route}`, async ({ page }) => {
        const path = route === "contact profile" ? contactPath : route;
        await page.goto(path);
        await settle(page);
        await audit(page, path);
        expect(await horizontalOverflow(page), `horizontal overflow on ${path}`).toEqual({ document: 0, column: 0 });
      });
    }

    if (!size.marketingOnly)
      test("axe + overflow: /graph on the Earth, with Places and then a city open", async ({ page }) => {
        await page.goto("/graph");
        await settle(page);
        const places = page.getByRole("button", { name: /^Places/ });
        await untilHydrated(
          () => page.getByRole("tab", { name: "Earth" }).click(),
          () => expect(places).toBeVisible({ timeout: 10_000 })
        );
        await places.click();
        const lagos = page.getByRole("list", { name: "Cities where you know someone" }).getByRole("button", { name: /^Lagos/ });
        await expect(lagos).toBeVisible();
        await audit(page, "/graph (Places)");
        await lagos.click();
        // One of her for every time the setup has run: it runs again after any failure in this file.
        await expect(page.getByRole("link", { name: /Amara Okonkwo-Lindqvist/ }).first()).toBeVisible();
        await audit(page, "/graph (a city)");
        expect(await horizontalOverflow(page), "horizontal overflow on the Earth").toEqual({ document: 0, column: 0 });
      });
  });
}

test("every app page has its own title", async ({ page }) => {
  const titles = new Map<string, string>();
  for (const route of [...APP, contactPath]) {
    await page.goto(route);
    await expect.poll(() => page.title()).not.toBe("");
    titles.set(route, await page.title());
  }
  const generic = [...titles].filter(([, t]) => t === "Orbit — Personal Networking Intelligence");
  expect(generic, "pages still on the default title").toEqual([]);
  const seen = new Map<string, string>();
  for (const [route, title] of titles) {
    expect(seen.get(title), `${route} shares its title "${title}" with ${seen.get(title)}`).toBeUndefined();
    seen.set(title, route);
  }
});

test("the first Tab reaches the skip link, and it moves focus to the content", async ({ page }) => {
  for (const route of ["/", "/dashboard"]) {
    await page.goto(route);
    await settle(page);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest("main")))
      .toBe(true);
  }
});

test.describe("small phone (360x640)", () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });

  test("the New reminder form fits the screen and its submit button can be reached", async ({ page }) => {
    await page.goto("/reminders");
    await settle(page);
    await page.getByRole("button", { name: /new reminder/i }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box, "dialog has a box").not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(640);
    const save = dialog.getByRole("button", { name: /^(save|add|create)/i }).last();
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport();
  });
});

test.describe("200% zoom (640x450)", () => {
  test.use({ viewport: { width: 640, height: 450 } });

  test("Chat keeps a usable composer", async ({ page }) => {
    await page.goto("/chat");
    await settle(page);
    const composer = page.getByRole("combobox", { name: "Message Orbit" });
    await composer.scrollIntoViewIfNeeded();
    await expect(composer).toBeInViewport();
    expect((await composer.boundingBox())!.height).toBeGreaterThan(20);
  });
});
