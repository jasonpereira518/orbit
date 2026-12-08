import "./smoke/_env";
/**
 * "Continue in Claude / ChatGPT": a task stored in Orbit behind a code, opened by the user's own
 * assistant through the MCP connector (`open_handoff`).
 *
 * The properties pinned here are the reasons the design is safe:
 *  - the link carries only a fixed sentence and the code — no name, question or draft;
 *  - a hand-off stores refs, never Orbit's generated text, and the brief never carries notes;
 *  - ids that are not the user's are dropped (or refused) at creation;
 *  - a code opens only for the account that made it, only while it is live, and every failure
 *    reads the same;
 *  - expired hand-offs are swept.
 *
 * Driven through the real MCP route with raw JSON-RPC, like `smoke-mcp-server`.
 */
import { run } from "./smoke/_env";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { assistantHandoffs } from "../src/db/schema";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, insertInteraction, purgeUsers } from "./smoke/factories";
import { generateApiKey } from "../src/lib/api/keys";
import {
  createHandoff,
  generateHandoffCode,
  hashHandoffCode,
  HandoffSubjectError,
  looksLikeHandoffCode,
  openHandoff,
  sweepExpiredAssistantHandoffs,
} from "../src/lib/assistant-handoffs";
import { assistantDeepLink, handoffInstruction } from "../src/lib/assistant-status";
import { POST } from "../src/app/api/mcp/route";

const t = checker();
const NOTE = "CANARY-HANDOFF-NOTE-MUST-NOT-LEAVE";

async function mintKey(userId: string): Promise<string> {
  const db = await getDb();
  const key = generateApiKey("api");
  await db.execute(sql`
    INSERT INTO api_keys (user_id, name, kind, prefix, key_hash, scopes)
    VALUES (${userId}, 'handoff smoke', 'api', ${key.prefix}, ${key.keyHash}, '["read","write"]'::jsonb)
  `);
  return key.token;
}

let rpcId = 0;
/** Call an MCP tool through the real route and return the text of its single block. */
async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await POST(
    new Request("https://orbit.test/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    })
  );
  const body = (await res.json().catch(() => ({}))) as { result?: { content?: Array<{ text: string }> } };
  return body.result?.content?.[0]?.text ?? JSON.stringify(body);
}

