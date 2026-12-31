import { expect, test, type Locator, type Page } from "@playwright/test";
import { createContact, ensureOnboarded } from "./helpers";

// A save that fails says so on a quiet card, with one thing to do about it: Try again, and
// Tell Jason once trying again hasn't worked. The save is failed here, at the browser's edge.

/** What a crashing server might send back. None of it is for the person who pressed. */
const CRASH = "TypeError: cannot read properties of undefined (ref a1b2c3d4)";

/**
 * Answers the first `times` cadence saves with a 500 and lets every other request through. The
 * profile runs other actions too, so a save is known by the arguments in its body.
 */
async function failCadenceSaves(page: Page, days: number, times: number): Promise<() => number> {
  const contactId = new URL(page.url()).pathname.split("/").pop();
  const body = JSON.stringify([contactId, days]);
  let failed = 0;
  await page.route(`**/contacts/${contactId}`, async (route) => {
    const request = route.request();
    if (failed < times && request.headers()["next-action"] && request.postData() === body) {
      failed += 1;
      await route.fulfill({ status: 500, contentType: "text/plain", body: CRASH });
      return;
    }
    await route.fallback();
  });
  return () => failed;
}

/** The pop-ups on screen. */
function cards(page: Page) {
  return page.getByRole("region", { name: /^Notifications alt/ }).getByRole("listitem");
}

async function expectNoCodes(page: Page) {
  await expect(cards(page).first()).toBeVisible();
  for (const text of await cards(page).allInnerTexts()) {
    expect(text).not.toMatch(/\(ref|Reference|TypeError/);
  }
}

/** Where the icon, the words and the button are in their card. */
async function rowOf(card: Locator) {
  // Sonner slides a card in and grows it to its height. Only a card at rest says where things are.
  await expect.poll(() => card.evaluate((li) => li.getAnimations({ subtree: true }).length)).toBe(0);
  return card.evaluate((li) => {
    const top = li.getBoundingClientRect().top;
    return ["[data-icon]", '[data-slot="error-card-words"]', '[data-slot="error-card"] button'].map((part) => {
      const { x, y, width, height } = li.querySelector(part)!.getBoundingClientRect();
      return [x, y - top, width, height].map((n) => Math.round(n * 10) / 10);
    });
  });
}

/** A contact of this run's own: every spec shares one account, and a retry shares it too. */
async function ownContact(page: Page, name: string) {
  await createContact(page, `${name} ${Date.now()}`);
}

/** The links to every report of a cadence that didn't save, from Settings. */
async function cadenceReports(page: Page): Promise<(string | null)[]> {
  await page.goto("/settings#your-feedback");
  // Settings opens on the section the address names; a row is the report's own link.
  await expect(page.getByText(/^(Nothing yet\. Anything you send|What you've sent) Jason/)).toBeVisible({ timeout: 90_000 });
  const rows = page.getByRole("link", { name: /Couldn’t save that cadence/ });
  return rows.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
}

test("a save that fails once works on Try again", async ({ page }) => {
  await ensureOnboarded(page);
  await ownContact(page, "Radia Perlman");
  const failed = await failCadenceSaves(page, 30, 1);

  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  const card = cards(page).filter({ hasText: "save that cadence" });
  await expect(card.getByText("Couldn’t save that cadence", { exact: true })).toBeVisible();
  await expectNoCodes(page);
  // Nothing saved, so nothing may look saved.
  await expect(page.getByRole("button", { name: "Monthly", exact: true })).toHaveAttribute("aria-pressed", "false");

  await card.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Keeping in touch — every 30 days")).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Monthly", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(failed()).toBe(1);

  // The page says so before the server does, so only a fresh one shows that it was kept.
  await page.reload();
  await expect(page.getByRole("button", { name: "Monthly", exact: true })).toHaveAttribute("aria-pressed", "true", {
    timeout: 90_000,
  });
});

test("a save that fails twice can be told to Jason", async ({ page }) => {
  await ensureOnboarded(page);
  // Other runs may have left the same report on this account.
  const before = await cadenceReports(page);
  await ownContact(page, "Barbara Liskov");
  const failed = await failCadenceSaves(page, 90, 2);

  await page.getByRole("button", { name: "Quarterly", exact: true }).click();
  const card = cards(page).filter({ hasText: "save that cadence" });
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card.getByText("Still couldn’t save that cadence", { exact: true })).toBeVisible();
  await expect(card.getByText("Jason can look into it", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expectNoCodes(page);
  expect(failed()).toBe(2);

  // Not intercepted: the report has to be really saved.
  // By keyboard: the button goes once it has sent, and must not take the focus with it.
  await card.getByRole("button", { name: "Tell Jason" }).press("Enter");
  await expect(cards(page).getByText("Jason knows", { exact: true })).toBeVisible();
  await expect(cards(page).locator(":focus")).toContainText("Jason knows");
  await expectNoCodes(page);

  const sent = (await cadenceReports(page)).filter((href) => !before.includes(href));
  expect(sent).toHaveLength(1);
});

test("only an admin gets Details, and it leaves the row above it alone", async ({ page, context, baseURL }) => {
  await ensureOnboarded(page);
  await ownContact(page, "Nora Quillby");
  await failCadenceSaves(page, 30, 2);
  const lookups: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/admin/error-details")) lookups.push(request.url());
  });
  const card = cards(page).filter({ hasText: "save that cadence" });
  const details = card.getByRole("button", { name: /^Details/ });

  // The account here is an admin's. Viewing as a user, it gets what a user gets.
  await context.addCookies([{ name: "orbit_view_as_user", value: "1", url: baseURL! }]);
  await page.reload();
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await expect(card).toBeVisible();
  const row = await rowOf(card);
  await expect(details).toHaveCount(0);

  await context.clearCookies({ name: "orbit_view_as_user" });
  await page.reload();
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await expect(details).toHaveAttribute("aria-expanded", "false");
  expect(await rowOf(card)).toEqual(row);
  const middles = row.map(([, y, , height]) => y + height / 2);
  for (const middle of middles) expect(Math.abs(middle - middles[0])).toBeLessThanOrEqual(0.5);

  // The save was failed at the browser's edge, so it has no code to ask the server about.
  await details.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByText(/^No record of this one\. The browser says: .*cannot read properties/)).toBeVisible();
  expect(await rowOf(card)).toEqual(row);
  expect(lookups).toHaveLength(0);
  for (const text of await cards(page).allInnerTexts()) expect(text).not.toContain("a1b2c3d4");
});
