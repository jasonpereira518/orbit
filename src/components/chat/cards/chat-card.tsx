"use client";

import { Check, Loader2, Send, Undo2, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { CompanyMark } from "@/components/recruiters/company-chip";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { cn } from "@/lib/utils";

/** The one surface every chat card and panel sits on. Dark steps down from the chat's own panel. */
const SURFACE = "rounded-[18px] border bg-card dark:bg-muted";

/**
 * The one card every chat answer draws for a thing: drafts, confirm cards, meetings, reminders
 * and companies (people share a `ChatPanel`). One shell, one mark on the left (a circle for a
 * person, a rounded square for a thing) and at most one filled button. `/chat` uses `full`; the
 * ask bar's narrower panel uses `compact`.
 */
export type CardDensity = "full" | "compact";

export function ChatCard({
  mark,
  title,
  subtitle,
  trailing,
  actions,
  children,
  density = "full",
  tone = "default",
  className,
  ...rest
}: {
  mark?: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Beside the title, at the far edge: an Open link, a time pill. */
  trailing?: ReactNode;
  /** The card's controls, in one row along the bottom. */
  actions?: ReactNode;
  children?: ReactNode;
  density?: CardDensity;
  /** A destructive confirm card wears a red edge until it is settled. */
  tone?: "default" | "destructive";
} & Omit<ComponentProps<"div">, "title">) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col",
        SURFACE,
        density === "compact" ? "gap-2.5 px-3.5 py-3" : "gap-3 px-4 py-3.5",
        tone === "destructive" && "border-destructive/40",
        className
      )}
      {...rest}
    >
      {(mark || title) && (
        <div className="flex min-w-0 items-center gap-3">
          {mark}
          <div className="min-w-0 flex-1">
            {title && <div className="min-w-0 text-base leading-snug font-medium text-foreground">{title}</div>}
            {subtitle && <div className="truncate text-sm text-muted-foreground">{subtitle}</div>}
          </div>
          {trailing}
        </div>
      )}
      {children}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Several of one kind in one surface, a line between each (chat's people). */
export function ChatPanel({ children, className, ...rest }: ComponentProps<"div">) {
  return (
    <div className={cn("divide-y overflow-hidden", SURFACE, className)} {...rest}>
      {children}
    </div>
  );
}

const MARK_SIZE: Record<CardDensity, string> = { full: "size-11", compact: "size-10" };

/** A person: their photo (or the illustration), with their company's logo as a badge on the corner. */
export function PersonMark({
  contactId,
  name,
  photoUrl,
  company,
  density = "full",
}: {
  contactId?: string | null;
  name: string;
  photoUrl?: string | null;
  company?: string | null;
  density?: CardDensity;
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
        className={MARK_SIZE[density]}
      />
      {company && (
        <CompanyMark name={company} size="badge" className="absolute -right-1 -bottom-0.5 ring-2 ring-card dark:ring-muted" />
      )}
    </span>
  );
}

const KIND_TONE = {
  neutral: "bg-muted text-muted-foreground dark:bg-foreground/[0.07]",
  meeting: "bg-kind-meeting/12 text-kind-meeting-ink",
  reminder: "bg-gold/15 text-gold-ink",
  overdue: "bg-warning-surface text-warning",
  destructive: "bg-destructive/10 text-destructive",
} as const;

/** A thing (a meeting, a reminder, a kind of change): an icon on a tinted rounded square. */
export function KindMark({
  icon: Icon,
  tone = "neutral",
  density = "full",
}: {
  icon: LucideIcon;
  tone?: keyof typeof KIND_TONE;
  density?: CardDensity;
}) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center rounded-xl", MARK_SIZE[density], KIND_TONE[tone])}>
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

const BUTTON_KIND = {
  line: "border bg-card text-foreground hover:bg-muted dark:bg-transparent dark:hover:bg-foreground/5",
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  bare: "text-muted-foreground hover:bg-muted hover:text-foreground dark:hover:bg-foreground/5",
} as const;

/**
 * Every button on a chat card, one size: 34px, and a real 44px on touch, so neighbours can sit
 * 8px apart without their hit areas meeting. An icon and a word; `icon` is for the few that
 * are only an icon, which need an `aria-label`.
 */
export function chatButton(kind: keyof typeof BUTTON_KIND = "line", icon = false) {
  return cn(
    "relative inline-flex h-8.5 shrink-0 items-center justify-center gap-1.5 rounded-[10px] text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none disabled:opacity-60 pointer-coarse:h-11 [&_svg]:size-4 [&_svg]:shrink-0",
    icon ? "w-8.5 pointer-coarse:w-11" : kind === "bare" ? "px-2" : "px-3",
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

/** What a draft's send button turns into once Gmail took it. */
export function SentLine({ name, maybe, at }: { name?: string | null; maybe: boolean; at?: string }) {
  return (
    <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <Check className="size-4 text-primary" aria-hidden />
      {maybe ? "May have been sent — check your Sent folder" : `Sent${name ? ` to ${name}` : ""}`}
      {!maybe && at ? ` · ${at}` : null}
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
