import { expect, test, type Page } from "@playwright/test";
import { createContact, ensureOnboarded, untilHydrated } from "./helpers";

/**
 * Chat over the real /api/chat stream with the Gemini stub answering: ask, watch the answer
 * stream in, see the thread in the history rail, reload and reopen it, switch between two.
 * Pins the ChatPanel / useChatStream behaviour P8.4 moves. The stub names a thread after the
 * first words of its question, so two threads are told apart by their rail entries.
 */
const FIRST = "Alpha question about my network";
const SECOND = "Bravo question about my network";
const ANSWER = /Stub answer: your network/;

const rail = (page: Page) => page.getByRole("navigation", { name: "Chat history" });
const composer = (page: Page) => page.getByPlaceholder("Ask your network…");

async function ask(page: Page, question: string) {
  const box = composer(page);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await untilHydrated(
    async () => {
      await box.fill("");
      await box.fill(question);
    },
    () => expect(send).toBeEnabled({ timeout: 2_000 })
  );
  await send.click();
}

test("a question streams an answer and starts a thread in the history rail", async ({ page }) => {
  await ensureOnboarded(page);
  await page.goto("/chat");
  await ask(page, FIRST);

  await expect(page.getByText(FIRST).first()).toBeVisible();
  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 90_000 });
  // The stream is over once the stop control is gone.
  await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0, { timeout: 30_000 });
  await expect(rail(page).getByRole("button", { name: /^Alpha question/ })).toBeVisible({ timeout: 30_000 });
});

test("a thread survives a reload and reopens from the rail, and a second thread can be switched to", async ({ page }) => {
  await page.goto("/chat");
  const alpha = rail(page).getByRole("button", { name: /^Alpha question/ });
  await expect(alpha).toBeVisible();

  // Reload: the saved thread is listed again and opens with its question and answer.
  await page.reload();
  await expect(alpha).toBeVisible();
  await untilHydrated(
    () => alpha.click(),
    () => expect(page.getByText(ANSWER)).toBeVisible({ timeout: 5_000 })
  );
  await expect(alpha).toHaveAttribute("aria-current", "true");
  await expect(page.getByText(FIRST).first()).toBeVisible();

  // A new chat starts empty; asking in it makes a second thread beside the first.
  // The rail has a labelled button and a collapsed-state icon twin; the visible one is the real control.
  await rail(page).getByRole("button", { name: "New chat", exact: true }).locator("visible=true").first().click();
  await expect(page.getByText(ANSWER)).toHaveCount(0);
  await ask(page, SECOND);
  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 90_000 });
  const bravo = rail(page).getByRole("button", { name: /^Bravo question/ });
  await expect(bravo).toBeVisible({ timeout: 30_000 });
  await expect(bravo).toHaveAttribute("aria-current", "true");

  // Switching back and forth swaps the transcript.
  await alpha.click();
  await expect(alpha).toHaveAttribute("aria-current", "true");
  await expect(page.getByText(FIRST).first()).toBeVisible();
  await expect(page.getByText(SECOND)).toHaveCount(0);
  await bravo.click();
  await expect(bravo).toHaveAttribute("aria-current", "true");
  await expect(page.getByText(SECOND).first()).toBeVisible();
  await expect(page.getByText(FIRST)).toHaveCount(0);
});

test("a new chat can start while another is still answering, which lands in its own chat", async ({ page }) => {
  // "slowly" makes the stub pause mid-answer (e2e/ai-stub-server.mjs).
  const SLOW = "Delta slowly question about my network";
  const QUICK = "Echo question about my network";
  await page.goto("/chat");
  await rail(page).getByRole("button", { name: "New chat", exact: true }).locator("visible=true").first().click();
  await ask(page, SLOW);
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible({ timeout: 30_000 });

  // History stays open mid-answer: the running chat is listed (under its question) with its dot.
  const delta = rail(page).getByRole("button", { name: /^Delta slowly question/ });
  await expect(delta).toHaveAccessibleName(/answering/, { timeout: 30_000 });
  await rail(page).getByRole("button", { name: "New chat", exact: true }).locator("visible=true").first().click();
  await expect(page.getByText(SLOW)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0);

  // The new chat is not busy: it sends and answers on its own.
  await ask(page, QUICK);
  await expect(page.getByText(ANSWER)).toHaveCount(1, { timeout: 90_000 });
  // The slow answer lands in its own chat, which is marked as having a new answer...
  await expect(delta).toHaveAccessibleName(/new answer/, { timeout: 60_000 });
  // ...and never in the chat on screen: still one question, one answer here.
  await expect(page.getByText(ANSWER)).toHaveCount(1);
  await expect(page.getByText(SLOW)).toHaveCount(0);
  await delta.click();
  await expect(page.getByText(SLOW).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(ANSWER)).toHaveCount(1);
  await expect(page.getByText(QUICK)).toHaveCount(0);
  await expect(delta).not.toHaveAccessibleName(/new answer/);
});

