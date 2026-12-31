import { expect, test, type Page, type Request } from "@playwright/test";
import { createContact, ensureOnboarded, untilHydrated } from "./helpers";

/**
 * Someone with no city: saying where they live from the Earth's own list, taking it back, and
 * getting there and back from their page. It goes through the lists and not the lights, so it says
 * the same thing whether or not the browser running it can draw the Earth.
 */
const UNKNOWN = "Orbit doesn’t know that city. Try the nearest bigger one.";

/** The Earth, with this person's list open and them on top of it. */
async function openAt(page: Page, who: string) {
  await page.goto("/graph");
  const box = page.getByRole("textbox", { name: "Search a person or a city" });
  await untilHydrated(
    () => page.getByRole("tab", { name: "Earth" }).click(),
    () => expect(page.getByRole("button", { name: /^Places/ })).toBeVisible({ timeout: 10_000 })
  );
  if (!(await box.isVisible())) await page.getByRole("button", { name: "Search a person or a city" }).click();
  await box.fill(who);
  await page.getByRole("list", { name: "Results" }).getByRole("button", { name: new RegExp(who) }).click();
}
const rowOf = (page: Page, who: string) => page.getByRole("listitem").filter({ hasText: who });

test("add a missing city from the Earth, and take it back", async ({ page }) => {
  const who = `Nadia Berg ${String(Date.now()).slice(-6)}`;
  await ensureOnboarded(page);
  await createContact(page, who, "Remote");
  await openAt(page, who);

  const list = page.getByRole("region", { name: "No city yet" });
  const row = rowOf(page, who);
  const add = row.getByRole("button", { name: `Add a city for ${who}` });
  const box = row.getByRole("combobox", { name: `City for ${who}` });
  const pill = page.getByRole("button", { name: /no city yet$|^Everyone has a city$/ });
  const before = await pill.textContent();
  await add.click();
  await expect(box, "ready to type in").toBeFocused();

  // A state isn't a city, even with a city that only begins with it on offer.
  await box.fill("Texas");
  await page.keyboard.press("Enter");
  await expect(row.getByRole("alert")).toHaveText(UNKNOWN);
  await box.fill("zzzz");
  await expect(row.getByText(UNKNOWN)).toBeVisible();
  await expect(row.getByRole("option")).toHaveCount(0);

  // Escape closes the box, and not the list.
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(add, "a keyboard isn't left nowhere").toBeFocused();
  await expect(list).toBeVisible();

  // A save that doesn't get through keeps what was typed.
  await page.keyboard.press("Enter");
  const cut = (route: Parameters<Parameters<Page["route"]>[1]>[0]) => (route.request().method() === "POST" ? route.abort() : route.continue());
  await box.fill("reykj");
  await expect(row.getByRole("option").first()).toContainText("Reykjavík");
  await page.route("**/graph", cut);
  await page.keyboard.press("Enter");
  await expect(row.getByRole("alert")).toHaveText(/^That didn’t save/);
  await expect(box).toHaveValue("reykj");
  await expect(box).toBeFocused();
  await page.unroute("**/graph", cut);

  // Down to the second and back up, then Enter.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(row.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  const undo = row.getByRole("button", { name: /^Undo/ });
  await expect(undo).toBeFocused();
  await expect(row.getByText("Reykjavík, Iceland", { exact: true })).toBeVisible();
  await expect(pill, "one fewer without a city").not.toHaveText(before!);
  await page.getByRole("button", { name: /^Places/ }).click();
  const cities = page.getByRole("list", { name: "Cities where you know someone" });
  await expect(cities.getByRole("button", { name: /^Reykjavík/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await undo.click();
  await expect(add).toBeFocused();
  await expect(row.getByText("Remote", { exact: true })).toBeVisible();
  await expect(pill).toHaveText(before!);

  // Enter straight after typing, before anything has been offered. Twice, as an impatient hand
  // does: saved once, so Undo still knows what was there before.
  let saves = 0;
  const count = (r: Request) => void (r.method() === "POST" && r.postData()?.includes("Iceland") && saves++);
  page.on("request", count);
  await add.click();
  await box.pressSequentially("reykjavik");
  await box.evaluate((el) => {
    for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await expect(undo).toBeFocused();
  await page.waitForTimeout(1_500); // a second save would be sent once the first is done
  page.off("request", count);
  expect(saves, "saved once").toBe(1);
  await undo.click();
  await expect(row.getByText("Remote", { exact: true })).toBeVisible();

  await add.click();
  await box.pressSequentially("reykjavik");
  await page.keyboard.press("Enter");
  await expect(undo).toBeFocused();

  // It is on their profile, and it stays.
  await row.getByRole("link", { name: new RegExp(who) }).click();
  await expect(page).toHaveURL(/\/contacts\/[0-9a-f-]+$/, { timeout: 60_000 });
  await expect(page.getByText("Reykjavík, Iceland").first()).toBeVisible();

  // Back finds them in the city they have now.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 2, name: "Reykjavík" })).toBeVisible({ timeout: 60_000 });
  await expect(rowOf(page, who)).toBeVisible();
});

test("on a phone, the box is above the keyboard and the page doesn't zoom", async ({ page }) => {
  const who = `Otto Lind ${String(Date.now()).slice(-6)}`;
  await page.setViewportSize({ width: 390, height: 780 });
  await ensureOnboarded(page);
  await createContact(page, who);
  await openAt(page, who);
  const row = rowOf(page, who);
  await row.getByRole("button", { name: `Add a city for ${who}` }).click();
  const box = row.getByRole("combobox");
  await expect(box).toBeFocused();
  expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), "smaller than 16 and iPhones zoom in").toBeGreaterThanOrEqual(16);
  await expect.poll(async () => (await box.boundingBox())!.y + (await box.boundingBox())!.height, { message: "in the top half of the screen" }).toBeLessThan(400);
  await box.fill("reykj");
  await row.getByRole("option", { name: /^Reykjavík/ }).click();
  await expect(row.getByRole("button", { name: /^Undo/ })).toBeVisible();
});

test("someone's city opens the Earth at them, and Back returns to their page", async ({ page }) => {
  const run = String(Date.now()).slice(-6);
  const [placed, remote] = [`Ines Faria ${run}`, `Piet Remote ${run}`];
  await ensureOnboarded(page);
  await createContact(page, placed, "Porto, Portugal");
  const h1 = (who: string) => page.getByRole("heading", { level: 1, name: who });
  await expect(h1(placed)).toBeVisible();

  const city = (text: string) => page.getByRole("link", { name: `${text} (see on the Earth)` });
  await untilHydrated(
    () => city("Porto, Portugal").click(),
    () => expect(page).toHaveURL(/\/graph$/, { timeout: 30_000 })
  );
  const list = page.getByRole("region", { name: "Porto" });
  await expect(list).toBeVisible({ timeout: 60_000 });
  await expect(list.getByRole("listitem").first(), "them, on top").toContainText(placed);
  await expect(page.getByRole("tab", { name: "Earth" })).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(h1(placed)).toBeVisible({ timeout: 60_000 });

  // Not a city: the box to type one in is already open.
  await createContact(page, remote, "Remote");
  await expect(h1(remote)).toBeVisible();
  await untilHydrated(
    () => city("Remote").click(),
    () => expect(page).toHaveURL(/\/graph$/, { timeout: 30_000 })
  );
  await expect(page.getByRole("region", { name: "No city yet" }).getByRole("listitem").first()).toContainText(remote, { timeout: 60_000 });
  await expect(page.getByRole("combobox", { name: `City for ${remote}` })).toBeFocused();

  // The Constellation in the menu still opens on the sky.
  await page.goto("/dashboard");
  await page.goto("/graph");
  await expect(page.getByRole("tab", { name: "Sky" })).toHaveAttribute("aria-selected", "true");
});
