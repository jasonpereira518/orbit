"use client";

import { ChevronDown, Loader2, Mail } from "lucide-react";
import Link from "next/link";
import { memo, useEffect, useId, useMemo, useState, type ReactNode } from "react";

import { draftContactFollowUp } from "@/actions/contacts";
import { saveChatDraft } from "@/actions/chat";
import { ChatButton, PersonMark, SURFACE, SendEmailButton, SentLine } from "@/components/chat/cards/chat-card";
import { PersonActions, type PersonMode } from "@/components/chat/cards/contact-quick-actions";
import { DraftEditor } from "@/components/chat/draft-editor";
import { GmailSendDialog } from "@/components/chat/gmail-send-dialog";
import type { ChatRecommendation } from "@/db/schema";
import { clearSendResume, peekSendResumeFor } from "@/lib/chat-send-resume";
import { companyBrandText } from "@/lib/company-brand";
import { formatDayTime } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";
import { cn } from "@/lib/utils";

function formatSentAt(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatDayTime(d);
}

/** "Title at Company", the company in its brand colour. */
export function RoleLine({ role, company }: { role?: string | null; company?: string | null }) {
  const brand = companyBrandText(company);
  return (
    <>
      {role}
      {role && company && " at "}
      {company && (
        <span className={cn("font-medium text-foreground", brand?.className)} style={brand?.style}>
          {company}
        </span>
      )}
    </>
  );
}

/** Someone a chat answer named, and what the answer and the contact say about them. */
export type AnswerPerson = {
  rec: ChatRecommendation;
  /** The question the answer was for: what a draft written on demand is about. */
  question?: string;
  role?: string | null;
  /** Their company: the logo badge and the tinted name. */
  company?: string | null;
  photoUrl?: string | null;
  /** The saved answer they belong to. Absent until it is saved, which hides Send. */
  messageId?: string;
  /** When this draft was already emailed to this person, from the timeline. */
  sentAt?: string;
};

export const personKey = ({ rec }: AnswerPerson) => rec.recruiter_id || rec.contact_id || rec.name;
/** Whether there is anything more to show about them than their row. */
export const opens = ({ rec }: AnswerPerson) => Boolean(rec.contact_id || rec.suggested_action);

/** Their profile, who they are, and why the answer picked them. */
function describe({ rec, role, company }: AnswerPerson) {
  // Someone the answer placed inline (`::people`) carries the server's role line as their
  // reason and no next step: the answer's own sentence says why, so this only says who.
  const placed = !rec.recruiter_id && !rec.suggested_action;
  return {
    href: rec.recruiter_id ? `/recruiters/${rec.recruiter_id}` : rec.contact_id ? `/contacts/${rec.contact_id}` : null,
    who: rec.recruiter_id ? "Recruiter" : role || company ? <RoleLine role={role} company={company} /> : placed ? rec.reason : null,
    why: placed ? null : rec.reason,
  };
}

/**
 * The picture opens the profile too: it is the obvious thing to click. The name beside it is
 * the same link and stays the keyboard and screen-reader route, so this one is left out of
 * both rather than announced twice.
 */
