import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addPerson,
  calls,
  composer,
  ensureOnboarded,
  everyDetail,
  fillUntilEnabled,
  fitsPhone,
  holdCalls,
  messageIn,
  openComposer,
  press,
  recorded,
  recordLeaving,
  reports,
  typeAsCosmo,
  untilHydrated,
} from "./helpers";

// Drafts in a chat answer, opened in the composer. The answers come from e2e/ai-stub-server.mjs.
// Nothing here can send: no mailbox is connected, so an email ends with "Mark as sent".

test.beforeEach(async ({ page }) => {
  await recordLeaving(page);
  await ensureOnboarded(page);
});

const emailTo = (name: string) => `Hi ${name.split(" ")[0]},\n\nAre you free for a coffee in May?\n\nBest,\nQuill`;
const emailDraft = (page: Page, name: string) => page.getByRole("group", { name: `Email draft for ${name}` });
const noteDraft = (page: Page, name: string) => page.getByRole("group", { name: `LinkedIn connection note for ${name}` });
/** A draft's text where it stands in the answer: a block's, or a person card's. */
const textIn = (block: Locator) => block.getByLabel("Message", { exact: true });
const cardText = (page: Page, name: string) => page.getByRole("textbox", { name: `Message to ${name}` });

/** Asks the open chat page. Gives the address that opens the same chat again. */
async function askHere(page: Page, question: string): Promise<string> {
  const send = page.getByRole("button", { name: "Send", exact: true });
  await fillUntilEnabled(page.getByRole("combobox", { name: "Message Orbit" }), question, send);
  const asked = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/chat");
  await send.click();
  return `/chat?thread=${((await asked).postDataJSON() as { threadId: string }).threadId}`;
}

async function ask(page: Page, question: string): Promise<string> {
  await page.goto("/chat");
  return askHere(page, question);
}

/** Opens a draft from its button, which is there once the answer is saved. */
async function openFrom(from: Locator, name: string, button = "Send email"): Promise<Locator> {
  const box = composer(from.page(), name);
  await from.getByRole("button", { name: button, exact: true }).click({ timeout: 90_000 });
  await expect(messageIn(box)).toBeVisible({ timeout: 90_000 });
  return box;
}

async function close(box: Locator): Promise<void> {
  await box.page().keyboard.press("Escape");
  await expect(box).toHaveCount(0);
}

/** Resolves once the server has answered the call that carries `text`. Start it before what causes the call. */
const told = (page: Page, text: string) =>
  page.waitForResponse((r) => Boolean(r.request().postData()?.includes(text)) && r.ok(), { timeout: 60_000 });

const markedToast = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "Marked as sent" });

test("a drafted email opens in the composer, is marked as sent, and Undo offers it again", async ({ page }) => {
  const name = "Dora Drafted";
  const reported = reports(page);
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  const before = await calls(page);
  const box = await openFrom(block, name);
  await expect(box.getByText(`${name} · dora.drafted@example.com`)).toBeVisible();
  await expect(box.getByLabel("To", { exact: true })).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Cc/Bcc" })).toHaveCount(0);
  await expect(box.getByLabel("What’s this about?")).toHaveValue(`Draft an email to ${name}`);
  await expect(box.getByLabel("Subject")).toHaveValue("Coffee in May");
  await expect(messageIn(box)).toHaveValue(emailTo(name));
  await page.waitForTimeout(1_000);
  expect(await calls(page)).toBe(before);

  await press(box, "Open in Gmail");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  const link = new URL((await recorded(page)).opened[0]);
  expect(link.host).toBe("mail.google.com");
  expect(link.searchParams.get("to")).toBe("dora.drafted@example.com");
  expect(link.searchParams.get("su")).toBe("Coffee in May");
  expect(link.searchParams.get("body")).toBe(emailTo(name));

  await press(box, "Mark as sent");
  await expect(box).toHaveCount(0);
  await expect(block.getByText(`Sent to ${name} · `)).toBeVisible();
  await expect(block.getByRole("button", { name: "Send email" })).toHaveCount(0);
  await markedToast(page).getByRole("button", { name: "Undo" }).click();
  await expect(block.getByRole("button", { name: "Send email" })).toBeVisible();
  await expect(block.getByText("Sent to")).toHaveCount(0);
  await expect(textIn(block)).toHaveValue(emailTo(name));
  await expect(block.getByLabel("Subject")).toHaveValue("Coffee in May");
  // The composer told the server what left. The answer must not tell it again.
  expect(reported).toEqual([{ surface: "chat", kind: "email", aiText: emailTo(name), finalText: emailTo(name) }]);
});

