import { expect, type Locator, type Page } from "@playwright/test";

/**
 * `next dev` compiles each route on first visit, so an action can land on the server-rendered
 * markup before React attaches and silently do nothing — a click that never navigates, a
 * fill the controlled input never hears. Repeat the action until its effect shows.
 */
export async function untilHydrated(action: () => Promise<void>, effect: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await action();
    await effect();
  }).toPass({ timeout: 90_000 });
}

/** Fills a controlled input and waits until React has the value (the button enables). */
export async function fillUntilEnabled(input: Locator, value: string, button: Locator): Promise<void> {
  await untilHydrated(
    async () => {
      await input.fill("");
      await input.fill(value);
    },
    () => expect(button).toBeEnabled({ timeout: 2_000 })
  );
}

/**
 * Past the onboarding gate: a new account is redirected from /dashboard to /onboarding.
 * "Skip setup" only appears once a path is chosen, and choosing needs the consent box that
 * an account without Clerk has never ticked — so tick, pick quick setup, then skip.
 */
export async function ensureOnboarded(page: Page): Promise<void> {
  await page.goto("/dashboard");
  if (new URL(page.url()).pathname.startsWith("/onboarding")) {
    // The stage resumes wherever the account left off (specs share one e2e database), so
    // this has to work from any step: past the welcome, "Skip setup" is in the header; on
    // the welcome, pick a path first, and a later pass of the loop finds the Skip button.
    const skip = page.getByRole("button", { name: "Skip setup" });
    const consent = page.getByRole("checkbox", { name: /Terms of Service/ });
    const quick = page.getByRole("button", { name: "Set up quickly" });
    await untilHydrated(
      async () => {
        if (await skip.isVisible()) {
          await skip.click();
          return;
        }
        if (await consent.isVisible()) await consent.check();
        if (await quick.isVisible()) await quick.click();
      },
      () => expect(page).toHaveURL(/\/dashboard$/, { timeout: 5_000 })
    );
  }
}

/** Creates a contact through /contacts/new and waits on its profile. */
export async function createContact(page: Page, fullName: string): Promise<void> {
  await page.goto("/contacts/new");
  const name = page.getByLabel("Full name");
  const create = page.getByRole("button", { name: "Add contact", exact: true });
  await untilHydrated(
    async () => {
      await name.fill(fullName);
      await create.click();
    },
    () =>
      // 45 s, not 10: on a cold `next dev` the first /contacts/[id] compile can take longer than
      // that, and a failed check makes untilHydrated fill and click "Add contact" AGAIN while
      // the first request is still in flight. The wait ends as soon as the URL matches.
      expect(page).toHaveURL((url) => /^\/contacts\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith("/new"), {
        timeout: 45_000,
      })
  );
  await expect(page.getByRole("heading", { level: 1, name: fullName })).toBeVisible();
}

/** The About you step follows the welcome on both paths; the specs that walk past it skip it. */
export async function skipAboutStep(page: Page) {
  await expect(page.getByRole("heading", { name: "Where can Orbit find you?" })).toBeVisible({ timeout: 30_000 });
  // The LinkedIn screen has no skip of its own (ONBOARD-4): go past it, then skip About you.
  await page.getByRole("button", { name: "I don’t use LinkedIn" }).click();
  await page.getByRole("button", { name: "Skip About you" }).click();
}

/**
 * The connect step appears only where a Google or Microsoft OAuth client is configured (a
 * worktree with the keys in .env.local, never CI). Skip it when it shows, so the specs pass
 * either way; the step after it is the caller's to wait for.
 */
export async function skipConnectIfShown(page: Page, next: Locator) {
  const connect = page.getByRole("heading", { name: "Bring in the people you email" });
  await expect(connect.or(next)).toBeVisible({ timeout: 30_000 });
  if (!(await connect.isVisible())) return;
  // An outgoing step stays mounted while it animates out, so an immediate click can match a
  // "Skip for now" twice and fail strict mode. Wait for the outgoing step to go.
  const skip = page.getByRole("button", { name: /Skip for now/ });
  await expect(skip).toHaveCount(1, { timeout: 10_000 });
  await skip.click();
}

/**
 * Where the bottom-right corner column ends on the right: the viewport's edge, or the left edge
 * of the contacts A–Z rail when it is showing, since the column stands beside the rail rather
 * than on it (theme.css, --orbit-rail-clear).
 */
export async function cornerRightEdge(page: Page): Promise<number> {
  return page.evaluate(() => {
    const rail = document.querySelector('nav[aria-label="Contacts A to Z"]')?.getBoundingClientRect();
    return rail && rail.width > 0 && rail.height > 0 ? rail.left : window.innerWidth;
  });
}
