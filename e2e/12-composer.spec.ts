import { expect, test, type Locator, type Page } from "@playwright/test";
import { ensureOnboarded, radarOff, turnRadarOn, untilHydrated } from "./helpers";

// The composer (one window for email, LinkedIn and text). Nothing here can send: no mailbox is
// connected, and the clipboard and window.open are stand-ins that only record what they were given.

const STUB = `http://127.0.0.1:${process.env.E2E_AI_STUB_PORT ?? 3999}`;

type Person = { name: string; email?: string; linkedin?: string; phone?: string; company?: string };
type Recorded = { opened: string[]; copied: string[]; blockWindows: boolean; refuseCopy: boolean };
type RecordedWindow = Window & { recorded: Recorded };

/** How many drafts the model has been asked for so far. */
const calls = async (page: Page) => ((await (await page.request.get(`${STUB}/calls`)).json()) as { drafts: number }).drafts;
/** The next draft only: refuse it, or hold it for a while. */
const nextDraft = (page: Page, what: { fail?: boolean; delay?: number }) => page.request.post(`${STUB}/next`, { data: what });

const recorded = (page: Page) => page.evaluate(() => (window as unknown as RecordedWindow).recorded);
const refuse = (page: Page, what: Partial<Recorded>) =>
  page.evaluate((w) => void Object.assign((window as unknown as RecordedWindow).recorded, w), what);

/** Every text reported as leaving from here on, as the server is told of it. */
function reports(page: Page): { aiText: string | null; finalText: string }[] {
  const seen: { aiText: string | null; finalText: string }[] = [];
  page.on("request", (request) => {
    const data = request.postData();
    if (data?.includes('"aiText"')) seen.push(...JSON.parse(data));
  });
  return seen;
}

/** Holds every server call that mentions `what`, until the function it returns is called. */
async function holdCalls(page: Page, what: string): Promise<() => Promise<void>> {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**", async (route) => {
    if (route.request().postData()?.includes(what)) await held;
    await route.continue();
  });
  return async () => {
    release();
    await page.unrouteAll({ behavior: "wait" });
  };
}

test.beforeEach(async ({ page }) => {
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
  await ensureOnboarded(page);
});

