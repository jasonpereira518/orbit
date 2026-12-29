import { test, expect, type Page } from "@playwright/test";
import { ensureOnboarded, untilHydrated } from "./helpers";

// One click (or Enter) on the orb or its chip starts a call: no question first (Jason, Nov 27).
async function setup(page: Page) {
  const starts: unknown[] = [];
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      oscillator.connect(destination);
      oscillator.start();
      return destination.stream;
    };
  });
  await page.route("**/api/voice", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { enabled: true, provider: "deepgram", fallbackProvider: null, revision: "start" } });
    if (route.request().postDataJSON().action === "start") starts.push(1);
    return route.fulfill({ status: 503, json: { error: "stubbed" } });
  });
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  if (new URL(page.url()).pathname.startsWith("/onboarding")) {
    await ensureOnboarded(page);
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  }
  return starts;
}

const orbOf = (page: Page) => page.getByRole("button", { name: "Talk to Cosmo" });
/** The stubbed start fails, which leaves the bar open: put it away to get the idle orb back. */
const putAway = (page: Page) => page.getByRole("button", { name: "End conversation with Cosmo" }).click();

test("one click on the orb starts the call, with no question first", async ({ page }) => {
  const starts = await setup(page);
  const orb = orbOf(page);
  await expect(orb).toBeVisible();
  // Retried until the page has hydrated: an early click lands on a button with no handler yet.
  await expect(async () => {
    if (!starts.length) await orb.click({ timeout: 2_000 });
    await expect.poll(() => starts.length, { timeout: 3_000 }).toBe(1);
  }).toPass({ timeout: 60_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await putAway(page);
  await orb.click();
  await expect.poll(() => starts.length).toBe(2);
});

test("the chip and the keyboard start it too", async ({ page }) => {
  const starts = await setup(page);
  // A reminder due today makes the "N due" chip. Unique per run, and cleared at the end.
  const title = `Cosmo start chip check ${Date.now()}`;
  await page.goto("/reminders", { waitUntil: "domcontentloaded" });
  // Until the form shows: a click before the page has hydrated does nothing.
  await untilHydrated(
    () => page.getByRole("button", { name: "New reminder" }).first().click(),
    () => expect(page.getByPlaceholder("Call Alex about intro")).toBeVisible({ timeout: 3_000 }),
  );
  await page.getByPlaceholder("Call Alex about intro").fill(title);
  await page.getByRole("button", { name: "Add reminder" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  const orb = orbOf(page);
  const chip = page.locator(".cosmo-chip").getByRole("button", { name: /ask Cosmo$/ });
  // Out of sight until Cosmo is hovered, and gone again after.
  const chipBox = page.locator(".cosmo-chip");
  await expect(chipBox).toHaveCSS("opacity", "0", { timeout: 30_000 });
  await orb.hover();
  await expect(chipBox).toHaveCSS("opacity", "1");
  await page.mouse.move(5, 5);
  await expect(chipBox).toHaveCSS("opacity", "0");
  // The keyboard brings it out too: back from the orb, past Dismiss, to the chip.
  await orb.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(chip).toBeFocused();
  await expect(chipBox).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect.poll(() => starts.length).toBe(1);

  await putAway(page);
  await orb.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => starts.length).toBe(2);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await putAway(page);
  await page.goto("/reminders", { waitUntil: "domcontentloaded" });
  const row = page.getByText(title).first().locator('xpath=ancestor::*[.//*[@data-tour="reminders.row-done"]][1]');
  await row.locator('[data-tour="reminders.row-done"]').first().click();
});

test("denying the microphone shows the error", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await orbOf(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "Microphone access was denied" })).toBeVisible();
});
