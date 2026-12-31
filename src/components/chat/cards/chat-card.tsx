"use client";

import { Check, Loader2, Send, Undo2, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { CompanyMark } from "@/components/recruiters/company-chip";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { isScheduledSend } from "@/lib/chat-send";
import { formatDayTime } from "@/lib/dates";
import { formatScheduled } from "@/lib/email/schedule-presets";
import { cn } from "@/lib/utils";

/** The one surface every chat card and panel sits on: the chat's own white, set apart by its border. */
export const SURFACE = "rounded-[18px] border bg-card";

/** One thing on its own surface: a person, a message draft. Everything else shares a `ChatPanel`, in rows. */
export function ChatCard({
  mark,
  title,
  subtitle,
  trailing,
  children,
  className,
  ...rest
}: {
  mark?: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Beside the title, at the far edge. */
  trailing?: ReactNode;
  children?: ReactNode;
} & Omit<ComponentProps<"div">, "title">) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-3 px-4 py-3.5", SURFACE, className)} {...rest}>
      <div className="flex min-w-0 items-center gap-3">
        {mark}
        <div className="min-w-0 flex-1">
          {title && <div className="min-w-0 text-base leading-snug font-medium text-foreground">{title}</div>}
          {subtitle && <div className="text-sm break-words text-muted-foreground">{subtitle}</div>}
        </div>
        {trailing}
      </div>
      {children}
    </div>
  );
}

/** One surface, a line between each row: an answer's people, meetings, reminders, a company, changes. */
export function ChatPanel({ children, className, ...rest }: ComponentProps<"div">) {
  return (
    <div className={cn("@container shrink-0 divide-y overflow-hidden", SURFACE, className)} {...rest}>
      {children}
    </div>
  );
}

/**
 * One thing in a panel: its mark, its words, its buttons at the far edge. Where the panel is
 * narrow (a phone, the ask bar) the buttons drop under the words; `inline` keeps a single small
 * one beside them. At most one filled button a row.
 */
export function ChatRow({
  mark,
  title,
  actions,
  inline = false,
  below,
  children,
  className,
  ...rest
}: {
  mark: ReactNode;
  title: ReactNode;
  actions?: ReactNode;
  inline?: boolean;
  /** What an action opens: full width, under the row. */
  below?: ReactNode;
  /** The lines under the title. */
  children?: ReactNode;
} & Omit<ComponentProps<"div">, "title">) {
  return (
    <div className={cn("px-4 py-3.5", className)} {...rest}>
      <div
        className={cn(
          "grid gap-x-3",
          inline
            ? "grid-cols-[auto_minmax(0,1fr)_auto] items-center"
            : "grid-cols-[auto_minmax(0,1fr)] items-start @md:grid-cols-[auto_minmax(0,1fr)_auto] @md:items-center"
        )}
      >
        {mark}
        <div className="min-w-0">
          <div className="text-base leading-snug font-medium break-words text-foreground">{title}</div>
          {children}
        </div>
        {actions && <div className={cn("flex items-center gap-2", !inline && "col-start-2 mt-3 flex-wrap @md:col-start-3 @md:mt-0")}>{actions}</div>}
      </div>
      {below}
    </div>
  );
}


/** A person: their photo (or the illustration), with their company's logo as a badge on the corner. */
export function PersonMark({
  contactId,
  name,
  photoUrl,
  company,
}: {
  contactId?: string | null;
  name: string;
  photoUrl?: string | null;
  company?: string | null;
}) {
  return (
    // inline-flex, not inline: inside a profile link this span is not a flex item, and an
    // inline box is no anchor for the badge below.
    <span className="relative inline-flex shrink-0">
      <ContactAvatar
        contactId={contactId ?? null}
        fullName={name}
        profileImageUrl={photoUrl}
        size="sm"
        className="size-11.5"
      />
      {company && (
        <CompanyMark name={company} size="badge" className="absolute -right-1 -bottom-0.5 ring-2 ring-card" />
      )}
    </span>
  );
}

const KIND_TONE = {
  neutral: "bg-muted text-muted-foreground dark:bg-foreground/[0.07]",
  destructive: "bg-destructive/10 text-destructive",
} as const;

