"use client";

import {
  AlarmClock,
  ArrowUpRight,
  Briefcase,
  Flag,
  GraduationCap,
  Mail,
  Megaphone,
  Mic,
  Radar,
  Target,
  Bell,
  Brain,
  Calendar,
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronDown,
  CircleCheck,
  Copy,
  ListChecks,
  Loader2,
  MessageCircle,
  NotebookPen,
  Tag,
  Trash2,
  Undo2,
  UserPen,
  UserPlus,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  addMeetingToCalendar,
  commitProposedAction,
  dismissProposedAction,
  reopenProposedEmail,
  saveProposedEmail,
  undoProposedAction,
} from "@/actions/chat-actions";
import { startGmailOAuth } from "@/actions/gmail";
import { startOutlookOAuth } from "@/actions/outlook";
import { CardAction, ChatButton, ChatPanel, ChatRow, KindMark, PersonMark, SentLine, useCopied } from "@/components/chat/cards/chat-card";
import { useChatThreadId } from "@/components/chat/chat-thread-context";
import { noteDraftLeft } from "@/components/chat/note-draft-left";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { SuccessCheck } from "@/components/motion/success-check";
import { cn } from "@/lib/utils";
import { inTurn } from "@/lib/async";
import { changeLines, changeVerb } from "@/lib/chat-change-copy";
import { DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import { openCompose } from "@/lib/compose-events";
import { endReminderSaves, toast } from "@/lib/toast";
import { integrationHref } from "@/components/settings/sections";
import { scrubPunctuation } from "@/lib/message-format";

/** Icons for the chat writes (`CHAT_WRITES` in @/lib/tools/chat-writes), by tool name. */
const TOOL_ICON: Record<string, typeof NotebookPen> = {
  log_note: NotebookPen,
  update_contact: UserPen,
  add_tags: Tag,
  remove_tags: Tag,
  create_contact: UserPlus,
  delete_contact: Trash2,
  complete_action_item: ListChecks,
  create_reminder: Bell,
  create_meeting: CalendarClock,
  complete_reminder: CircleCheck,
  snooze_reminder: AlarmClock,
  reschedule_reminder: AlarmClock,
  delete_reminder: Trash2,
  schedule_follow_up: Calendar,
  create_event: CalendarPlus,
  mark_spoke_to: MessageCircle,
  delete_event: Trash2,
  remember: Brain,
  add_goal: Target,
  remove_goal: Target,
  set_schools: GraduationCap,
  create_opportunity: Flag,
  update_opportunity: Flag,
  set_opportunity_status: Flag,
  delete_opportunity: Trash2,
  schedule_recommendation: Radar,
  snooze_recommendation: Radar,
  dismiss_recommendation: Radar,
  update_campaign: Megaphone,
  update_outreach_draft: Megaphone,
  log_outreach_outcome: Megaphone,
  log_recruiter: Briefcase,
  update_recruiter_link: Briefcase,
  rename_meeting: Mic,
  link_meeting_to_event: Mic,
  discard_meeting: Trash2,
  draft_email: Mail,
  set_radar_autopilot: Radar,
};

/** A card whose button opens the composer instead of committing (`draft_email`), and the email it holds. */
function draftOf(action: StoredProposedAction): { contactId: string; subject?: string; body: string } | null {
  if (action.args.tool !== "draft_email") return null;
  const { contactId, subject, body } = action.args.input;
  if (typeof contactId !== "string" || typeof body !== "string") return null;
  const about = typeof subject === "string" ? subject : undefined;
  // The person's own words stay as they left them, a subject they cleared included.
  if (action.edited) return { contactId, subject: about ?? "", body };
  // Model text, so the house bans apply before it prefills the composer (`@/lib/message-format`).
  return { contactId, subject: about && scrubPunctuation(about), body: scrubPunctuation(body) };
}

/**
 * A proposal as this window has it. `sentAt` is when its email went from here, or null once Undo
 * took it back, and goes before what was on record when the answer loaded. Kept on the action, so
 * it outlives the card as the status does.
 */
type LiveAction = StoredProposedAction & { sentAt?: string | null };

/** Commit one proposal and report the state the server settled it in. */
async function commitOne(messageId: string, action: StoredProposedAction): Promise<StoredProposedAction> {
  // It may be about a reminder, and so may its undo.
  endReminderSaves("any");
  try {
    const res = await commitProposedAction(messageId, action.id);
    if (res.ok) return { ...action, status: "done", resultId: res.resultId ?? null, href: res.href, undo: res.undo };
    toast.error(res.reason);
  } catch {
    toast.error("Couldn’t do that — try again?");
  }
  return { ...action, status: "proposed" };
}

/**
 * An email card's way into the composer, and what comes back from there. The composer can outlive
 * the card (Back, another page), so everything it hands back goes by the ids of this one proposal.
 */
function useProposedEmail(messageId: string, action: LiveAction, onSettled: (next: StoredProposedAction) => void) {
  const threadId = useChatThreadId();
  /** The proposal as it stands now, which an answer that comes later is built on. */
  const latest = useRef(action);
  useEffect(() => {
    latest.current = action;
  }, [action]);
  /** Orbit's own text behind the email, which the composer tells the person's words from. */
  const aiBody = useRef<string | null>(draftOf(action)?.body ?? null);
  // A last edit and "sent" come in the same moment, and a save that meets the commit is refused.
  const [inOrder] = useState(inTurn);

  function settle(next: LiveAction) {
    latest.current = next;
    onSettled(next);
  }

  return function openInComposer() {
    const draft = draftOf(latest.current);
    if (!draft) return;
    const { contactId, subject, body } = draft;
    openCompose({
      contactId,
      channel: "email",
      stored: { channel: "email", subject, body, aiBody: aiBody.current },
      chat: { messageId, draft: action.id },
      returnTo: threadId ? `/chat?thread=${encodeURIComponent(threadId)}` : "/chat",
      onKeep: (kept) => {
        // Not stored, so the card keeps the last text that fitted. The composer still has all of it.
        if (kept.body.length > DRAFT_MAX_CHARS) return;
        aiBody.current = kept.aiBody;
        const edit = { subject: kept.subject, body: kept.body };
        const args = { ...latest.current.args, input: { ...latest.current.args.input, ...edit } };
        latest.current = { ...latest.current, args, edited: true };
        void inOrder(async () => {
          const res = await saveProposedEmail(messageId, action.id, edit);
          // Not over a newer edit, whose own save is next. The email may have been sent meanwhile,
          // and stays so.
          const now = latest.current;
          if (res.saved && now.args === args) settle({ ...now, ...res.action, status: now.status });
        }).catch(() => {}); // quiet: the composer has the text, and the next edit tries again
      },
      // The composer has other tabs, and what left from one of those is not this email.
      onSent: (at, channel) => {
        if (channel !== "email") return;
        settle({ ...latest.current, status: "done", sentAt: at });
        // Quiet, and no way back to waiting: the email has left, whatever marking its card comes to.
        void inOrder(() => commitProposedAction(messageId, action.id)).catch(() => {});
      },
      onUndone: (channel) => {
        if (channel !== "email") return;
        void inOrder(async () => {
          // Refused while an email from this answer to them is still on record, marked in another
          // window, say. Then the card is right as it is.
          const { ok } = await reopenProposedEmail(messageId, action.id, contactId);
          if (ok) settle({ ...latest.current, status: "proposed", sentAt: null });
        }).catch(() => toast.error("Couldn’t reopen that email in chat — it still says Sent there"));
      },
    });
  };
}

/** What a settled or working change says under its title. */
function StatusLine({ children, arrive = false }: { children: ReactNode; arrive?: boolean }) {
  return <p className={cn("mt-0.5 flex items-center gap-1.5 text-sm text-muted-foreground", arrive && "action-done-in")}>{children}</p>;
}

/**
 * One change a chat answer proposed, as one row: the exact words of what will happen, a button
 * that names it ("Set reminder") and a cross. That button is the only path to the real write;
 * the cross and a reload leave it untouched. A done one whose commit stored an inverse offers
 * Undo. A destructive one says it can't be undone.
 *
 * Local `busy` covers the click-to-response gap; what persists is the row's own `status`,
 * passed back from the server on success and failure, so a reload shows the true state.
 */
export function ProposedActionsCard({
  messageId,
  action,
  contactName,
  photoUrl,
  company,
  sentTo,
  severalEmailsTo,
  pending = false,
  onSettled,
}: {
  messageId: string;
  action: LiveAction;
  /** From `chat-panel`'s own retrieval-grounded map — absent for an action naming nobody. */
  contactName?: string | null;
  /** Their stored photo, when the answer's activity learned it. */
  photoUrl?: string | null;
  /** Where they work, for the logo on their photo. */
  company?: string | null;
  /** When this answer's emails went, by contact id. Read with a saved thread; absent elsewhere. */
  sentTo?: Record<string, string>;
  /** Who the answer holds more than one email to. */
  severalEmailsTo?: ReadonlySet<string>;
  /**
   * The card streamed in before its answer was saved. It shows straight away, so the person
   * reads it beside the answer that proposed it, but every control waits: committing needs the
   * saved row's real id, which `messageId` only becomes once the answer lands.
   */
  pending?: boolean;
  onSettled: (next: StoredProposedAction) => void;
}) {
  const [busyAction, setBusy] = useState(false);
  // Moment 16: only a card that saw its action go through plays the done line's arrival;
  // one that mounts already done (chat history) just shows it.
  const [sawPending] = useState(action.status !== "done");
  const busy = busyAction || pending;
  const draft = draftOf(action);
  const composeLive = useComposeLive();
  const openInComposer = useProposedEmail(messageId, action, onSettled);
  const [copied, flashCopied] = useCopied();
  const copyOnly = Boolean(draft) && !composeLive;
  const Icon = copyOnly ? (copied ? Check : Copy) : (TOOL_ICON[action.args.tool] ?? NotebookPen);
  const verb = copyOnly ? (copied ? "Copied" : "Copy email") : changeVerb(action.args.tool);
  const contactId = action.contactId ?? null;
  const destructive = Boolean(action.destructive);

  async function confirm() {
    if (busy || action.status !== "proposed") return;
    setBusy(true);
    try {
      onSettled(await commitOne(messageId, action));
    } finally {
      setBusy(false);
    }
  }

  /** The way out while Compose is hidden. */
  async function copyEmail() {
    if (!draft) return;
    const subject = draft.subject?.trim();
    try {
      await navigator.clipboard.writeText(subject ? `Subject: ${subject}\n\n${draft.body}` : draft.body);
      flashCopied();
      noteDraftLeft(draft.body);
    } catch {
      toast.error("Couldn’t copy that — try again?");
    }
  }

  async function dismiss() {
    if (busy || action.status !== "proposed") return;
    setBusy(true);
    try {
      const res = await dismissProposedAction(messageId, action.id);
      if (res.ok) onSettled({ ...action, status: "dismissed" });
      else toast.error(res.reason);
    } catch {
      toast.error("Couldn’t dismiss that — try again?");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (busy || action.status !== "done" || !action.undo) return;
    setBusy(true);
    endReminderSaves("any");
    try {
      const res = await undoProposedAction(messageId, action.id);
      if (res.ok) onSettled({ ...action, status: "undone" });
      else toast.error(res.reason);
    } catch {
      toast.error("Couldn’t undo that — try again?");
    } finally {
      setBusy(false);
    }
  }

  const resultHref = action.href ?? null;
  // A meeting only in Orbit can still go on the person's calendar (`@/lib/calendar-write`).
  const offerCalendar = action.args.tool === "create_meeting" && action.undo?.input?.onCalendar !== true;

  async function addToCalendar() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await addMeetingToCalendar(messageId, action.id);
      if (res.ok) {
        onSettled({ ...action, undo: { tool: "remove_created_meeting", input: { reminderId: action.resultId, onCalendar: true } } });
        toast.success("Added to your calendar");
      } else if (res.grant) {
        // The consent screen, then back here; pressing again adds it.
        const returnTo = `${window.location.pathname}${window.location.search}`;
        const { url } =
          res.grant === "microsoft"
            ? await startOutlookOAuth({ purposes: ["calendar_write"], returnTo })
            : await startGmailOAuth({ purpose: "calendar_write", returnTo });
        window.location.href = url;
        return;
      } else {
        toast.error(res.reason);
      }
    } catch {
      toast.error("Couldn’t reach your calendar — try again?");
    }
    setBusy(false);
  }

  const { title, detail } = changeLines(action);
  // What is on record as sent decides; the stored status only follows it, and can be behind.
  const recordedAt = action.sentAt === undefined && draft ? sentTo?.[draft.contactId] : undefined;
  const sentAt = action.status === "dismissed" ? undefined : (action.sentAt ?? recordedAt);
  const open = action.status === "proposed" && !sentAt;
  const spin = <Loader2 className="animate-spin" aria-hidden />;

  return (
    <ChatPanel>
      <ChatRow
        mark={
          contactId ? (
            <PersonMark contactId={contactId} name={contactName ?? ""} photoUrl={photoUrl} company={company} />
          ) : (
            <KindMark icon={Icon} tone={destructive ? "destructive" : "neutral"} />
          )
        }
        title={<span className={cn(!open && !sentAt && action.status !== "done" && "text-muted-foreground")}>{title}</span>}
        actions={
          open ? (
            <>
              <ChatButton
                kind={destructive ? "danger" : "primary"}
                onClick={copyOnly ? copyEmail : draft ? openInComposer : confirm}
                onPointerEnter={draft && composeLive ? preloadComposer : undefined}
                onFocus={draft && composeLive ? preloadComposer : undefined}
                disabled={busy}
                aria-label={`${verb}: ${action.preview}`}
              >
                {busyAction ? spin : <Icon aria-hidden />}
                {verb}
              </ChatButton>
              {destructive ? (
                <ChatButton kind="bare" onClick={dismiss} disabled={busy} aria-label={`Keep, don’t do this: ${action.preview}`}>
                  <X aria-hidden /> Keep
                </ChatButton>
              ) : (
                <CardAction label={`Dismiss: ${action.preview}`} title="Dismiss" onClick={dismiss} disabled={busy}>
                  <X aria-hidden />
                </CardAction>
              )}
            </>
          ) : action.status === "done" && (action.undo || offerCalendar) ? (
            <>
              {offerCalendar && (
                <ChatButton onClick={addToCalendar} disabled={busy} aria-label={`Add to calendar: ${action.preview}`}>
                  <CalendarPlus aria-hidden /> Add to calendar
                </ChatButton>
              )}
              {action.undo && (
                <ChatButton onClick={undo} disabled={busy} aria-label={`Undo: ${action.preview}`}>
                  {busyAction ? spin : <Undo2 aria-hidden />} Undo
                </ChatButton>
              )}
            </>
          ) : undefined
        }
      >
        {detail && <p className="mt-0.5 text-sm break-words text-muted-foreground">{detail}</p>}
        <div aria-live="polite">
          {sentAt && draft && (
            <div className="mt-0.5">
              <SentLine name={contactName} at={sentAt} oneOfSeveral={Boolean(recordedAt && severalEmailsTo?.has(draft.contactId))} />
            </div>
          )}
          {action.status === "committing" && !sentAt && (
            <StatusLine>
              <Loader2 className="size-4 animate-spin" aria-hidden /> Working…
            </StatusLine>
          )}
          {action.status === "undoing" && (
            <StatusLine>
              <Loader2 className="size-4 animate-spin" aria-hidden /> Undoing…
            </StatusLine>
          )}
          {action.status === "done" && !sentAt && (
            <StatusLine arrive={sawPending}>
              {sawPending ? <SuccessCheck className="size-4" delayMs={40} /> : <Check className="size-4 text-primary" aria-hidden />}
              {action.autoApplied ? "Done for you" : "Done"}
              {resultHref && (
                <Link
                  href={resultHref}
                  aria-label={`View: ${action.preview}`}
                  className="relative inline-flex tap-target items-center gap-1 pl-1.5 font-medium text-primary underline-offset-2 hover:underline"
                >
                  <ArrowUpRight className="size-4" aria-hidden /> View
                </Link>
              )}
            </StatusLine>
          )}
          {action.status === "undone" && <StatusLine>Undone</StatusLine>}
          {action.status === "dismissed" && <StatusLine>{destructive ? "Kept" : "Dismissed"}</StatusLine>}
          {pending && open && <StatusLine>Saving the answer…</StatusLine>}
        </div>
      </ChatRow>
    </ChatPanel>
  );
}