function PersonPhoto({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return children;
  return (
    <Link href={href} tabIndex={-1} aria-hidden="true" className="shrink-0 rounded-full">
      {children}
    </Link>
  );
}

function PersonName({ href, name, className }: { href: string | null; name: string; className?: string }) {
  const look = cn("min-w-0 font-medium break-words text-ink", className);
  if (!href) return <span className={look}>{name}</span>;
  return (
    <Link href={href} className={cn(look, "underline-offset-4 hover:underline")}>
      {name}
    </Link>
  );
}

/**
 * What you can do about someone: their draft, the buttons, and the send step. `data-busy` marks
 * it in use, which keeps `PeopleFold` from opening anyone else; `data-draft` that its draft is open.
 */
function PersonTools({
  person: { rec, question, messageId, sentAt },
  contactId,
  onResume,
}: {
  person: AnswerPerson;
  contactId: string;
  /** Told when a draft came back from the Gmail connect redirect, so its row can open. */
  onResume?: (key: string) => void;
}) {
  const key = personKey({ rec });
  // A draft edited before the Gmail connect redirect comes back with the person. Read-only
  // here and cleared in an effect, so a StrictMode double render cannot lose it.
  const [resume] = useState(() => (messageId ? peekSendResumeFor(messageId, contactId) : null));
  useEffect(() => {
    if (!resume) return;
    clearSendResume();
    onResume?.(key);
  }, [resume, onResume, key]);
  const [mode, setMode] = useState<PersonMode>("idle");
  const [draftOpen, setDraftOpen] = useState(Boolean(resume));
  const [sendOpen, setSendOpen] = useState(false);
  const [sent, setSent] = useState<{ at: string; maybe: boolean } | null>(sentAt ? { at: sentAt, maybe: false } : null);

  // Drafts are written when asked for, not with every answer: most would never be read.
  const [draft, setDraft] = useState(resume?.body ?? rec.edited_draft ?? rec.draft_message ?? "");
  const [written, setWritten] = useState(Boolean(draft));
  const [subject, setSubject] = useState("");
  const [drafting, setDrafting] = useState(false);
  // Kept on the saved answer so a reload brings the draft back. Quiet: the text stays on
  // screen whatever happens, and an unsaved answer has nowhere to keep it yet.
  const saveDraft = useMemo(
    () => (messageId ? (text: string) => void saveChatDraft(messageId, contactId, text).catch(() => {}) : undefined),
    [messageId, contactId]
  );
  async function openDraft() {
    if (drafting) return;
    if (written) return setDraftOpen(true);
    setDrafting(true);
    try {
      const result = await draftContactFollowUp(contactId, { channel: "email", intent: question });
      if (result.ok) {
        setDraft(result.body);
        setSubject(result.subject);
        saveDraft?.(result.body);
        setWritten(true);
        setDraftOpen(true);
      } else toast.error(result.error);
    } catch (err) {
      toast.error(friendlyError(err, TOAST_COPY.draftFollowUpFailed));
    } finally {
      setDrafting(false);
    }
  }

  return (
    <div data-busy={mode !== "idle" || draftOpen || drafting || undefined} data-draft={draftOpen || undefined} className="space-y-3">
      {sent && <SentLine name={rec.name} maybe={sent.maybe} at={formatSentAt(sent.at)} />}
      <PersonActions
        contactId={contactId}
        name={rec.name}
        suggestedAction={rec.suggested_action}
        mode={mode}
        setMode={setMode}
        draftOpen={draftOpen}
        closeDraft={() => setDraftOpen(false)}
        main={
          draftOpen ? (
            messageId && !sent && <SendEmailButton onClick={() => setSendOpen(true)} disabled={!draft.trim()} />
          ) : (
            <ChatButton onClick={() => void openDraft()} disabled={drafting}>
              {drafting ? <Loader2 className="animate-spin" aria-hidden /> : <Mail aria-hidden />}
              {/* A small phone is too narrow for the whole label beside the other two buttons. */}
              {drafting ? (
                <span>
                  Draft<span className="hidden @[20rem]:inline">ing…</span>
                </span>
              ) : written ? (
                "See draft"
              ) : (
                <span>
                  Draft<span className="hidden @[20rem]:inline"> message</span>
                </span>
              )}
            </ChatButton>
          )
        }
        draft={
          written && (
            <DraftEditor
              text={draft}
              onText={setDraft}
              subject={subject}
              name={rec.name}
              onSave={saveDraft}
              onClose={() => setDraftOpen(false)}
            />
          )
        }
      />
      {messageId && (
        <GmailSendDialog
          open={sendOpen}
          onOpenChange={setSendOpen}
          messageId={messageId}
          contactId={contactId}
          name={rec.name}
          body={draft}
          subject={subject || undefined}
          onSent={(at, maybe) => {
            setSent({ at, maybe });
            setDraftOpen(false);
          }}
          onUndone={() => {
            setSent(null);
            setDraftOpen(true);
          }}
        />
      )}
    </div>
  );
}

/** One person in an answer on `/chat`: a card of their own, buttons at its foot. */
export const PersonCard = memo(function PersonCard(person: AnswerPerson) {
  const { rec, photoUrl } = person;
  const { href, who, why } = describe(person);
  return (
    <div className={cn(SURFACE, "flex min-w-0 flex-col gap-3.5 p-4.5")}>
      <div className="flex min-w-0 items-center gap-3.25">
        <PersonPhoto href={href}>
          <PersonMark contactId={rec.contact_id} name={rec.name} photoUrl={photoUrl} />
        </PersonPhoto>
        <div className="min-w-0">
          <PersonName href={href} name={rec.name} className="text-[1.0625rem] leading-5.75" />
          {who && <p className="text-sm break-words text-muted-foreground">{who}</p>}
        </div>
      </div>
      {(why || rec.suggested_action) && (
        <div className="flex-1 space-y-1.25 text-[0.9375rem] leading-5.5">
          {why && <p className="text-muted-foreground">{why}</p>}
          {rec.suggested_action && <p className="font-medium">Next: {rec.suggested_action}</p>}
        </div>
      )}
      {rec.contact_id && <PersonTools person={person} contactId={rec.contact_id} />}
    </div>
  );
});

/**
 * One person in the ask bar's list: who they are and why the answer picked them, and once open,
 * the suggested next step and what you can do about it. `PeopleFold` decides which one is open.
 */
export const PersonRow = memo(function PersonRow({
  open,
  onOpen,
  onHover,
  onLeave,
  ...person
}: AnswerPerson & {
  open: boolean;
  /** Absent when they are the only one: always open, so no arrow. */
  onOpen?: (key: string) => void;
  onHover?: (key: string) => void;
  onLeave?: () => void;
}) {
  const id = useId();
  const { rec, photoUrl, company } = person;
  const key = personKey(person);
  const { href, who, why } = describe(person);
  const canOpen = opens(person);

  return (
    <div
      data-open={open || undefined}
      className="px-4 py-3.5"
      // Movement, not entry: scrolling the page under a still pointer must open nobody. A
      // held button is a text selection passing through.
      onPointerMove={(e) => {
        if (canOpen && !open && e.pointerType === "mouse" && !e.buttons && (e.movementX || e.movementY)) onHover?.(key);
      }}
      onPointerLeave={onLeave}
      // Keyboard focus only: opening on a mouse press would slide the row out from under the click.
      onFocus={(e) => {
        if (canOpen && !open && e.target.matches(":focus-visible")) onOpen?.(key);
      }}
      onClick={() => {
        if (canOpen && !open) onOpen?.(key);
      }}
    >
      <div className="flex items-start gap-3">
        <PersonPhoto href={href}>
          <PersonMark contactId={rec.contact_id} name={rec.name} photoUrl={photoUrl} company={company} />
        </PersonPhoto>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <PersonName href={href} name={rec.name} className="text-base" />
            {who && <span className="min-w-0 text-sm text-muted-foreground">{who}</span>}
          </div>
          {why && <p className="text-[0.9375rem] leading-snug text-muted-foreground">{why}</p>}
        </div>
        {canOpen && onOpen && (
          <ChatButton
            kind="bare"
            icon
            aria-label={`${rec.name}, actions`}
            aria-expanded={open}
            aria-controls={id}
            // One is always open, so the open one's arrow has nothing to do.
            aria-disabled={open || undefined}
            className="-mr-2"
          >
            <ChevronDown className={cn("transition-transform duration-200 ease-house motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
          </ChatButton>
        )}
      </div>

      {canOpen && (
        <div
          id={id}
          className={cn(
            "grid transition-[grid-template-rows] duration-200 ease-house motion-reduce:transition-none",
            open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          )}
        >
          {/* -m-1 p-1: room for a button's focus ring, which this box would otherwise clip. */}
          <div
            className={cn(
              "-mx-1 min-h-0 overflow-hidden px-1 transition-[visibility] duration-200 motion-reduce:transition-none",
              !open && "invisible"
            )}
          >
            <div className="space-y-3 pt-3 pb-1 @lg:pl-14">
              {rec.suggested_action && <p className="text-[0.9375rem] leading-snug font-medium">Next: {rec.suggested_action}</p>}
              {rec.contact_id && <PersonTools person={person} contactId={rec.contact_id} onResume={onOpen} />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