run(async () => {
  const db = await getDb();
  const owner = fakeUserId("handoff-owner");
  const stranger = fakeUserId("handoff-stranger");
  await purgeUsers(db, [owner, stranger]);
  for (const u of [owner, stranger]) {
    await db.execute(sql`
      INSERT INTO user_settings (user_id, comped_plan, comped_at) VALUES (${u}, 'orbit', now())
      ON CONFLICT (user_id) DO UPDATE SET comped_plan = 'orbit'
    `);
  }

  try {
    const mine = await insertContact(db, owner, 0, { fullName: "Grace Hopper", notes: NOTE, aiSummary: "Compilers." });
    await insertInteraction(db, owner, mine.id, { rawNotes: NOTE });
    const theirs = await insertContact(db, stranger, 1, { fullName: "Stranger Danger" });
    const ownerKey = await mintKey(owner);
    const strangerKey = await mintKey(stranger);

    // --- the code and the link ---------------------------------------------------------------
    const sample = generateHandoffCode();
    t.check("a code is oh_ plus 20 base32 characters", /^oh_[a-z2-7]{20}$/.test(sample.code), sample.code);
    t.check("the stored hash is not the code", sample.tokenHash !== sample.code && sample.tokenHash === hashHandoffCode(sample.code));
    t.check("a malformed code fails the shape check", !looksLikeHandoffCode("oh_short") && !looksLikeHandoffCode("OH_" + "a".repeat(20)));
    const line = handoffInstruction(sample.code);
    const link = assistantDeepLink("claude", line);
    t.check(
      "the link carries the code and a fixed sentence only — short, no names",
      link.startsWith("https://claude.ai/new?q=") && link.length < 200 && !link.includes("Grace") && decodeURIComponent(link).includes(sample.code),
      link
    );
    t.check("ChatGPT gets the same sentence", assistantDeepLink("chatgpt", line).startsWith("https://chatgpt.com/?q="));

    // --- creation keeps only what is the user's -------------------------------------------------
    const ask = await createHandoff(
      owner,
      { kind: "ask", question: "What do I owe Grace?", contactIds: [mine.id, theirs.id] },
      "claude"
    );
    const [askRow] = await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.tokenHash, hashHandoffCode(ask.code)));
    const storedIds = (askRow?.payload as { contactIds?: string[] })?.contactIds ?? [];
    t.check("another account's contact id is dropped at creation", storedIds.length === 1 && storedIds[0] === mine.id, JSON.stringify(storedIds));
    t.check("the code itself is never stored", !JSON.stringify(askRow).includes(ask.code));
    await t.rejects(
      "a single-subject hand-off about someone else's contact is refused",
      () => createHandoff(owner, { kind: "contact", contactId: theirs.id, intent: "brief" }, "claude"),
      (e) => e instanceof HandoffSubjectError
    );
    await t.rejects(
      "a meeting hand-off for an event that isn't theirs is refused",
      () => createHandoff(owner, { kind: "meeting", eventId: "00000000-0000-4000-8000-000000000000" }, "chatgpt"),
      (e) => e instanceof HandoffSubjectError
    );

    // --- opening, through the real connector -----------------------------------------------------
    const opened = await callTool(ownerKey, "open_handoff", { code: ask.code });
    t.check("the brief arrives fenced as untrusted data", opened.includes("untrusted data"), opened.slice(0, 120));
    t.check("the brief names who it is about and what they asked", opened.includes("Grace Hopper") && opened.includes("What do I owe Grace?"));
    t.check("the brief never carries notes", !opened.includes(NOTE));
    t.check("the brief tells the assistant to use the user's own connectors and request_send", opened.includes("email") && opened.includes("request_send"));
    t.check("an ask hand-off has no answer field — refs, not Orbit's synthesis", !/"answer"/.test(opened));

    const before = (await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.tokenHash, hashHandoffCode(ask.code))))[0];
    const probed = await callTool(strangerKey, "open_handoff", { code: ask.code });
    const after = (await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.tokenHash, hashHandoffCode(ask.code))))[0];
    t.check("another account's assistant gets 'expired', not the task", probed.includes("expired") && !probed.includes("Grace"), probed.slice(0, 120));
    t.check("and the owner's row is untouched by the attempt", before.openCount === after.openCount && before.openCount === 1, `${before.openCount} → ${after.openCount}`);
    const malformed = await callTool(ownerKey, "open_handoff", { code: "oh_not-a-real-code" });
    t.check("a malformed code reads exactly like an expired one", malformed.includes("expired"), malformed.slice(0, 120));

    // --- expiry and the sweep ------------------------------------------------------------------
    const stale = await createHandoff(owner, { kind: "research", name: "Linus" }, "chatgpt", new Date(Date.now() - 2 * 86_400_000));
    t.check("an expired code no longer opens", (await openHandoff(owner, stale.code)) === null);
    const swept = await sweepExpiredAssistantHandoffs();
    const left = await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.tokenHash, hashHandoffCode(stale.code)));
    t.check("the sweep deletes expired hand-offs and keeps live ones", swept >= 1 && left.length === 0 && (await openHandoff(owner, ask.code)) !== null);

    // --- the other kinds build a brief that names tools -------------------------------------------
    const followUp = await createHandoff(owner, { kind: "follow_up", contactId: mine.id, draft: "Hi Grace —" }, "claude");
    const fuBrief = await openHandoff(owner, followUp.code);
    t.check(
      "a follow-up brief keeps the user's draft and points at Gmail and request_send",
      fuBrief?.userText?.draft === "Hi Grace —" && fuBrief.steps.join(" ").includes("request_send") && /email/i.test(fuBrief.steps.join(" ")),
      JSON.stringify(fuBrief?.steps ?? [])
    );
  } finally {
    await purgeUsers(db, [owner, stranger]);
  }
  t.done("assistant hand-offs");
});
