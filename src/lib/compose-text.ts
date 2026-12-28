/**
 * The composer's text, one per tab: what a tab opens with, and what Undo steps back through.
 * Pure, so a smoke script can hold it to the one rule: typed text is never lost.
 */
import type { ComposeDraft } from "@/lib/compose-draft";

export const COMPOSE_CHANNELS = ["email", "linkedin", "sms"] as const;
export type ComposeChannel = (typeof COMPOSE_CHANNELS)[number];
/**
 * `aiBody` is Orbit's last draft of this text, after revisions; null when Orbit wrote none.
 * `aiSubject` is the subject Orbit gave it, if any: one that differs is the person's own.
 * `handed` as in `Written`. Always true or false once put away, so text kept by a version that
 * didn't know can be told apart (`@/lib/compose-draft`). `voice` is what Orbit's draft of it was
 * modelled on, for the line under it: none once the text is handed in or was emptied. `keep` marks
 * text from a chat window that may be the person's and have no other copy: the device never drops it.
 */
export type ComposeText = {
  subject: string;
  body: string;
  aiBody: string | null;
  aiSubject?: string;
  handed?: boolean;
  voice?: VoiceUsed;
  keep?: boolean;
};
/**
 * How a text that is leaving was written, for telling the person's own words from Orbit's
 * (`@/lib/own-words-store`). `aiBody` is Orbit's last draft of it, null when Orbit drafted
 * nothing. `handed`: the text came from somewhere else, so nobody can say whose words it is.
 */
export type Written = { aiBody: string | null; handed?: boolean };
/**
 * What a draft took the person's style from: their own past messages (`ids` of `interactions`;
 * `close` when every one went to somebody in their inner or middle ring), or the description
 * learned from their mail. Null for neither.
 */
export type VoiceUsed = { kind: "examples"; ids: string[]; close: boolean } | { kind: "style" } | null;
/** One of those messages as "See them" shows it. `channel` is null for one no tab writes, such as a logged text. */
export type VoiceMessage = { id: string; name: string; channel: ComposeChannel | null; month: string; text: string };
/** The longest text a report of what was used takes (`recordDraftOutcome`). */
export const USED_TEXT_MAX = 20_000;
export type ComposePeople = { to: string[]; cc: string[]; bcc: string[] };
/** Text as it is put away, on the device or set aside. `typed` is the undo step under it that outlives the window, with any under that. */
export type KeptText = ComposeText & { typed?: KeptText };
/** `people` only on text set aside from another email, which goes back to its own recipients. */
export type ComposeStep = KeptText & { people?: ComposePeople };
export type ComposeTabs = Record<ComposeChannel, { now: ComposeText; undo: ComposeStep[] }>;
/** `aiBody` is Orbit's own text when the person has changed it since. Left out, it is `body`. */
export type StoredDraft = { channel: ComposeChannel; subject?: string; body: string; aiBody?: string | null; voice?: VoiceUsed };
/** A saved person picked from the list in To, and the address they were picked by. */
export type Picked = { email: string; contactId: string };
/** What a window is writing: every tab's text, who the email is for, the open tab, and in a new message who was picked. */
export type Held = { tabs: ComposeTabs; people: ComposePeople; channel: ComposeChannel; picks: Picked[] };

const EMPTY: ComposeText = { subject: "", body: "", aiBody: null };

export const isBlankText = (t: { subject: string; body: string }) => !t.subject.trim() && !t.body.trim();
/** A subject the person wrote, which "Draft again" leaves alone. */
export const hasOwnSubject = ({ subject, aiSubject }: ComposeText) => Boolean(subject.trim()) && subject !== aiSubject;

/** Typed from scratch: Orbit drafted none of it and nothing brought it, so it can only be the person's. */
export const onlyTyped = ({ aiBody, handed }: ComposeText) => aiBody === null && !handed;
export const writtenOf = ({ aiBody, handed }: ComposeText): Written => ({ aiBody, handed: Boolean(handed) });

/** The line under a draft: what it was modelled on, and what the button that shows it says. Null for no line. */
export function voiceLine(voice: VoiceUsed | undefined): { text: string; action: "See them" | "See it" } | null {
  if (voice?.kind === "style") return { text: "Follows the writing style Orbit learned.", action: "See it" };
  if (!voice?.ids.length) return null;
  const { ids, close } = voice;
  return ids.length === 1
    ? { text: `Sounds like a message you wrote to ${close ? "someone you know well" : "someone else"}.`, action: "See it" }
    : { text: `Sounds like ${ids.length} messages you wrote to ${close ? "people you know well" : "other people"}.`, action: "See them" };
}

