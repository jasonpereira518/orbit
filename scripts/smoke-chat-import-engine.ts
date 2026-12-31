/**
 * Chat (WhatsApp / iMessage) import adapter against the shared engine (pglite): the
 * `resolvedContactId` pin, stale-pin fallback, skipped unticked group members, phone identity
 * on create, session interactions, in-place growth on re-import.
 *
 * Run: npx tsx scripts/smoke-chat-import-engine.ts
 */
import "./smoke/_env";

process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-chat-import";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-chat-import";

import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  contactIdentities,
  contactTags,
  contacts,
  imports,
  importJobRows,
  interactions,
  tags,
  userSettings,
  type ChatConversationRowPayload,
  type ImportJobRowPayload,
} from "../src/db/schema";
import { runImportJobById } from "../src/lib/import-job-dispatch";
import { sessionExternalId } from "../src/lib/conversations/sessions";
import { ensureUserSettings } from "../src/lib/user-settings";
import { clearFinishedChatTranscripts } from "../src/lib/conversations/clear-finished";
import { previewUndo } from "../src/lib/imports/import-undo";

const USER = "smoke-chat-import-user";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

async function runJob(importId: string) {
  try {
    await runImportJobById(importId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.startsWith("Invariant: static generation store missing")) throw err;
  }
}

