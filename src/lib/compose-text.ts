/**
 * The composer's text, one per tab: what a tab opens with, and what Undo steps back through.
 * Pure, so a smoke script can hold it to the one rule: typed text is never lost.
 */
import type { ComposeDraft } from "@/lib/compose-draft";

export const COMPOSE_CHANNELS = ["email", "linkedin", "sms"] as const;
export type ComposeChannel = (typeof COMPOSE_CHANNELS)[number];
/** `aiBody` is Orbit's last draft of this text, after revisions; null when Orbit wrote none. */
export type ComposeText = { subject: string; body: string; aiBody: string | null };
export type ComposePeople = { to: string[]; cc: string[]; bcc: string[] };
/** `people` only on text set aside from another email, which goes back to its own recipients. */
export type ComposeStep = ComposeText & { people?: ComposePeople };
export type ComposeTabs = Record<ComposeChannel, { now: ComposeText; undo: ComposeStep[] }>;
export type StoredDraft = { channel: ComposeChannel; subject?: string; body: string };

const EMPTY: ComposeText = { subject: "", body: "", aiBody: null };

export const isBlankText = (t: { subject: string; body: string }) => !t.subject.trim() && !t.body.trim();

const textOf = ({ subject, body, aiBody }: ComposeStep): ComposeText => ({ subject, body, aiBody });
const peopleOf = ({ to, cc, bcc }: ComposePeople): ComposePeople => ({ to, cc, bcc });

export function openTabs({
  channel,
  unsent,
  own,
  stored,
  draft,
}: {
  channel: ComposeChannel;
  unsent: ComposeDraft | null;
  /** Content the opener brings itself: Edit, a recap, Cosmo (empty text). Always email. */
  own?: { subject: string; body: string } | null;
  stored?: StoredDraft | null;
  draft: boolean;
}): { tabs: ComposeTabs; startedEarlier: boolean; shouldDraft: boolean } {
  const tab = (c: ComposeChannel): ComposeTabs[ComposeChannel] => ({ now: unsent?.tabs[c] ?? EMPTY, undo: [] });
  const tabs: ComposeTabs = { email: tab("email"), linkedin: tab("linkedin"), sms: tab("sms") };
  const { email } = tabs;
  for (const e of unsent?.earlier ?? []) email.undo.push({ ...textOf(e), people: peopleOf(e) });

  if (own) {
    if (unsent && !isBlankText(email.now)) email.undo.push({ ...email.now, people: peopleOf(unsent) });
    // The same content again is the same email: kept aside, it would return after being sent.
    email.undo = email.undo.filter((s) => s.subject !== own.subject || s.body !== own.body);
    email.now = { subject: own.subject, body: own.body, aiBody: null };
    return { tabs, startedEarlier: false, shouldDraft: false };
  }
  const offered = stored?.channel === channel ? stored : null;
  if (!isBlankText(tabs[channel].now)) {
    return { tabs, startedEarlier: draft || Boolean(offered), shouldDraft: false };
  }
  if (offered) tabs[channel].now = { subject: offered.subject ?? "", body: offered.body, aiBody: offered.body };
  return { tabs, startedEarlier: false, shouldDraft: draft && !offered };
}

export function typeText(tabs: ComposeTabs, channel: ComposeChannel, patch: { subject?: string; body?: string }): ComposeTabs {
  return { ...tabs, [channel]: { ...tabs[channel], now: { ...tabs[channel].now, ...patch } } };
}

/** A draft or a revision: what was on screen becomes one undo step. */
export function replaceText(tabs: ComposeTabs, channel: ComposeChannel, next: { subject?: string; body: string }): ComposeTabs {
  const { now, undo } = tabs[channel];
  return {
    ...tabs,
    [channel]: {
      now: { subject: next.subject ?? now.subject, body: next.body, aiBody: next.body },
      undo: [...undo, now],
    },
  };
}

/** `current`: who the text on screen is for, so it can be set aside when Undo steps to another email. */
export function undoText(
  tabs: ComposeTabs,
  channel: ComposeChannel,
  current?: ComposePeople
): { tabs: ComposeTabs; people: ComposePeople | null } {
  const { now, undo } = tabs[channel];
  const step = undo.at(-1);
  if (!step) return { tabs, people: null };
  const rest = undo.slice(0, -1);
  // Another email, not an earlier version of this one: this one takes its place in the line.
  if (step.people && current && !isBlankText(now)) rest.unshift({ ...now, people: peopleOf(current) });
  return {
    tabs: { ...tabs, [channel]: { now: textOf(step), undo: rest } },
    people: step.people ?? null,
  };
}

/** Undo of a send, or of "Marked as sent": that message is unsent text again, and so is anything written since. */
export function putBack(
  { tabs, people }: { tabs: ComposeTabs; people: ComposePeople },
  channel: ComposeChannel,
  sent: ComposeText & { people: ComposePeople }
): { tabs: ComposeTabs; people: ComposePeople } {
  const { now, undo } = tabs[channel];
  const put = (tab: ComposeTabs[ComposeChannel]) => ({ ...tabs, [channel]: tab });
  if (isBlankText(now)) return { tabs: put({ now: textOf(sent), undo }), people: channel === "email" ? peopleOf(sent.people) : people };
  if (channel !== "email") {
    // These tabs set nothing aside, so the two share the box. Undo leaves the newer one alone.
    return { tabs: put({ now: { ...now, body: `${sent.body}\n\n${now.body}` }, undo: [...undo, now] }), people };
  }
  // Under this email's own steps, so Undo still walks back through those first.
  const at = undo.findLastIndex((s) => s.people) + 1;
  return { tabs: put({ now, undo: undo.toSpliced(at, 0, { ...textOf(sent), people: peopleOf(sent.people) }) }), people };
}

/** After a send: empties that tab, and keeps text set aside from another email. */
export function clearTab(tabs: ComposeTabs, channel: ComposeChannel): ComposeTabs {
  return { ...tabs, [channel]: { now: EMPTY, undo: tabs[channel].undo.filter((s) => s.people) } };
}

export function toStored(tabs: ComposeTabs, people: ComposePeople, channel: ComposeChannel): ComposeDraft {
  const kept: ComposeDraft["tabs"] = {};
  for (const c of COMPOSE_CHANNELS) if (!isBlankText(tabs[c].now)) kept[c] = tabs[c].now;
  // Oldest first. An empty email tab hands its slot to the newest text set aside from another one.
  const aside = tabs.email.undo.filter((s) => s.people);
  let to = people;
  if (!kept.email && aside.length) {
    const step = aside.pop()!;
    kept.email = textOf(step);
    to = step.people!;
  }
  return {
    ...peopleOf(to),
    channel,
    tabs: kept,
    ...(aside.length ? { earlier: aside.map((s) => ({ ...textOf(s), ...s.people! })) } : {}),
  };
}