/** Fewest words in a part of a message for it to be a message leaving, not a name or a date. */
const PART_WORDS = 8;
/** Counted by the segmenter, because Chinese, Japanese and Thai put no spaces between words. A browser without one counts any part. */
const isLongPart = (part: string) =>
  !Intl.Segmenter ||
  Array.from(new Intl.Segmenter("en", { granularity: "word" }).segment(part)).filter((s) => s.isWordLike).length >= PART_WORDS;

/**
 * What ⌘C took from the box a text is written in, as a text that is leaving. All of it is the
 * message, the same as with a Copy button. A part can't be held against the whole draft, so
 * unless they typed it all, nobody can say whose it is. Null when there is too little to count.
 */
export function copiedFrom<T extends ComposeText>(
  text: T,
  { value, selectionStart, selectionEnd }: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd">
): T | null {
  const part = value.slice(selectionStart, selectionEnd).trim();
  if (!part) return null;
  if (part === value.trim()) return text;
  return isLongPart(part) ? { ...text, body: part, handed: !onlyTyped(text) } : null;
}

const textOf = ({ subject, body, aiBody, aiSubject, handed, voice, keep }: ComposeStep): ComposeText => ({
  subject,
  body,
  aiBody,
  ...(aiSubject && { aiSubject }),
  handed: Boolean(handed),
  ...(voice && { voice }),
  ...(keep && { keep }),
});
const peopleOf = ({ to, cc, bcc }: ComposePeople): ComposePeople => ({ to, cc, bcc });

/** In a new message, the saved person it is to: the first in To. LinkedIn and Text words are kept in their record. */
export const lenderOf = ({ picks, people }: Pick<Held, "picks" | "people">): Picked | undefined =>
  people.to.flatMap((email) => picks.find((p) => p.email === email) ?? [])[0];

/** Whose record a tab's text is kept in: a contact's id, null for the new message's own, undefined for nobody's. */
export const ownerOf = (contactId: string | null, held: Pick<Held, "picks" | "people">, channel: ComposeChannel) =>
  contactId ?? (channel === "email" ? null : lenderOf(held)?.contactId);

const hasOwnWords = (t: ComposeText) => Boolean(t.body.trim()) && t.body !== t.aiBody;

/**
 * The steps of this text that outlive the window: any marked `keep`, and the newest one the person
 * had a hand in, not one Orbit wrote and nobody touched. One where only the subject is theirs comes
 * second, as a subject must not cost them their words, and only once that subject is off the screen.
 */
function typedIn({ now, undo }: ComposeTabs[ComposeChannel]): ComposeText[] {
  const steps = undo.filter((s) => !s.people);
  const newest = steps.findLast(hasOwnWords) ?? steps.findLast((s) => hasOwnSubject(s) && s.subject !== now.subject);
  return steps.filter((s) => s === newest || s.keep);
}

/** Steps, oldest first, as one text with the others under it. None when all are blank. */
const stack = (steps: ComposeText[]): KeptText | undefined =>
  steps.reduce<KeptText | undefined>((under, s) => (isBlankText(s) ? under : { ...textOf(s), ...(under ? { typed: under } : {}) }), undefined);
/** The other way round. */
const unstack = (text: KeptText | undefined): ComposeText[] => (text ? [...unstack(text.typed), textOf(text)] : []);

/** One email, its steps oldest first, as a single step for its own people, or none when there is nothing in it. */
function asStep(steps: ComposeText[], people: ComposePeople): ComposeStep[] {
  const text = stack(steps);
  return text ? [{ ...text, people: peopleOf(people) }] : [];
}

/** The undo line once the email on screen joins those set aside. */
const setAside = ({ now, undo }: ComposeTabs["email"], people: ComposePeople) => [
  ...undo.filter((s) => s.people),
  ...asStep([...typedIn({ now, undo }), now], people),
];

