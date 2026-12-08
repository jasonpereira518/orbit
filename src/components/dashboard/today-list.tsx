/**
 * The dashboard's main card: one ranked list of what to do today, five rows at most, each with
 * one action. Ranking lives in `src/lib/dashboard-today.ts`; this only draws it.
 */
import Link from "next/link";
import { Bell, CalendarDays, Sparkles, Video } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { TodayDraftButton } from "@/components/dashboard/today-draft-button";
import { ReminderDoneSnooze } from "@/components/reminders/reminder-done-snooze";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { IntentLink } from "@/components/ui/intent-link";
import type { TodayCandidate } from "@/lib/dashboard-today";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { cn } from "@/lib/utils";

export type TodayRow = TodayCandidate & {
  title: string;
  href: string | null;
  sub: string | null;
  /** A warning pill, e.g. "3 days late". */
  badge: string | null;
  /** A meeting's start, already formatted in the viewer's zone. */
  time: string | null;
  avatar: { contactId: string; fullName: string; firstName: string | null; url: string | null } | null;
  action:
    | { type: "prep"; prep: string | null; join: string | null }
    | { type: "draft"; contactId: string; contactName: string }
    | { type: "done"; reminderId: string }
    | { type: "open" };
};

function RowIcon({ row }: { row: TodayRow }) {
  if (row.avatar) {
    return (
      <ContactAvatar
        contactId={row.avatar.contactId}
        firstName={row.avatar.firstName}
        fullName={row.avatar.fullName}
        profileImageUrl={row.avatar.url}
        // Only for meeting guests, as before: every guest has an email to look up, while a
        // row per follow-up hitting the avatar route on each load runs into its rate limit.
        resolveOnDemand={row.kind === "meeting"}
        size="sm"
      />
    );
  }
  const Icon = row.kind === "meeting" ? CalendarDays : row.kind === "suggestion" ? Sparkles : Bell;
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
      <Icon className="size-3.5" aria-hidden />
    </span>
  );
}

function RowAction({ row }: { row: TodayRow }) {
  const a = row.action;
  if (a.type === "draft") return <TodayDraftButton contactId={a.contactId} contactName={a.contactName} />;
  if (a.type === "done") return <ReminderDoneSnooze id={a.reminderId} />;
  if (a.type === "prep") {
    return (
      <span className="flex shrink-0 items-center gap-1.5">
        {a.join && (
          <a
            href={a.join}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "gap-1.5")}
          >
            <Video aria-hidden />
            Join
          </a>
        )}
        {a.prep && (
          <Link href={a.prep} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
            Prep
          </Link>
        )}
      </span>
    );
  }
  return (
    <Link href={row.href ?? "/reminders"} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "shrink-0")}>
      Open
    </Link>
  );
}

export function TodayList({ rows, moreThisWeek }: { rows: TodayRow[]; moreThisWeek: number }) {
  return (
    <Card className="min-w-0 border-border/70 shadow-none" {...tourAnchor("dashboard.today")}>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle as="h2" className="text-base">
          Today{rows.length > 0 && <span className="ml-1.5 font-normal text-muted-foreground">· {rows.length}</span>}
        </CardTitle>
        <Link href="/reminders" className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
          All reminders
        </Link>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <div className="py-6 text-center">
            <p className="font-medium text-ink">You’re clear today</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Nothing due and no meetings left.{" "}
              <Link href="/contacts" className="text-primary underline underline-offset-2">
                Browse your contacts
              </Link>
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border/60">
            {rows.map((row) => (
              <li key={row.key} className="flex items-center gap-3 py-2.5 text-sm">
                {row.time && (
                  <span className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{row.time}</span>
                )}
                <RowIcon row={row} />
                <span className="min-w-0 flex-1">
                  {row.href ? (
                    <IntentLink href={row.href} className="block truncate font-medium text-ink underline-offset-2 hover:underline">
                      {row.title}
                    </IntentLink>
                  ) : (
                    <span className="block truncate font-medium text-ink">{row.title}</span>
                  )}
                  {row.sub && <span className="block truncate text-xs text-muted-foreground">{row.sub}</span>}
                </span>
                {row.badge && (
                  <span className="shrink-0 rounded-full bg-amber-500/10 px-2 py-0.5 text-2xs font-medium text-amber-700 dark:text-warning">
                    {row.badge}
                  </span>
                )}
                <RowAction row={row} />
              </li>
            ))}
          </ul>
        )}
        {moreThisWeek > 0 && (
          <Link
            href="/reminders"
            className="mt-2 block border-t border-border/60 pt-3 text-xs text-muted-foreground hover:text-ink"
          >
            {moreThisWeek} more this week
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
