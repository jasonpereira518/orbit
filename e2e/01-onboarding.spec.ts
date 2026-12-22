import { expect, test } from "@playwright/test";
import { skipAboutStep, skipConnectIfShown, untilHydrated } from "./helpers";

/**
 * Quick setup, end to end, on an empty account. The e2e account runs on the Anthropic stub key
 * (so the AI key step is skipped) with no Google or Microsoft client configured (so the
 * connect step is skipped too): the walk is welcome → about (skipped) → people → overview.
 * The LinkedIn export is a dashboard card now, not a step.
 */
test("an empty account goes through quick setup and lands on the empty dashboard", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/onboarding/);
  await expect(page.getByRole("heading", { name: "Welcome to Orbit" })).toBeVisible();

  // No Clerk here, so no recorded consent. The path buttons stay live: pressing one before
  // ticking says so and moves focus to the box instead of starting (ONBOARD-12).
  const consent = page.getByRole("checkbox", { name: /Terms of Service/ });
  const quick = page.getByRole("button", { name: "Set up quickly" });
  await untilHydrated(
    () => quick.click(),
    () => expect(page.getByText("Tick to agree first")).toBeVisible({ timeout: 2_000 })
  );
  await expect(consent).toBeFocused();
  await expect(page.getByRole("heading", { name: "Welcome to Orbit" })).toBeVisible();
  // Only the words "I agree" tick it; the Terms and Privacy links sit outside the label.
  await page.getByText("I agree", { exact: true }).click();
  await expect(consent).toBeChecked();
  await quick.click();

  await skipAboutStep(page);
  await expect(page.getByRole("heading", { name: "Add your first people" })).toBeVisible();
  await page.getByRole("button", { name: "I’ll add people later" }).click();

  const overview = page.getByRole("heading", { name: "Here’s what Orbit can do" });
  await skipConnectIfShown(page, overview);
  await expect(overview).toBeVisible();
  // The overview lists Capture (which needs a key) and the dashboard; the account has a key
  // via the stub, so no "Needs AI key" tag anywhere.
  // The tour opens on the goals chapter; Capture is one rail click away.
  await expect(page.getByRole("heading", { name: "People who fit your goals" })).toBeVisible();
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Capture people in seconds" })).toBeVisible();
  await expect(page.getByText("Needs AI key")).toHaveCount(0);
  await page.getByRole("button", { name: "Skip to the dashboard" }).click();

  // Under `next dev` the dashboard's first compile can cancel the full load to /dashboard and
  // leave the tab on /onboarding (CI, Dec 8). Once the save has landed, /onboarding redirects a
  // finished account to the dashboard, so a reload completes the trip.
  await page.waitForURL(/\/dashboard$/, { timeout: 15_000 }).catch(() => page.reload());
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  await expect(page.getByText("Your orbit starts with one person")).toBeVisible();
  await expect(page.getByRole("link", { name: "Add your first person" })).toBeVisible();
});