/** Adds someone with the details a case needs, and lands on their page. */
async function addPerson(page: Page, person: Person): Promise<void> {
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

const composer = (page: Page, name: string) => page.getByRole("dialog", { name: `Message ${name}` });
const messageIn = (box: Locator) => box.getByRole("textbox", { name: "Message", exact: true });
const aboutIn = (box: Locator) => box.getByLabel("What’s this about?");
const press = (box: Locator, name: string | RegExp) => box.getByRole("button", { name, exact: typeof name === "string" }).click();

/** Puts text in the box as Cosmo's `type_into` does (voice-engine.tsx): not the person typing. */
const typeAsCosmo = (message: Locator, text: string) =>
  message.evaluate((el: HTMLTextAreaElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);

/** Presses "Message" on the profile until the composer is ready to write in. */
async function openComposer(page: Page, name: string): Promise<Locator> {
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

/** Someone with every detail, all their own: a shared email or profile makes them the same contact. */
const everyDetail = (name: string) => {
  const slug = name.toLowerCase().replace(" ", ".");
  const digits = [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 10_000, 7);
  return {
    name,
    email: `${slug}@example.com`,
    linkedin: `https://www.linkedin.com/in/${slug.replace(".", "-")}-orbit`,
    phone: `+1 555 010 ${String(digits).padStart(4, "0")}`,
  };
};

test("opening the composer is free", async ({ page }) => {
  await addPerson(page, everyDetail("Opal Free"));
  const before = await calls(page);
  const box = await openComposer(page, "Opal Free");
  await expect(aboutIn(box)).toBeFocused();
  await expect(messageIn(box)).toHaveValue("");
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before);
});

test("removing an address doesn’t offer it straight back", async ({ page }) => {
  await addPerson(page, everyDetail("Remy Removed"));
  const box = await openComposer(page, "Remy Removed");
  const to = box.getByLabel("To", { exact: true });
  const remove = box.getByRole("button", { name: "Remove remy.removed@example.com" });
  await to.focus();
  await remove.click();
  await expect(to).toBeFocused();
  // Past the blur timer, which must not open the list either.
  await page.waitForTimeout(500);
  await expect(box.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(remove).toHaveCount(0);
  // Asking for it, or typing, opens it.
  await page.keyboard.press("ArrowDown");
  await expect(box.getByRole("option", { name: /remy\.removed@/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await remove.click();
  await page.waitForTimeout(500);
  await page.keyboard.type("remy.rem");
  await expect(box.getByRole("option", { name: /remy\.removed@/ })).toBeVisible();
});

test("undo steps back through revisions and hand edits", async ({ page }) => {
  await addPerson(page, everyDetail("Uma Undo"));
  const box = await openComposer(page, "Uma Undo");
  const message = messageIn(box);
  // Nothing to change yet, so nothing offers to.
  await expect(box.getByRole("button", { name: "Shorter" })).toHaveCount(0);
  await press(box, "Draft it");
  await expect(message).toHaveValue(/^Hi, stub draft \d+\. How is the new role going so far\?/);
  await expect(box.getByRole("status").filter({ hasText: "Draft ready" })).toHaveCount(1);
  const drafted = await message.inputValue();
  await expect(box.getByLabel("Subject")).toHaveValue("Your new role");
  await expect(aboutIn(box)).toHaveValue("Ask how the new role is going");
  await expect(box.getByRole("button", { name: "Draft again" })).toBeVisible();

  await press(box, "Shorter");
  await expect(message).toHaveValue("Hi, short one.");
  await expect(box.getByRole("status").filter({ hasText: "Message updated" })).toHaveCount(1);
  await message.press("End");
  await message.pressSequentially(" by hand");
  await press(box, "Warmer");
  await expect(message).toHaveValue("Hi, so good to hear from you.");
  await press(box, "Undo");
  await expect(message).toHaveValue("Hi, short one. by hand");
  await press(box, "Undo");
  await expect(message).toHaveValue(drafted);

  // A change of their own: the box closes and focus returns to what opened it, next to Undo.
  await press(box, "Tell Orbit what to change");
  await box.getByLabel("What should change?").fill("Mention Friday");
  await press(box, "Change it");
  await expect(box.getByLabel("What should change?")).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Tell Orbit what to change" })).toBeFocused();

  // Unless they are back in the message by the time it lands.
  await press(box, "Tell Orbit what to change");
  await box.getByLabel("What should change?").fill("Mention Monday");
  await nextDraft(page, { delay: 3_000 });
  await press(box, "Change it");
  await message.focus();
  await expect(box.getByLabel("What should change?")).toHaveCount(0);
  await expect(message).toBeFocused();
});

test("one press buys one draft, on the tab it was pressed on", async ({ page }) => {
  await addPerson(page, everyDetail("Otto Once"));
  const box = await openComposer(page, "Otto Once");
  const before = await calls(page);
  await box.getByRole("button", { name: "Draft it" }).dblclick();
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);
  const email = await messageIn(box).inputValue();

  // A second draft for Email, still on its way when the tab changes, lands on Email.
  await nextDraft(page, { delay: 4_000 });
  await press(box, "Draft again");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  // Having drafted in this window, an empty tab gets its own.
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  const linkedin = await messageIn(box).inputValue();
  await box.getByRole("tab", { name: "Email" }).click();
  await expect(messageIn(box)).not.toHaveValue(email, { timeout: 20_000 });
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  expect(await messageIn(box).inputValue()).not.toBe(linkedin);
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(messageIn(box)).toHaveValue(linkedin);
  expect(await calls(page)).toBe(before + 3);
});

test("a revision that fails changes nothing", async ({ page }) => {
  await addPerson(page, everyDetail("Faye Failed"));
  const box = await openComposer(page, "Faye Failed");
  await messageIn(box).fill("My own words, thank you.");
  await nextDraft(page, { fail: true });
  await press(box, "Shorter");
  await expect(box.getByRole("alert").filter({ hasText: "couldn’t answer that" })).toBeVisible();
  await expect(messageIn(box)).toHaveValue("My own words, thank you.");
  await expect(messageIn(box)).toBeEditable();
});

test("with no mailbox connected, Gmail opens filled in and Orbit asks", async ({ page }) => {
  await page.goto("/settings#settings-email");
  const signature = page.locator("#settings-email").getByRole("textbox");
  await untilHydrated(
    async () => {
      await signature.fill("Sent with Orbit’s own signature");
      await page.locator("#settings-email").getByRole("button", { name: "Save signature" }).click({ timeout: 3_000 });
    },
    () => expect(page.getByText("Signature saved").first()).toBeVisible({ timeout: 15_000 })
  );

  await addPerson(page, everyDetail("Nell Nomailbox"));
  const box = await openComposer(page, "Nell Nomailbox");
  await box.getByLabel("Subject").fill("Coffee & a question");
  await messageIn(box).fill("Hi Nell,\n\nAre you free on Friday?");
  await press(box, "Open in Gmail");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  const link = new URL((await recorded(page)).opened[0]);
  expect(link.host).toBe("mail.google.com");
  expect(link.searchParams.get("to")).toBe("nell.nomailbox@example.com");
  expect(link.searchParams.get("su")).toBe("Coffee & a question");
  expect(link.searchParams.get("body")).toBe("Hi Nell,\n\nAre you free on Friday?");
  await expect(box.getByRole("button", { name: "Open in Gmail" })).toHaveCount(0);
  await press(box, "Not yet");
  await expect(box.getByRole("button", { name: "Open in Gmail" })).toBeEnabled();
  await expect(messageIn(box)).toHaveValue("Hi Nell,\n\nAre you free on Friday?");

  // A blocked window never opened, so there is nothing to ask about.
  await refuse(page, { blockWindows: true });
  await press(box, "Open in Gmail");
  await expect(box.getByRole("link", { name: "Open Gmail" })).toHaveAttribute("href", /^https:\/\/mail\.google\.com\//);
  await expect(box.getByText("Did you send it?")).toHaveCount(0);

  // An email to someone else isn't Nell's to log.
  await refuse(page, { blockWindows: false });
  await box.getByLabel("Remove nell.nomailbox@example.com").click();
  await box.getByLabel("To", { exact: true }).fill("someone.else@example.com");
  await page.keyboard.press("Enter");
  await press(box, "Open in Gmail");
  await expect.poll(async () => (await recorded(page)).opened.length).toBe(2);
  await expect(box.getByRole("button", { name: "Open in Gmail" })).toBeEnabled();
  await expect(box.getByText("Did you send it?")).toHaveCount(0);
});

test("LinkedIn copies the text and opens the profile", async ({ page }) => {
  await addPerson(page, everyDetail("Lior Linked"));
  const box = await openComposer(page, "Lior Linked");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Hi Lior, still up for Friday?");
  await expect(box.getByText("29 of 600")).toBeVisible();

  await refuse(page, { refuseCopy: true });
  await press(box, "Copy and open LinkedIn");
  const failed = page.locator("[data-sonner-toast]").filter({ hasText: "Couldn’t copy" });
  await expect(failed.getByText("Select it and copy by hand")).toBeVisible();
  expect((await recorded(page)).opened).toEqual([]);
  await expect(box.getByText("Did you send it?")).toHaveCount(0);
  expect(await messageIn(box).evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(
    "Hi Lior, still up for Friday?"
  );

  await refuse(page, { refuseCopy: false });
  const long = "x".repeat(601);
  await messageIn(box).fill(long);
  await expect(box.getByText("601 of 600")).toHaveClass(/text-destructive/);
  await press(box, "Copy and open LinkedIn");
  await expect(box.getByRole("alert").filter({ hasText: "1 over" })).toBeVisible();
  expect((await recorded(page)).copied).toEqual([]);
  await press(box, "Keep editing");
  await messageIn(box).fill("Hi Lior, still up for Friday?");
  await press(box, "Copy and open LinkedIn");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  const { opened, copied } = await recorded(page);
  expect(copied).toEqual(["Hi Lior, still up for Friday?"]);
  expect(opened).toEqual(["https://www.linkedin.com/in/lior-linked-orbit"]);
});

test("a draft that leaves by hand is reported once, by ⌘C, ⌘X or the button", async ({ page }) => {
  const reported = reports(page);
  await addPerson(page, everyDetail("Cleo Copied"));
  const box = await openComposer(page, "Cleo Copied");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  const message = messageIn(box);

  // Typed from scratch: nothing Orbit wrote is leaving.
  await message.fill("Hi Cleo, are you still up for lunch with us on Friday?");
  await message.press("ControlOrMeta+a");
  await message.press("ControlOrMeta+c");
  await press(box, "Copy and open LinkedIn");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  await page.waitForTimeout(500);
  expect(reported).toEqual([]);

  await message.fill("");
  await box.getByRole("button", { name: /^Draft (it|again)$/ }).click();
  await expect(message).toHaveValue(/stub draft/);
  const draft = await message.inputValue();
  const part = draft.slice(draft.indexOf("stub"));
  await message.focus();
  await message.evaluate((el: HTMLTextAreaElement, from) => el.setSelectionRange(from, el.value.length), draft.indexOf(part));
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => reported).toMatchObject([{ aiText: null, finalText: part }]);

  // All of it is the message: Orbit's draft goes with it, and the button has nothing to add.
  await message.press("ControlOrMeta+a");
  await message.press("ControlOrMeta+c");
  await expect.poll(() => reported.length).toBe(2);
  expect(reported[1]).toMatchObject({ aiText: draft, finalText: draft });
  await press(box, "Copy and open LinkedIn");
  await expect.poll(async () => (await recorded(page)).copied.length).toBe(2);
  await page.waitForTimeout(500);
  expect(reported).toHaveLength(2);

  await message.fill(`${draft} Coffee soon?`);
  await press(box, "Copy and open LinkedIn");
  await expect.poll(async () => (await recorded(page)).copied.length).toBe(3);
  await page.waitForTimeout(500);
  expect(reported.slice(2)).toMatchObject([{ aiText: draft, finalText: `${draft} Coffee soon?` }]);

  await message.fill(`${draft} Lunch then?`);
  await message.press("ControlOrMeta+a");
  await message.press("ControlOrMeta+x");
  await expect(message).toHaveValue("");
  await expect.poll(() => reported.slice(3)).toMatchObject([{ aiText: draft, finalText: `${draft} Lunch then?` }]);

  // Copied, then the window is blocked: it can be pasted anywhere already. The link adds nothing.
  await refuse(page, { blockWindows: true });
  await message.fill(`${draft} Dinner?`);
  await press(box, "Copy and open LinkedIn");
  const link = box.getByRole("link", { name: "Open LinkedIn" });
  await expect(link).toBeVisible();
  await expect.poll(() => reported.slice(4)).toMatchObject([{ aiText: draft, finalText: `${draft} Dinner?` }]);
  await link.evaluate((el) => el.addEventListener("click", (e) => e.preventDefault()));
  await link.click();
  await expect(box.getByText("Did you send it?")).toBeVisible();
  await page.waitForTimeout(500);
  expect(reported).toHaveLength(5);

  // Back to words that left before: they are the last to leave now, so they are told again.
  await message.fill(`${draft} Coffee soon?`);
  await press(box, "Copy and open LinkedIn");
  await expect.poll(() => reported.slice(5)).toMatchObject([{ aiText: draft, finalText: `${draft} Coffee soon?` }]);
});

test("an email too long to fill in is reported once copied, even if its window is blocked", async ({ page }) => {
  const reported = reports(page);
  await addPerson(page, everyDetail("Lena Long"));
  const box = await openComposer(page, "Lena Long");
  await press(box, "Draft it");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  const draft = await messageIn(box).inputValue();
  const long = `${draft} ${"And more. ".repeat(900)}`.trim();
  await messageIn(box).fill(long);
  await refuse(page, { blockWindows: true });
  await press(box, "Open in Gmail");
  await expect(box.getByRole("link", { name: "Open Gmail" })).toBeVisible();
  expect((await recorded(page)).copied).toEqual([long]);
  await expect.poll(() => reported).toMatchObject([{ aiText: draft, finalText: long }]);
});

test("words Cosmo types into the box are not taken for the person’s own", async ({ page }) => {
  const reported = reports(page);
  await addPerson(page, everyDetail("Tess Typed"));
  const box = await openComposer(page, "Tess Typed");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  const message = messageIn(box);
  await typeAsCosmo(message, "Hi Tess, how is the new role?");
  await press(box, "Copy and open LinkedIn");
  await expect.poll(() => reported).toMatchObject([{ aiText: null, finalText: "Hi Tess, how is the new role?" }]);

  // Typing on after Cosmo doesn't make it theirs.
  await press(box, "Not yet");
  await message.pressSequentially(" Lunch?");
  await expect(message).toHaveValue("Hi Tess, how is the new role? Lunch?");
  await press(box, "Copy and open LinkedIn");
  await expect.poll(() => reported.slice(1)).toMatchObject([{ aiText: null, finalText: "Hi Tess, how is the new role? Lunch?" }]);
});

test("the box is free as soon as the text is copied or its window is open, however slow recording it is", async ({ page }) => {
  await addPerson(page, everyDetail("Slow Record"));
  const box = await openComposer(page, "Slow Record");
  const message = messageIn(box);
  const ways = [["LinkedIn", "Copy and open LinkedIn"], ["Email", "Open in Gmail"]] as const;
  // Before anything is held: Next sends one server call at a time, so a draft would wait too.
  await box.getByRole("tab", { name: ways[0][0] }).click();
  await press(box, "Draft it");
  await expect(message).toHaveValue(/stub draft/);
  await box.getByRole("tab", { name: ways[1][0] }).click();
  await expect(message).toHaveValue(/stub draft/);
  const release = await holdCalls(page, '"aiText"');
  const reported = reports(page);
  for (const [tab, button] of [...ways].reverse()) {
    await box.getByRole("tab", { name: tab }).click();
    const draft = await message.inputValue();
    await press(box, button);
    await press(box, "Not yet");
    await expect(message).toBeEditable({ timeout: 3_000 });
    await message.press("ControlOrMeta+End");
    await message.pressSequentially(" Lunch?");
    await expect(message).toHaveValue(`${draft} Lunch?`);
    await expect(box.getByRole("button", { name: button })).toBeEnabled();
  }
  // The first is still waiting for its answer, or this proved nothing.
  expect(reported).toHaveLength(1);
  await release();
  await expect.poll(() => reported.length).toBe(2);
});

test("mark as sent logs the message, and Undo takes all of it back", async ({ page }) => {
  await addPerson(page, everyDetail("Mara Marked"));
  await untilHydrated(
    () => page.getByRole("button", { name: "3d", exact: true }).click({ timeout: 5_000 }),
    () => expect(page.getByText(/^Due /).first()).toBeVisible({ timeout: 15_000 })
  );
  const box = await openComposer(page, "Mara Marked");
  await messageIn(box).fill("An email I am still writing");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Hi Mara, congrats on the launch.");
  await press(box, "Copy and open LinkedIn");
  await press(box, "Mark as sent");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Marked as sent — 1 reminder closed" });
  await expect(toast).toBeVisible();
  await expect(box).toHaveCount(0);
  const rows = page.locator('li[id^="interaction-"]');
  // Held open: the toast must outlast the page catching up. "Notes" is the message, folded away.
  await toast.hover();
  await expect(rows.filter({ hasText: /Sent LinkedIn follow-up.*Notes/ })).toHaveCount(1, { timeout: 60_000 });

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText(/^Due /).first()).toBeVisible();

  // Both texts are back: the one that was marked, and the one it never touched.
  await openComposer(page, "Mara Marked");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(messageIn(box)).toHaveValue("Hi Mara, congrats on the launch.");
  await box.getByRole("tab", { name: "Email" }).click();
  await expect(messageIn(box)).toHaveValue("An email I am still writing");
});

test("a double-click on Copy asks whether it was sent, and marks nothing", async ({ page }, { repeatEachIndex }) => {
  // Its own person on every repeat: the database is shared, and the count below is of their rows.
  const name = `Dunja Double ${repeatEachIndex}`;
  await addPerson(page, { name, email: `dunja.double${repeatEachIndex}@example.com` });
  await untilHydrated(
    () => page.getByRole("button", { name: "3d", exact: true }).click({ timeout: 5_000 }),
    () => expect(page.getByText(/^Due /).first()).toBeVisible({ timeout: 15_000 })
  );
  const box = await openComposer(page, name);
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Hi Dunja, congrats on the launch.");
  // "Mark as sent" takes the place of the button, so the second click lands on it.
  await box.getByRole("button", { name: "Copy message" }).dblclick();
  // Long enough for a marking to close the window.
  await page.waitForTimeout(5_000);
  await expect(box.getByText("Did you send it?")).toBeVisible();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Marked as sent" })).toHaveCount(0);
  // The keyboard still answers at once, and finds the reminder open and nothing logged before it.
  await expect(box.getByRole("button", { name: "Mark as sent" })).toBeEnabled();
  await box.getByRole("button", { name: "Mark as sent" }).press("Enter");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Marked as sent — 1 reminder closed" })).toBeVisible();
  await expect(page.locator('li[id^="interaction-"]')).toHaveCount(1, { timeout: 60_000 });
});

test("a tab with nothing saved says so and still drafts", async ({ page }) => {
  await addPerson(page, { name: "Dora Details", email: "dora.details@example.com" });
  const box = await openComposer(page, "Dora Details");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(box.getByText("No LinkedIn profile saved")).toBeVisible();
  await press(box, "Draft it");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await press(box, "Copy message");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  const { opened, copied } = await recorded(page);
  expect(opened).toEqual([]);
  expect(copied).toHaveLength(1);

  await box.getByRole("link", { name: "Edit" }).click();
  await expect(page.getByRole("dialog", { name: "Edit Dora Details" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL((url) => !url.searchParams.has("edit"));
});

test("someone with nothing saved can still be drafted to, copied and marked as sent", async ({ page }) => {
  await addPerson(page, { name: "Nils Nothing" });
  const box = await openComposer(page, "Nils Nothing");
  await expect(box.getByText("No email address saved")).toBeVisible();
  await press(box, "Draft it");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  // An address to send to brings the ways to send back.
  await box.getByLabel("To", { exact: true }).fill("nils@example.com");
  await page.keyboard.press("Enter");
  await expect(box.getByRole("button", { name: "Open in Gmail" })).toBeEnabled();
  await box.getByLabel("Remove nils@example.com").click();

  await press(box, "Copy message");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  const { opened, copied } = await recorded(page);
  expect(opened).toEqual([]);
  expect(copied).toEqual([await messageIn(box).inputValue()]);
  await press(box, "Mark as sent");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Marked as sent" })).toBeVisible();
  await expect(box).toHaveCount(0);
  const rows = page.locator('li[id^="interaction-"]');
  await expect(rows).toHaveCount(1, { timeout: 60_000 });
  // Orbit can't know how it went out.
  await expect(rows.filter({ hasText: "Sent follow-up email" })).toHaveCount(0);
});

test("nothing can be marked or opened while the message is being changed", async ({ page }) => {
  await addPerson(page, everyDetail("Rhea Revised"));
  const box = await openComposer(page, "Rhea Revised");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Hi Rhea, still up for Friday?");
  await press(box, "Copy and open LinkedIn");
  await expect(box.getByRole("button", { name: "Mark as sent" })).toBeEnabled();
  await nextDraft(page, { delay: 4_000 });
  await press(box, "Shorter");
  await expect(box.getByRole("button", { name: "Mark as sent" })).toBeDisabled();
  await expect(messageIn(box)).toHaveValue("Hi, short one.");
  // What was copied is no longer this message, so there is nothing to ask.
  await expect(box.getByText("Did you send it?")).toHaveCount(0);

  await refuse(page, { blockWindows: true });
  await press(box, "Copy and open LinkedIn");
  const link = box.getByRole("link", { name: "Open LinkedIn" });
  await expect(link).toBeVisible();
  await nextDraft(page, { delay: 4_000 });
  await press(box, "Warmer");
  await expect(link).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Copy and open LinkedIn" })).toBeDisabled();
  await expect(messageIn(box)).toHaveValue("Hi, so good to hear from you.");
  await expect(box.getByRole("button", { name: "Copy and open LinkedIn" })).toBeEnabled();
});

test("typed text survives closing, on every tab", async ({ page }) => {
  await addPerson(page, everyDetail("Kit Kept"));
  const box = await openComposer(page, "Kit Kept");
  await box.getByLabel("Subject").fill("Half a subject");
  await messageIn(box).fill("Half an email");
  await box.getByRole("tab", { name: "Text" }).click();
  await messageIn(box).fill("Half a text");
  await press(box, "Tell Orbit what to change");
  const change = box.getByLabel("What should change?");
  await expect(change).toBeFocused();
  // Escape closes the box, not the window.
  await page.keyboard.press("Escape");
  await expect(change).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Tell Orbit what to change" })).toBeFocused();
  await expect(messageIn(box)).toHaveValue("Half a text");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  await page.reload();
  await openComposer(page, "Kit Kept");
  await expect(messageIn(box)).toHaveValue("Half a text");
  await box.getByRole("tab", { name: "Email" }).click();
  await expect(messageIn(box)).toHaveValue("Half an email");
  await expect(box.getByLabel("Subject")).toHaveValue("Half a subject");

  // Taking out the only Cc that came back leaves its row there for the right one.
  await press(box, "Cc/Bcc");
  await box.getByLabel("Cc", { exact: true }).fill("wrong.cc@example.com");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await openComposer(page, "Kit Kept");
  await press(box, "Remove wrong.cc@example.com");
  await expect(box.getByLabel("Cc", { exact: true })).toBeFocused();
});

test("words typed before a draft are still one Undo away after closing", async ({ page }) => {
  await addPerson(page, everyDetail("Tess Typed"));
  const box = await openComposer(page, "Tess Typed");
  await messageIn(box).fill("What I typed first");
  await press(box, "Draft it");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  await page.reload();
  await openComposer(page, "Tess Typed");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("What I typed first");
  await expect(box.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
});

test("a draft written instead of an unsent email brings its own subject", async ({ page }) => {
  await addPerson(page, everyDetail("Ines Instead"));
  const contactId = new URL(page.url()).pathname.split("/").pop()!;
  const box = await openComposer(page, "Ines Instead");
  const subject = box.getByLabel("Subject");
  const close = async () => {
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
  };
  const ask = (more: object) =>
    page.evaluate((detail) => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail })), { contactId, channel: "email", ...more });
  await subject.fill("Friday’s dinner");
  await messageIn(box).fill("Are you coming?");
  // A draft for the email they are writing leaves the subject they gave it.
  await press(box, "Draft it");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await expect(subject).toHaveValue("Friday’s dinner");
  await press(box, "Undo");
  await close();

  await ask({ draft: true });
  await press(box, "Write a new draft");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await expect(subject).toHaveValue("Your new role");
  await press(box, "Undo");
  await expect(subject).toHaveValue("Friday’s dinner");
  await expect(messageIn(box)).toHaveValue("Are you coming?");
  await close();

  // One stored without a subject leaves the field empty, not on the old topic.
  await ask({ stored: { channel: "email", body: "The overnight draft" } });
  await press(box, "Use the new draft");
  await expect(messageIn(box)).toHaveValue("The overnight draft");
  await expect(subject).toHaveValue("");
  await press(box, "Undo");
  await expect(subject).toHaveValue("Friday’s dinner");
});

test("on a phone it is a sheet that fits, with targets big enough to press", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await addPerson(page, everyDetail("Pia Phone"));
  const box = await openComposer(page, "Pia Phone");
  // The heading names them already.
  await expect(box.getByLabel("To", { exact: true })).toBeHidden();
  await messageIn(box).fill("Hi Pia, one more thing.");
  await expect(box.getByRole("button", { name: "Shorter" })).toBeVisible();
  await expect
    .poll(async () => {
      const frame = (await box.boundingBox())!;
      return frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= 375 && frame.y + frame.height <= 812;
    })
    .toBe(true);
  const short = await box.locator("button:visible, [role=tab]:visible, a:visible").evaluateAll((els) =>
    els
      .filter((el) => el.getBoundingClientRect().height < 44)
      .map((el) => `${el.getAttribute("aria-label") ?? el.textContent} (${el.getBoundingClientRect().height}px)`)
  );
  expect(short).toEqual([]);
  await press(box, "Message Pia Phone");
  await expect(box.getByLabel("To", { exact: true })).toBeVisible();

  // To someone else, the heading no longer says who gets it, so To shows without a tap.
  await press(box, "Remove pia.phone@example.com");
  await box.getByLabel("To", { exact: true }).fill("bo.other@example.com");
  await page.keyboard.press("Enter");
  await messageIn(box).fill("Hi Bo, one more thing.");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await openComposer(page, "Pia Phone");
  await expect(messageIn(box)).toHaveValue("Hi Bo, one more thing.");
  await expect(box.getByText("bo.other@example.com", { exact: true })).toBeVisible();
});

const seeThem = (box: Locator) => box.getByRole("button", { name: /^See (them|it): / });

/** Someone new, and a LinkedIn message to them in the person's own words, marked as sent. */
async function writeTo(page: Page, name: string, text: string): Promise<void> {
  await addPerson(page, everyDetail(name));
  const box = await openComposer(page, name);
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill(text);
  await press(box, "Copy and open LinkedIn");
  await press(box, "Mark as sent");
  await expect(box).toHaveCount(0);
}

/** Opens the composer on a draft Orbit already had, for whoever's page this is. */
async function openStored(page: Page, name: string, voice: object): Promise<Locator> {
  const contactId = new URL(page.url()).pathname.split("/").pop()!;
  const box = composer(page, name);
  const stored = { channel: "email", subject: "Hello", body: "The overnight draft", voice };
  await untilHydrated(
    async () => {
      if (await box.isVisible()) return;
      await page.evaluate((detail) => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail })), { contactId, channel: "email", stored });
    },
    () => expect(messageIn(box)).toHaveValue("The overnight draft", { timeout: 15_000 })
  );
  return box;
}

/** At 375px: nothing sticks out sideways, every button can be pressed, and the last one can be reached. */
async function fitsPhone(page: Page, box: Locator): Promise<void> {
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

test("a draft says which messages it was modelled on, and shows them", async ({ page }) => {
  test.setTimeout(360_000);
  const long = Array.from({ length: 9 }, (_, n) => `Line ${n + 1} about the choir, because one short line would fit.`).join("\n");
  await writeTo(page, "Vera Voiced", long);
  await writeTo(page, "Vito Voiced", "hey Vito,\n\nsaw the <b>bakery</b> you told me about, looks great. Friday?");
  await addPerson(page, everyDetail("Wade Written"));
  const box = await openComposer(page, "Wade Written");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Typed by hand");
  await expect(seeThem(box)).toHaveCount(0);
  await press(box, "Draft it");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  const line = box.getByText(/^Sounds like [23] messages you wrote to other people\.$/);
  await expect(line).toBeVisible();

  // Read when it is first opened, and once.
  let reads = 0;
  page.on("request", (r) => void (/^\[\["[0-9a-f-]{36}"/.test(r.postData() ?? "") && reads++));
  const see = box.getByRole("button", { name: "See them: the messages this draft sounds like" });
  await expect(see).toHaveAttribute("aria-expanded", "false");
  const list = box.getByRole("list", { name: "Messages this draft sounds like" });
  await see.focus();
  await page.keyboard.press("Enter");
  await expect(see).toHaveAttribute("aria-expanded", "true");
  const month = new Date().toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const vito = list.getByRole("listitem").filter({ hasText: "Vito Voiced" });
  await expect(vito).toContainText(`Vito Voiced · LinkedIn · ${month}`);
  expect(await vito.locator("p").last().innerText()).toBe("hey Vito,\n\nsaw the <b>bakery</b> you told me about, looks great. Friday?");
  // A long one is cut, with a way to read on.
  const vera = list.getByRole("listitem").filter({ hasText: "Vera Voiced" });
  const cut = () => vera.locator("p").last().evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  expect(await cut()).toBe(true);
  await vera.getByRole("button", { name: "See more" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(cut).toBe(false);
  expect(await vera.locator("p").last().innerText()).toBe(long);

  // Escape closes the line, not the window, and gives the focus back.
  const drafted = await messageIn(box).inputValue();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(see).toBeFocused();
  await expect(messageIn(box)).toHaveValue(drafted);
  await see.click();
  await expect(list).toBeVisible();
  await see.click();
  await expect(list).toBeHidden();
  expect(reads).toBe(1);

  await see.click();
  await fitsPhone(page, box);
  await page.setViewportSize({ width: 1280, height: 720 });

  // It belongs to the text: a change keeps it, Undo to their own words takes it away.
  await press(box, "Shorter");
  await expect(messageIn(box)).toHaveValue("Hi, short one.");
  await messageIn(box).fill("Hi, short one, by hand.");
  await expect(line).toBeVisible();
  await press(box, "Undo");
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("Typed by hand");
  await expect(line).toHaveCount(0);
  await press(box, /^Draft (it|again)$/);
  await expect(line).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await page.reload();
  await openComposer(page, "Wade Written");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await expect(line).toBeVisible();
});

test("a draft that follows the learned style opens the style in place", async ({ page }) => {
  test.setTimeout(360_000);
  await writeTo(page, "Stu Styled", "the orchestra was lovely tonight, wish you had been there with us");
  await addPerson(page, everyDetail("Sia Styled"));
  const box = await openStored(page, "Sia Styled", { kind: "style" });
  await expect(box.getByText("Follows the writing style Orbit learned.", { exact: true })).toBeVisible();
  const see = box.getByRole("button", { name: "See it: the writing style Orbit learned" });
  await see.focus();
  await page.keyboard.press("Enter");
  await expect(box.getByRole("heading", { name: "How I like things written" })).toBeVisible();
  const notes = box.getByRole("textbox", { name: "How I like things written" });
  await expect(notes).toBeEnabled();
  await notes.fill("Keep it plain");

  // Neither key reaches the window: nothing is sent or closed, and half-written notes are kept.
  await notes.press("ControlOrMeta+Enter");
  await notes.press("Escape");
  await expect(notes).toBeHidden();
  await expect(see).toBeFocused();
  await expect(messageIn(box)).toHaveValue("The overnight draft");
  await expect(box.getByText("Did you send it?")).toHaveCount(0);
  await see.click();
  await expect(notes).toHaveValue("Keep it plain");

  await fitsPhone(page, box);
  await page.setViewportSize({ width: 1280, height: 720 });
  const save = box.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(page.getByText("Writing notes saved")).toBeVisible();
  await notes.fill("");
  await save.click();
  await expect(page.getByText("Writing notes cleared")).toBeVisible();

  // Turning the style off is for the next draft. This one is written.
  const learned = box.getByRole("group", { name: "Learned from how you write" });
  await learned.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Orbit won’t learn from your messages or sent mail")).toBeVisible();
  await expect(box.getByText("Follows the writing style Orbit learned.", { exact: true })).toBeVisible();
  await expect(messageIn(box)).toHaveValue("The overnight draft");
  await learned.getByRole("button", { name: "Turn on" }).click();
  await expect(learned.getByRole("button", { name: "Turn off" })).toBeVisible();
});

test("messages that can’t be read can be asked for again, and ones that are gone say so", async ({ page }) => {
  await addPerson(page, everyDetail("Gwen Gone"));
  const gone = crypto.randomUUID();
  const box = await openStored(page, "Gwen Gone", { kind: "examples", ids: [gone], close: true });
  await expect(box.getByText("Sounds like a message you wrote to someone you know well.", { exact: true })).toBeVisible();
  const see = box.getByRole("button", { name: "See it: the message this draft sounds like" });
  await page.route("**", (route) => (route.request().postData()?.startsWith(`[["${gone}"`) ? route.abort() : route.continue()));
  await see.click();
  await expect(box.getByRole("alert").filter({ hasText: "Couldn’t reach Orbit" })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });

  const release = await holdCalls(page, gone);
  await press(box, "Try again");
  await expect(see).toBeFocused();
  await expect(box.getByRole("status").filter({ hasText: "Getting those messages…" })).toBeVisible();
  await release();
  await expect(box.getByRole("status").filter({ hasText: /^Those messages are no longer in Orbit\.$/ })).toBeVisible();

  // Emptied, there is nothing to say it about, nor about what they then write themselves.
  await messageIn(box).fill("");
  await expect(see).toHaveCount(0);
  await messageIn(box).fill("Hi Gwen, by hand");
  await expect(see).toHaveCount(0);
});

test("half-written style notes are still there after another tab, another draft and Undo", async ({ page }) => {
  await addPerson(page, everyDetail("Nell Noted"));
  const box = await openStored(page, "Nell Noted", { kind: "style" });
  await press(box, /^See it: /);
  const notes = box.getByRole("textbox", { name: "How I like things written" });
  await expect(notes).toBeEnabled();
  await notes.fill("Half a thought");

  // Out of reach while the text on screen follows no style, and not gone.
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(notes).toBeHidden();
  await box.getByRole("tab", { name: "Email" }).click();
  await expect(notes).toHaveValue("Half a thought");
  await press(box, "Shorter");
  await expect(messageIn(box)).toHaveValue("Hi, short one.");
  await expect(notes).toBeHidden();
  await press(box, "Undo");
  await expect(notes).toHaveValue("Half a thought");
});

test("another draft starts with its own line closed, and never shows the last one’s messages", async ({ page }) => {
  test.setTimeout(360_000);
  await writeTo(page, "Lena Listed", "the lighthouse was closed when we got there, next time we go earlier");
  await writeTo(page, "Lars Listed", "found the recipe you asked about, it was behind the fridge all along");
  // One of their messages, by the id a draft was given for it.
  await addPerson(page, everyDetail("Omar Other"));
  await press(await openComposer(page, "Omar Other"), "Draft it");
  const examples = () =>
    page.evaluate(() => {
      const kept = Object.entries(localStorage).find(([key, value]) => key.includes("compose-draft") && value.includes('"examples"'));
      return kept ? (JSON.parse(kept[1]).tabs.email.voice.ids as string[]) : [];
    });
  await expect.poll(async () => (await examples()).length).toBeGreaterThan(1);
  const [one] = await examples();

  await addPerson(page, everyDetail("Olga Other"));
  const box = await openStored(page, "Olga Other", { kind: "examples", ids: [one], close: true });
  const see = seeThem(box);
  const listed = box.getByRole("list", { name: "Messages this draft sounds like" }).getByRole("listitem");
  await see.click();
  await expect(listed).toHaveCount(1);

  // Another draft lands while the keyboard is on the button. It is still on it.
  const land = await holdCalls(page, '"shorter"');
  await press(box, "Shorter");
  await see.focus();
  await land();
  await expect(messageIn(box)).toHaveValue("Hi, short one.");
  await expect(box.getByText(/^Sounds like [23] messages you wrote to other people\.$/)).toBeVisible();
  await expect(listed).toHaveCount(0);
  await expect(see).toHaveAttribute("aria-expanded", "false");
  await expect(see).toBeFocused();

  const release = await holdCalls(page, one);
  await see.click();
  await expect(box.getByRole("status").filter({ hasText: "Getting those messages…" })).toBeVisible();
  await expect(listed).toHaveCount(0);
  await release();
  await expect.poll(() => listed.count()).toBeGreaterThan(1);

  // Text with no line at all takes the button away, but not the keyboard out of the window.
  await see.focus();
  await typeAsCosmo(messageIn(box), "Hi Olga, from Cosmo");
  await expect(see).toHaveCount(0);
  await expect.poll(() => box.evaluate((el) => el.contains(document.activeElement))).toBe(true);
});

test("in a new message, picking a saved person offers their other tabs", async ({ page }) => {
  await addPerson(page, everyDetail("Gil General"));
  const unnamed = page.getByRole("dialog", { name: "New message" });
  // The shortcut toggles, so it is pressed again only while the app has not taken it (no
  // preventDefault: not hydrated yet). Once taken, the box may take a while to load: wait, never repeat.
  type Keyed = Window & { lastKey?: KeyboardEvent };
  await untilHydrated(
    async () => {
      await page.evaluate(() => window.addEventListener("keydown", (e) => void ((window as Keyed).lastKey = e)));
      await page.keyboard.press("ControlOrMeta+k");
    },
    async () => expect(await page.evaluate(() => (window as Keyed).lastKey?.defaultPrevented)).toBe(true)
  );
  await page.getByRole("combobox", { name: "Search Orbit" }).fill("email", { timeout: 60_000 });
  await page.getByRole("option", { name: /^Write an email/ }).click();
  await expect(unnamed.getByLabel("To", { exact: true })).toBeFocused({ timeout: 60_000 });
  await expect(unnamed.getByRole("tab")).toHaveCount(1);
  await page.keyboard.type("gil.gen");
  await page.getByRole("option", { name: /Gil General/ }).first().click();

  const box = composer(page, "Gil General");
  await expect(box.getByRole("tab")).toHaveCount(3);
  // Straight from the To field: losing the focus must not move the window under the press.
  await expect(box.getByLabel("To", { exact: true })).toBeFocused();
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(box.getByRole("tab", { name: "LinkedIn" })).toHaveAttribute("aria-selected", "true", { timeout: 3_000 });
  await messageIn(box).fill("Words for LinkedIn");
  await box.getByRole("tab", { name: "Email" }).click();
  await expect(messageIn(box)).toHaveValue("");
  await box.getByLabel("To", { exact: true }).focus();
  await box.getByLabel("Remove gil.general@example.com").click();
  await expect(unnamed.getByRole("tab")).toHaveCount(1);
  // The X leaves focus in its own field. Typed without clicking it again, so suggestions must still be on.
  await expect(unnamed.getByLabel("To", { exact: true })).toBeFocused();
  // Nobody to send a LinkedIn message to now, but the words are kept for when there is.
  await page.keyboard.type("gil.gen");
  await page.getByRole("option", { name: /Gil General/ }).first().click();
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(messageIn(box)).toHaveValue("Words for LinkedIn");

  // Once an email from here is sent, the next new message is to nobody, and those words wait in Gil’s own window.
  await box.getByRole("tab", { name: "Email" }).click();
  await messageIn(box).fill("Lunch on Friday?");
  await press(box, "Open in Gmail");
  await press(box, "Mark as sent");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(() => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail: { contactId: null } })));
  await expect(unnamed.getByLabel("To", { exact: true })).toBeFocused();
  await expect(unnamed.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await expect(messageIn(unnamed)).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(unnamed).toHaveCount(0);
  await openComposer(page, "Gil General");
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(messageIn(box)).toHaveValue("Words for LinkedIn");
});

test("LinkedIn words in a new message stay with the person they are for", async ({ page }) => {
  await addPerson(page, everyDetail("Bram Second"));
  const bramId = new URL(page.url()).pathname.split("/").pop()!;
  await addPerson(page, everyDetail("Lena Lender"));
  const unnamed = page.getByRole("dialog", { name: "New message" });
  const lena = composer(page, "Lena Lender");
  const bram = composer(page, "Bram Second");
  const ask = () => page.evaluate(() => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail: { contactId: null } })));
  const pick = async (typed: string, name: RegExp) => {
    await unnamed.getByLabel("To", { exact: true }).fill(typed);
    await page.getByRole("option", { name }).first().click();
  };
  await untilHydrated(
    async () => {
      if (!(await unnamed.isVisible())) await ask();
    },
    () => expect(messageIn(unnamed)).toBeVisible({ timeout: 15_000 })
  );
  await pick("lena.len", /Lena Lender/);
  await lena.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(lena).fill("Hi Lena, congrats");
  // Escape the moment the question appears, before anything else can run: it must not be dropped.
  await page.evaluate(() => {
    const watch = new MutationObserver(() => {
      if (![...document.querySelectorAll("p")].some((p) => p.textContent === "Did you send it?")) return;
      watch.disconnect();
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    watch.observe(document.body, { childList: true, subtree: true });
  });
  await press(lena, "Copy and open LinkedIn");
  await expect(lena).toHaveCount(0);

  // The next new message comes back to her, on that tab.
  await ask();
  await expect(messageIn(lena)).toHaveValue("Hi Lena, congrats");
  await press(lena, "Copy and open LinkedIn");
  await expect(lena.getByText("Did you send it?")).toBeVisible();

  await lena.getByRole("tab", { name: "Email" }).click();
  await lena.getByLabel("Remove lena.lender@example.com").click();
  await pick("bram.sec", /Bram Second/);
  await bram.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(messageIn(bram)).toHaveValue("");
  await expect(bram.getByText("Did you send it?")).toHaveCount(0);
  await messageIn(bram).fill("Hi Bram");
  await page.keyboard.press("Escape");
  await expect(bram).toHaveCount(0);

  // An email started before Bram’s details are in stays on screen when the other tabs appear.
  const release = await holdCalls(page, bramId);
  await ask();
  await messageIn(unnamed).fill("An email for Bram");
  await release();
  await expect(bram.getByRole("tab")).toHaveCount(3);
  await expect(bram.getByRole("tab", { name: "Email" })).toHaveAttribute("aria-selected", "true");
  await expect(messageIn(bram)).toHaveValue("An email for Bram");
  await page.keyboard.press("Escape");
  await expect(bram).toHaveCount(0);

  // Her own window has them.
  await openComposer(page, "Lena Lender");
  await lena.getByRole("tab", { name: "LinkedIn" }).click();
  await expect(messageIn(lena)).toHaveValue("Hi Lena, congrats");
});

test("opened to draft, it writes one, and never over unsent text", async ({ page }) => {
  await addPerson(page, everyDetail("Dana Drafted"));
  const contactId = new URL(page.url()).pathname.split("/").pop()!;
  // Once by hand first, so the window's code is loaded and each request below is a single press.
  const box = await openComposer(page, "Dana Drafted");
  const close = async () => {
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
  };
  await close();
  const ask = (more: object) =>
    page.evaluate((detail) => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail })), { contactId, channel: "linkedin", ...more });

  // Closed before it has loaded, it buys nothing.
  const before = await calls(page);
  const release = await holdCalls(page, contactId);
  await ask({ draft: true });
  await expect(page.getByText("Getting ready…")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await release();
  await page.waitForTimeout(2_000);
  expect(await calls(page)).toBe(before);

  await ask({ draft: true, reason: "From your reminder", about: "their new role" });
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await expect(box.getByRole("tab", { name: "LinkedIn" })).toHaveAttribute("aria-selected", "true");
  await expect(box.getByText("From your reminder")).toBeVisible();
  await expect(aboutIn(box)).toHaveValue("their new role");
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);

  await messageIn(box).fill("My own words");
  await close();
  await ask({ draft: true });
  await expect(messageIn(box)).toHaveValue("My own words");
  await expect(box.getByText("You started this earlier")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);
  await press(box, "Write a new draft");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  // The button has gone with the draft, and a keyboard must not be left on the page behind.
  await expect(messageIn(box)).toBeFocused();
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("My own words");
  await close();

  // One Orbit already has costs nothing, and waits for a press all the same.
  await ask({ stored: { channel: "linkedin", body: "The overnight draft" } });
  await expect(messageIn(box)).toHaveValue("My own words");
  await press(box, "Use the new draft");
  await expect(messageIn(box)).toHaveValue("The overnight draft");
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("My own words");
  expect(await calls(page)).toBe(before + 2);
});

