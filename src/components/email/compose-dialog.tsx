"use client";

import { ChevronDown, Copy, ExternalLink, Loader2, Paperclip, Sparkles } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { draftComposeWithAi, getComposeContextAction, searchRecipientsAction, sendComposedEmail } from "@/actions/email-compose";
import { completeFollowUpWithTouch, undoFollowUpTouchAction } from "@/actions/reminders";
import { recordDraftOutcome } from "@/actions/settings";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { AttachmentList } from "@/components/email/attachment-list";
import { ComposeRevise } from "@/components/email/compose-revise";
import { ComposeVoice } from "@/components/email/compose-voice";
import { RecipientField } from "@/components/email/recipient-field";
import { ReplyPicker } from "@/components/email/reply-picker";
import { SchedulePicker } from "@/components/email/schedule-menu";
import { SendMenu } from "@/components/email/send-menu";
import { showUndoSendToast } from "@/components/email/undo-send-toast";
import { useComposeAttachments } from "@/components/email/use-compose-attachments";
import { DraftLinkWarning } from "@/components/follow-up/draft-link-warning";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { aiDenialFromMessage } from "@/lib/ai-access-copy";
import { noteStatus } from "@/lib/chat-draft-block";
import { DEFAULT_SEND_SUBJECT } from "@/lib/chat-send";
import { copyText } from "@/lib/clipboard";
import {
  aboutPayload,
  asksIfSent,
  CHANNEL_LABEL,
  channelLimit,
  channelsFor,
  missingDetail,
  offeredChannel,
  onlyCopies,
  openingChannel,
  reaches,
  type About,
} from "@/lib/compose-channels";
import { keepHeld, readUnsent, recordOf } from "@/lib/compose-draft";
import type { ComposeRequest } from "@/lib/compose-events";
import {
  canUndo,
  clearTab,
  COMPOSE_CHANNELS,
  copiedFrom,
  hasOwnSubject,
  holdTo,
  isBlankText,
  lenderOf,
  onlyTyped,
  openTabs,
  ownerOf,
  putBack,
  replaceText,
  typeText,
  undoText,
  USED_TEXT_MAX,
  writtenOf,
  type ComposeChannel,
  type ComposePeople,
  type ComposeText,
  type Held,
  type VoiceUsed,
} from "@/lib/compose-text";
import type { ComposeContext, ComposeRecipient } from "@/lib/email/compose";
import { replySubject } from "@/lib/email/reply-subject";
import { formatScheduled } from "@/lib/email/schedule-presets";
import { pickSendChoice, SEND_CHOICE_KEY, sendRows, windowLink, type SendRow } from "@/lib/email/send-choices";
import type { MailboxId } from "@/lib/email/sender";
import { stripSignature } from "@/lib/email/signature";
import { friendlyError } from "@/lib/errors";
import type { Revise } from "@/lib/follow-up-drafts";
import type { TouchSnapshot } from "@/lib/follow-up-touch";
import { TEXT_LIMITS } from "@/lib/input/text";
import { buildLinkedInUrl, buildSmsUrl } from "@/lib/outreach-channels";
import { useGuardedTransition, useSingleFlight } from "@/lib/single-flight";
import { endReminderSaves, toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { cn } from "@/lib/utils";

/** After text left for another window or app: a question, or a link when the browser blocked the window. */
type After = "ask" | { url: string; label: string };
type PerTab<T> = Partial<Record<ComposeChannel, T>>;

const TAB: Record<ComposeChannel, { touch: "email" | "linkedin_message" | "note"; learn: "email" | "linkedin" | "other" }> = {
  email: { touch: "email", learn: "email" },
  linkedin: { touch: "linkedin_message", learn: "linkedin" },
  // The contact page logs a text it opened as a note too.
  sms: { touch: "note", learn: "other" },
};
const DRAFT_FAILED = "Couldn’t draft that — write it yourself or try again?";
const REVISE_FAILED = "Couldn’t make that change, so your text is as it was";
const NOBODY: ComposePeople = { to: [], cc: [], bcc: [] };
/** Quiet this long after a change, then the opener is told (`onKeep`). */
const KEEP_AFTER_MS = 700;

/** The mounted window, so an Undo on a toast changes the text it holds instead of racing it. */
let live: {
  userId: string;
  /** Whose record a tab's text is in, as `ownerOf` says. */
  owner: (tab: ComposeChannel) => string | null | undefined;
  change: (fn: (held: Held) => Held) => void;
} | null = null;

/** Changes a tab's text in its owner's record: in the window that shows it when there is one, else on the device. */
function changeHeld(userId: string, owner: string | null, tab: ComposeChannel, fn: (held: Held) => Held) {
  if (live?.userId === userId && live.owner(tab) === owner) return live.change(fn);
  const unsent = readUnsent(window.localStorage, userId, owner);
  const channel = unsent?.channel ?? "email";
  const { tabs, picks } = openTabs({ channel, unsent, draft: false });
  const held = { tabs, picks, people: unsent ?? NOBODY, channel };
  keepHeld(window.localStorage, userId, owner, held, fn(held));
}

/** Copies, or leaves the text selected to copy by hand. */
async function copyOrSelect(text: string): Promise<boolean> {
  if (await copyText(text)) return true;
  toast.error(TOAST_COPY.copyFailed);
  const box = document.getElementById("compose-body") as HTMLTextAreaElement | null;
  box?.focus();
  box?.select();
  return false;
}

/**
 * The one place to write to someone: an email, a LinkedIn message or a text. Orbit sends email
 * from the person's own mailbox after a 10-second undo window (the outbox); anything else opens
 * filled in or is copied, and is logged only when they press "Mark as sent". Opening it never
 * calls a model unless the request says `draft`.
 *
 * Unsent text is kept in this browser, one text per tab, in its person's record or a chat draft's
 * own (`recordOf`): `compose-text.ts` holds the rules, and every change goes through `change` so
 * the device copy is never behind.
 *
 * One dialog for every screen size: centered from `sm` up, pinned to the bottom below it —
 * CSS, so the server render and the first client paint agree.
 */
export function ComposeDialog({
  request,
  userId,
  open,
  onOpenChange,
}: {
  request: ComposeRequest;
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  /** A draft from chat: it goes to its person's saved address and nobody else. */
  const fixed = Boolean(request.chat);
  /** The record unsent text is kept in on the device. */
  const record = recordOf(request);
  const [ctx, setCtx] = useState<ComposeContext | null | "unavailable">(null);
  // Read and written together: handlers and landing drafts start from `heldRef`, never from a
  // render that is already behind it.
  const heldRef = useRef<Held | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [about, setAbout] = useState<About>({ text: request.about ?? "", by: "opener" });
  /** The tab whose unsent text was shown in place of a new draft. */
  const [startedEarlier, setStartedEarlier] = useState<ComposeChannel | null>(null);
  const [busy, setBusy] = useState<PerTab<Revise["how"] | "draft">>({});
  const [draftProblem, setDraftProblem] = useState<PerTab<string>>({});
  const [said, setSaid] = useState("");
  const [after, setAfter] = useState<PerTab<After>>({});
  const [overAsked, setOverAsked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showPeople, setShowPeople] = useState(false);
  const [showCopies, setShowCopies] = useState(false);
  const [picking, setPicking] = useState(false);
  // A reply key (P5). Not kept in the local draft: reopening starts as a new email.
  const [replyKey, setReplyKey] = useState<string | null>(request.replyTo ?? null);
  // In a new message, what is known about the saved person it is to.
  const [pickedCtx, setPickedCtx] = useState<ComposeContext | null>(null);
  const [remembered, setRemembered] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(SEND_CHOICE_KEY);
    } catch {
      return null;
    }
  });
  /** A send or "Mark as sent" under way: server work, so the window waits for it. */
  const [saving, startSave] = useGuardedTransition();
  /**
   * Text being copied or opened elsewhere. Not a transition: recording it is a server call that
   * starts inside, and React would keep the window locked until that one has answered too.
   */
  const [handing, setHanding] = useState(false);
  const handOnce = useSingleFlight();
  const sending = saving || handing;
  const fileInput = useRef<HTMLInputElement>(null);
  /** Tabs a draft was asked for in this window, and tabs with a call still out. */
  const drafted = useRef(new Set<ComposeChannel>());
  const inFlight = useRef(new Set<ComposeChannel>());
  /** The text last reported as used, per tab. */
  const recorded = useRef<PerTab<string>>({});

  const hold = useCallback((next: Held) => {
    heldRef.current = next;
    setHeld(next);
  }, []);
  const change = useCallback(
    (fn: (held: Held) => Held) => {
      const prev = heldRef.current;
      if (!prev) return;
      const next = keepHeld(window.localStorage, userId, record, prev, fixed ? holdTo(prev.people, fn(prev)) : fn(prev));
      hold(next);
      // Whatever was opened or copied was for the person before.
      if (lenderOf(prev)?.contactId !== lenderOf(next)?.contactId) setAfter({});
    },
    [hold, userId, record, fixed]
  );

  /** The tab whose text the opener keeps too, and that text as it last had it. */
  const keptTab = request.onKeep && request.stored?.channel;
  const kept = useRef<ComposeText | null>(null);
  const keep = useCallback(() => {
    const now = keptTab && heldRef.current?.tabs[keptTab].now;
    if (!now || !now.body.trim() || (now.subject === kept.current?.subject && now.body === kept.current.body)) return;
    kept.current = now;
    // Nobody can vouch for handed-in words, so they count as Orbit's: never learned as the person's.
    request.onKeep?.({ subject: now.subject, body: now.body, aiBody: now.handed ? now.body : now.aiBody });
  }, [keptTab, request]);
  const keptText = keptTab && held?.tabs[keptTab].now;
  useEffect(() => {
    if (!open || !keptText) return;
    const timer = setTimeout(keep, KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [open, keep, keptText]);
  // The rest at once when it closes, or another message takes its place. Nothing after that: a draft
  // that lands in a closed window must not write over what the opener shows by then.
  useEffect(() => (open ? keep : undefined), [open, keep]);

  const ready = ctx !== null && ctx !== "unavailable" ? ctx : null;
  const people = held?.people ?? NOBODY;
  const pickedId = held && !request.contactId ? (lenderOf(held)?.contactId ?? null) : null;
  const personCtx = request.contactId ? ready : pickedCtx?.contact?.id === pickedId ? pickedCtx : null;
  const person = personCtx?.contact ?? null;
  const offered = channelsFor({ personId: person?.id ?? null, personEmails: person?.emails ?? [], people });
  const channel = offeredChannel(held?.channel ?? "email", offered);
  const text: ComposeText = held?.tabs[channel].now ?? { subject: "", body: "", aiBody: null };

  const personId = useRef<string | null>(null);
  useEffect(() => {
    personId.current = person?.id ?? null;
  });

  /** Everything the window opens with, once its context is in. */
  const start = useEffectEvent((c: ComposeContext) => {
    const own =
      request.subject || request.body || request.fresh
        ? { subject: request.subject ?? "", body: stripSignature(request.body ?? "", c.signature) }
        : null;
    const unsent = readUnsent(window.localStorage, userId, record);
    const leftOn = unsent ? ([unsent.channel, ...COMPOSE_CHANNELS].find((t) => unsent.tabs[t]) ?? null) : null;
    const primary = c.contact?.emails[0];
    // The unsent email goes back to its own recipients; so does a new message, which has no other.
    // From chat it is the address saved now, which may have changed since.
    const theirs = !fixed && !own && unsent && (unsent.tabs.email || !request.contactId);
    const to: ComposePeople = theirs
      ? { to: unsent.to, cc: unsent.cc, bcc: unsent.bcc }
      : { ...NOBODY, to: !fixed && request.to?.length ? request.to : primary ? [primary] : [] };
    const first = openingChannel({
      asked: own ? "email" : (request.channel ?? request.stored?.channel),
      unsent: leftOn,
      lastUsed: c.contact?.lastChannel ?? null,
      has: c.contact && detailsOf(c.contact),
    });
    // Words borrowed from someone's record wait on their tab, which is offered once their details are in.
    const lender = own ? undefined : unsent?.lender;
    const offers = channelsFor({ personId: c.contact?.id ?? null, personEmails: c.contact?.emails ?? [], people: to });
    const tab = lender ? first : offeredChannel(first, offers);
    const opening = openTabs({ channel: tab, unsent, own, stored: request.stored, draft: Boolean(request.draft && c.contact), storedWins: fixed });
    live = { userId, owner: (t) => heldRef.current && ownerOf(record, heldRef.current, t), change };
    if (keptTab) kept.current = opening.tabs[keptTab].now;
    hold({ tabs: opening.tabs, people: to, channel: tab, picks: opening.picks });
    if (own) change((h) => h);
    if (opening.startedEarlier) setStartedEarlier(tab);
    setCtx(c);
    // Closed while this loaded, there is nobody to draft for. The ref keeps React's second run of
    // this effect in development from buying a second one.
    if (opening.shouldDraft && open && c.contact && !drafted.current.size) void draft(tab, c.contact.id);
    if (!request.contactId && theirs && !lender && to.to.length === 1 && !to.cc.length && !to.bcc.length) {
      // This email may be to a saved person: find them again by address.
      searchRecipientsAction(to.to[0]).then(
        (found) => {
          const contactId = found.find((r) => r.email === to.to[0])?.contactId;
          if (contactId && live?.change === change) change((h) => ({ ...h, picks: [...h.picks, { email: to.to[0], contactId }] }));
        },
        () => {}
      );
    }
  });

  useEffect(() => {
    let cancelled = false;
    getComposeContextAction(request.contactId)
      .then((c) => {
        if (cancelled) return;
        if (c) start(c);
        else setCtx("unavailable");
      })
      .catch(() => {
        if (!cancelled) setCtx("unavailable");
      });
    return () => {
      cancelled = true;
      if (live?.change === change) live = null;
    };
  }, [request, change]);

  useEffect(() => {
    if (!pickedId) return;
    let cancelled = false;
    // Without it this stays a plain email, which is what it was before they were picked.
    getComposeContextAction(pickedId).then((c) => !cancelled && setPickedCtx(c), () => {});
    return () => {
      cancelled = true;
    };
  }, [pickedId]);

  // The first empty field, then the message. Once: a tab change must not move the focus.
  const focusFirst = useEffectEvent(() => {
    const field =
      channel === "email" && !fixed && !people.to.length ? "to"
      : person && !about.text ? "about"
      : channel === "email" && !text.subject ? "subject"
      : "body";
    document.getElementById(`compose-${field}`)?.focus();
  });
  const loaded = ready !== null;
  useEffect(() => {
    if (loaded) focusFirst();
  }, [loaded]);

  const replyTargets = personCtx?.replyTargets ?? [];
  // A conversation with someone who is no longer the window's person is not one to continue.
  const replyTo = replyKey === request.replyTo || replyTargets.some((t) => t.key === replyKey) ? replyKey : null;

  const capability = ready?.capability ?? null;
  const defaultMailbox = !capability ? null : capability.ok && capability.provider !== "demo" ? capability.provider : capability.defaultProvider;
  // With a file attached only Orbit's own rows are left on, so this is the mailbox files and
  // later sends leave from.
  const mailbox = capability && pickSendChoice(sendRows({ capability, people, files: 1, replying: false }), remembered, defaultMailbox);
  const files = useComposeAttachments({
    userId,
    initial: request.attachments,
    mailbox: orbitMailbox(mailbox) ?? "gmail",
    enabled: Boolean(ready?.attachmentsAvailable) && channel === "email",
  });
  const rows = capability ? sendRows({ capability, people, files: files.count, replying: Boolean(replyTo) }) : [];
  const choice = pickSendChoice(rows, remembered, defaultMailbox);
  const sendsFrom = orbitMailbox(choice);
  const filesFrom = orbitMailbox(mailbox);
  const fromAddress =
    !sendsFrom || !capability ? null
    : capability.ok && capability.provider === "demo" ? capability.fromEmail
    : (capability.mailboxes.find((m) => m.id === sendsFrom)?.email ?? null);

  const has = person && detailsOf(person);
  const missing = has && missingDetail(channel, has);
  const limit = channelLimit(channel, request.note);
  const count = noteStatus(text.body, limit ?? Infinity);
  const locked = sending || Boolean(busy[channel]);
  const copies = channel === "email" && onlyCopies({ personEmails: person?.emails ?? null, to: people.to });
  const canUse =
    Boolean(text.body.trim()) &&
    !locked &&
    (channel !== "email" || copies || (people.to.length > 0 && !files.uploading && !files.overLimit));
  const nextSubject =
    fixed ? DEFAULT_SEND_SUBJECT
    : request.origin === "follow_up" && person && !replyTo && reaches(person.emails, people.to) ? `Following up · ${person.name}`
    : null;
  const asking = after[channel];
  // Not while the message is being changed: it would open for words that are about to go.
  const blocked = asking !== "ask" && !locked ? asking : undefined;

  /** The text or the people changed, so whatever was opened or copied is no longer this message. */
  function settle(tab: ComposeChannel) {
    setAfter((a) => ({ ...a, [tab]: undefined }));
    setOverAsked(false);
  }

  function edit(patch: Parameters<typeof typeText>[2]) {
    // Their tab from here on: one that was only waiting to be offered must not take over mid-sentence.
    change((h) => ({ ...h, channel, tabs: typeText(h.tabs, channel, patch) }));
    settle(channel);
  }

  function setPeople(patch: Partial<ComposePeople>) {
    change((h) => ({ ...h, people: { ...h.people, ...patch } }));
    // Emptied, the row stays for the right address.
    if (patch.cc || patch.bcc) setShowCopies(true);
    settle("email");
  }

  /** Orbit's text for a tab. A subject the person wrote stays, unless this is `instead` of their email. */
  function land(tab: ComposeChannel, next: { subject?: string; body: string; voice?: VoiceUsed }, instead = false) {
    change((h) => {
      const theirs = !next.subject?.trim() || hasOwnSubject(h.tabs[tab].now);
      const keep = tab !== "email" || (theirs && !instead);
      return { ...h, tabs: replaceText(h.tabs, tab, { body: next.body, voice: next.voice, ...(keep ? {} : { subject: next.subject ?? "" }) }) };
    });
    setStartedEarlier((c) => (c === tab ? null : c));
    settle(tab);
  }

  /** Writes a draft for `tab`, or with `revise` changes the text on it. Resolves to whether it landed. */
  async function draft(
    tab: ComposeChannel,
    contactId: string,
    { revise, instead }: { revise?: { how: Revise["how"]; instruction?: string }; instead?: boolean } = {}
  ): Promise<boolean> {
    // A ref, because a second press can arrive before the disabled button is drawn.
    if (!heldRef.current || inFlight.current.has(tab)) return false;
    const { now } = heldRef.current.tabs[tab];
    const reuse = !revise && isBlankText(now) && !drafted.current.has(tab);
    inFlight.current.add(tab);
    if (!revise) drafted.current.add(tab);
    setBusy((b) => ({ ...b, [tab]: revise?.how ?? "draft" }));
    setDraftProblem((p) => ({ ...p, [tab]: undefined }));
    setSaid("");
    const res = await draftComposeWithAi({
      contactId,
      channel: tab,
      note: request.note,
      ...aboutPayload({ ...about, text: about.text.slice(0, TEXT_LIMITS.shortParagraph) }),
      reminderId: request.reminderId,
      ...(reuse ? { reuse } : {}),
      ...(revise ? { revise: { ...revise, subject: now.subject, body: now.body } } : {}),
    }).catch((err) => ({ ok: false as const, message: friendlyError(err, revise ? REVISE_FAILED : DRAFT_FAILED) }));
    inFlight.current.delete(tab);
    setBusy((b) => ({ ...b, [tab]: undefined }));
    // The window has moved on: replaced by another, or now addressed to someone else.
    if (live?.change !== change || (!request.contactId && personId.current !== contactId)) return false;
    if (!res.ok) {
      setDraftProblem((p) => ({ ...p, [tab]: res.message }));
      return false;
    }
    if (revise) {
      change((h) => ({ ...h, tabs: replaceText(h.tabs, tab, { body: res.body, voice: res.voice, ...(tab === "email" && res.subject.trim() ? { subject: res.subject } : {}) }) }));
      settle(tab);
    } else {
      land(tab, res, instead);
      setAbout((a) => (a.text.trim() && a.by !== "orbit" ? a : { text: res.purpose, by: "orbit" }));
    }
    setSaid(revise ? "Message updated" : "Draft ready");
    return true;
  }

  function openTab(next: ComposeChannel) {
    change((h) => ({ ...h, channel: next }));
    setOverAsked(false);
    setProblem(null);
    // Once they have asked for a draft here, a tab they haven't tried gets its own.
    const wanted = request.draft || drafted.current.size > 0;
    if (wanted && person && !drafted.current.has(next) && isBlankText(heldRef.current!.tabs[next].now)) void draft(next, person.id);
  }

  function undo() {
    const { tabs, people: theirs } = undoText(heldRef.current!.tabs, channel, heldRef.current!.people, fixed);
    change((h) => ({ ...h, tabs, people: theirs ?? h.people }));
    if (theirs) {
      // Another email: this one's files and conversation are not its own.
      files.clear();
      setReplyKey(null);
    }
    settle(channel);
  }

  /**
   * Orbit's draft next to what was used, to learn edits made again and again. Handed-in text has
   * no draft to compare it with, and is only remembered as not theirs. Not twice in a row for one
   * text, but again when it is back after another: what counts is the last that left.
   */
  function recordUse(tab: ComposeChannel, used: ComposeText) {
    if (onlyTyped(used) || recorded.current[tab] === used.body) return;
    recorded.current[tab] = used.body;
    void recordDraftOutcome({
      surface: fixed ? "chat" : request.origin === "follow_up" ? "follow_up" : "compose",
      kind: TAB[tab].learn,
      aiText: used.handed ? null : used.aiBody,
      finalText: used.body.slice(0, USED_TEXT_MAX),
    }).catch(() => {});
  }

  /** The message goes or went `at` that time: empty its tab, close, and hand back what an Undo needs to return it. */
  function finish(tab: ComposeChannel, sent: ComposeText & { people: ComposePeople }, at: string) {
    recordUse(tab, sent);
    keep();
    // Only the window's own person stays in To: anyone else on the email would hide their other
    // tabs, and the next new message is to nobody yet.
    const rest = { ...NOBODY, to: request.contactId && person ? sent.people.to.filter((a) => person.emails.includes(a)).slice(0, 1) : [] };
    const owner = record ?? (tab === "email" || !person ? null : person.id);
    changeHeld(userId, owner, tab, (h) => {
      const { subject, body } = h.tabs[tab].now;
      if (subject !== sent.subject || body !== sent.body) return h;
      return { ...h, tabs: clearTab(h.tabs, tab), people: tab === "email" ? rest : h.people };
    });
    if (live?.change === change) onOpenChange(false);
    request.onSent?.(at, tab);
    router.refresh();
    return () => {
      changeHeld(userId, owner, tab, (h) => ({ ...h, ...putBack(h, tab, sent) }));
      request.onUndone?.(tab);
      router.refresh();
    };
  }

  const current = () => ({ ...heldRef.current!.tabs[channel].now, people: heldRef.current!.people });

  /** ⌘C and ⌘X in the message box. A cut is told before the words go, so both read them the same way. */
  function onCopyOrCut(e: ClipboardEvent<HTMLTextAreaElement>) {
    const used = copiedFrom(current(), e.currentTarget);
    if (used) recordUse(channel, used);
  }

  function send(provider: MailboxId, scheduledFor?: Date) {
    const sent = current();
    setProblem(null);
    startSave(async () => {
      try {
        const res = await sendComposedEmail({
          ...sent.people,
          subject: sent.subject,
          body: sent.body,
          contactId: person?.id ?? null,
          provider,
          attachments: files.attachments.filter((a) => a.pathname).map((a) => ({ pathname: a.pathname!, filename: a.filename })),
          scheduledFor: scheduledFor?.toISOString(),
          replyTo: replyTo ?? undefined,
          origin: request.origin,
          written: writtenOf(sent),
          chat: request.chat && { messageId: request.chat.messageId },
        });
        if (!res.ok) {
          // The conversation went away: fall back to a new email, keeping what was written.
          if (res.reason === "reply_gone") setReplyKey(null);
          setProblem(res.message);
          return;
        }
        const restore = finish("email", sent, res.sendAt);
        const who = person && reaches(person.emails, sent.people.to) ? person.name : (res.to[0] ?? "them");
        const others = res.to.length - 1;
        showUndoSendToast({
          sendId: res.sendId,
          recipientLabel: others > 0 ? `${who} and ${others} more` : who,
          ...(res.scheduled
            ? { message: `Scheduled — ${formatScheduled(new Date(res.sendAt), new Date())}`, durationMs: 15_000 }
            : {}),
          onUndone: restore,
        });
      } catch (err) {
        setProblem(friendlyError(err, "Couldn’t send that — nothing was sent. Try again?"));
      }
    });
  }

  /** Something really opened, or was copied. Asked only when it went to a saved person: there is nowhere to log the rest. */
  function askIfSent(tab: ComposeChannel, used: ReturnType<typeof current>) {
    recordUse(tab, used);
    const asks = asksIfSent({ channel: tab, personEmails: person?.emails ?? null, to: used.people.to });
    setAfter((a) => ({ ...a, [tab]: asks ? "ask" : undefined }));
  }

  function openWindow(tab: ComposeChannel, used: ReturnType<typeof current>, url: string, label: string) {
    // Not "noopener": that always returns null, and a blocked window could not be told apart.
    const opened = window.open(url, "_blank");
    if (!opened) return setAfter((a) => ({ ...a, [tab]: { url, label } }));
    opened.opener = null;
    askIfSent(tab, used);
  }

  /** Everything Orbit doesn't send itself: copied, or opened filled in. */
  function handOff() {
    if (count.over && !overAsked) return setOverAsked(true);
    setOverAsked(false);
    void handOnce.run(async () => {
      setHanding(true);
      try {
        await copyOrOpen(current());
      } finally {
        setHanding(false);
      }
    });
  }

  async function copyOrOpen(used: ReturnType<typeof current>) {
    if (channel === "email" && !copies) {
      if (!choice || choice.id === "gmail" || choice.id === "outlook") return;
      const subject = used.subject.trim() || nextSubject || "";
      const { url, copyBody } = windowLink(choice.id, { ...used.people, subject, body: used.body });
      if (copyBody) {
        if (!(await copyOrSelect(used.body))) return;
        // On the clipboard it can go anywhere, whether or not the window opens.
        recordUse(channel, used);
        toast.success("Message copied — it’s too long to fill in, so paste it there");
      }
      if (choice.id !== "open_mail") return openWindow(channel, used, url, choice.label.replace("Open in", "Open"));
      window.location.assign(url);
      return askIfSent(channel, used);
    }
    if (channel === "sms" && person?.phone) {
      window.location.assign(buildSmsUrl({ phone: person.phone, body: used.body }));
      return askIfSent(channel, used);
    }
    if (!(await copyOrSelect(used.body))) return;
    recordUse(channel, used);
    toast.success(TOAST_COPY.copied);
    if (channel === "linkedin" && person?.linkedinUrl) openWindow(channel, used, buildLinkedInUrl(person.linkedinUrl), "Open LinkedIn");
    else askIfSent(channel, used);
  }

  function markSent() {
    if (!person) return;
    const { id } = person;
    const sent = current();
    setProblem(null);
    startSave(async () => {
      endReminderSaves("any");
      try {
        const { remindersClosed: n, snapshot } = await completeFollowUpWithTouch(id, {
          // Copied with no address to send it to, so there is no knowing how it went out.
          channel: copies ? "note" : TAB[channel].touch,
          notes: sent.body.trim() || undefined,
          written: writtenOf(sent),
          chatMessageId: request.chat?.messageId,
        });
        const restore = finish(channel, sent, new Date().toISOString());
        offerUndo(n ? `Marked as sent — ${n} ${n === 1 ? "reminder" : "reminders"} closed` : "Marked as sent", snapshot, restore);
      } catch (err) {
        setProblem(friendlyError(err, "Couldn’t mark that as sent — try again?"));
      }
    });
  }

  const title = person ? `Message ${person.name}` : request.contactId ? "Message" : "New message";
  const lowOnSends = sendsFrom && capability?.ok && capability.remainingToday <= Math.ceil(capability.dailyCap / 4);
  const fromLine = [
    fromAddress && `From ${fromAddress}`,
    lowOnSends && `${capability.remainingToday} recipients left today`,
  ].filter(Boolean).join(" · ");
  const capped = channel === "email" && capability && !capability.ok && capability.reason === "cap_reached";
  // On a phone the heading already names the one person this goes to, when it is to them.
  const quietPeople =
    person !== null &&
    !(fixed && channel === "email") &&
    (channel !== "email" || (people.to.length === 1 && !people.cc.length && !people.bcc.length && reaches(person.emails, people.to)));
  const suggestions = useMemo<ComposeRecipient[]>(
    () => (person ? person.emails.map((email) => ({ email, contactId: person.id, name: person.name, avatarUrl: person.avatarUrl })) : []),
    [person]
  );
  const fixedTo = fixed && channel === "email" ? people.to[0] : undefined;
  const copiesShown = showCopies || people.cc.length + people.bcc.length > 0;
  const denial = draftProblem[channel] ? aiDenialFromMessage(draftProblem[channel]) : null;

  return (
    <Dialog open={open} onOpenChange={(next) => (saving && !next ? undefined : onOpenChange(next))}>
      <DialogContent
        className={cn(
          "gap-3 sm:max-h-[calc(100dvh-2rem)] sm:max-w-xl sm:overflow-y-auto max-sm:top-auto max-sm:bottom-3 max-sm:max-h-[85dvh] max-sm:translate-y-0 max-sm:overflow-y-auto max-sm:rounded-3xl",
          "max-sm:[&_[data-slot=button]]:min-h-11 max-sm:[&_[data-slot=dialog-close]]:size-11 max-sm:[&_[role=tab]]:min-h-11"
        )}
      >
        <DialogHeader className="gap-1.5 pr-10">
          <DialogTitle>
            <span className={cn(person && !fixed && "max-sm:hidden")}>{title}</span>
            {person && !fixed && (
              <button
                type="button"
                className="inline-flex min-h-11 items-center gap-1 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:hidden"
                aria-expanded={showPeople}
                onClick={() => {
                  setShowPeople(!showPeople);
                  setShowCopies(!showPeople);
                }}
              >
                {title}
                <ChevronDown className={cn("size-4 transition-transform", showPeople && "rotate-180")} aria-hidden />
              </button>
            )}
          </DialogTitle>
          {request.reason && <DialogDescription>{request.reason}</DialogDescription>}
        </DialogHeader>

        {ctx === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Getting ready…
          </p>
        ) : ctx === "unavailable" ? (
          <p className="text-sm text-muted-foreground" role="alert">
            Couldn’t open the composer. Close it and try again.
          </p>
        ) : (
          <>
            <div className="flex min-w-0 flex-col gap-2 text-sm" onDragOver={files.onDragOver} onDrop={files.onDrop}>
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                <div className={cn("min-w-0 flex-1 basis-64", quietPeople && !showPeople && "max-sm:hidden")}>
                  {channel === "email" && !fixed ? (
                    <div className="flex items-start gap-1">
                      <div className="min-w-0 flex-1">
                        <RecipientField
                          id="compose-to"
                          label="To"
                          value={people.to}
                          onChange={(to) => setPeople({ to })}
                          onPick={({ email, contactId }) => {
                            if (!request.contactId && contactId) change((h) => ({ ...h, picks: [...h.picks, { email, contactId }] }));
                          }}
                          suggestions={suggestions}
                        />
                      </div>
                      {!copiesShown && (
                        <button
                          type="button"
                          className="tap-target relative shrink-0 px-1 pt-2.5 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => setShowCopies(true)}
                        >
                          Cc/Bcc
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="flex min-h-9 items-center gap-2 border-b border-border/60 py-1.5">
                      <span className="w-10 shrink-0 text-xs font-medium text-muted-foreground">To</span>
                      {/* An address is never cut short: it is where the email goes. */}
                      <span className={cn("min-w-0", fixedTo ? "wrap-anywhere" : "truncate")}>
                        {fixedTo ? `${person?.name} · ${fixedTo}` : person?.name}
                      </span>
                    </p>
                  )}
                </div>
                <SegmentedTabs
                  label="Write it as"
                  size="sm"
                  stretch
                  tabs={offered.map((c) => ({ key: c, label: CHANNEL_LABEL[c], id: `compose-tab-${c}`, controls: "compose-panel" }))}
                  value={channel}
                  onChange={openTab}
                  disabled={sending}
                />
              </div>
              {channel === "email" && copiesShown && (
                <>
                  <RecipientField id="compose-cc" label="Cc" value={people.cc} onChange={(cc) => setPeople({ cc })} />
                  <RecipientField id="compose-bcc" label="Bcc" value={people.bcc} onChange={(bcc) => setPeople({ bcc })} />
                </>
              )}
              {person && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/60 py-1.5">
                  <label htmlFor="compose-about" className="shrink-0 text-xs font-medium text-muted-foreground max-sm:w-full">
                    What’s this about?
                  </label>
                  <input
                    id="compose-about"
                    dir="auto"
                    value={about.text}
                    // What Orbit reads of it. An opener's own line can be longer, and is left whole.
                    maxLength={140}
                    onChange={(e) => setAbout({ text: e.target.value, by: "you" })}
                    className="min-w-0 flex-1 bg-transparent py-1 text-base outline-none md:text-sm"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={locked}
                    focusableWhenDisabled
                    className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                    onClick={() => void draft(channel, person.id)}
                  >
                    {busy[channel] === "draft" ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
                    {busy[channel] === "draft" ? "Drafting…" : text.aiBody === null ? "Draft it" : "Draft again"}
                  </Button>
                </div>
              )}

              <div
                role="tabpanel"
                id="compose-panel"
                aria-labelledby={`compose-tab-${channel}`}
                aria-busy={Boolean(busy[channel])}
                className="flex min-w-0 flex-col gap-2"
              >
                {startedEarlier === channel && person && (
                  <p className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-1.5 text-muted-foreground">
                    You started this earlier
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={locked}
                      onClick={() => {
                        // This button goes once the draft is in, so a keyboard moves to the message first.
                        document.getElementById("compose-body")?.focus();
                        if (request.stored?.channel === channel) land(channel, request.stored, true);
                        else void draft(channel, person.id, { instead: true });
                      }}
                    >
                      {request.stored?.channel === channel ? "Use the new draft" : "Write a new draft"}
                    </Button>
                  </p>
                )}
                {missing && person && (
                  <p className="text-muted-foreground">
                    {missing}{" "}
                    <Link
                      href={`/contacts/${person.id}?edit=1`}
                      className="tap-target relative font-medium text-primary underline-offset-2 hover:underline"
                      onClick={() => onOpenChange(false)}
                    >
                      Edit
                    </Link>
                  </p>
                )}
                {channel === "email" && (
                  <>
                    <ReplyPicker
                      targets={replyTargets}
                      value={replyTo}
                      onChange={(next) => {
                        setReplyKey(next);
                        settle("email");
                      }}
                      disabled={locked}
                      currentSubject={text.subject}
                    />
                    {replyTo ? (
                      // The server fixes a reply's subject (Gmail threads only on a matching one).
                      <p aria-label="Subject" className="min-w-0 truncate border-b border-border/60 py-2">
                        {replySubject(replyTargets.find((t) => t.key === replyTo)?.subject ?? text.subject)}
                      </p>
                    ) : (
                      <Input
                        {...tourAnchor("compose.subject")}
                        id="compose-subject"
                        aria-label="Subject"
                        placeholder={nextSubject ?? "Subject"}
                        value={text.subject}
                        maxLength={200}
                        readOnly={locked}
                        onChange={(e) => edit({ subject: e.target.value })}
                        className="rounded-none border-0 border-b border-border/60 px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                      />
                    )}
                  </>
                )}
                <Textarea
                  {...tourAnchor("compose.body")}
                  id="compose-body"
                  aria-label="Message"
                  aria-describedby={limit ? "compose-count" : undefined}
                  rows={9}
                  value={text.body}
                  readOnly={locked}
                  // A script's input is Cosmo writing here (`type_into`), or an extension: not the person typing.
                  onChange={(e) => edit({ body: e.target.value, handed: !e.nativeEvent.isTrusted })}
                  onCopy={onCopyOrCut}
                  onCut={onCopyOrCut}
                  placeholder="Write your message…"
                  className={cn("min-h-40 resize-y border-0 px-0 shadow-none focus-visible:ring-0 dark:bg-transparent", busy[channel] && "opacity-60")}
                />
                {text.aiBody && <DraftLinkWarning text={text.body} aiText={text.aiBody} />}
                {channel === "email" && sendsFrom && ready?.signature && (
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground" aria-label="Signature">
                    {`-- \n${ready.signature}`}
                  </p>
                )}
                {limit && (
                  <p
                    id="compose-count"
                    className={cn("text-right text-xs tabular-nums", count.over ? "font-medium text-destructive" : "text-muted-foreground")}
                  >
                    {count.length} of {count.limit}
                  </p>
                )}
                {channel === "email" && <AttachmentList items={files.attachments} disabled={sending} onRemove={files.remove} />}
                {/* Not only while there is a line to show: it keeps notes half written in it. */}
                <ComposeVoice voice={text.body.trim() ? text.voice : null} />
                <ComposeRevise
                  canChange={Boolean(person && text.body.trim())}
                  busy={busy[channel] === "draft" ? null : (busy[channel] ?? null)}
                  disabled={locked}
                  onChange={(how, instruction) => (person ? draft(channel, person.id, { revise: { how, instruction } }) : Promise.resolve(false))}
                  onUndo={held && canUndo(held.tabs[channel], fixed) ? undo : undefined}
                />
                {denial ? (
                  // Its links leave for Settings or the plans page; what is written here is kept.
                  <div onClick={(e) => (e.target as Element).closest("a") && onOpenChange(false)}>
                    <AiKeyNotice feature="draft" reason={denial} compact />
                  </div>
                ) : (
                  draftProblem[channel] && (
                    <p className="text-destructive" role="alert">
                      {draftProblem[channel]}
                    </p>
                  )
                )}
              </div>
              <p role="status" className="sr-only">
                {said}
              </p>
              {channel === "email" && files.overLimit && (
                <p className="text-destructive" role="alert">
                  {files.overLimit}
                </p>
              )}
              {channel === "email" && !choice && !capped && (
                <p className="text-muted-foreground" role="status">
                  {rows[0]?.label} {rows[0]?.off?.replace("Can’t", "can’t")} — connect a mailbox to send this from Orbit
                </p>
              )}
              {problem && (
                <p className="text-destructive" role="alert">
                  {problem}
                </p>
              )}
              {overAsked && count.over && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2"
                >
                  <span>
                    This is {-count.remaining} over the {count.limit} characters{" "}
                    {channel === "sms" ? "that suit a text" : request.note ? "LinkedIn allows for a connection note" : "that suit a LinkedIn message"}.
                  </span>
                  <span className="flex gap-1.5">
                    <Button type="button" variant="ghost" size="sm" onClick={() => handOff()}>
                      Continue anyway
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      // Brings the question into view on a phone, on the answer that changes nothing.
                      autoFocus
                      onClick={() => {
                        setOverAsked(false);
                        document.getElementById("compose-body")?.focus();
                      }}
                    >
                      Keep editing
                    </Button>
                  </span>
                </div>
              )}
              {picking && channel === "email" && filesFrom && !copies && (
                <SchedulePicker
                  disabled={!canUse}
                  onCancel={() => setPicking(false)}
                  onConfirm={(at) => {
                    setPicking(false);
                    send(filesFrom, at);
                  }}
                />
              )}
            </div>

            <DialogFooter className="flex-row flex-wrap items-center justify-between max-sm:rounded-b-3xl sm:justify-between">
              {asking === "ask" ? (
                <>
                  <p>Did you send it?</p>
                  <div role="group" aria-label="Did you send it?" className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      // Not while handing off, which this appears during: a disabled button can't take focus.
                      disabled={saving}
                      // The button they pressed has just gone, and this is the answer that changes nothing.
                      autoFocus
                      onClick={() => {
                        settle(channel);
                        document.getElementById("compose-body")?.focus();
                      }}
                    >
                      Not yet
                    </Button>
                    {/* It takes the place of the button just pressed, so the second click of a double-click
                        lands on it. The keyboard counts 0. */}
                    <Button type="button" disabled={locked} onClick={(e) => e.detail < 2 && markSent()}>
                      {sending && <Loader2 className="animate-spin" aria-hidden />}
                      Mark as sent
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    {channel === "email" && ready?.attachmentsAvailable && (
                      <>
                        <Button type="button" variant="ghost" onClick={() => fileInput.current?.click()} disabled={sending} aria-label="Attach files">
                          <Paperclip aria-hidden />
                          Attach
                        </Button>
                        <input
                          ref={fileInput}
                          type="file"
                          multiple
                          hidden
                          onChange={(e) => {
                            const chosen = Array.from(e.target.files ?? []);
                            e.target.value = "";
                            if (chosen.length) files.addFiles(chosen);
                          }}
                        />
                      </>
                    )}
                    <span className="min-w-0 text-xs text-muted-foreground">
                      {blocked ? "Your browser blocked the window" : capped ? "You’ve reached today’s email limit" : channel === "email" && fromLine}
                    </span>
                  </div>
                  {blocked ? (
                    <a
                      data-slot="button"
                      className={buttonVariants()}
                      href={blocked.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => askIfSent(channel, current())}
                    >
                      <ExternalLink aria-hidden />
                      {blocked.label}
                    </a>
                  ) : channel === "email" && capability && !copies ? (
                    <SendMenu
                      rows={rows}
                      choice={choice}
                      later={mailbox}
                      capability={capability}
                      disabled={!canUse}
                      sending={sending}
                      returnTo={request.returnTo ?? (pathname || "/contacts")}
                      onSend={() => (sendsFrom ? send(sendsFrom) : handOff())}
                      onChoose={(id) => {
                        setRemembered(id);
                        try {
                          window.localStorage.setItem(SEND_CHOICE_KEY, id);
                        } catch {
                          // Remembered for this window only.
                        }
                      }}
                      onSchedule={(at) => filesFrom && send(filesFrom, at)}
                      onPickTime={() => setPicking(true)}
                    />
                  ) : (
                    <Button {...tourAnchor("compose.send")} type="button" disabled={!canUse} onClick={() => handOff()}>
                      {missing || channel === "linkedin" ? <Copy aria-hidden /> : <ExternalLink aria-hidden />}
                      {missing ? "Copy message" : channel === "linkedin" ? "Copy and open LinkedIn" : "Open in Messages"}
                    </Button>
                  )}
                </>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const orbitMailbox = (row: SendRow | null): MailboxId | null => (row?.id === "gmail" || row?.id === "outlook" ? row.id : null);

function detailsOf(c: NonNullable<ComposeContext["contact"]>) {
  return { email: c.emails.length > 0, linkedin: Boolean(c.linkedinUrl), sms: Boolean(c.phone) };
}

/** "Marked as sent" with an Undo that works once, and is offered again if it couldn't be done. */
function offerUndo(message: string, snapshot: TouchSnapshot, restore: () => void, failed = false) {
  let pressed = false;
  const show = failed ? toast.error : toast.success;
  show(message, {
    keep: false,
    action: {
      label: "Undo",
      onClick: () => {
        // The toast takes a moment to leave, and its button with it.
        if (pressed) return;
        pressed = true;
        endReminderSaves("any");
        undoFollowUpTouchAction(snapshot).then(
          ({ restored }) => {
            if (!restored) return void toast.message("That was already undone", { keep: false });
            restore();
            toast.success("Undone", { keep: false });
          },
          (err) => offerUndo(friendlyError(err, TOAST_COPY.undoFailed), snapshot, restore, true)
        );
      },
    },
  });
}