test("a draft marked as sent still says so after a reload", async ({ page }) => {
  const name = "Remi Reloaded";
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Draft an email to ${name}`);
  const box = await openFrom(emailDraft(page, name), name);
  await press(box, "Open in Gmail");
  await press(box, "Mark as sent");
  await expect(box).toHaveCount(0);
  await page.goto(chat);
  const block = emailDraft(page, name);
  await expect(block.getByText(`Sent to ${name} · `)).toBeVisible({ timeout: 60_000 });
  await expect(block.getByRole("button", { name: "Send email" })).toHaveCount(0);
  await expect(block.getByRole("button", { name: "Copy email" })).toBeVisible();
});

test("an edit made in the composer is in the answer after a reload", async ({ page }) => {
  const name = "Cora Composed";
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Draft an email to ${name}`);
  const box = await openFrom(emailDraft(page, name), name);
  await box.getByLabel("Subject").fill("Tea in June");
  await messageIn(box).fill("Hi Cora, tea instead?");
  await close(box);
  // Told as the window closed, without waiting for the pause after typing.
  await expect(textIn(emailDraft(page, name))).toHaveValue("Hi Cora, tea instead?", { timeout: 500 });
  await expect(emailDraft(page, name).getByText("Saved")).toBeVisible();
  await page.goto(chat);
  await expect(textIn(emailDraft(page, name))).toHaveValue("Hi Cora, tea instead?", { timeout: 60_000 });
  await expect(emailDraft(page, name).getByLabel("Subject")).toHaveValue("Tea in June");
});

test("an edit made in the answer is what the composer opens with", async ({ page }) => {
  const name = "Ansel Answered";
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  let box = await openFrom(block, name);
  await messageIn(box).fill("Written in the composer");
  await close(box);
  // Pressed at once, before the edit has been saved.
  await textIn(block).fill("Written in the answer");
  box = await openFrom(block, name);
  await expect(messageIn(box)).toHaveValue("Written in the answer");
  await close(box);

  // Nor does a save that fails keep it from opening.
  await page.route("**", (route) => (route.request().postData()?.includes("Never saved") ? route.abort() : route.continue()));
  await textIn(block).fill("Never saved");
  box = await openFrom(block, name);
  await expect(messageIn(box)).toHaveValue("Never saved");
  await close(box);
  await expect(block.getByText("Couldn’t save — your text is still here")).toBeVisible();
});