/** What the one-line summary calls a kind of change ("2 reminders, 1 note"). */
const NOUN: Record<string, readonly [string, string]> = {
  create_reminder: ["reminder", "reminders"],
  schedule_follow_up: ["follow-up", "follow-ups"],
  complete_reminder: ["reminder done", "reminders done"],
  snooze_reminder: ["snooze", "snoozes"],
  reschedule_reminder: ["new due date", "new due dates"],
  add_tags: ["tag", "tags"],
  remove_tags: ["tag removed", "tags removed"],
  log_note: ["note", "notes"],
  update_contact: ["contact edit", "contact edits"],
  create_contact: ["new contact", "new contacts"],
  create_meeting: ["meeting", "meetings"],
  create_event: ["event", "events"],
  mark_spoke_to: ["touch", "touches"],
  add_goal: ["goal", "goals"],
};
const OTHER = ["other change", "other changes"] as const;

function kindSummary(actions: StoredProposedAction[]): string {
  const counts = new Map<readonly [string, string], number>();
  for (const a of actions) {
    const noun = NOUN[a.args.tool] ?? OTHER;
    counts.set(noun, (counts.get(noun) ?? 0) + 1);
  }
  return [...counts]
    .map(([noun, n]) => {
      const [one, many] = noun === OTHER && counts.size === 1 ? ["change", "changes"] : noun;
      return `${n} ${n === 1 ? one : many}`;
    })
    .join(", ");
}