export function openTabs({
  channel,
  unsent,
  own,
  stored,
  draft,
  storedWins,
}: {
  channel: ComposeChannel;
  unsent: ComposeDraft | null;
  /** Content the opener brings itself: Edit, a recap, Cosmo (empty text). Always email. */
  own?: { subject: string; body: string } | null;
  stored?: StoredDraft | null;
  draft: boolean;
  /** `stored` can be changed where it came from, so it is newer than what the device kept of it. */
  storedWins?: boolean;
}): { tabs: ComposeTabs; picks: Picked[]; startedEarlier: boolean; shouldDraft: boolean } {
  // Content of its own is a new message to someone else, so the words it borrowed go back.
  const picks = !own && unsent?.lender ? [unsent.lender] : [];
  const tab = (c: ComposeChannel): ComposeTabs[ComposeChannel] => {
    const returned = own && unsent?.lender && c !== "email";
    const { typed, ...now }: KeptText = (!returned && unsent?.tabs[c]) || EMPTY;
    return { now, undo: unstack(typed) };
  };
  const tabs: ComposeTabs = { email: tab("email"), linkedin: tab("linkedin"), sms: tab("sms") };
  const { email } = tabs;
  // Below this email's own step, which Undo reaches first.
  email.undo.unshift(...(unsent?.earlier ?? []).flatMap((e) => asStep(unstack(e), e)));

  if (own) {
    // The same content again is the same email: kept aside, it would return after being sent.
    const other = (t: ComposeText) => t.subject !== own.subject || t.body !== own.body;
    email.undo = unsent ? setAside(email, unsent).flatMap((s) => asStep(unstack(s).filter(other), s.people!)) : [];
    email.now = { subject: own.subject, body: own.body, aiBody: null, handed: true };
    return { tabs, picks, startedEarlier: false, shouldDraft: false };
  }
  const offered = stored?.channel === channel ? stored : null;
  const { now, undo } = tabs[channel];
  const isOffered = (t: ComposeText) => offered?.body.trim() === t.body.trim() && (offered.subject ?? now.subject) === t.subject;
  if (!isBlankText(now)) {
    if (!storedWins || !offered || isOffered(now)) return { tabs, picks, startedEarlier: !storedWins && (draft || Boolean(offered)), shouldDraft: false };
    // Opened over, so none of it may go, but a second copy of the text on top would add a step each time.
    tabs[channel].undo = undo.filter((s) => s.people || !isOffered(s)).concat(now).map((s) => (s.people ? s : { ...s, keep: true }));
  }
  if (offered) {
    // Newer text that comes without a subject keeps the one written here.
    const had = storedWins ? now : EMPTY;
    const { subject = had.subject, body, aiBody = body, voice } = offered;
    tabs[channel].now = { subject, body, aiBody, aiSubject: offered.subject ?? had.aiSubject, voice, keep: storedWins };
  }
  return { tabs, picks, startedEarlier: false, shouldDraft: draft && !offered };
}

/**
 * `handed` in a patch marks the text for good: typing on afterwards doesn't make it the person's.
 * What is typed into an emptied box was modelled on nothing.
 */
export function typeText(
  tabs: ComposeTabs,
  channel: ComposeChannel,
  patch: { subject?: string; body?: string; handed?: boolean }
): ComposeTabs {
  const { now } = tabs[channel];
  const handed = now.handed || patch.handed;
  const voice = handed || !(patch.body ?? now.body).trim() ? undefined : now.voice;
  return { ...tabs, [channel]: { ...tabs[channel], now: { ...now, ...patch, handed, voice } } };
}

/** A draft or a revision: what was on screen becomes one undo step. The new text is Orbit's, so it is not `handed`. */
export function replaceText(
  tabs: ComposeTabs,
  channel: ComposeChannel,
  next: { subject?: string; body: string; voice?: VoiceUsed }
): ComposeTabs {
  const { now, undo } = tabs[channel];
  const subject = next.subject ?? now.subject;
  return {
    ...tabs,
    [channel]: {
      // A subject handed back as it was is still whoever's it was.
      now: { subject, body: next.body, aiBody: next.body, aiSubject: subject === now.subject ? now.aiSubject : subject, voice: next.voice },
      undo: [...undo, now],
    },
  };
}

/**
 * `current`: who the text on screen is for, so it can be set aside when Undo steps to another email.
 * `fixed` as for `canUndo`: what Undo steps to there is told to the answer, over the copy it had. So
 * text the person had a hand in goes back under this one's other steps, and Undo comes round to it.
 */
