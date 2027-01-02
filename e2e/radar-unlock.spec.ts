import { test, expect } from "@playwright/test";
import { ensureOnboarded, setRadarUnlocked, untilHydrated } from "./helpers";

// What counts toward the bar is scripts/smoke-radar-unlock.ts; this is what the person sees.
test("Radar says what is missing, then tells you once when it is ready", async ({ page }) => {
  // Several cold page loads, each allowed 90 s on a slow runner: more than the default 3 minutes.
  test.setTimeout(480_000);
  await ensureOnboarded(page);
  await setRadarUnlocked(page, false);
  const turnOn = page.getByRole("button", { name: "Turn on Radar" });
  const locked = page.getByRole("heading", { name: "Radar needs more to go on" });
  const bell = page.getByRole("button", { name: /^Open notifications/ }).filter({ visible: true });
  const nav = page.locator('[data-app-sidebar] a[href="/radar"]');

  try {
    await page.goto("/radar", { waitUntil: "domcontentloaded" });
    await expect(locked).toBeVisible({ timeout: 90_000 });
    await expect(turnOn).toHaveCount(0);
    await expect(page.getByRole("listitem").filter({ hasText: "People you’ve talked with" })).toContainText(/\d+ of 10/);
    await expect(page.getByRole("listitem").filter({ hasText: "Notes and messages" })).toContainText(/\d+ of 15/);
    await expect(nav).toHaveAccessibleName("Radar");

    await page.getByRole("link", { name: "Import", exact: true }).click();
    await expect(page.locator("#import-panel-messages")).toBeInViewport({ timeout: 90_000 });

    await page.goto("/radar", { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Add a note" }).click();
    await expect(page).toHaveURL(/\/capture/, { timeout: 90_000 });

    // The notes came in: the bell and the nav say so, on any page, once.
    await setRadarUnlocked(page, true);
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await expect(bell).toHaveAccessibleName(/Radar is ready/, { timeout: 90_000 });
    await expect(nav).toHaveAccessibleName(/^Radar ?, ready to turn on$/);
    const row = page.getByRole("link", { name: /Radar is ready/ });
    await untilHydrated(
      async () => {
        if (!(await row.isVisible())) await bell.click({ timeout: 5_000 });
      },
      () => expect(row).toBeVisible({ timeout: 15_000 })
    );
    await row.click();
    await expect(turnOn).toBeVisible({ timeout: 90_000 });
    await expect(bell).not.toHaveAccessibleName(/Radar is ready/);

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await expect(bell).toBeVisible({ timeout: 90_000 });
    await page.waitForResponse((r) => r.request().headers()["next-action"] !== undefined, { timeout: 30_000 }).catch(() => {});
    await expect(bell).not.toHaveAccessibleName(/Radar is ready/);
    await expect(nav).toHaveAccessibleName("Radar");
  } finally {
    // Leave the shared e2e account as found, even when an assertion above failed.
    await setRadarUnlocked(page, false);
  }
});
