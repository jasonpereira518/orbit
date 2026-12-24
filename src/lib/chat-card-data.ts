import type { ChatRecommendation } from "@/db/schema";
import type { ChatBlocks } from "@/lib/chat-directives";
import type { ChatStep } from "@/lib/chat-stream-protocol";

/**
 * What a chat answer's cards show about each person, from the answer's own data: shared by
 * `/chat` and the ask bar. Pure, so `scripts/smoke-chat-directives.ts` can check it.
 */

type RetrievedRow = { id: string; title: string | null; company: string | null };

/** A person on a reopened chat's cards, read with the thread (`loadCardPeople`). */
export type CardPerson = { name: string; title: string | null; company: string | null; photoUrl: string | null };
export type CardPeople = Readonly<Record<string, CardPerson>>;

/**
 * Each person's title and company: retrieval's own rows when the answer has landed, the
 * blocks the server streamed before that, and on a reopened chat the contact as it is now.
 * Never the model's words.
 */
export function rolesById(retrieved: readonly RetrievedRow[] | undefined, blocks: ChatBlocks | null | undefined, saved?: CardPeople) {
  const map = new Map<string, { role: string | null; company: string | null }>();
  for (const [id, p] of Object.entries(saved ?? {})) map.set(id, { role: p.title, company: p.company });
  for (const [id, p] of Object.entries(blocks?.people ?? {})) {
    const company = p.company ?? null;
    // The server writes "title · company"; the company is drawn on its own, in its colour.
    const role = company && p.subtitle?.endsWith(` · ${company}`) ? p.subtitle.slice(0, -(company.length + 3)) : p.subtitle;
    map.set(id, { role: company && role === company ? null : role, company });
  }
  for (const c of retrieved ?? []) map.set(c.id, { role: c.title, company: c.company });
  return map;
}

/** Photos the activity steps learned, so a card shows the same face the orbit did; a reopened chat's own read first. */
export function photosById(steps: readonly ChatStep[] | undefined, saved?: CardPeople) {
  const map = new Map<string, string>();
  for (const [id, p] of Object.entries(saved ?? {})) if (p.photoUrl) map.set(id, p.photoUrl);
  for (const step of steps ?? []) {
    for (const ref of step.refs ?? []) {
      if (ref.kind === "contact" && ref.photoUrl && !map.has(ref.id)) map.set(ref.id, ref.photoUrl);
    }
  }
  return map;
}

/**
 * The people a `::people` block names: the saved recommendation once there is one (it passed
 * the server's checks), the streamed block's entry before that.
 */
export function recsForIds(
  ids: readonly string[],
  recommendations: readonly ChatRecommendation[],
  blocks: ChatBlocks | null | undefined
): ChatRecommendation[] {
  return ids.flatMap((id): ChatRecommendation[] => {
    const saved = recommendations.find((r) => r.contact_id === id);
    const person = blocks?.people[id];
    // An entry added only to hold a saved draft has no reason of its own: keep the role line.
    if (saved) return [saved.reason ? saved : { ...saved, reason: person?.subtitle ?? "" }];
    return person
      ? [{ contact_id: id, recruiter_id: null, name: person.name, reason: person.subtitle ?? "", suggested_action: "", draft_message: null }]
      : [];
  });
}
