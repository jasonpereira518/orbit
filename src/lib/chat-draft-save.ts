import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, contacts, type ChatRecommendation } from "@/db/schema";
import { DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import { draftBlocksIn, replaceDraftBlock } from "@/lib/chat-draft-block";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import { SCOPE_KINDS, type ProposalScope } from "@/lib/tools/chat-write-kit";

/**
 * Keep the draft a person is working on, on the answer it belongs to, so it survives a reload.
 *
 * It is stored as `edited_draft` on that person's entry in the message's `recommendations`.
 * A person the answer only placed inline has no entry yet, so one is added for them: the
 * card already looks its entry up by contact id, and the grid leaves inline people out.
 *
 * The write is guarded by the JSON the read just saw, like a proposed action's (see
 * `claim` in `@/actions/chat-actions`): two tabs saving at once cannot interleave into a
 * corrupt array. The loser returns false and its text stays in its own tab.
 */
export async function saveDraftEdit(
  userId: string,
  messageId: string,
  contactId: string,
  text: string
): Promise<boolean> {
  const draft = text.slice(0, DRAFT_MAX_CHARS);
  const db = await getDb();
  const row = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId), eq(chatMessages.role, "assistant")),
    columns: { recommendations: true },
  });
  if (!row) return false;
  const recs: ChatRecommendation[] = row.recommendations ?? [];
  const index = recs.findIndex((r) => r.contact_id === contactId);
  const next = recs.slice();
  if (index >= 0) {
    next[index] = { ...recs[index], edited_draft: draft.trim() ? draft : null };
  } else {
    if (!draft.trim()) return true;
    // Only one of this person's own contacts can be added to their answer.
    const contact = await db.query.contacts.findFirst({
      where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
      columns: { fullName: true },
    });
    if (!contact) return false;
    next.push({
      contact_id: contactId,
      recruiter_id: null,
      name: contact.fullName,
      reason: "",
      suggested_action: "",
      draft_message: null,
      edited_draft: draft,
    });
  }
  const before = JSON.stringify(recs);
  const updated = await db
    .update(chatMessages)
    .set({ recommendations: next })
    .where(
      and(
        eq(chatMessages.id, messageId),
        eq(chatMessages.userId, userId),
        row.recommendations === null
          ? sql`${chatMessages.recommendations} IS NULL`
          : sql`${chatMessages.recommendations} = ${before}::jsonb`
      )
    )
    .returning(); // bare: a field selector breaks over the Db union
  return updated.length > 0;
}

/**
 * Keep an edit to a draft block written in the answer's text (`@/lib/chat-draft-block`): the
 * `index`th block's subject and body are rewritten in the saved answer, so a reload and the
 * next turn both read the edited words. No model call — it is a text rewrite.
 *
 * Guarded by the content the read just saw, like `saveDraftEdit`: two tabs saving at once
 * cannot interleave; the loser returns `saved: false` and its text stays in its own tab.
 * Returns what was stored (cleaned, capped) so the editor can show exactly that.
 */
export async function saveDraftBlockEdit(
  userId: string,
  messageId: string,
  index: number,
  edit: { subject?: unknown; body: unknown }
): Promise<{ saved: boolean; subject?: string; body?: string }> {
  if (!Number.isInteger(index) || index < 0) return { saved: false };
  const db = await getDb();
  const row = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId), eq(chatMessages.role, "assistant")),
    columns: { content: true },
  });
  if (!row?.content) return { saved: false };
  const next = replaceDraftBlock(row.content, index, edit);
  if (next === null) return { saved: false };
  const after = draftBlocksIn(next)[index];
  if (next !== row.content) {
    const updated = await db
      .update(chatMessages)
      .set({ content: next })
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId), eq(chatMessages.content, row.content)))
      .returning(); // bare: a field selector breaks over the Db union
    if (updated.length === 0) return { saved: false };
  }
  return { saved: true, subject: after.subject, body: after.body };
}

/**
 * Keep an edit to an email chat proposed (`draft_email`), on the card that proposed it: the
 * stored input is what a reload, a spoken "send it" and the card's own sentence all read. Only
 * while it is still waiting, and only text the tool itself would take (`parseWriteInput`), so
 * nothing is stored cut short.
 *
 * Guarded like a proposed action's claim, so a save that meets a commit is refused, not merged.
 */
export async function saveProposedEmailEdit(
  userId: string,
  messageId: string,
  actionId: string,
  edit: { subject?: string; body: string }
): Promise<{ saved: false } | { saved: true; action: StoredProposedAction }> {
  if (!edit.body.trim()) return { saved: false };
  // Loaded on demand: the ask bar puts this module in every page's server-action graph, and the
  // catalog of chat writes is heavy.
  const { chatWriteNamed, parseWriteInput } = await import("@/lib/tools/chat-writes");
  const db = await getDb();
  const row = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId), eq(chatMessages.role, "assistant")),
    columns: { proposedActions: true },
  });
  const actions = row?.proposedActions ?? [];
  const index = actions.findIndex((a) => a.id === actionId);
  const current = actions[index];
  const write = chatWriteNamed("draft_email");
  if (!write || current?.args.tool !== write.name || current.status !== "proposed") return { saved: false };

  // The tool takes no blank subject. Left out, a cleared one doesn't come back as the first proposed.
  const { subject: _proposed, ...rest } = current.args.input;
  const input = parseWriteInput(write, { ...rest, body: edit.body, ...(edit.subject?.trim() && { subject: edit.subject }) });
  if (!input) return { saved: false };
  const contact = await db.query.contacts.findFirst({
    where: and(eq(contacts.id, input.contactId as string), eq(contacts.userId, userId)),
    columns: { id: true, fullName: true },
  });
  const scope = {
    ...Object.fromEntries(SCOPE_KINDS.map((kind) => [kind, new Map()])),
    contacts: new Map(contact ? [[contact.id, contact.fullName]] : []),
  } as unknown as ProposalScope;
  const action: StoredProposedAction = {
    ...current,
    args: { ...current.args, input },
    preview: write.preview(input, scope),
    edited: true,
  };

  const updated = await db
    .update(chatMessages)
    .set({ proposedActions: actions.with(index, action) })
    .where(
      and(
        eq(chatMessages.id, messageId),
        eq(chatMessages.userId, userId),
        sql`${chatMessages.proposedActions} = ${JSON.stringify(actions)}::jsonb`
      )
    )
    .returning(); // bare: a field selector breaks over the Db union
  return updated.length ? { saved: true, action } : { saved: false };
}
