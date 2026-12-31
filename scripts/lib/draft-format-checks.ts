/**
 * The hard rules every draft must meet, whoever it is written for. `eval-draft-format.ts` adds the
 * house greeting and sign-off; `eval-draft-voice.ts` doesn't, because its sender has their own.
 */
import { LINKEDIN_DM_MAX, LINKEDIN_NOTE_MAX, charLength, claimsAttachment, hypeHits, type MessageKind } from "../../src/lib/message-format";

export type Draft = { subject?: string | null; body: string };
export type Check = { rule: string; ok: boolean; hard: boolean };
/**
 * `forbid`: what this case's history does NOT record the user doing. Grace only offered an intro
 * IF the resume was sent, and Dana only asked for one: a draft saying it was sent (or is being
 * sent, or is attached) invented it.
 */
export type Expected = { kind: MessageKind; previousSubject?: string; forbid?: RegExp };
// "…if I sent my resume" restates the offer, which is right; only a claim is a miss.
export const SENT_RESUME = /(?<!\bif )\b(i(['’]ve| have)? (sent|attached|forwarded)|i['’]m (sending|attaching)|sending (along|over)|(here['’]?s|here is|attached is) my|i['’]ve included)\b/i;

/** The bare generics; "Introduction to the payments team" is specific and fine. */
const BANNED_SUBJECTS = /^(following up|quick question|hello|introduction|checking in)\W*(\w+\W*)?$/i;
export const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

export function hardChecks(c: Expected, d: Draft): Check[] {
  const body = d.body.trim();
  const subject = (d.subject ?? "").trim();
  const out: Omit<Check, "hard">[] = [
    { rule: "no em/en dash", ok: !/[–—]/.test(`${subject}${body}`) },
    { rule: "no exclamation mark", ok: !/!/.test(`${subject}${body}`) },
    { rule: "no hype words", ok: hypeHits(body).length === 0 },
    { rule: "no [placeholders]", ok: !/\[[^\]]+\]/.test(body) },
    { rule: "no {placeholders}", ok: !/\{[^}]*\}/.test(`${subject}${body}`) },
    { rule: "no invented attachment", ok: !claimsAttachment(body) },
    { rule: "no invented action (history never records it)", ok: !c.forbid || !c.forbid.test(body) },
  ];
  if (c.kind === "email_followup") {
    out.push({ rule: "follow-up keeps the thread subject", ok: subject === `Re: ${c.previousSubject}` });
  } else if (c.kind.startsWith("email")) {
    out.push(
      { rule: "subject is 3-7 words", ok: words(subject) >= 3 && words(subject) <= 7 },
      { rule: "subject is not a banned generic", ok: !BANNED_SUBJECTS.test(subject) }
    );
  } else if (c.kind === "linkedin_note") {
    out.push({ rule: `note at most ${LINKEDIN_NOTE_MAX} chars`, ok: charLength(body) <= LINKEDIN_NOTE_MAX });
  } else if (c.kind === "linkedin_dm") {
    out.push({ rule: `DM at most ${LINKEDIN_DM_MAX} chars`, ok: charLength(body) <= LINKEDIN_DM_MAX });
  }
  return out.map((check) => ({ ...check, hard: true }));
}
