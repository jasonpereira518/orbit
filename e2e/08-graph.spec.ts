import { expect, test } from "@playwright/test";
import { createContact, ensureOnboarded } from "./helpers";

/**
 * The constellation at /graph over the real page: the star chart renders, a star opens the
 * inspect panel, and search narrows the sky. Pins what P8.5 keeps while it splits
 * GraphCanvasInner. The e2e account starts empty (no demo data), so this makes its own people.
 * They have no notes yet, so the chart lists them only under "Show all".
 */
test("the constellation renders, a star opens the inspect panel, and search narrows the sky", async ({ page }) => {
  // Named afresh on every attempt: a retry runs against the same account, and a second
  // "Lyra Chen" would make every star locator below ambiguous. Digits, so no attempt's name
  // contains another's and the search for "Lyra" still misses Orion.
  const run = String(Date.now()).slice(-6);
  const PEOPLE = [`Orion Vega ${run}`, `Lyra Chen ${run}`];
  await ensureOnboarded(page);
  for (const name of PEOPLE) await createContact(page, name);

  await page.goto("/graph");
  await expect(page.getByRole("heading", { level: 1, name: "Constellation" })).toBeVisible();
  // You are the sun: the canvas always has the account's own node.
  const sun = page.locator(".react-flow__node-user");
  await expect(sun).toContainText("Demo User", { timeout: 90_000 });
  await expect(page.getByPlaceholder("Search name, role, school, keywords…")).toBeVisible();

  // People without notes are not in the default sky; "Show all" brings everyone in.
  const star = (name: string) => page.locator(".react-flow__node-contact").filter({ hasText: name });
  const showAll = page.getByRole("button", { name: /^Show all \d+/ });
  await expect(async () => {
    if (await showAll.isVisible()) await showAll.click();
    await expect(star(PEOPLE[0])).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(star(PEOPLE[1])).toBeVisible();

  // Selecting a star opens the inspect panel for that person.
  await expect(async () => {
    await star(PEOPLE[0]).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Open profile" })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  const panel = page.getByRole("dialog");
  await expect(panel).toContainText(PEOPLE[0]);
  await expect(panel.getByRole("link", { name: "Open profile" })).toHaveAttribute("href", /^\/contacts\/[0-9a-f-]+$/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  // The click left the pointer resting on Orion's star, and a hovered star dims every other
  // one harder than search does — so whether Lyra could read as a hit hung on the search
  // reframe happening to slide Orion out from under the pointer. Move it off the sky.
  await page.mouse.move(0, 0);

  // Search keeps the match at full strength and dims the other star (it stays in the sky).
  const opacityOf = async (name: string) => Number(await star(name).evaluate((el) => getComputedStyle(el).opacity));
  await page.getByPlaceholder("Search name, role, school, keywords…").fill("Lyra");
  await expect.poll(() => opacityOf(PEOPLE[0]), { timeout: 30_000 }).toBeLessThan(0.9);
  await expect(star(PEOPLE[1])).toBeVisible();
  await expect.poll(() => opacityOf(PEOPLE[1]), { timeout: 30_000 }).toBeGreaterThan(0.9);
});
