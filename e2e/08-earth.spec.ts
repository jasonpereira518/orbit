import { expect, test } from "@playwright/test";
import { createContact, ensureOnboarded, untilHydrated } from "./helpers";

/**
 * "Your people on Earth", the Constellation's other view, over the real page: a city, someone in
 * it, and back to that same city. It goes through the Places list and not the lights, so it says
 * the same thing whether or not the browser running it can draw the Earth.
 */
test("the Earth: open a city, open a person, come back to the same city, and return to the sky", async ({ page }) => {
  // Digits, and named afresh on every attempt: a retry runs against the same account.
  const run = String(Date.now()).slice(-6);
  const [inLisbon, nowhere] = [`Tomas Reis ${run}`, `Nadia Holm ${run}`];
  await ensureOnboarded(page);
  await createContact(page, inLisbon, "Lisbon, Portugal");
  await createContact(page, nowhere);

  // The page always opens on the sky.
  await page.goto("/graph");
  const tab = (name: string) => page.getByRole("tab", { name });
  const sky = page.locator("#constellation-sky");
  const sun = page.locator(".react-flow__node-user");
  await expect(sun).toContainText("Demo User", { timeout: 90_000 });
  await expect(tab("Sky")).toHaveAttribute("aria-selected", "true");

  const places = page.getByRole("button", { name: /^Places/ });
  await untilHydrated(
    () => tab("Earth").click(),
    () => expect(places).toBeVisible({ timeout: 10_000 })
  );
  await expect(sky, "the sky is out of reach underneath").toHaveAttribute("inert", "");

  // A city, and who is there.
  await places.click();
  await page.getByRole("list", { name: "Cities where you know someone" }).getByRole("button", { name: /^Lisbon/ }).click();
  const city = page.getByRole("heading", { level: 2, name: /^Lisbon/ });
  await expect(city).toBeVisible();
  await expect(page.getByText(/^\d{1,2}:\d{2}\s?[AP]M there, (daytime|night|around sunrise|around sunset)$/), "what time it is there").toBeVisible();
  await page.getByRole("link", { name: new RegExp(inLisbon) }).click();
  await expect(page).toHaveURL(/\/contacts\/[0-9a-f-]+$/, { timeout: 60_000 });
  await expect(page.getByRole("heading", { level: 1, name: inLisbon })).toBeVisible();

  // Back is the same city, not the sky.
  await page.goBack();
  await expect(city).toBeVisible({ timeout: 60_000 });
  await expect(tab("Earth")).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(city).toBeHidden();
  await expect(places, "a keyboard isn't left nowhere").toBeFocused();

  // Someone with no city is listed, not lost.
  await page.getByRole("button", { name: /no city yet$/ }).click();
  await expect(page.getByRole("link", { name: new RegExp(nowhere) })).toBeVisible();
  await page.keyboard.press("Escape");

  // The browser's own find key goes to the search on screen.
  await page.keyboard.press("Control+f");
  const search = page.getByRole("textbox", { name: "Search a person or a city" });
  await expect(search).toBeFocused();
  await search.fill(inLisbon);
  await page.getByRole("list", { name: "Results" }).getByRole("button", { name: new RegExp(inLisbon) }).click();
  await expect(city).toBeVisible();

  // The sky is as it was.
  await tab("Sky").click();
  await expect(sky).not.toHaveAttribute("inert");
  await expect(sun).toBeVisible();
  await expect(page.getByPlaceholder("Search name, role, school, keywords…")).toBeVisible();
  await expect(places).toBeHidden();
  await page.reload();
  await expect(tab("Sky")).toHaveAttribute("aria-selected", "true");
});
