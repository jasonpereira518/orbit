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
  const earlier = unsent?.earlier;
  if (earlier) email.undo.push({ ...textOf(earlier), people: peopleOf(earlier) });

  if (own) {
    if (unsent && !isBlankText(email.now)) email.undo.push({ ...email.now, people: peopleOf(unsent) });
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

export function undoText(tabs: ComposeTabs, channel: ComposeChannel): { tabs: ComposeTabs; people: ComposePeople | null } {
  const { undo } = tabs[channel];
  const step = undo.at(-1);
  if (!step) return { tabs, people: null };
  return {
    tabs: { ...tabs, [channel]: { now: textOf(step), undo: undo.slice(0, -1) } },
    people: step.people ?? null,
  };
}

/** After a send: empties that tab, and keeps text set aside from another email. */
export function clearTab(tabs: ComposeTabs, channel: ComposeChannel): ComposeTabs {
  return { ...tabs, [channel]: { now: EMPTY, undo: tabs[channel].undo.filter((s) => s.people) } };
}

export function toStored(tabs: ComposeTabs, people: ComposePeople, channel: ComposeChannel): ComposeDraft {
  const kept: ComposeDraft["tabs"] = {};
  for (const c of COMPOSE_CHANNELS) if (!isBlankText(tabs[c].now)) kept[c] = tabs[c].now;
  // Newest first. An empty email tab hands its slot to the text set aside from another one.
  // ponytail: storage holds one `earlier`, so a second opener's content over a draft that already
  // had one keeps only the newer; make `earlier` a list if that turns out to happen.
  const aside = tabs.email.undo.filter((s) => s.people).reverse();
  let to = people;
  if (!kept.email && aside.length) {
    const step = aside.shift()!;
    kept.email = textOf(step);
    to = step.people!;
  }
  const [earlier] = aside;
  return {
    ...peopleOf(to),
    channel,
    tabs: kept,
    ...(earlier ? { earlier: { ...textOf(earlier), ...earlier.people! } } : {}),
  };
}