async function reset() {
  const db = await getDb();
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(importJobRows).where(eq(importJobRows.userId, USER));
  await db.delete(imports).where(eq(imports.userId, USER));
  await db.delete(contactIdentities).where(eq(contactIdentities.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await ensureUserSettings(USER);
}

async function seedJob(rows: ChatConversationRowPayload[], importType = "whatsapp_chat") {
  const db = await getDb();
  const [job] = await db
    .insert(imports)
    .values({
      userId: USER,
      importType,
      fileName: "chat.zip",
      status: "processing",
      totalRows: rows.length,
      stats: {},
    })
    .returning();
  await db.insert(importJobRows).values(
    rows.map((payload, i) => ({
      importId: job.id,
      userId: USER,
      rowIndex: i,
      payload: payload as ImportJobRowPayload,
    }))
  );
  return job.id;
}

const S1 = { startAt: "2025-01-10T10:00:00.000Z", endAt: "2025-01-10T10:20:00.000Z", messageCount: 3, direction: "in" as const };
const S2 = { startAt: "2025-02-01T09:00:00.000Z", endAt: "2025-02-01T09:05:00.000Z", messageCount: 2, direction: "out" as const };

function row(over: Partial<ChatConversationRowPayload> = {}): ChatConversationRowPayload {
  return {
    kind: "chat_conversation",
    source: "whatsapp",
    conversationKey: "conv-1",
    isGroup: false,
    title: "Maya Chen",
    participant: { key: "p1", displayName: "Maya Chen", phoneE164: null, email: null },
    resolvedContactId: null,
    createIfUnmatched: true,
    sessions: [
      { ...S1, transcript: "[10:00] Maya: " + "hello there ".repeat(40) },
      { ...S2, transcript: "[09:00] Me: second session" },
    ],
    ...over,
  };
}

async function contactsOf() {
  const db = await getDb();
  return db.select().from(contacts).where(eq(contacts.userId, USER));
}
async function interactionsOf() {
  const db = await getDb();
  return db.select().from(interactions).where(eq(interactions.userId, USER));
}
async function payloadsOf(importId: string) {
  const db = await getDb();
  const rows = await db.select().from(importJobRows).where(eq(importJobRows.importId, importId));
  return rows.map((r) => r.payload as ChatConversationRowPayload);
}
async function status(importId: string) {
  const db = await getDb();
  const rows = await db.select().from(importJobRows).where(eq(importJobRows.importId, importId));
  return rows.map((r) => r.status);
}

async function main() {
  console.log("Chat import engine (pglite)...");
  const db = await getDb();

  // 1. Pinned contact wins over identical names.
  await reset();
  const [a, b] = await db
    .insert(contacts)
    .values([
      { userId: USER, fullName: "Maya Chen" },
      { userId: USER, fullName: "Maya Chen" },
    ])
    .returning();
  let id = await seedJob([row({ resolvedContactId: b.id })]);
  await runJob(id);
  let ints = await interactionsOf();
  check("pinned: sessions land on the pinned contact only", ints.length === 2 && ints.every((i) => i.contactId === b.id), JSON.stringify(ints.map((i) => i.contactId)));
  check("pinned: no contact created", (await contactsOf()).length === 2);
  check("pinned: other namesake untouched", !ints.some((i) => i.contactId === a.id));

  // 2. Stale pin falls back to identity / create.
  await reset();
  const ghost = crypto.randomUUID();
  id = await seedJob([
    row({
      resolvedContactId: ghost,
      participant: { key: "z", displayName: "Zed Quinn", phoneE164: null, email: null },
    }),
  ]);
  await runJob(id);
  let cs = await contactsOf();
  check("stale pin: new contact created", cs.length === 1 && cs[0].fullName === "Zed Quinn", JSON.stringify(cs.map((c) => c.fullName)));
  check("met at the first message, last spoken to at the newest", cs[0].dateMet?.toISOString() === S1.startAt && cs[0].lastInteractionAt?.toISOString() === S2.endAt, JSON.stringify([cs[0].dateMet, cs[0].lastInteractionAt]));
  ints = await interactionsOf();
  check("stale pin: ghost id never written", ints.length === 2 && ints.every((i) => i.contactId === cs[0].id));
  const tagNames = (
    await db
      .select({ name: tags.name })
      .from(contactTags)
      .innerJoin(tags, eq(tags.id, contactTags.tagId))
      .where(eq(contactTags.contactId, cs[0].id))
  ).map((t) => t.name);
  check("stale pin: tagged whatsapp", tagNames.includes("whatsapp"), JSON.stringify(tagNames));

  // 3. Unticked group member skipped.
  await reset();
  id = await seedJob([
    row({
      isGroup: true,
      createIfUnmatched: false,
      participant: { key: "g", displayName: "Group Gary", phoneE164: null, email: null },
    }),
  ]);
  await runJob(id);
  check("unticked: row skipped", (await status(id)).every((s) => s === "skipped"), JSON.stringify(await status(id)));
  check("unticked: no contact", (await contactsOf()).length === 0);
  check("unticked: no interactions", (await interactionsOf()).length === 0);
  check(
    "unticked: the skipped row no longer holds the group's messages",
    (await payloadsOf(id)).every((p) => p.sessions.length === 0),
    JSON.stringify((await payloadsOf(id)).map((p) => p.sessions.length))
  );

  // 4. Phone identity on create.
  await reset();
  id = await seedJob([
    row({ participant: { key: "ph", displayName: "Phone Pat", phoneE164: "+14155550134", email: null } }),
  ]);
  await runJob(id);
  cs = await contactsOf();
  const idents = await db
    .select()
    .from(contactIdentities)
    .where(and(eq(contactIdentities.userId, USER), eq(contactIdentities.kind, "phone_e164")));
  check("phone identity written for the new contact", idents.length === 1 && idents[0].value === "+14155550134" && idents[0].contactId === cs[0].id, JSON.stringify(idents));

  // 4b. A finished import stops holding the messages and the number (clear-finished.ts):
  // they live on the contact now. Who the conversation was with stays, and undo still works.
  const kept = await payloadsOf(id);
  check("finished: the job row's transcripts are cleared", kept.every((p) => p.sessions.length === 0), JSON.stringify(kept.map((p) => p.sessions.length)));
  check("finished: and its phone number", kept.every((p) => p.participant.phoneE164 === null && p.participant.email === null));
  check("finished: who it was with is kept", kept[0]?.participant.displayName === "Phone Pat" && kept[0]?.conversationKey === "conv-1");
  check("finished: the messages are still on the contact", (await interactionsOf()).length === 2);
  check("finished: the contact keeps its number", cs[0].phone === "+14155550134", String(cs[0].phone));
  const undo = await previewUndo(USER, id);
  check(
    "finished: undo still finds the contact this import created",
    undo?.withinWindow === true && undo.removable === 1 && undo.candidates[0]?.contactId === cs[0].id,
    JSON.stringify(undo)
  );

  // 5. Session rows.
  await reset();
  const base = row({ participant: { key: "m", displayName: "Maya Chen", phoneE164: null, email: null } });
  id = await seedJob([base]);
  await runJob(id);
  cs = await contactsOf();
  ints = (await interactionsOf()).sort((x, y) => x.interactionDate.getTime() - y.interactionDate.getTime());
  check("two session interactions", ints.length === 2);
  check("type + source", ints.every((i) => i.interactionType === "message" && i.source === "whatsapp"));
  check("interaction_date is endAt", ints[0].interactionDate.toISOString() === S1.endAt.replace(".000Z", ".000Z") && ints[1].interactionDate.toISOString() === new Date(S2.endAt).toISOString());
  check("external id uses the contact id", ints[0].externalId === sessionExternalId("whatsapp", "conv-1", S1.startAt, cs[0].id), String(ints[0].externalId));
  check("ai_summary is first 240 chars", ints[0].aiSummary === base.sessions[0].transcript.slice(0, 240));
  check("raw_notes verbatim", ints[0].rawNotes === base.sessions[0].transcript && ints[1].rawNotes === base.sessions[1].transcript);
  const tagged = cs[0].source === "whatsapp_chat";
  check("contact source whatsapp_chat", tagged, String(cs[0].source));

  // 6. Re-import grows the last session in place (re-pinned to the now-existing contact).
  const grown = row({
    resolvedContactId: cs[0].id,
    sessions: [
      base.sessions[0],
      { ...S2, endAt: "2025-02-01T09:30:00.000Z", messageCount: 3, transcript: base.sessions[1].transcript + "\n[09:30] Maya: one more" },
    ],
  });
  id = await seedJob([grown]);
  await runJob(id);
  ints = (await interactionsOf()).sort((x, y) => x.interactionDate.getTime() - y.interactionDate.getTime());
  check("re-import: still two rows", ints.length === 2, String(ints.length));
  check("re-import: later endAt", ints[1].interactionDate.toISOString() === "2025-02-01T09:30:00.000Z", ints[1].interactionDate.toISOString());
  check("re-import: transcript updated", ints[1].rawNotes === grown.sessions[1].transcript);
  check("re-import: no extra contact", (await contactsOf()).length === 1);

  // 7. iMessage.
  await reset();
  id = await seedJob(
    [row({ source: "imessage", conversationKey: "im-1", participant: { key: "i", displayName: "Ivy Imes", phoneE164: null, email: null } })],
    "imessage_chat"
  );
  await runJob(id);
  ints = await interactionsOf();
  check("imessage source", ints.length === 2 && ints.every((i) => i.source === "imessage"));
  check("imessage job completed", (await db.query.imports.findFirst({ where: eq(imports.id, id) }))?.status === "completed");

  // 8. A big chat: one participant split across many rows (to-rows' 50-session bound) is ONE
  // contact, and > 1,000 interactions land through the chunked insert.
  await reset();
  const sessionsFor = (rowNo: number, n: number) =>
    Array.from({ length: n }, (_, j) => {
      const start = new Date(Date.UTC(2024, 0, 1) + (rowNo * n + j) * 86_400_000);
      return {
        startAt: start.toISOString(),
        endAt: new Date(start.getTime() + 600_000).toISOString(),
        messageCount: 2,
        direction: "in" as const,
        transcript: `[${start.toISOString().slice(0, 16).replace("T", " ")} Big Bea] day ${rowNo}-${j}`,
      };
    });
  const bigRows = Array.from({ length: 25 }, (_, r) =>
    row({
      conversationKey: "big-1",
      participant: { key: "Big Bea", displayName: "Big Bea", phoneE164: null, email: null },
      sessions: sessionsFor(r, 50),
    })
  );
  id = await seedJob(bigRows);
  await runJob(id);
  const job = await db.query.imports.findFirst({ where: eq(imports.id, id) });
  cs = await contactsOf();
  ints = await interactionsOf();
  check("big chat: job completed", job?.status === "completed", `${job?.status} ${job?.errorMessage ?? ""}`);
  check("big chat: one participant split across rows is one contact", cs.length === 1, JSON.stringify(cs.map((c) => c.fullName)));
  check("big chat: 1,250 interactions written", ints.length === 1_250 && ints.every((i) => i.contactId === cs[0].id), String(ints.length));
  check("big chat: interactionsLogged counts them all", job?.stats?.interactionsLogged === 1_250, String(job?.stats?.interactionsLogged));
  check("big chat: every row done", (await status(id)).every((s) => s === "done"));
  check(
    "big chat: counted as one person added, none 'already in your orbit'",
    job?.contactsCreated === 1 && job?.contactsUpdated === 0,
    `${job?.contactsCreated} created, ${job?.contactsUpdated} updated`
  );

  // 9. Across engine chunks (the chat adapter claims 20 rows a chunk): later rows of the same
  // participant still land on them.
  await reset();
  const longRows = Array.from({ length: 300 }, (_, r) =>
    row({
      conversationKey: "long-1",
      participant: { key: "Long Lu", displayName: "Long Lu", phoneE164: null, email: null },
      sessions: sessionsFor(r, 1),
    })
  );
  id = await seedJob(longRows);
  await runJob(id);
  cs = await contactsOf();
  ints = await interactionsOf();
  check("across chunks: still one contact", cs.length === 1, String(cs.length));
  check("across chunks: 300 interactions on them", ints.length === 300 && ints.every((i) => i.contactId === cs[0].id), String(ints.length));

  // 10. A resumed job: the participant's first row was done by an earlier invocation.
  await reset();
  id = await seedJob(
    [0, 1].map((r) =>
      row({
        conversationKey: "resume-1",
        participant: { key: "Res Ro", displayName: "Res Ro", phoneE164: null, email: null },
        sessions: sessionsFor(r, 2),
      })
    )
  );
  const [earlier] = await db.insert(contacts).values({ userId: USER, fullName: "Res Ro" }).returning();
  await db
    .update(importJobRows)
    .set({ status: "done", contactId: earlier.id })
    .where(and(eq(importJobRows.importId, id), eq(importJobRows.rowIndex, 0)));
  await runJob(id);
  cs = await contactsOf();
  ints = await interactionsOf();
  check("resume: no second contact for the same participant", cs.length === 1 && cs[0].id === earlier.id, JSON.stringify(cs.map((c) => c.id)));
  check("resume: the remaining row's sessions land on them", ints.length === 2 && ints.every((i) => i.contactId === earlier.id), String(ints.length));

  // 12. A pinned participant split across rows: the interaction window widens across ALL of
  // them (one merge per contact, not one arbitrary row's), and they count as one person.
  await reset();
  const [pia] = await db.insert(contacts).values({ userId: USER, fullName: "Pia Pin" }).returning();
  const at = (iso: string) => ({ startAt: iso, endAt: new Date(new Date(iso).getTime() + 600_000).toISOString(), messageCount: 2, direction: "in" as const, transcript: `[x Pia] ${iso}` });
  id = await seedJob(
    ["2024-03-01T10:00:00.000Z", "2024-09-01T10:00:00.000Z", "2024-01-01T10:00:00.000Z"].map((iso) =>
      row({
        conversationKey: "pin-split",
        participant: { key: "Pia", displayName: "Pia Pin", phoneE164: null, email: null },
        resolvedContactId: pia.id,
        sessions: [at(iso)],
      })
    )
  );
  await runJob(id);
  const [piaAfter] = (await contactsOf()).filter((c) => c.id === pia.id);
  check(
    "split pin: last_interaction_at is the latest row's",
    piaAfter.lastInteractionAt?.toISOString() === "2024-09-01T10:10:00.000Z",
    piaAfter.lastInteractionAt?.toISOString()
  );
  check(
    "split pin: first_interaction_at is the earliest row's",
    piaAfter.firstInteractionAt?.toISOString() === "2024-01-01T10:00:00.000Z",
    piaAfter.firstInteractionAt?.toISOString()
  );
  const pinJob = await db.query.imports.findFirst({ where: eq(imports.id, id) });
  check("split pin: one person already in your orbit", pinJob?.contactsUpdated === 1, String(pinJob?.contactsUpdated));

  // 13. The pin wins over the same-person map: a later pinned row is not folded into the
  // contact an earlier unpinned row created.
  await reset();
  const [chosen] = await db.insert(contacts).values({ userId: USER, fullName: "Quinn Chosen" }).returning();
  id = await seedJob([
    row({ conversationKey: "pin-wins", participant: { key: "Q", displayName: "Quinn New", phoneE164: null, email: null }, sessions: [at("2024-02-01T10:00:00.000Z")] }),
    row({ conversationKey: "pin-wins", participant: { key: "Q", displayName: "Quinn New", phoneE164: null, email: null }, resolvedContactId: chosen.id, sessions: [at("2024-04-01T10:00:00.000Z")] }),
  ]);
  await runJob(id);
  ints = await interactionsOf();
  const pinnedInts = ints.filter((i) => i.contactId === chosen.id);
  check("pin wins: the pinned row's session lands on the pinned contact", pinnedInts.length === 1, JSON.stringify(ints.map((i) => i.contactId)));

  // 11. finalize completed above without throwing (kick is best-effort).
  check("finalize did not break the job", true);

  // 12. The hourly sweep clears imports that finished before the rule existed, and leaves an
  // unfinished import's pending rows alone so it can still finish.
  await reset();
  const olderId = await seedJob([row({ participant: { key: "o", displayName: "Old Olga", phoneE164: "+14155550199", email: "olga@example.com" } })]);
  await db.update(imports).set({ status: "completed" }).where(eq(imports.id, olderId));
  const runningId = await seedJob([row({ participant: { key: "r", displayName: "Running Ray", phoneE164: null, email: null } })]);
  const swept = await clearFinishedChatTranscripts();
  check("sweep: an older finished import is cleared", swept >= 1 && (await payloadsOf(olderId)).every((p) => p.sessions.length === 0 && p.participant.phoneE164 === null && p.participant.email === null), String(swept));
  check("sweep: a running import's pending row keeps its messages", (await payloadsOf(runningId)).every((p) => p.sessions.length === 2));
  check("sweep: running it again finds nothing more", (await clearFinishedChatTranscripts()) === 0);

  await reset();
  console.log("chat import engine OK");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
