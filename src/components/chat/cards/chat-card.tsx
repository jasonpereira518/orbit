"use client";

import { Check, Loader2, Mail, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { CompanyMark } from "@/components/recruiters/company-chip";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { companyBrandColor } from "@/lib/company-brand";
import { cn } from "@/lib/utils";

/**
 * The one card every chat answer draws: people, drafts, confirm cards, and later meetings,
 * reminders and companies. One shell (corners, edge, fill, padding), one mark on the left (a
 * circle for a person, a rounded square for a thing), quiet icon actions, and at most one
 * filled button. `/chat` uses `full`; the ask bar's narrower panel uses `compact`.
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
        "flex min-w-0 flex-col rounded-xl border bg-background",
        density === "compact" ? "gap-2 px-3 py-2.5" : "gap-2.5 p-3",
        tone === "destructive" ? "border-destructive/40" : "border-border/70",
        className
      )}
      {...rest}
    >
      {(mark || title) && (
        <div className="flex min-w-0 items-center gap-2.5">
          {mark}
          <div className="min-w-0 flex-1">
            {title && <div className="min-w-0 text-sm leading-snug font-medium text-foreground">{title}</div>}
            {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
          </div>
          {trailing}
        </div>
      )}
      {children}
      {actions && <div className="flex flex-wrap items-center gap-1 pointer-coarse:gap-4">{actions}</div>}
    </div>
  );
}

const MARK_SIZE: Record<CardDensity, string> = { full: "size-9", compact: "size-8" };

/**
 * A person: their photo (or the illustration), ringed in their company's brand colour, with the
 * company's logo as a badge on the corner. No company, no ring and no badge.
 */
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
  const ring = company ? companyBrandColor(company) : null;
  return (
    // inline-flex, not inline: under ContactCard's profile link this span is not a flex item,
    // and an inline box is no anchor for the ring and badge below.
    <span className="relative inline-flex shrink-0">
      <ContactAvatar
        contactId={contactId ?? null}
        fullName={name}
        profileImageUrl={photoUrl}
        size="sm"
        className={MARK_SIZE[density]}
      />
      {ring && (
        // Two shadows: a gap in the card's own colour, then the brand. Painted outside the
        // avatar so the photo keeps its size.
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full"
          style={{ boxShadow: `0 0 0 2px var(--background), 0 0 0 3.5px ${ring}` }}
        />
      )}
      {company && (
        <CompanyMark name={company} size="badge" className="absolute -right-1 -bottom-1 ring-[1.5px] ring-background" />
      )}
    </span>
  );
}

const KIND_TONE = {
  neutral: "bg-muted text-muted-foreground",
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
  icon: typeof Mail;
  tone?: keyof typeof KIND_TONE;
  density?: CardDensity;
}) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center rounded-[10px]", MARK_SIZE[density], KIND_TONE[tone])}>
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

/** A quiet icon button: the card's everyday actions. Its name is required. */
export function CardAction({
  label,
  showLabel = false,
  children,
  className,
  ...rest
}: {
  /** What a screen reader says, and the tooltip. Shown as text too with `showLabel`. */
  label: string;
  showLabel?: boolean;
  children: ReactNode;
} & Omit<ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      aria-label={showLabel ? undefined : label}
      title={label}
      className={cn(
        "relative inline-flex h-7 tap-target items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none disabled:opacity-50",
        showLabel ? "px-2" : "w-7",
        className
      )}
      {...rest}
    >
      {children}
      {showLabel && label}
    </button>
  );
}

/**
 * What a card just saved, as one sentence that wraps as text so Undo stays beside the words it
 * undoes ("Logged a touch today · Undo"). Lives in a list with `aria-live`, held by the caller.
 */
export function UndoLine({ text, onUndo, busy, undoing }: { text: string; onUndo: () => void; busy?: boolean; undoing?: boolean }) {
  return (
    <li className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
      <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
      <span>
        {text} ·{" "}
        <button
          type="button"
          onClick={onUndo}
          disabled={busy}
          className="relative inline-flex tap-target items-center gap-1 align-bottom text-primary underline underline-offset-2 disabled:opacity-50"
          aria-label={`Undo: ${text}`}
        >
          {undoing ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Undo2 className="size-3" aria-hidden />}
          Undo
        </button>
      </span>
    </li>
  );
}

/** The outlined pill: follow-up questions, rewrite chips, Draft, Copy. */
export const CHAT_CHIP =
  "relative inline-flex h-7 tap-target items-center gap-1.5 rounded-full border border-border/70 bg-background px-2.5 text-xs font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none disabled:opacity-60";

export function ChatChip({ className, ...rest }: ComponentProps<"button">) {
  return <button type="button" className={cn(CHAT_CHIP, className)} {...rest} />;
}

/** The one filled button an email draft gets. Shared by a person's card and a draft block. */
export function SendEmailButton({ className, ...rest }: Omit<ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      className={cn(
        "relative inline-flex h-7 tap-target items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none",
        className
      )}
      {...rest}
    >
      <Mail className="size-3.5" aria-hidden /> Send email…
    </button>
  );
}

/** What a draft's send button turns into once Gmail took it. */
export function SentLine({ name, maybe, at }: { name?: string | null; maybe: boolean; at?: string }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Check className="size-3.5 text-primary" aria-hidden />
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