/** A thing with no face (a kind of change, a draft to nobody yet): an icon on a rounded square. */
export function KindMark({
  icon: Icon,
  tone = "neutral",
}: {
  icon: LucideIcon;
  tone?: keyof typeof KIND_TONE;
}) {
  return (
    <span className={cn("flex size-11.5 shrink-0 items-center justify-center rounded-xl", KIND_TONE[tone])}>
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

const BUTTON_KIND = {
  line: "border bg-card text-foreground hover:bg-muted dark:bg-transparent dark:hover:bg-foreground/5",
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  danger: "border border-destructive/40 text-destructive hover:bg-destructive/10",
  bare: "text-muted-foreground hover:bg-muted hover:text-foreground dark:hover:bg-foreground/5",
} as const;

/**
 * Every button on a chat card, one size: 32px, and a real 44px on touch, so neighbours can sit
 * 8px apart without their hit areas meeting. An icon and a word; `icon` is for the few that
 * are only an icon, which need an `aria-label`.
 */
export function chatButton(kind: keyof typeof BUTTON_KIND = "line", icon = false) {
  return cn(
    "relative inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[10px] text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none disabled:opacity-60 pointer-coarse:h-11 [&_svg]:size-4 [&_svg]:shrink-0",
    icon ? "w-8 pointer-coarse:w-11" : kind === "bare" ? "px-2" : "px-3",
    BUTTON_KIND[kind]
  );
}

export function ChatButton({
  kind,
  icon,
  className,
  ...rest
}: { kind?: keyof typeof BUTTON_KIND; icon?: boolean } & ComponentProps<"button">) {
  return <button type="button" className={cn(chatButton(kind, icon), className)} {...rest} />;
}

/** A button that is only an icon. Its name is required, and is the tooltip too. */
export function CardAction({ label, ...rest }: { label: string } & Omit<ComponentProps<typeof ChatButton>, "kind" | "icon">) {
  return <ChatButton kind="bare" icon aria-label={label} title={label} {...rest} />;
}

/**
 * What a card just saved, as one sentence that wraps as text so Undo stays beside the words it
 * undoes ("Logged a touch today · Undo"). Lives in a list with `aria-live`, held by the caller.
 */
export function UndoLine({ text, onUndo, busy, undoing }: { text: string; onUndo: () => void; busy?: boolean; undoing?: boolean }) {
  return (
    <li className="flex items-start gap-1.5 text-sm leading-5 text-muted-foreground">
      <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <span>
        {text} ·{" "}
        <button
          type="button"
          onClick={onUndo}
          disabled={busy}
          className="relative inline-flex tap-target items-center gap-1 align-bottom text-primary underline underline-offset-2 disabled:opacity-50"
          aria-label={`Undo: ${text}`}
        >
          {undoing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Undo2 className="size-3.5" aria-hidden />}
          Undo
        </button>
      </span>
    </li>
  );
}

/** The one filled button an email draft gets. It opens the review step; nothing goes out from here. */
export function SendEmailButton(props: Omit<ComponentProps<typeof ChatButton>, "children" | "kind">) {
  return (
    <ChatButton kind="primary" {...props}>
      <Send aria-hidden /> Send email
    </ChatButton>
  );
}

/**
 * What a draft's send button turns into once it has gone, or is booked to. `oneOfSeveral`: the
 * answer holds more emails to them, and what is on record doesn't say which of them this was.
 */
export function SentLine({ name, at, oneOfSeveral = false }: { name?: string | null; at?: string; oneOfSeveral?: boolean }) {
  const when = at && !Number.isNaN(Date.parse(at)) ? new Date(at) : null;
  const scheduled = when && isScheduledSend(at!);
  return (
    <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <Check className="size-4 shrink-0 text-primary" aria-hidden />
      {scheduled
        ? `${oneOfSeveral ? "An email from this answer is scheduled" : "Scheduled"} for ${formatScheduled(when, new Date()).replace(/^around /, "")}`
        : `${oneOfSeveral ? "An email from this answer went" : "Sent"}${name ? ` to ${name}` : oneOfSeveral ? " out" : ""}${when ? ` · ${formatDayTime(when)}` : ""}`}
    </p>
  );
}

/** A Copy button's tick: `flash()` after a copy lands, and it clears itself. */
export function useCopied(ms = 1600) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const flash = useCallback(() => {
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), ms);
  }, [ms]);
  return [copied, flash] as const;
}
