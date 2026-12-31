import { expect, type Locator, type Page } from "@playwright/test";

type Person = { name: string; email?: string; linkedin?: string; phone?: string; company?: string };
export type Recorded = { opened: string[]; copied: string[]; blockWindows: boolean; refuseCopy: boolean };
export type RecordedWindow = Window & { recorded: Recorded };

export const STUB = `http://127.0.0.1:${process.env.E2E_AI_STUB_PORT ?? 3999}`;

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

/** How many drafts the model has been asked for so far. */
export const calls = async (page: Page) => ((await (await page.request.get(`${STUB}/calls`)).json()) as { drafts: number }).drafts;

/** Stand-ins for the clipboard and `window.open` that only record what they were given (`recorded`). */
export async function recordLeaving(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = { opened: [] as string[], copied: [] as string[], blockWindows: false, refuseCopy: false };
    Object.assign(window, { recorded: seen });
    window.open = (url) => {
      if (seen.blockWindows) return null;
      seen.opened.push(String(url));
      return { opener: window } as unknown as Window;
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (seen.refuseCopy) throw new Error("denied");
          seen.copied.push(text);
        },
      },
    });
  });
}

export const recorded = (page: Page) => page.evaluate(() => (window as unknown as RecordedWindow).recorded);

/** Every text reported as leaving from here on, as the server is told of it. */
export function reports(page: Page): { aiText: string | null; finalText: string }[] {
  const seen: { aiText: string | null; finalText: string }[] = [];
  page.on("request", (request) => {
    const data = request.postData();
    if (data?.includes('"aiText"')) seen.push(...JSON.parse(data));
  });
  return seen;
}

/** Holds every server call that mentions `what`, or whose arguments match it, until the function it returns is called. */
export async function holdCalls(page: Page, what: string | RegExp): Promise<() => Promise<void>> {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**", async (route) => {
    const sent = route.request().postData() ?? "";
    if (typeof what === "string" ? sent.includes(what) : what.test(sent)) await held;
    await route.continue();
  });
  return async () => {
    release();
    await page.unrouteAll({ behavior: "wait" });
  };
}

/** Adds someone with the details a case needs, and lands on their page. */
export async function addPerson(page: Page, person: Person): Promise<void> {
  await page.goto("/contacts/new");
  const create = page.getByRole("button", { name: "Add contact", exact: true });
  const saved = (url: URL) => /^\/contacts\/(?!new$)[^/]+$/.test(url.pathname);
  await untilHydrated(
    async () => {
      // A slow save can land after the check gave up: there is no form left to fill then.
      if (saved(new URL(page.url()))) return;
      // LinkedIn first: leaving that field looks the profile up, and the button waits for it.
      if (person.linkedin) await page.getByLabel("LinkedIn URL").fill(person.linkedin, { timeout: 5_000 });
      if (person.email) await page.getByLabel("Email", { exact: true }).fill(person.email);
      if (person.phone) await page.getByLabel("Phone", { exact: true }).fill(person.phone);
      if (person.company) await page.getByLabel("Company", { exact: true }).fill(person.company);
      await page.getByLabel("Full name").fill(person.name);
      await create.click({ timeout: 15_000 });
    },
    () => expect(page).toHaveURL(saved, { timeout: 45_000 })
  );
  await expect(page.getByRole("heading", { level: 1, name: person.name })).toBeVisible();
}

/** Someone with every detail, all their own: a shared email or profile makes them the same contact. */
export const everyDetail = (name: string) => {
  const slug = name.toLowerCase().replace(" ", ".");
  const digits = [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 10_000, 7);
  return {
    name,
    email: `${slug}@example.com`,
    linkedin: `https://www.linkedin.com/in/${slug.replace(".", "-")}-orbit`,
    phone: `+1 555 010 ${String(digits).padStart(4, "0")}`,
  };
};

export const composer = (page: Page, name: string) => page.getByRole("dialog", { name: `Message ${name}` });
export const messageIn = (box: Locator) => box.getByRole("textbox", { name: "Message", exact: true });
export const press = (box: Locator, name: string | RegExp) => box.getByRole("button", { name, exact: typeof name === "string" }).click();

/** Puts text in the box as Cosmo's `type_into` does (voice-engine.tsx): not the person typing. */
export const typeAsCosmo = (message: Locator, text: string) =>
  message.evaluate((el: HTMLTextAreaElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);

/** Presses "Message" on the profile until the composer is ready to write in. */
export async function openComposer(page: Page, name: string): Promise<Locator> {
  const box = composer(page, name);
  await untilHydrated(
    async () => {
      if (await box.isVisible()) return;
      await page.getByRole("button", { name: "Message", exact: true }).first().click({ timeout: 5_000 });
    },
    () => expect(messageIn(box)).toBeVisible({ timeout: 15_000 })
  );
  return box;
}

/** At 375px: nothing sticks out sideways, every button can be pressed, and the last one can be reached. */
export async function fitsPhone(page: Page, box: Locator): Promise<void> {
  await page.setViewportSize({ width: 375, height: 812 });
  // Its final width, a rem in from each side. On the way there it is wider, and hides what is too wide.
  await expect.poll(async () => ((await box.boundingBox())?.width ?? 999) <= 343).toBe(true);
  // Not a one-line field: a long topic scrolls inside it.
  const wide = await box.evaluate((el) =>
    [el, ...el.querySelectorAll("*:not(input)")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible" && !e.classList.contains("sr-only") && !e.classList.contains("truncate"))
      .map((e) => `${e.tagName}.${e.className}`)
  );
  expect(wide).toEqual([]);
  const short = await box.locator("button:visible").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent));
  expect(short).toEqual([]);
  const send = box.getByRole("button", { name: /^(Open in Gmail|Copy and open LinkedIn)$/ });
  await send.scrollIntoViewIfNeeded();
  await expect(send).toBeInViewport({ ratio: 1 });
}
