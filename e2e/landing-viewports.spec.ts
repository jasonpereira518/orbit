import { expect, test, type Page } from "@playwright/test";

/**
 * The landing page at the in-between sizes the Dec 2026 odd-widths audit found broken:
 * a landscape tablet (900x700), a portrait tablet (820x1180), a short laptop (1280x600),
 * a common laptop (1366x768) and a big screen (2560x1440). Full motion, since the pins are
 * what broke. Frames for eyeballing come from scripts/dev/landing-viewport-sweep.mjs.
 */
const SIZES = [
  { width: 900, height: 700 },
  { width: 820, height: 1180 },
  { width: 1280, height: 600 },
  { width: 1366, height: 768 },
  { width: 2560, height: 1440 },
] as const;

type Box = { top: number; bottom: number; left: number; right: number };

const rect = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el): Box => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });

/** Scroll and let the scroll-linked bindings and the header spring settle. */
async function scrollTo(page: Page, y: number) {
  await page.evaluate((top) => window.scrollTo(0, top), y);
  await page.waitForTimeout(600);
}

for (const size of SIZES) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test("hero, How it works and finale fit the window", async ({ page }) => {
      await page.goto("/");
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});

      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        "horizontal overflow"
      ).toBe(0);

      // The 96px title used to start under the header logo at 900x700.
      const header = await rect(page, "header > div");
      const title = await rect(page, '[data-landing-hero] [data-intro-step="1"]');
      expect(title.top, "hero title starts below the header").toBeGreaterThanOrEqual(header.bottom);

      // The solid button and Watch demo share one line inside the copy column. A third button
      // didn't fit beside them at 900x700.
      const column = await rect(page, "[data-landing-hero]");
      const solid = await rect(page, '[data-landing-hero] [data-intro-step="3"] a');
      const demo = await rect(page, '[data-landing-hero] [data-intro-step="3"] button');
      expect(Math.abs(demo.top - solid.top), "hero buttons share a line").toBeLessThan(2);
      expect(demo.left, "Watch demo sits to the right").toBeGreaterThan(solid.right);
      expect(demo.right, "hero buttons stay in the column").toBeLessThanOrEqual(column.right);

      // Mid-pin, every step label sits between the header and the bottom of the window
      // (at 1280x600 step 01 ran under the header and step 03 off the bottom). Shorter
      // windows get the timeline instead, and then there is no pin to check.
      const pin = page.locator("[data-hiw-pin]");
      if (await pin.isVisible()) {
        const { top, height } = await pin.evaluate((el) => ({
          top: el.getBoundingClientRect().top + window.scrollY,
          height: el.getBoundingClientRect().height,
        }));
        await scrollTo(page, top + (height - size.height) * 0.5);
        await expect(async () => {
          const bar = await rect(page, "header > div");
          const labels = await page.locator("[data-step-label]").evaluateAll((els) =>
            els.map((el) => {
              const r = el.getBoundingClientRect();
              return { top: r.top, bottom: r.bottom };
            })
          );
          expect(labels).toHaveLength(4);
          for (const label of labels) {
            expect(label.top, "step label clears the header").toBeGreaterThanOrEqual(bar.bottom);
            expect(label.bottom, "step label stays on screen").toBeLessThanOrEqual(size.height);
          }
        }).toPass({ timeout: 10_000 });
      }

      // The fixed waitlist pill used to sit on the finale's buttons (1100x700, 1280x600).
      const pill = page.getByRole("complementary", { name: "Early access" }).locator('a[href="/interest"]');
      const buttons = page.locator("#cta a.rounded-full");
      const count = await buttons.count();
      expect(count, "finale buttons").toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        // Worst case: the button resting in the bottom band of the window, where the pill is.
        // Twice, since the first scroll can trigger a reveal that moves the button.
        for (let pass = 0; pass < 2; pass++) {
          const y = await buttons.nth(i).evaluate((el) => {
            const r = el.getBoundingClientRect();
            return r.bottom + window.scrollY - window.innerHeight + 16;
          });
          await scrollTo(page, y);
          await page.waitForTimeout(400);
        }
        await expect(async () => {
          const shown = await pill.evaluate((el) => getComputedStyle(el).opacity !== "0" && getComputedStyle(el).display !== "none");
          if (!shown) return;
          const a = await pill.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
          const b = await buttons.nth(i).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
          const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          expect(overlap, `waitlist pill overlaps finale button ${i}`).toBe(false);
        }).toPass({ timeout: 5_000 });
      }
    });
  });
}
