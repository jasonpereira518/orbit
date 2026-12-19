"use client";

import { Loader2, Mail } from "lucide-react";
import Link from "next/link";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";

import { draftContactFollowUp } from "@/actions/contacts";
import { saveChatDraft } from "@/actions/chat";
import { ChatCard, ChatChip, PersonMark, SendEmailButton, SentLine, type CardDensity } from "@/components/chat/cards/chat-card";
import { DraftEditor } from "@/components/chat/draft-editor";
import { GmailSendDialog } from "@/components/chat/gmail-send-dialog";
import { useQuickActions } from "@/components/chat/cards/contact-quick-actions";
import type { ChatRecommendation } from "@/db/schema";
import { clearSendResume, peekSendResumeFor } from "@/lib/chat-send-resume";
import { companyBrandText } from "@/lib/company-brand";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";
import { cn } from "@/lib/utils";

export function formatSentAt(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** "Title · Company", the company in its brand colour. */
function RoleLine({ role, company }: { role?: string | null; company?: string | null }) {
  const brand = companyBrandText(company);
  return (
    <>
      {role}
      {role && company && " · "}
      {company && (
        <span className={cn("font-medium", brand?.className)} style={brand?.style}>
          {company}
        </span>
      )}
    </>
  );
}

/**
 * A person a chat answer named, on `/chat` and in the ask bar alike: who they are (photo,
 * company logo and brand colour), why the answer picked them, and what you can do about it
 * without leaving chat: draft a message, send it, set a reminder, log a touch or a note.
 */
export const ContactCard = memo(function ContactCard({
  rec,
  question,
  role,
  company,
  photoUrl,
  messageId,
  sentAt,
  density = "full",
}: {
  rec: ChatRecommendation;
  /** The question the answer was for — what a draft written on demand is about. */
  question?: string;
  /** Their title, from retrieval's own rows. Absent on a reloaded thread, which is fine. */
  role?: string | null;
  /** Their company: the logo badge, the brand ring and the tinted name. */
  company?: string | null;
  /** The contact's stored photo, when the activity steps learned it. */
  photoUrl?: string | null;
  /** The saved answer this card belongs to. Absent until it is saved, which hides Send. */
  messageId?: string;
  /** When this draft was already emailed to this person, from the timeline. */
  sentAt?: string;
  density?: CardDensity;
}) {
  // A draft edited before the Gmail connect redirect comes back with the person. Read-only
  // here and cleared in an effect, so a StrictMode double render cannot lose it.
  const [resume] = useState(() =>
    messageId && rec.contact_id ? peekSendResumeFor(messageId, rec.contact_id) : null
  );
  useEffect(() => {
    if (resume) clearSendResume();
  }, [resume]);
  const [sendOpen, setSendOpen] = useState(false);
  const [sendBody, setSendBody] = useState("");
  const [sent, setSent] = useState<{ at: string; maybe: boolean } | null>(
    sentAt ? { at: sentAt, maybe: false } : null
  );
  const href = rec.recruiter_id
    ? `/recruiters/${rec.recruiter_id}`
    : rec.contact_id
      ? `/contacts/${rec.contact_id}`
      : null;
  // A person the answer placed inline (`::people`) carries the server's role line as its
  // reason and no next step: the answer's own sentence says why, so the card shows who.
  const placed = !rec.recruiter_id && !rec.suggested_action;
  const subtitle: ReactNode = rec.recruiter_id
    ? "Recruiter"
    : role || company
      ? <RoleLine role={role} company={company} />
      : placed
        ? rec.reason || undefined
        : undefined;

  // Drafts are written when asked for, not with every answer — most would never be read.
  const [draft, setDraft] = useState(rec.edited_draft ?? rec.draft_message);
  const [drafting, setDrafting] = useState(false);
  // Kept on the saved answer so a reload brings the draft back. Quiet: the text stays on
  // screen whatever happens, and an unsaved answer has nowhere to keep it yet.
  const contactId = rec.contact_id;
  const saveDraft = useMemo(
    () =>
      messageId && contactId
        ? (text: string) => void saveChatDraft(messageId, contactId, text).catch(() => {})
        : undefined,
    [messageId, contactId]
  );
  async function writeDraft() {
    if (!rec.contact_id || drafting) return;
    setDrafting(true);
    try {
      const result = await draftContactFollowUp(rec.contact_id, { channel: "email", intent: question });
      if (result.ok) {
        setDraft(result.body);
        saveDraft?.(result.body);
      } else toast.error(result.error);
    } catch (err) {
      toast.error(friendlyError(err, TOAST_COPY.draftFollowUpFailed));
    } finally {
      setDrafting(false);
    }
  }
  const showDraft = Boolean(draft || resume);
  // Always called (hooks); only shown for a person who is a contact.
  const quick = useQuickActions({ contactId: rec.contact_id ?? "", name: rec.name, suggestedAction: rec.suggested_action });

  const mark = (
    <PersonMark contactId={rec.contact_id} name={rec.name} photoUrl={photoUrl} company={company} density={density} />
  );

  return (
    <ChatCard
      density={density}
      // An open draft needs the room: in a grid of cards it takes the whole row.
      className={cn("h-full", showDraft && "col-span-full")}
      mark={
        href ? (
          // The picture opens the profile too — it is the obvious thing to click. The name
          // beside it is the same link and stays the keyboard and screen-reader route, so this
          // one is left out of both rather than announced twice.
          <Link
            href={href}
            tabIndex={-1}
            aria-hidden="true"
            className="shrink-0 rounded-full transition-transform hover:scale-105"
          >
            {mark}
          </Link>
        ) : (
          mark
        )
      }
      title={
        href ? (
          <Link href={href} className="block truncate hover:text-primary hover:underline">
            {rec.name}
          </Link>
        ) : (
          <span className="block truncate">{rec.name}</span>
        )
      }
      subtitle={subtitle}
      actions={
        rec.contact_id ? (
          <>
            {!showDraft && (
              <ChatChip onClick={writeDraft} disabled={drafting}>
                {drafting ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : (
                  <Mail className="size-3.5" aria-hidden />
                )}
                {drafting ? "Drafting…" : "Draft"}
              </ChatChip>
            )}
            {quick.chips}
          </>
        ) : undefined
      }
    >
      {((!placed && rec.reason) || rec.suggested_action) && (
        <div className="space-y-1 text-xs leading-snug">
          {!placed && rec.reason && <p className="text-muted-foreground">{rec.reason}</p>}
          {rec.suggested_action && (
            <p>
              <span className="font-medium">Next: </span>
              {rec.suggested_action}
            </p>
          )}
        </div>
      )}
      {rec.contact_id && quick.panel}
      {showDraft && (
        <DraftEditor
          initial={resume?.body ?? draft ?? ""}
          name={rec.name}
          onSave={saveDraft}
          actions={
            messageId && rec.contact_id
              ? (text) =>
                  sent ? (
                    <SentLine name={rec.name} maybe={sent.maybe} at={formatSentAt(sent.at)} />
                  ) : (
                    <SendEmailButton
                      onClick={() => {
                        setSendBody(text);
                        setSendOpen(true);
                      }}
                    />
                  )
              : undefined
          }
        />
      )}
      {messageId && rec.contact_id && (
        <GmailSendDialog
          open={sendOpen}
          onOpenChange={setSendOpen}
          messageId={messageId}
          contactId={rec.contact_id}
          name={rec.name}
          body={sendBody}
          onSent={(at, maybe) => setSent({ at, maybe })}
          onUndone={() => setSent(null)}
        />
      )}
    </ChatCard>
  );
});