test("edits still reach the answer after leaving the page with Back", async ({ page }) => {
  const name = "Bodil Backed";
  await addPerson(page, everyDetail(name));
  // Through the app's own link, so that Back stays inside it.
  await page.getByRole("link", { name: "Chat", exact: true }).first().click();
  await expect(page).toHaveURL(/\/chat$/, { timeout: 60_000 });
  const chat = await askHere(page, `Draft an email to ${name}`);
  const box = await openFrom(emailDraft(page, name), name);
  await page.goBack();
  await expect(page).toHaveURL(/\/contacts\//);
  await expect(emailDraft(page, name)).toHaveCount(0);
  // Once for a pause in the typing, once for closing.
  const paused = told(page, "Hi Bodil, from another page.");
  await messageIn(box).fill("Hi Bodil, from another page.");
  await paused;
  const closed = told(page, "Hi Bodil, and one more thing.");
  await messageIn(box).fill("Hi Bodil, and one more thing.");
  await close(box);
  await closed;
  await page.goto(chat);
  await expect(textIn(emailDraft(page, name))).toHaveValue("Hi Bodil, and one more thing.", { timeout: 60_000 });
});

test("a half-written message to the same person is untouched by a chat draft, and the other way round", async ({ page }) => {
  const name = "Hattie Halfway";
  await addPerson(page, everyDetail(name));
  const profile = page.url();
  let box = await openComposer(page, name);
  await messageIn(box).fill("Half written on their page");
  await close(box);

  await ask(page, `Draft an email to ${name}`);
  box = await openFrom(emailDraft(page, name), name);
  await expect(messageIn(box)).toHaveValue(emailTo(name));
  await expect(box.getByText("You started this earlier")).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await messageIn(box).fill("Changed in chat");
  await close(box);
  await expect(emailDraft(page, name).getByText("Saved")).toBeVisible();

  await page.goto(profile);
  box = await openComposer(page, name);
  await expect(messageIn(box)).toHaveValue("Half written on their page");
  await expect(box.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("a LinkedIn note opens on the LinkedIn tab and counts to 200", async ({ page }) => {
  const name = "Nils Noted";
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft a LinkedIn note to ${name}`);
  const block = noteDraft(page, name);
  await expect(block.getByRole("button", { name: "Open message" })).toBeVisible({ timeout: 90_000 });
  expect(await block.getByRole("button").allInnerTexts()).toEqual(["Open message", "Copy note"]);
  const box = await openFrom(block, name, "Open message");
  await expect(box.getByRole("tab", { name: "LinkedIn" })).toHaveAttribute("aria-selected", "true");
  const note = await messageIn(box).inputValue();
  expect(note).toMatch(/^Hi Nils, I run a small print shop/);
  await expect(box.getByText(`${note.length} of 200`)).toBeVisible();
  await messageIn(box).fill("x".repeat(201));
  await expect(box.getByText("201 of 200")).toHaveClass(/text-destructive/);
  await press(box, "Copy and open LinkedIn");
  await expect(box.getByRole("alert").filter({ hasText: "LinkedIn allows for a connection note" })).toBeVisible();

  await messageIn(box).fill("Hi Nils, a shorter note.");
  await press(box, "Copy and open LinkedIn");
  await press(box, "Mark as sent");
  await expect(box).toHaveCount(0);
  await expect(block.getByText(`Sent to ${name} · `)).toBeVisible();
  await expect(block.getByRole("button", { name: "Open message" })).toHaveCount(0);
});

/** Opens the email in `from`, whose text is in `text`, and sends a LinkedIn message from its composer instead. */
async function linkedInLeavesTheEmail(page: Page, name: string, from: Locator, text: Locator): Promise<void> {
  const email = await text.inputValue();
  const box = await openFrom(from, name);
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Hi there, here instead.");
  await press(box, "Copy and open LinkedIn");
  await press(box, "Mark as sent");
  // The pointer rests on the toasts, which stops their clock. From here on it's the keyboard.
  await markedToast(page).hover();
  await expect(box).toHaveCount(0);
  await expect(from.getByRole("button", { name: "Send email" })).toBeVisible();
  await expect(from.getByText("Sent to")).toHaveCount(0);
  await expect(text).toHaveValue(email);

  // Nor does Undo on that message's toast take back the email, sent since.
  await from.getByRole("button", { name: "Send email" }).press("Enter");
  await expect(messageIn(box)).toHaveValue(email);
  await box.getByRole("button", { name: "Open in Gmail" }).press("Enter");
  const mark = box.getByRole("button", { name: "Mark as sent" });
  await expect(mark).toBeEnabled();
  await mark.press("Enter");
  await expect(from.getByText(`Sent to ${name} · `)).toBeVisible();
  await expect(markedToast(page)).toHaveCount(2);
  // The newest comes first.
  await markedToast(page).last().getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Undone" })).toBeVisible();
  await expect(from.getByText(`Sent to ${name} · `)).toBeVisible();
  await expect(from.getByRole("button", { name: "Send email" })).toHaveCount(0);
}

test("a LinkedIn message marked as sent from an email draft leaves the email to send", async ({ page }) => {
  const name = "Ottilie Other";
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  await expect(textIn(block)).toHaveValue(emailTo(name), { timeout: 90_000 });
  await linkedInLeavesTheEmail(page, name, block, textIn(block));
});

test("and so does one marked as sent from a person card’s draft", async ({ page }) => {
  const name = "Carla Carded";
  await addPerson(page, everyDetail(name));
  await ask(page, `Who is ${name}`);
  await page.getByRole("button", { name: /^Draft( message)?$/ }).click({ timeout: 90_000 });
  await expect(cardText(page, name)).toHaveValue(/stub draft/);
  await linkedInLeavesTheEmail(page, name, page.locator("main"), cardText(page, name));
});

test("a person card’s draft keeps its subject and its text", async ({ page }) => {
  const name = "Petra Placed";
  const reported = reports(page);
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Who is ${name}`);
  // "Draft" alone where the card is narrow.
  await page.getByRole("button", { name: /^Draft( message)?$/ }).click({ timeout: 90_000 });
  await expect(cardText(page, name)).toHaveValue(/stub draft/);
  const release = await holdCalls(page, '"shorter"');
  await page.getByRole("button", { name: "Shorter" }).click();
  // The rewrite would land over whatever a composer opened now sends back.
  await expect(page.getByRole("button", { name: "Send email" })).toBeDisabled();
  await release();
  const shorter = "Hi, a shorter stub draft.";
  await expect(cardText(page, name)).toHaveValue(shorter);

  const before = await calls(page);
  let box = await openFrom(page.locator("main"), name);
  await expect(box.getByLabel("Subject")).toHaveValue("Your new role");
  await expect(messageIn(box)).toHaveValue(shorter);
  await press(box, "Open in Gmail");
  await expect(box.getByText("Did you send it?")).toBeVisible();
  // The rewrite is Orbit's text, not the person's change to the first draft.
  expect(reported).toEqual([{ surface: "chat", kind: "email", aiText: shorter, finalText: shorter }]);
  await press(box, "Not yet");
  await box.getByLabel("Subject").fill("The print shop");
  await messageIn(box).fill("Hi Petra, how is the print shop?");
  const kept = told(page, "Hi Petra, how is the print shop?");
  await close(box);
  await kept;
  // The card's own steps end here: the one before is from before the composer, and Undo would save it over this.
  await expect(page.getByRole("button", { name: "Undo the last change" })).toBeDisabled();
  await expect(cardText(page, name)).toHaveValue("Hi Petra, how is the print shop?");
  await expect(page.getByText("The print shop", { exact: true })).toBeVisible();

  await page.goto(chat);
  await page.getByRole("button", { name: "See draft" }).click({ timeout: 60_000 });
  await expect(cardText(page, name)).toHaveValue("Hi Petra, how is the print shop?");
  box = await openFrom(page.locator("main"), name);
  await expect(box.getByLabel("Subject")).toHaveValue("The print shop");
  await expect(messageIn(box)).toHaveValue("Hi Petra, how is the print shop?");
  expect(await calls(page)).toBe(before);
  await press(box, "Open in Gmail");
  await press(box, "Mark as sent");
  await expect(page.getByText(`Sent to ${name} · `)).toBeVisible();
  await expect(page.getByRole("button", { name: "Send email" })).toHaveCount(0);
});

test("a draft Orbit writes again in the composer is not counted as the person’s change to the first, nor is what Cosmo types", async ({ page }) => {
  const name = "Agnes Again";
  const reported = reports(page);
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  const box = await openFrom(block, name);
  await press(box, "Draft again");
  await expect(messageIn(box)).toHaveValue(/stub draft/);
  const second = await messageIn(box).inputValue();
  await close(box);
  await expect(textIn(block)).toHaveValue(second);
  await press(block, "Copy email");
  await expect.poll(() => reported).toEqual([{ surface: "chat", kind: "email", aiText: second, finalText: second }]);

  await openFrom(block, name);
  const typed = "Hi Agnes, from Cosmo.";
  await typeAsCosmo(messageIn(box), typed);
  await close(box);
  await expect(textIn(block)).toHaveValue(typed);
  await press(block, "Copy email");
  await expect.poll(() => reported.slice(1)).toEqual([{ surface: "chat", kind: "email", aiText: typed, finalText: typed }]);
});

test("an older copy on the device: Undo twice brings the answer’s newer text back, on screen and in the answer after a reload", async ({ page }) => {
  const name = "Una Undone";
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  let box = await openFrom(block, name);
  await messageIn(box).fill("Older, from the composer");
  await close(box);
  await textIn(block).fill("Newer, from the answer");
  box = await openFrom(block, name);
  await expect(messageIn(box)).toHaveValue("Newer, from the answer");
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("Older, from the composer");
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("Newer, from the answer");
  await close(box);
  await expect(textIn(block)).toHaveValue("Newer, from the answer");
  await expect(block.getByText("Saved")).toBeVisible();
  await page.goto(chat);
  await expect(textIn(block)).toHaveValue("Newer, from the answer", { timeout: 60_000 });
});

test("a text longer than an answer can hold is never saved cut short, and the composer still has all of it", async ({ page }) => {
  const name = "Lotte Longer";
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  let box = await openFrom(block, name);
  const long = "x".repeat(5_001);
  await messageIn(box).fill(long);
  await close(box);
  await expect(textIn(block)).toHaveValue(emailTo(name));
  box = await openFrom(block, name);
  await expect(messageIn(box)).toHaveValue(emailTo(name));
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue(long);
});

test("a person with no saved address: the composer says so and offers Copy", async ({ page }) => {
  const name = "Nova Nowhere";
  await addPerson(page, { name });
  await ask(page, `Draft an email to ${name}`);
  const box = await openFrom(emailDraft(page, name), name);
  await expect(messageIn(box)).toHaveValue(emailTo(name));
  await expect(box.getByText("No email address saved")).toBeVisible();
  await expect(box.getByRole("button", { name: "Open in Gmail" })).toHaveCount(0);
  await press(box, "Copy message");
  await expect.poll(async () => (await recorded(page)).copied).toEqual([emailTo(name)]);
});

test("opening and closing a chat draft unchanged saves nothing", async ({ page }) => {
  const name = "Ulf Unchanged";
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Draft an email to ${name}`);
  const block = emailDraft(page, name);
  let saves = 0;
  // `saveChatDraftBlock`: the answer, the draft's place in it, and its text.
  page.on("request", (r) => void (/^\["[0-9a-f-]{36}",0,\{/.test(r.postData() ?? "") && saves++));
  let box = await openFrom(block, name);
  await page.waitForTimeout(1_000);
  await close(box);
  await page.waitForTimeout(1_500);
  expect(saves).toBe(0);
  await expect(textIn(block)).toHaveValue(emailTo(name));

  // And one change is one save, or the count above proves nothing.
  box = await openFrom(block, name);
  await messageIn(box).fill("Changed once");
  await close(box);
  await expect(block.getByText("Saved")).toBeVisible();
  expect(saves).toBe(1);
  await page.goto(chat);
  await expect(textIn(block)).toHaveValue("Changed once", { timeout: 60_000 });
});

test("an edited waiting email offers no way into another person’s email", async ({ page }) => {
  const name = "Wanda Waiting";
  await addPerson(page, everyDetail(name));
  const contactId = new URL(page.url()).pathname.split("/").pop()!;
  let box = await openComposer(page, name);
  await press(box, "Remove wanda.waiting@example.com");
  await box.getByLabel("To", { exact: true }).fill("someone.else@example.com");
  await page.keyboard.press("Enter");
  await messageIn(box).fill("Half written to someone else");
  await close(box);

  // What `editRequest` builds. No mailbox is connected here, so nothing can really be waiting.
  const request = {
    contactId,
    to: ["wanda.waiting@example.com"],
    subject: "Coffee in May",
    body: "The waiting email",
    attachments: [],
    chat: { messageId: crypto.randomUUID() },
  };
  await page.evaluate((detail) => void window.dispatchEvent(new CustomEvent("orbit:compose", { detail })), request);
  box = composer(page, name);
  await expect(messageIn(box)).toHaveValue("The waiting email");
  await expect(box.getByText(`${name} · wanda.waiting@example.com`)).toBeVisible();
  await expect(box.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await messageIn(box).fill("The waiting email, changed");
  await expect(box.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("Edit on a waiting email asks first whether its answer is still there, and leaves it waiting when it can’t ask", async ({ page }) => {
  const name = "Wilma Withdrawn";
  const answer = crypto.randomUUID();
  const email = {
    id: crypto.randomUUID(),
    status: "queued",
    subject: "Coffee in May",
    to: ["wilma.withdrawn@example.com"],
    sendAt: "2099-05-04T09:00:00.000Z",
    scheduledFor: "2099-05-04T09:00:00.000Z",
    failureKind: null,
    origin: "chat",
    chatMessageId: answer,
    bodyText: "The waiting email",
    attachments: [],
    replyKey: null,
  };
  // No mailbox is connected here, so nothing can really be waiting: the page is told that this is,
  // and so are the two calls Edit makes. By the second one the answer has been deleted.
  let reading: "fails" | "works" | null = null;
  let cancels = 0;
  await page.route("**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const sent = request.postData();
    const instead = async (from: string | RegExp, to: string) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace(from, () => to) });
    };
    if (request.headers().rsc && /^\/contacts\/[0-9a-f-]{36}$/.test(url.pathname)) return instead('"sends":[]', `"sends":${JSON.stringify([email])}`);
    // `true` says it is taken back to be edited.
    if (sent === `["${email.id}",true]`) {
      cancels++;
      return instead('"not_found"', '"canceled"');
    }
    if (reading && sent === `["${url.pathname.split("/").pop()}"]`) {
      const works = reading === "works";
      reading = null;
      return works ? instead(/^1:\[\]$/m, `1:${JSON.stringify([{ ...email, chatMessageId: null }])}`) : route.abort();
    }
    return route.continue();
  });
  await addPerson(page, everyDetail(name));
  const waiting = page.getByRole("region", { name: "Emails in progress" });
  const edit = waiting.getByRole("button", { name: "Edit", exact: true });
  const box = composer(page, name);

  await expect(edit).toBeVisible();
  reading = "fails";
  await edit.click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Couldn’t reach Orbit" })).toBeVisible();
  await expect(edit).toBeEnabled();
  expect(cancels).toBe(0);
  await expect(box).toHaveCount(0);

  reading = "works";
  await edit.click();
  await expect(messageIn(box)).toHaveValue("The waiting email");
  expect(cancels).toBe(1);
  await press(box, "Open in Gmail");
  const marked = page.waitForRequest((r) => Boolean(r.postData()?.includes('"notes":"The waiting email"')));
  await press(box, "Mark as sent");
  expect((await marked).postData()).not.toContain(answer);
  await expect(markedToast(page)).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("the composer from chat fits a phone", async ({ page }) => {
  const name = "Pippa Pocket";
  await addPerson(page, everyDetail(name));
  await ask(page, `Draft an email to ${name}`);
  const box = await openFrom(emailDraft(page, name), name);
  await fitsPhone(page, box);
  // Where it goes stays in view: the server holds the send to this address.
  await expect(box.getByText(`${name} · pippa.pocket@example.com`)).toBeVisible();
});

// An email chat proposes instead of writing it in its answer: a card with one button.

/** As it is shown: the stub's dash is Orbit's own, and is tidied away. */
const proposedTo = (name: string) => `Hi ${name.split(" ")[0]},\n\nAre you free for a coffee, any day in May?\n\nBest,\nQuill`;
const proposal = (from: Page | Locator, name: string) => from.getByRole("button", { name: `Review and send: Email ${name}: ` });
const sentLine = (page: Page, name: string) => page.locator("main").getByText(`Sent to ${name} · `);
/** The arguments of `saveProposedEmail`, and of the calls that mark its card and put it back. */
const SAVE_CALL = /^\["[0-9a-f-]{36}","[0-9a-f-]{36}",\{/;
const CARD_CALL = /^\["[0-9a-f-]{36}"(,"[0-9a-f-]{36}"){1,2}\]$/;
const cardTold = (page: Page) =>
  page.waitForResponse((r) => CARD_CALL.test(r.request().postData() ?? "") && r.ok(), { timeout: 60_000 });

async function openProposal(from: Page | Locator, page: Page, name: string): Promise<Locator> {
  const box = composer(page, name);
  await proposal(from, name).click({ timeout: 90_000 });
  await expect(messageIn(box)).toBeVisible({ timeout: 90_000 });
  return box;
}

test("a proposed email opens in the composer; marked as sent it says so, and Undo proposes it again", async ({ page }) => {
  const name = "Perry Proposed";
  const reported = reports(page);
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Propose an email to ${name}`);
  let box = await openProposal(page, page, name);
  await expect(box.getByLabel("Subject")).toHaveValue("Coffee in May");
  await expect(messageIn(box)).toHaveValue(proposedTo(name));
  await press(box, "Open in Gmail");
  expect(new URL((await recorded(page)).opened[0]).searchParams.get("to")).toBe("perry.proposed@example.com");
  await press(box, "Mark as sent");
  await expect(box).toHaveCount(0);
  await expect(sentLine(page, name)).toBeVisible();
  await expect(proposal(page, name)).toHaveCount(0);
  expect(reported).toEqual([{ surface: "chat", kind: "email", aiText: proposedTo(name), finalText: proposedTo(name) }]);

  await markedToast(page).getByRole("button", { name: "Undo" }).click();
  await expect(proposal(page, name)).toBeVisible();
  await expect(sentLine(page, name)).toHaveCount(0);
  await page.goto(chat);
  box = await openProposal(page, page, name);
  await expect(messageIn(box)).toHaveValue(proposedTo(name));

  // A LinkedIn message written from the same window is not this email.
  await box.getByRole("tab", { name: "LinkedIn" }).click();
  await messageIn(box).fill("Hi Perry, here instead.");
  await press(box, "Copy and open LinkedIn");
  await press(box, "Mark as sent");
  await expect(box).toHaveCount(0);
  await expect(proposal(page, name)).toBeVisible();

  box = await openProposal(page, page, name);
  await press(box, "Open in Gmail");
  const told = cardTold(page);
  await press(box, "Mark as sent");
  await told;
  await page.goto(chat);
  await expect(sentLine(page, name)).toBeVisible({ timeout: 60_000 });
  await expect(proposal(page, name)).toHaveCount(0);
});

test("an edited proposal is still edited after a reload", async ({ page }) => {
  const name = "Edda Edited";
  const reported = reports(page);
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Propose an email to ${name}`);
  let box = await openProposal(page, page, name);
  await box.getByLabel("Subject").fill("");
  // The person's own dash stays.
  const mine = "Hi Edda — tea instead?";
  await messageIn(box).fill(mine);
  await close(box);
  await expect(page.locator("main").getByText(mine)).toBeVisible();
  // As on another device: what the card kept is all there is.
  await page.evaluate(() => Object.keys(localStorage).forEach((key) => key.startsWith("orbit:compose-draft:") && localStorage.removeItem(key)));
  await page.goto(chat);
  await expect(page.locator("main").getByText(mine)).toBeVisible({ timeout: 60_000 });
  box = await openProposal(page, page, name);
  await expect(messageIn(box)).toHaveValue(mine);
  await expect(box.getByLabel("Subject")).toHaveValue("");

  // More than a card can hold. The card keeps the last text that fitted, and still says it was sent.
  await messageIn(box).fill("x".repeat(5_001));
  await close(box);
  await expect(page.locator("main").getByText(mine)).toBeVisible();
  box = await openProposal(page, page, name);
  await expect(messageIn(box)).toHaveValue(mine);
  await press(box, "Undo");
  await expect(messageIn(box)).toHaveValue("x".repeat(5_001));
  await press(box, /^(Open in Gmail|Copy message)$/);
  // The card doesn't say whose words it holds, so they are never learned as the person's.
  await expect.poll(() => reported.map((r) => r.aiText)).toEqual([mine]);
  const told = cardTold(page);
  await press(box, "Mark as sent");
  await told;
  await page.goto(chat);
  await expect(sentLine(page, name)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("main").getByText(mine)).toBeVisible();
});

test("a last edit marked as sent at once is on the card, which says it was sent, from another page and with a slow save", async ({ page }) => {
  const name = "Lasse Late";
  await addPerson(page, everyDetail(name));
  await page.getByRole("link", { name: "Chat", exact: true }).first().click();
  await expect(page).toHaveURL(/\/chat$/, { timeout: 60_000 });
  const chat = await askHere(page, `Propose an email to ${name}`);
  const box = await openProposal(page, page, name);
  const release = await holdCalls(page, SAVE_CALL);
  const saving = page.waitForRequest((r) => SAVE_CALL.test(r.postData() ?? ""));
  const told = cardTold(page);
  await messageIn(box).fill("Hi Lasse, last words.");
  await press(box, "Open in Gmail");
  await saving;
  await press(box, "Mark as sent");
  // Leaving the page lets the next call out while the save is still on its way.
  await page.goBack();
  await expect(page).toHaveURL(/\/contacts\//);
  await expect(box).toHaveCount(0);
  // Long enough for a "done" that doesn't wait its turn to get there first.
  await page.waitForTimeout(2_000);
  await release();
  await told;
  await page.goto(chat);
  await expect(sentLine(page, name)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("main").getByText("Hi Lasse, last words.")).toBeVisible();
});

test("an email marked as sent in a second window as well: its card says it was sent, and Undo leaves it so", async ({ page }) => {
  const name = "Twyla Twice";
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Propose an email to ${name}`);
  const box = await openProposal(page, page, name);

  const second = await page.context().newPage();
  await recordLeaving(second);
  await second.goto(chat);
  const other = await openProposal(second, second, name);
  await press(other, "Open in Gmail");
  const first = cardTold(second);
  await press(other, "Mark as sent");
  await first;
  await second.close();

  await press(box, "Open in Gmail");
  const refused = cardTold(page);
  await press(box, "Mark as sent");
  await refused;
  await expect(sentLine(page, name)).toBeVisible();
  const kept = cardTold(page);
  await markedToast(page).getByRole("button", { name: "Undo" }).click();
  await kept;
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Undone" })).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(page.getByText("Already added")).toHaveCount(0);
  await expect(sentLine(page, name)).toBeVisible();
  await expect(proposal(page, name)).toHaveCount(0);
  await page.goto(chat);
  await expect(sentLine(page, name)).toBeVisible({ timeout: 60_000 });
  await expect(proposal(page, name)).toHaveCount(0);
});

test("a proposed email to a person with no saved address is still done after a reload", async ({ page }) => {
  const name = "Astrid Addressless";
  await addPerson(page, { name });
  const chat = await ask(page, `Propose an email to ${name}`);
  const box = await openProposal(page, page, name);
  await press(box, "Copy message");
  const told = cardTold(page);
  await press(box, "Mark as sent");
  await expect(sentLine(page, name)).toBeVisible();
  await told;
  // Nothing says when it went, so the card falls back on its own mark.
  await page.goto(chat);
  await expect(page.locator("main").getByText("Done", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(proposal(page, name)).toHaveCount(0);
});

test("two emails to one person in one answer: after a reload neither claims to be the one that was sent", async ({ page }) => {
  const name = "Delia Double";
  await addPerson(page, everyDetail(name));
  const chat = await ask(page, `Write two emails to ${name}`);
  const block = emailDraft(page, name);
  const box = await openFrom(block, name);
  await press(box, "Open in Gmail");
  await press(box, "Mark as sent");
  // The one that was used knows.
  await expect(block.getByText(`Sent to ${name} · `)).toBeVisible();
  await page.goto(chat);
  // The proposed one, the drafted one, and the person's own card.
  await expect(page.locator("main").getByText(`An email from this answer went to ${name} · `)).toHaveCount(3, { timeout: 60_000 });
  await expect(proposal(page, name)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send email" })).toHaveCount(0);
});

const askBar = (page: Page) => page.getByRole("search", { name: "Ask your network" });

async function askInBar(page: Page, question: string): Promise<Locator> {
  await page.goto("/dashboard");
  const bar = askBar(page);
  await untilHydrated(
    async () => {
      if (await bar.getByText(question).isVisible()) return;
      await bar.getByRole("textbox", { name: "Ask your network" }).fill(question, { timeout: 5_000 });
      await page.keyboard.press("Enter");
    },
    () => expect(bar.getByText(question)).toBeVisible({ timeout: 5_000 })
  );
  return bar;
}

test("a person card in the ask bar opens the composer, and Escape closes only the composer", async ({ page }) => {
  const name = "Bruna Barred";
  await addPerson(page, everyDetail(name));
  const bar = await askInBar(page, `Who is ${name}`);
  await bar.getByRole("button", { name: /^Draft( message)?$/ }).click({ timeout: 90_000 });
  const text = bar.getByRole("textbox", { name: `Message to ${name}` });
  await expect(text).toHaveValue(/stub draft/);
  const box = await openFrom(bar, name);
  await messageIn(box).fill("Hi Bruna, from the bar.");
  // An Escape that only drops a half-typed word (an accent, Japanese) closes neither. The dialog lets that one through.
  await messageIn(box).evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }));
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  await expect(messageIn(box)).toBeVisible();
  await close(box);
  await expect(text).toBeVisible();
  await expect(text).toHaveValue("Hi Bruna, from the bar.");
  // With nothing over it, Escape is the bar's again.
  await page.keyboard.press("Escape");
  await expect(text).toHaveCount(0);
});

test("with Compose hidden, chat offers Copy and no send button", async ({ page }) => {
  const name = "Hilda Hidden";
  await addPerson(page, everyDetail(name));
  const compose = page.getByRole("switch", { name: /^(Hide|Show) Compose email$/ });
  const setCompose = async (on: boolean) => {
    await page.goto("/admin/product/dashboard");
    await untilHydrated(
      async () => {
        if ((await compose.getAttribute("aria-checked")) !== String(on)) await compose.click();
        await expect(compose).toBeEnabled();
        await page.reload();
      },
      () => expect(compose).toHaveAttribute("aria-checked", String(on), { timeout: 15_000 })
    );
  };
  try {
    await setCompose(false);
    // An operator keeps what is hidden, until they ask to see what everyone else does.
    await page.goto("/admin/product");
    await untilHydrated(
      () => page.getByRole("button", { name: "View as a general user" }).click({ timeout: 5_000 }),
      () => expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 })
    );

    const chat = await ask(page, `Draft an email to ${name}`);
    const block = emailDraft(page, name);
    await expect(block.getByRole("button", { name: "Copy email" })).toBeVisible({ timeout: 90_000 });
    // From the saved answer, which is when a send button would be there.
    await page.goto(chat);
    await expect(block.getByRole("button", { name: "Copy email" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Send email" })).toHaveCount(0);

    const copy = (from: Page | Locator) => from.getByRole("button", { name: `Copy email: Email ${name}: ` });
    await ask(page, `Propose an email to ${name}`);
    await copy(page).click({ timeout: 90_000 });
    await expect.poll(async () => (await recorded(page)).copied).toEqual([`Subject: Coffee in May\n\n${proposedTo(name)}`]);
    await expect(proposal(page, name)).toHaveCount(0);

    const bar = await askInBar(page, `Propose an email to ${name}`);
    await expect(copy(bar)).toBeEnabled({ timeout: 90_000 });
    await expect(proposal(bar, name)).toHaveCount(0);
  } finally {
    // The specs share one account.
    await setCompose(true);
  }
});