/** Apply may take it: nothing to send, nothing lost, not already applied for them. */
function batchable(action: StoredProposedAction): boolean {
  return !action.destructive && !draftOf(action) && !action.autoApplied;
}

/**
 * Two or more plain changes as one line: their faces, "5 changes ready", what kinds, and Apply,
 * which counts what is ticked. The chevron opens the checklist to untick any first; unticked
 * ones are dismissed as skipped. Applying commits one at a time and stops at the first failure, the rest stay
 * waiting. Once settled the line says what was done, with one Undo for all of it.
 */
function ProposedActionsBundle({
  messageId,
  actions,
  nameById,
  photoById,
  pending,
  onSettled,
}: {
  messageId: string;
  actions: StoredProposedAction[];
  nameById: ReadonlyMap<string, string>;
  photoById?: ReadonlyMap<string, string>;
  pending: boolean;
  onSettled: (actionId: string, next: StoredProposedAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set());
  const [progress, setProgress] = useState<string | null>(null);
  const listId = useId();

  const waiting = actions.filter((a) => a.status === "proposed");
  const chosen = waiting.filter((a) => !off.has(a.id));
  const done = actions.filter((a) => a.status === "done");
  const undoable = done.filter((a) => a.undo);
  const skipped = actions.filter((a) => a.status === "dismissed").length;
  const undone = actions.filter((a) => a.status === "undone").length;
  const busy = pending || progress !== null;
  const faces = [...new Set(actions.map((a) => a.contactId).filter((id): id is string => Boolean(id)))];

  async function apply() {
    if (busy || chosen.length === 0) return;
    setProgress("Applying…");
    try {
      for (const a of waiting.filter((w) => off.has(w.id))) {
        const res = await dismissProposedAction(messageId, a.id).catch(() => null);
        if (res?.ok) onSettled(a.id, { ...a, status: "dismissed" });
      }
      for (const [i, a] of chosen.entries()) {
        setProgress(`Applying ${i + 1} of ${chosen.length}…`);
        const next = await commitOne(messageId, a);
        onSettled(a.id, next);
        if (next.status !== "done") break;
      }
      setOpen(false);
    } finally {
      setProgress(null);
    }
  }

  async function undoAll() {
    if (busy || undoable.length === 0) return;
    setProgress("Undoing…");
    endReminderSaves("any");
    try {
      for (const a of undoable) {
        const res = await undoProposedAction(messageId, a.id).catch(() => ({ ok: false as const, reason: "Couldn’t undo that — try again?" }));
        if (!res.ok) {
          toast.error(res.reason);
          break;
        }
        onSettled(a.id, { ...a, status: "undone" });
      }
    } finally {
      setProgress(null);
    }
  }

  const settled = waiting.length === 0;
  const title = !settled
    ? `${waiting.length} ${waiting.length === 1 ? "change" : "changes"} ready`
    : done.length > 0
      ? `${done.length} ${done.length === 1 ? "change" : "changes"} made`
      : undone > 0
        ? "Undone, nothing changed"
        : "Skipped, nothing changed";
  const subtitle = [
    kindSummary(settled ? done : waiting),
    !settled && done.length > 0 && `${done.length} done`,
    skipped > 0 && done.length > 0 && `${skipped} skipped`,
    undone > 0 && done.length > 0 && `${undone} undone`,
  ]
    .filter(Boolean)
    .join(" · ");
  const spin = <Loader2 className="animate-spin" aria-hidden />;

  return (
    <ChatPanel>
      <ChatRow
        mark={
          settled && done.length > 0 ? (
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-primary dark:bg-foreground/[0.07]">
              <Check className="size-5" aria-hidden />
            </span>
          ) : faces.length > 0 ? (
            <span className="flex shrink-0 items-center" aria-hidden>
              {faces.slice(0, 3).map((id, i) => (
                <ContactAvatar
                  key={id}
                  contactId={id}
                  fullName={nameById.get(id) ?? ""}
                  profileImageUrl={photoById?.get(id)}
                  size="sm"
                  className={cn("size-9 ring-2 ring-card", i > 0 && "-ml-2.5")}
                />
              ))}
            </span>
          ) : (
            <KindMark icon={ListChecks} />
          )
        }
        title={title}
        actions={
          <>
            {!settled ? (
              <ChatButton kind="primary" onClick={apply} disabled={busy || chosen.length === 0}>
                {progress ? spin : <Check aria-hidden />} Apply {chosen.length}
              </ChatButton>
            ) : undoable.length > 0 ? (
              <ChatButton onClick={undoAll} disabled={busy}>
                {progress ? spin : <Undo2 aria-hidden />} Undo
              </ChatButton>
            ) : null}
            <CardAction
              label={open ? "Hide the changes" : "Review the changes"}
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((v) => !v)}
            >
              <ChevronDown className={cn("transition-transform duration-200 ease-house motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
            </CardAction>
          </>
        }
      >
        {subtitle && <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>}
        <span className="sr-only" role="status" aria-live="polite">
          {progress ?? ""}
        </span>
        {pending && !settled && <StatusLine>Saving the answer…</StatusLine>}
      </ChatRow>
      {open && (
        <ul id={listId} className="divide-y">
          {actions.map((a) => {
            const on = !off.has(a.id);
            const { title: what, detail } = changeLines(a);
            const words = (
              <span className="min-w-0 flex-1 text-[0.9375rem] leading-snug break-words">
                {what}
                {detail && <span className="text-sm text-muted-foreground"> · {detail}</span>}
              </span>
            );
            return (
              <li key={a.id}>
                {a.status === "proposed" ? (
                  <label className={cn("flex min-h-11 cursor-pointer items-center gap-3.5 px-4 py-2 transition-colors hover:bg-muted/50 dark:hover:bg-foreground/5", !on && "text-muted-foreground")}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={busy}
                      onChange={() =>
                        setOff((prev) => {
                          const next = new Set(prev);
                          if (next.has(a.id)) next.delete(a.id);
                          else next.add(a.id);
                          return next;
                        })
                      }
                      className="mx-1 size-4.5 shrink-0 accent-primary"
                    />
                    {words}
                  </label>
                ) : (
                  <div className="flex min-h-11 items-center gap-3 px-4 py-2 text-muted-foreground">
                    {words}
                    <span className="shrink-0 text-sm">
                      {a.status === "done" ? "Done" : a.status === "dismissed" ? "Skipped" : a.status === "undone" ? "Undone" : "Working…"}
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </ChatPanel>
  );
}

/**
 * The answer's proposed changes. Two or more plain ones fold into one line (above); a draft
 * (the composer) and a destructive one always keep their own card, as does a lone change.
 */
export function ProposedActionsList({
  messageId,
  actions,
  nameById,
  photoById,
  roleById,
  sentTo,
  severalEmailsTo,
  pending = false,
  onSettled,
}: {
  messageId: string;
  actions: StoredProposedAction[];
  nameById: ReadonlyMap<string, string>;
  /** Photos the answer's activity learned, keyed by contact id. */
  photoById?: ReadonlyMap<string, string>;
  /** Where each person works (`rolesById`), for the logo on a lone change's photo. */
  roleById?: ReadonlyMap<string, { company: string | null }>;
  /** What is on record as sent from this answer. See the card. */
  sentTo?: Record<string, string>;
  severalEmailsTo?: ReadonlySet<string>;
  /** Still streaming: the cards show, their controls wait for the saved row. See the card. */
  pending?: boolean;
  onSettled: (actionId: string, next: StoredProposedAction) => void;
}) {
  const anyAutoApplied = actions.some((a) => a.autoApplied);
  // Membership never changes with status, so the line doesn't split back into cards once applied.
  const bundle = actions.filter(batchable);
  const folded = bundle.length >= 2;
  const singles = folded ? actions.filter((a) => !batchable(a)) : actions;

  return (
    <div className="flex flex-col gap-2">
      {anyAutoApplied && (
        <p className="text-sm text-muted-foreground">
          Chat made the small changes below itself, as you allowed — each has Undo.{" "}
          <Link href={integrationHref("ai")} className="text-primary underline underline-offset-2">
            Change this
          </Link>
        </p>
      )}
      {folded && (
        <ProposedActionsBundle
          messageId={messageId}
          actions={bundle}
          nameById={nameById}
          photoById={photoById}
          pending={pending}
          onSettled={onSettled}
        />
      )}
      {singles.map((action) => {
        const contactId = action.contactId ?? null;
        return (
          <ProposedActionsCard
            key={action.id}
            messageId={messageId}
            action={action}
            contactName={contactId ? nameById.get(contactId) : null}
            photoUrl={contactId ? photoById?.get(contactId) : null}
            company={contactId ? roleById?.get(contactId)?.company : null}
            sentTo={sentTo}
            severalEmailsTo={severalEmailsTo}
            pending={pending}
            onSettled={(next) => onSettled(action.id, next)}
          />
        );
      })}
    </div>
  );
}