test("a chat can be archived and brought back, and a temporary chat is never listed", async ({ page }) => {
  await page.goto("/chat");
  const alpha = rail(page).getByRole("button", { name: /^Alpha question/ });
  await expect(alpha).toBeVisible({ timeout: 30_000 });

  await untilHydrated(
    () => rail(page).getByRole("button", { name: /^Chat options: Alpha question/ }).click(),
    () => expect(page.getByRole("menuitem", { name: "Archive" })).toBeVisible({ timeout: 2_000 })
  );
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(alpha).toHaveCount(0);

  // The Archived view lists it, and Unarchive puts it back in the history.
  await rail(page).getByRole("button", { name: "Archived", exact: true }).click();
  const archived = rail(page).getByRole("region", { name: "Archived chats" });
  await archived.getByRole("button", { name: /^Unarchive: Alpha question/ }).click();
  await rail(page).getByRole("button", { name: "Archived chats", exact: true }).click();
  await expect(alpha).toBeVisible({ timeout: 30_000 });

  // A temporary chat answers like any other, but stays out of the history.
  const TEMP = "Foxtrot question about my network";
  const toggle = rail(page).getByRole("button", { name: "Temporary chat" }).locator("visible=true").first();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Not saved", { exact: true })).toBeVisible();
  await ask(page, TEMP);
  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Export chat" })).toHaveCount(0);
  await expect(rail(page).getByRole("button", { name: /^Foxtrot question/ })).toHaveCount(0);

  // Leaving it deletes it: it is gone after a reload too.
  await rail(page).getByRole("button", { name: "New chat", exact: true }).locator("visible=true").first().click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("Not saved", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(alpha).toBeVisible({ timeout: 30_000 });
  await expect(rail(page).getByRole("button", { name: /^Foxtrot question/ })).toHaveCount(0);
});

test("the floating ask bar streams an answer in place and files it as a thread", async ({ page }) => {
  const THIRD = "Charlie question from the bar";
  await page.goto("/dashboard");
  const bar = page.getByPlaceholder("Ask your network…");
  const ask = page.getByRole("button", { name: "Ask", exact: true });
  await untilHydrated(
    async () => {
      await bar.fill("");
      await bar.fill(THIRD);
    },
    () => expect(ask).toBeEnabled({ timeout: 2_000 })
  );
  await ask.click();
  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 90_000 });

  // The same conversation is in the history rail on /chat.
  await page.goto("/chat");
  await expect(rail(page).getByRole("button", { name: /^Charlie question/ })).toBeVisible({ timeout: 30_000 });
});

test("the ask bar can start over while an answer runs on, attach a file, and stop an answer", async ({ page }) => {
  const SLOW = "Foxtrot slowly question from the bar";
  const QUICK = "Golf question from the bar";
  const STOPPED = "Hotel slowly question from the bar";
  await page.goto("/dashboard");
  const bar = page.getByPlaceholder("Ask your network…");
  const ask = page.getByRole("button", { name: "Ask", exact: true });
  const stop = page.getByRole("button", { name: "Stop answer" });
  await untilHydrated(
    async () => {
      await bar.fill("");
      await bar.fill(SLOW);
    },
    () => expect(ask).toBeEnabled({ timeout: 2_000 })
  );
  await ask.click();
  await expect(stop).toBeVisible({ timeout: 30_000 });

  // Start over: a fresh conversation at once, with the slow answer still running elsewhere.
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByText(SLOW)).toHaveCount(0);
  await expect(stop).toHaveCount(0);

  // A text file is read in the browser and goes with the next question.
  await page.locator('input[type="file"][accept*="pdf"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Met Dana at the fintech meetup."),
  });
  const files = page.getByRole("list", { name: "Attached files" });
  await expect(files.getByText("notes.txt")).toBeVisible();
  await expect(files.getByText("reading…")).toHaveCount(0);
  await bar.fill(QUICK);
  await ask.click();
  await expect(files).toHaveCount(0);
  await expect(page.getByText(ANSWER)).toHaveCount(1, { timeout: 90_000 });

  // Stop ends an answer and says it was not saved.
  await bar.fill(STOPPED);
  await ask.click();
  await expect(stop).toBeVisible({ timeout: 30_000 });
  await stop.click();
  await expect(page.getByText("Stopped — this turn wasn’t saved.")).toBeVisible({ timeout: 30_000 });

  // The slow answer lands in its own chat, which /chat marks as having a new answer.
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("orbit:chat-unread") ?? "[]").length), {
      timeout: 60_000,
    })
    .toBeGreaterThan(0);
  await page.goto("/chat");
  await expect(rail(page).getByRole("button", { name: /^Foxtrot slowly question/ })).toHaveAccessibleName(
    /new answer/,
    { timeout: 30_000 }
  );
});

test("a grounded card survives a follow-up and a reload", async ({ page }) => {
  await ensureOnboarded(page);
  await createContact(page, "Grace Hopper");
  const path = new URL(page.url()).pathname;
  const id = path.split("/").pop();
  await page.goto("/chat");
  await ask(page, `Recommend Grace Hopper fixture ${id}`);
  const link = page.getByRole("link", { name: "Grace Hopper", exact: true });
  const checkCard = async () => {
    await expect(link).toHaveAttribute("href", path, { timeout: 60_000 });
    await expect(page.getByText("Start with the compiler expert. Ask about COBOL.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Draft message", exact: true })).toBeVisible();
    await expect(page.getByText(/::people|---RECOMMENDATIONS---/)).toHaveCount(0);
  };
  await checkCard();
  await ask(page, "What should I ask her next?");
  const reply = page.getByText("Follow up about compiler design.", { exact: true });
  await expect(reply).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
  await page.reload();
  const thread = rail(page).getByRole("button", { name: /^Recommend Grace/ });
  await untilHydrated(() => thread.click(), () => expect(reply).toBeVisible({ timeout: 5_000 }));
  await checkCard();
});