test("content an opener brings shows first, with unsent text one Undo away", async ({ page }) => {
  const box = page.getByRole("dialog", { name: "New message" });
  const chip = (email: string) => box.getByRole("button", { name: `Remove ${email}` });
  const ask = (more: object) =>
    page.evaluate((detail) => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail })), { contactId: null, ...more });
  await untilHydrated(
    async () => {
      if (!(await box.isVisible())) await ask({});
    },
    () => expect(messageIn(box)).toBeVisible({ timeout: 15_000 })
  );
  const before = await calls(page);
  await box.getByLabel("To", { exact: true }).fill("first@example.com");
  await page.keyboard.press("Enter");
  await messageIn(box).fill("Unsent words");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  // As a meeting recap and Edit on a pending send do.
  await ask({ to: ["second@example.com"], subject: "Tuesday’s meeting", body: "What we agreed" });
  await expect(messageIn(box)).toHaveValue("What we agreed");
  await expect(chip("second@example.com")).toBeVisible();
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("Unsent words");
  await expect(chip("first@example.com")).toBeVisible();
  await expect(chip("second@example.com")).toHaveCount(0);
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("What we agreed");
  await expect(box.getByLabel("Subject")).toHaveValue("Tuesday’s meeting");
  await expect(chip("second@example.com")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  // As Cosmo does: empty, so it can type there, and nothing is drafted.
  await ask({ fresh: true });
  await expect(messageIn(box)).toHaveValue("");
  await expect(box.getByLabel("Subject")).toHaveValue("");
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("What we agreed");
  expect(await calls(page)).toBe(before);
});

