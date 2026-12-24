import { expect, test, type Page } from "@playwright/test";
import { ensureOnboarded } from "./helpers";

// A notes import leaves a backlog; the banner offers one click out, with Undo (UX fixes Task 12).
async function seed(page: Page, overdueFromNotes: number) {
  const res = await page.request.post("/api/e2e/seed-reminders", { data: { overdueFromNotes } });
  expect(res.ok()).toBe(true);
}

test("a small notes backlog shows no banner", async ({ page }) => {
  await ensureOnboarded(page);
  await seed(page, 5);
  await page.goto("/reminders");
  await expect(page.getByText("5 reminders", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/overdue reminders from your notes/)).toHaveCount(0);
});

// The page opens on All, where a snoozed one stays listed at its new day; Today lets go of it.
for (const { name, path, left } of [
  { name: "All", path: "/reminders", left: "30 reminders" },
  { name: "Today", path: "/reminders?view=today", left: "0 reminders" },
]) test(`snooze the backlog from ${name}, then undo it`, async ({ page }) => {
  await ensureOnboarded(page);
  await seed(page, 30);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeAttached({ timeout: 90_000 });
  const banner = page.getByRole("region", { name: "Overdue reminders from your notes" });
  await expect(banner).toContainText("30 overdue reminders from your notes", { timeout: 90_000 });
  await expect(banner.getByRole("button", { name: "Review" })).toBeVisible();
  await expect(page.getByText("30 reminders", { exact: true })).toBeVisible();

  await banner.getByRole("button", { name: "Snooze them" }).click();
  await expect(page.getByText(/Snoozed 30 reminders until/)).toBeVisible({ timeout: 30_000 });
  await expect(banner).toHaveCount(0);
  await expect(page.getByText(left, { exact: true })).toBeVisible();
  await expect(page.getByText("Nothing is due today")).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("30 reminders", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText("30 overdue reminders from your notes");
});
