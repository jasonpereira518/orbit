import { expect, type Locator, type Page } from "@playwright/test";

/**
 * `next dev` compiles each route on first visit, so an action can land on the server-rendered
 * markup before React attaches and silently do nothing — a click that never navigates, a
 * fill the controlled input never hears. Repeat the action until its effect shows.
 *
 * If the action can take its own button away, look for the button first and give the press a
 * timeout. A press that lands late otherwise waits for a button that is gone, and no later pass
 * ever runs.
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
    // Each press has a limit, because the stage can move on between the look and the press (a
    // cold server saves the chosen path slowly). Without one, the press waits for a button that
    // is not coming back, and no later pass of the loop ever runs.
    const press = { timeout: 5_000 };
    let leaving = false;
    await untilHydrated(
      async () => {
        if (await skip.isVisible()) {
          await skip.click(press);
          leaving = true;
          return;
        }
        if (await consent.isVisible()) await consent.check(press);
        if (await quick.isVisible()) await quick.click(press);
      },
      // Skipping saves, then loads the whole dashboard, and a second press starts that load over.
      () => expect(page).toHaveURL(/\/dashboard$/, { timeout: leaving ? 30_000 : 5_000 })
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
 * Unlock Radar for the shared e2e account, which never holds the notes that do it for real
 * (`scripts/smoke-radar-unlock.ts` covers those), or lock it again as if it were new.
 */
export async function setRadarUnlocked(page: Page, ready: boolean) {
  expect((await page.request.post("/api/e2e/seed-radar-unlock", { data: { ready } })).ok()).toBe(true);
}

/** Press "Turn on Radar". A click before React attaches does nothing, and a press that lands disables the button. */
export async function turnRadarOn(page: Page) {
  const ready = page.getByRole("button", { name: "Turn on Radar", disabled: false });
  await untilHydrated(
    async () => {
      if (await ready.isVisible()) await ready.click({ timeout: 5_000 });
    },
    () => expect(ready).toHaveCount(0, { timeout: 5_000 })
  );
}

/**
 * Turn Radar off for the shared e2e account if it is on, so the test starts from the
 * Turn on screen whatever an earlier run (or a timed-out attempt of this one) left behind.
 */
export async function radarOff(page: Page) {
  await setRadarUnlocked(page, true);
  await page.goto("/radar", { waitUntil: "domcontentloaded" });
  const turnOn = page.getByRole("button", { name: "Turn on Radar" });
  const settings = page.getByRole("button", { name: "Settings" });
  // Whichever screen renders first says which state Radar is in.
  await expect(turnOn.or(settings).first()).toBeVisible({ timeout: 90_000 });
  if (await turnOn.isVisible()) return;
  // A click before React attaches does nothing (CI saw Settings focused, sheet never open).
  const radarOn = page.getByRole("switch", { name: "Radar on" });
  await untilHydrated(
    async () => {
      if (!(await radarOn.isVisible())) await settings.click({ timeout: 5_000 });
    },
    () => expect(radarOn).toBeVisible({ timeout: 5_000 })
  );
  await radarOn.click();
  // Switching off re-renders the page back to the Turn on screen.
  await expect(turnOn).toBeVisible({ timeout: 90_000 });
}