export function undoText(
  tabs: ComposeTabs,
  channel: ComposeChannel,
  current?: ComposePeople,
  fixed = false
): { tabs: ComposeTabs; people: ComposePeople | null } {
  const { now, undo } = tabs[channel];
  const step = undo.at(-1);
  if (!step) return { tabs, people: null };
  const rest = undo.slice(0, -1);
  // Another email, not an earlier version of this one: this one takes its place in the line.
  if (step.people && current && !isBlankText(now)) rest.unshift({ ...textOf(now), people: peopleOf(current) });
  const theirs = now.keep || hasOwnWords(now) || (hasOwnSubject(now) && now.subject !== step.subject);
  if (fixed && !step.people && theirs && !isBlankText(now)) rest.splice(rest.findLastIndex((s) => s.people) + 1, 0, { ...textOf(now), keep: true });
  rest.push(...unstack(step.typed));
  return {
    tabs: { ...tabs, [channel]: { now: textOf(step), undo: rest } },
    people: step.people ?? null,
  };
}

/** `fixed`: a window that writes to one person only, which can't step to an email set aside for its own people. */
export const canUndo = ({ undo }: ComposeTabs[ComposeChannel], fixed: boolean) => undo.length > 0 && !(fixed && undo.at(-1)!.people);

/**
 * `held` as a window that writes to `people` only may hold it. An email for anyone else, which an
 * Undo on another window's toast can bring, is set aside with its own people and doesn't show.
 */
export function holdTo(people: ComposePeople, held: Held): Held {
  if (JSON.stringify(peopleOf(held.people)) === JSON.stringify(peopleOf(people))) return held;
  return { ...held, people, tabs: { ...held.tabs, email: { now: EMPTY, undo: setAside(held.tabs.email, held.people) } } };
}

/** Undo of a send, or of "Marked as sent": that message is unsent text again, and so is anything written since. */
export function putBack(
  { tabs, people }: { tabs: ComposeTabs; people: ComposePeople },
  channel: ComposeChannel,
  sent: ComposeText & { people: ComposePeople }
): { tabs: ComposeTabs; people: ComposePeople } {
  const { now, undo } = tabs[channel];
  const put = (tab: ComposeTabs[ComposeChannel]) => ({ ...tabs, [channel]: tab });
  if (isBlankText(now)) {
    if (channel !== "email") return { tabs: put({ now: textOf(sent), undo }), people };
    return { tabs: put({ now: textOf(sent), undo: setAside(tabs.email, people) }), people: peopleOf(sent.people) };
  }
  if (channel !== "email") {
    // These tabs set nothing aside, so the two share the box. Undo leaves the newer one alone.
    // `aiBody` stays the newer one's, which can't vouch for both. Nor can either one's `voice`.
    const handed = !onlyTyped(sent) || !onlyTyped(now);
    return { tabs: put({ now: { ...now, body: `${sent.body}\n\n${now.body}`, handed, voice: undefined }, undo: [...undo, now] }), people };
  }
  // Under this email's own steps, so Undo still walks back through those first.
  const at = undo.findLastIndex((s) => s.people) + 1;
  return { tabs: put({ now, undo: undo.toSpliced(at, 0, { ...textOf(sent), people: peopleOf(sent.people) }) }), people };
}

/** After a send: empties that tab, and keeps text set aside from another email. */
export function clearTab(tabs: ComposeTabs, channel: ComposeChannel): ComposeTabs {
  return { ...tabs, [channel]: { now: EMPTY, undo: tabs[channel].undo.filter((s) => s.people) } };
}

/** `lender`: in a new message, whose LinkedIn and Text words these are. Only the way back to them is kept here. */
export function toStored(tabs: ComposeTabs, people: ComposePeople, channel: ComposeChannel, lender?: Picked): ComposeDraft {
  const kept: ComposeDraft["tabs"] = {};
  for (const c of COMPOSE_CHANNELS) {
    const { now } = tabs[c];
    const typed = stack(typedIn(tabs[c]));
    if (typed || !isBlankText(now)) kept[c] = { ...textOf(now), ...(typed ? { typed } : {}) };
  }
  const back = kept.linkedin || kept.sms ? lender : undefined;
  if (lender) {
    delete kept.linkedin;
    delete kept.sms;
  }
  // Oldest first. An empty email tab hands its slot to the newest text set aside from another one,
  // unless that would cost the way back.
  const aside = tabs.email.undo.filter((s) => s.people);
  let to = people;
  if (!kept.email && aside.length && !back) {
    const { people: theirs, ...text } = aside.pop()!;
    kept.email = text;
    to = theirs!;
  }
  return {
    ...peopleOf(to),
    channel,
    tabs: kept,
    ...(aside.length ? { earlier: aside.map(({ people: theirs, ...text }) => ({ ...text, ...theirs! })) } : {}),
    ...(back ? { lender: back } : {}),
  };
}