/** Presses one of the Follow up section's "Draft for" buttons, and waits for the window. */
async function draftFor(page: Page, name: string, channel: "Email" | "LinkedIn"): Promise<Locator> {
  const box = composer(page, name);
  await untilHydrated(
    async () => {
      if (await box.isVisible()) return;
      await page.locator("#follow-up").getByRole("button", { name: channel, exact: true }).click({ timeout: 5_000 });
    },
    () => expect(messageIn(box)).toBeVisible({ timeout: 15_000 })
  );
  return box;
}

test("the Follow up section drafts in the composer, and keeps its reminders", async ({ page }) => {
  await addPerson(page, everyDetail("Fern Follow"));
  const before = await calls(page);
  const box = await draftFor(page, "Fern Follow", "LinkedIn");
  await expect(box.getByRole("tab", { name: "LinkedIn" })).toHaveAttribute("aria-selected", "true");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);
  const section = page.locator("#follow-up");
  await expect(section.getByText("3d", { exact: true })).toBeVisible();
  await expect(section.getByText("Keep in touch", { exact: true })).toBeVisible();
});

test("the Follow up section never drafts over unsent text", async ({ page }) => {
  await addPerson(page, everyDetail("Saul Saved"));
  const box = await openComposer(page, "Saul Saved");
  await messageIn(box).fill("Words of my own");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  const before = await calls(page);
  await draftFor(page, "Saul Saved", "Email");
  await expect(messageIn(box)).toHaveValue("Words of my own");
  await expect(box.getByText("You started this earlier")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before);
  await press(box, "Write a new draft");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("Words of my own");
});

