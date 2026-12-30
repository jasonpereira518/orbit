/**
 * The "Read imported messages" switch on Settings → AI.
 *
 * Orbit's AI reads the messages a person imports (LinkedIn, WhatsApp, iMessage) in the
 * background to keep each contact's summary, open threads and follow-ups current: the
 * relationship engine, gated by `user_settings.relationship_engine_enabled`. The column existed
 * and every reader honoured it, but nothing let a person set it. This pins the action, what
 * Settings reads back, and that the chat import screen stops quoting an AI cost when it is off.
 * (That the runner itself does nothing while it is off is smoke-relationship-runner's.)
 *
 * Runs the real server actions as demo mode's `demo-user`, like smoke-chat-auto-apply.
 *
 * Run: npx tsx scripts/smoke-message-reading-switch.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
(process.env as Record<string, string>).NODE_ENV = "development";

import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { userSettings } from "../src/db/schema";
import { getSettings, saveMessageReadingEnabled } from "../src/actions/settings";
import { buildChatPreview, type ChatPreviewConversation } from "../src/lib/chat-import-preview";
import { ensureUserSettings } from "../src/lib/user-settings";

const USER = "demo-user";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** `revalidatePath` and friends throw outside a request, after the write has landed. */
async function outsideRequest<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof Error && err.message.includes("static generation store")) return undefined;
    throw err;
  }
}

async function stored(): Promise<number | undefined> {
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, USER),
    columns: { relationshipEngineEnabled: true },
  });
  return row?.relationshipEngineEnabled;
}

const conv: ChatPreviewConversation = {
  key: "c-1",
  source: "whatsapp",
  title: "Maya Chen",
  isGroup: false,
  participants: [
    { key: "You", displayName: "You", phoneE164: null, email: null },
    { key: "Maya Chen", displayName: "Maya Chen", phoneE164: null, email: null },
  ],
  messageCount: 7,
  chars: 520,
  firstAt: "2025-01-10T10:00:00.000Z",
  lastAt: "2025-01-10T10:20:00.000Z",
};

run(async () => {
  await ensureUserSettings(USER);
  const before = await stored();

  console.log("Settings reads and writes the switch");
  await outsideRequest(saveMessageReadingEnabled(false));
  check("off is stored", (await stored()) === 0, String(await stored()));
  check("Settings reads it as off", (await getSettings()).messageReadingEnabled === false);

  console.log("\nThe chat import screen knows it is off");
  let preview = await buildChatPreview(USER, [conv], { surfaceLive: true });
  check("the preview says AI won't read them", preview.aiReading === false);
  check("…and quotes no AI cost", preview.estimate === null);

  console.log("\nTurning it back on");
  await outsideRequest(saveMessageReadingEnabled(true));
  check("on is stored", (await stored()) === 1, String(await stored()));
  check("Settings reads it as on", (await getSettings()).messageReadingEnabled === true);
  preview = await buildChatPreview(USER, [conv], { surfaceLive: true });
  check("the preview says AI will read them", preview.aiReading === true);

  const db = await getDb();
  await db.update(userSettings).set({ relationshipEngineEnabled: before ?? 1 }).where(eq(userSettings.userId, USER));
  if (failures) {
    console.error(`\n${failures} message-reading switch check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll message-reading switch checks passed.");
});