test("reaching out to a related person opens the composer in place of the sheet", async ({ page }) => {
  await addPerson(page, { ...everyDetail("Rhea Related"), company: "Quillworks" });
  await addPerson(page, { ...everyDetail("Sid Subject"), company: "Quillworks" });
  const sheet = page.getByRole("dialog", { name: "Reach out to Rhea Related" });
  await untilHydrated(
    async () => {
      if (await sheet.isVisible()) return;
      await page.getByRole("button", { name: "Reach out", exact: true }).click({ timeout: 5_000 });
    },
    () => expect(sheet).toBeVisible({ timeout: 15_000 })
  );
  await sheet.getByRole("button", { name: "Email", exact: true }).click();
  const box = composer(page, "Rhea Related");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  await expect(sheet).toHaveCount(0);
  await expect(aboutIn(box)).toHaveValue("Ask Rhea Related for an intro or insight related to Sid Subject");
});

test("Radar’s cards open the composer without drafting, and close once sent", async ({ page }) => {
  test.setTimeout(360_000);
  await addPerson(page, { ...everyDetail("Rory Stored"), company: "Quillworks" });
  const stored = new URL(page.url()).pathname.split("/").pop()!;
  await addPerson(page, everyDetail("Bea Blank"));
  const blank = new URL(page.url()).pathname.split("/").pop()!;
  await radarOff(page);
  try {
    // The first plan is built before cards are seeded, or the build would retire them.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await turnRadarOn(page);
    await expect(page.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("Building your first plan")).toHaveCount(0, { timeout: 90_000 });
    const seed = async (data: object) =>
      ((await (await page.request.post("/api/e2e/seed-radar-card", { data, headers: { origin: new URL(page.url()).origin } })).json()) as { id: string }).id;
    // Stored before drafts kept a subject.
    const storedCard = await seed({
      contactId: stored,
      reason: { code: "job_change", label: "Rory started at Quillworks" },
      draft: { channel: "email", body: "The overnight draft", voice: { kind: "style" } },
    });
    const blankCard = await seed({ contactId: blank, reason: { code: "dormant", label: "You haven’t spoken in a while" } });
    await page.goto("/radar");
    const before = await calls(page);
    const open = async (card: string, button: string, name: string) => {
      const box = composer(page, name);
      await untilHydrated(
        async () => {
          if (await box.isVisible()) return;
          await page.locator(`#radar-card-${card}`).getByRole("button", { name: button }).click({ timeout: 5_000 });
        },
        () => expect(messageIn(box)).toBeVisible({ timeout: 15_000 })
      );
      return box;
    };

    const ready = await open(storedCard, "Review draft", "Rory Stored");
    await expect(messageIn(ready)).toHaveValue("The overnight draft");
    await expect(ready.getByLabel("Subject")).toHaveValue("Congrats on Quillworks");
    await expect(ready.getByText("From Radar: Rory started at Quillworks")).toBeVisible();
    await expect(ready.getByText("Follows the writing style Orbit learned.", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(ready).toHaveCount(0);

    const box = await open(blankCard, "Draft message", "Bea Blank");
    await expect(box.getByText("From Radar: You haven’t spoken in a while")).toBeVisible();
    await expect(aboutIn(box)).toHaveValue("Reach out: You haven’t spoken in a while");
    await expect(messageIn(box)).toHaveValue("");
    await page.waitForTimeout(1_000);
    expect(await calls(page)).toBe(before);

    await box.getByRole("tab", { name: "LinkedIn" }).click();
    await messageIn(box).fill("Hi Bea, it has been a while.");
    await press(box, "Copy and open LinkedIn");
    await press(box, "Mark as sent");
    const live = page.locator(`#radar-card-${blankCard}.opacity-100`);
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Marked as sent" });
    await expect(live).toHaveCount(0);
    await toast.hover();
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(live).toHaveCount(1, { timeout: 60_000 });
  } finally {
    await radarOff(page);
  }
});

/** Presses `button` until the composer for `name` is up: an early click lands before React does. */
async function pressUntilOpen(page: Page, button: Locator, name: string | RegExp): Promise<Locator> {
  const box = page.getByRole("dialog", { name });
  await untilHydrated(
    async () => {
      if (await box.isVisible()) return;
      await button.click({ timeout: 5_000 });
    },
    () => expect(messageIn(box)).toBeVisible({ timeout: 15_000 })
  );
  return box;
}

/** The composer opened by "Follow up": nothing drafted, and focus is in it. */
async function openedFree(page: Page, box: Locator, before: number): Promise<void> {
  // Past a closing popover's focus return, which must not take focus back out of the window.
  await page.waitForTimeout(1_000);
  // The first empty field: whoever an earlier case left due may have no address.
  const to = box.getByLabel("To", { exact: true });
  const nobody = (await to.count()) > 0 && (await box.getByRole("button", { name: /^Remove .+@/ }).count()) === 0;
  await expect(nobody ? to : aboutIn(box)).toBeFocused();
  await expect(box.getByText(/^Follow-up due /)).toBeVisible();
  await expect(messageIn(box)).toHaveValue("");
  expect(await calls(page)).toBe(before);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
}

/** Writes a reminder about a saved person, as their own: from the reminders page. */
async function addReminder(page: Page, title: string, person: string): Promise<void> {
  await page.goto("/reminders");
  const titleInput = page.getByPlaceholder("Call Alex about intro");
  await untilHydrated(
    async () => {
      if (!(await titleInput.isVisible())) await page.getByRole("button", { name: "New reminder" }).first().click({ timeout: 5_000 });
    },
    () => expect(titleInput).toBeVisible({ timeout: 5_000 })
  );
  await titleInput.fill(title);
  await page.getByRole("button", { name: "Contact", exact: true }).click();
  await page.getByRole("combobox", { name: "Search people" }).fill(person);
  await page.getByRole("option", { name: person }).click();
  await page.getByRole("button", { name: "Add reminder" }).click();
  await expect(titleInput).toHaveCount(0);
}

test("Follow up in a list opens the composer without drafting", async ({ page }) => {
  test.setTimeout(360_000);
  const name = "Lina Listed";
  await addPerson(page, everyDetail(name));
  await untilHydrated(
    () => page.locator("#follow-up").getByRole("button", { name: "3d", exact: true }).click({ timeout: 5_000 }),
    () => expect(page.locator("#follow-up").getByText(/^Due /)).toBeVisible({ timeout: 10_000 })
  );
  const before = await calls(page);
  // `openedFree` accepts an empty To, which for someone with an address would be a fault.
  const chip = (box: Locator) => box.getByRole("button", { name: "Remove lina.listed@example.com" });

  await page.goto("/contacts");
  const popover = page.getByText("Easy follow-up", { exact: true });
  const trigger = page.getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: /^Follow-up due / });
  await untilHydrated(
    async () => {
      if (!(await popover.isVisible())) await trigger.click({ timeout: 5_000 });
    },
    () => expect(popover).toBeVisible({ timeout: 5_000 })
  );
  const listed = await pressUntilOpen(page, page.getByRole("button", { name: "Follow up", exact: true }), `Message ${name}`);
  await expect(popover).toHaveCount(0);
  await expect(chip(listed)).toBeVisible();
  await openedFree(page, listed, before);
  // Back where the press came from, though the popover that held the button is gone.
  await expect(trigger).toBeFocused();

  await page.goto("/graph");
  const star = page.locator(".react-flow__node-contact").filter({ hasText: name });
  const showAll = page.getByRole("button", { name: /^Show all \d+/ });
  await expect(async () => {
    if (await showAll.isVisible()) await showAll.click();
    await expect(star).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 90_000 });
  const schedule = page.getByRole("button", { name: "Schedule follow-up" });
  await expect(async () => {
    if (!(await schedule.isVisible())) await star.click({ timeout: 3_000 });
    await expect(schedule).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await schedule.click();
  const graphed = await pressUntilOpen(page, page.getByRole("button", { name: "Follow up", exact: true }), `Message ${name}`);
  await expect(chip(graphed)).toBeVisible();
  await openedFree(page, graphed, before);
});

test("the dashboard’s follow-ups and reminders open the composer", async ({ page }) => {
  test.setTimeout(360_000);
  // The card shows three, and the specs before this one leave more than that behind.
  expect((await page.request.post("/api/e2e/seed-reminders", { data: { overdueFromNotes: 0 } })).ok()).toBe(true);
  await addPerson(page, everyDetail("Dash Board"));
  // Only someone met gets a follow-up booked for now, which is what this card lists.
  const notes = page.getByRole("combobox", { name: "Notes" });
  await untilHydrated(
    async () => {
      if (!(await notes.isVisible())) await page.getByRole("button", { name: "Log interaction" }).click({ timeout: 5_000 });
    },
    () => expect(notes).toBeVisible({ timeout: 5_000 })
  );
  await notes.fill("Caught up with Dash Board over coffee.");
  await page.getByRole("dialog").getByRole("button", { name: "Log interaction" }).click();
  await expect(notes).toHaveCount(0, { timeout: 60_000 });

  await page.goto("/dashboard");
  const followUp = page.getByRole("button", { name: "Follow up", exact: true }).first();
  await untilHydrated(
    async () => {
      if (!(await followUp.isVisible())) await page.getByRole("button", { name: /^Generate (follow-ups|more)$/ }).click({ timeout: 5_000 });
    },
    () => expect(followUp).toBeVisible({ timeout: 30_000 })
  );
  const before = await calls(page);
  // Whoever is first: others may be due too, so the window has to be for the row pressed.
  const row = followUp.locator("xpath=ancestor::div[.//a[starts-with(@href, '/contacts/')]][1]");
  const due = await row.locator("a p").first().innerText();
  await openedFree(page, await pressUntilOpen(page, followUp, `Message ${due}`), before);

  // The card leaves out what Orbit booked for someone in that list, so this one is their own.
  await addReminder(page, "Ask Dash about Friday", "Dash Board");
  await page.goto("/dashboard");
  const card = page.locator("#reminders");
  const drafted = await pressUntilOpen(page, card.getByRole("button", { name: "Draft follow-up" }).first(), "Message Dash Board");
  await expect(drafted.getByText("From your reminder “Ask Dash about Friday”")).toBeVisible();
  await expect(messageIn(drafted)).toHaveValue(/stub draft/);
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);
});

test("Draft follow-up writes one draft for its reminder, never over unsent text", async ({ page }) => {
  test.setTimeout(360_000);
  const name = "Ada Asked";
  const title = "Ask Ada about the role on LinkedIn";
  await addPerson(page, everyDetail(name));
  await addReminder(page, title, name);

  const draft = page.getByRole("button", { name: "Draft follow-up" });
  await untilHydrated(
    async () => {
      if (!(await draft.isVisible())) await page.getByText(title, { exact: true }).first().click({ timeout: 5_000 });
    },
    () => expect(draft).toBeVisible({ timeout: 10_000 })
  );
  const before = await calls(page);
  let box = await pressUntilOpen(page, draft, `Message ${name}`);
  await expect(box.getByRole("tab", { name: "LinkedIn" })).toHaveAttribute("aria-selected", "true");
  await expect(box.getByText(`From your reminder “${title}”`)).toBeVisible();
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  const written = await messageIn(box).inputValue();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  box = await pressUntilOpen(page, draft, `Message ${name}`);
  await expect(messageIn(box)).toHaveValue(written);
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);

  // Unsent words of their own stay put.
  await messageIn(box).fill("Words of my own");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  box = await pressUntilOpen(page, draft, `Message ${name}`);
  await expect(messageIn(box)).toHaveValue("Words of my own");
  await expect(box.getByText("You started this earlier")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before + 1);
});
