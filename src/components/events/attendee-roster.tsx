"use client";

/**
 * The roster, and the "who did I actually meet" checklist.
 *
 * Ticking people and pressing "Log these people" opens the event's debrief (/capture with the
 * event and their ids), where the user adds a line about each and reviews the cards — the same
 * path as typing names from memory, so every person met gets a note and a follow-up. There is
 * no second write path from here; capture's review is where an ambiguous match is resolved.
 *
 * ## Three states, not two
 *
 * A row is one of: LINKED (connected to a contact from this event), MATCHED (already someone
 * in your network, but not yet attached to this event), or NEW. Before, matched and new were
 * indistinguishable — someone you have known for a year looked exactly like a stranger until
 * you connected them and found out. A matched row is still worth selecting: logging it is
 * what puts this event on their timeline.
 *
 * Matches arrive with the rows rather than streaming in behind them, because "Hide people I
 * know" filters on them. Streaming would re-sort the list under the user a second after it
 * painted, which is worse than showing the skeleton for that second.
 *
 * Imports only pure modules from `@/lib/events/*` (types) plus the server actions. It must
 * never reach `store.ts` or anything touching `@/db` — `src/lib/surfaces.ts` records that a
 * client component transitively importing the database fails the build with a `node:fs`
 * chunking error naming neither file.
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { IntentLink } from "@/components/ui/intent-link";
import { Check, ExternalLink, Loader2, MessageCircle, MessageCircleOff, MoreHorizontal, NotebookPen, Pencil, Search, Sparkles, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/toast";
import {
  batchFindRosterLinkedInsAction,
  findAttendeeLinkedInAction,
  removeSpokenToConnection,
  setSpokeTo,
} from "@/actions/events";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import type { RosterRow } from "@/lib/events/types";
import { EditAttendeeDialog } from "./edit-attendee-dialog";
import { friendlyError } from "@/lib/errors";

/** "2nd", "3rd", "4th" — because "2 events together" reads as a count, not a streak. */
function ordinalSuffix(value: number): string {
  if (value % 100 >= 11 && value % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][value % 10] ?? "th";
}

/** Matches MAX_DEBRIEF_GUESTS on /capture: the ids ride in the URL, and a debrief is a handful. */
const MAX_LOGGED = 25;

/** One roster row already recognised as somebody in your network. */
export type RosterMatch = {
  attendeeId: string;
  contactId: string;
  contactName: string | null;
};

/**
 * Shown only for host and speaker. "Attendee" is the assumed case and badging it would put a
 * label on nearly every row, which is how a badge stops carrying information.
 */
const ROLE_LABEL: Partial<Record<NonNullable<RosterRow["attendeeRole"]>, string>> = {
  host: "Host",
  speaker: "Speaker",
};

const SOURCE_LABEL: Record<RosterRow["source"], string> = {
  paste: "Pasted",
  csv: "CSV",
  screenshot: "Screenshot",
  page: "Event page",
  // Not "the host published this person" but "you were both on the invite" — a weaker claim,
  // and the badge has to make the difference visible.
  calendar: "Calendar invite",
  extension: "Guest list",
  capture: "You met",
  luma: "Luma",
  eventbrite: "Eventbrite",
};

export function AttendeeRoster({
  eventId,
  rows,
  matches = [],
  history = [],
}: {
  eventId: string;
  rows: RosterRow[];
  matches?: RosterMatch[];
  /** How many events each person has shared with the user, where that is more than one. */
  history?: Array<{ attendeeId: string; eventsTogether: number }>;
}) {
  const router = useRouter();
  const [, start] = useTransition();
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const [findingRow, setFindingRow] = useState<string | null>(null);
  const [batchFinding, setBatchFinding] = useState(false);
  const [onlyWithLinkedin, setOnlyWithLinkedin] = useState(false);
  const [foundUrls, setFoundUrls] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [hideKnown, setHideKnown] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<RosterRow | null>(null);

  const matchById = useMemo(
    () => new Map(matches.map((m) => [m.attendeeId, m])),
    [matches]
  );
  const historyById = useMemo(
    () => new Map(history.map((h) => [h.attendeeId, h.eventsTogether])),
    [history]
  );

  const missingLinkedInCount = useMemo(() => {
    return rows.filter((r) => !r.linkedinUrl && !foundUrls[r.id]).length;
  }, [rows, foundUrls]);

  function findLinkedIn(attendeeId: string) {
    setFindingRow(attendeeId);
    start(async () => {
      try {
        const result = await findAttendeeLinkedInAction(eventId, attendeeId);
        if (!result.ok) {
          toast.error(friendlyError(result.error, "LinkedIn profile not found"));
          return;
        }
        if (result.value.linkedinUrl) {
          setFoundUrls((prev) => ({ ...prev, [attendeeId]: result.value.linkedinUrl! }));
          toast.success("Found LinkedIn profile");
          router.refresh();
        }
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t find LinkedIn"));
      } finally {
        setFindingRow(null);
      }
    });
  }

  function batchFindLinkedIns() {
    setBatchFinding(true);
    start(async () => {
      try {
        const result = await batchFindRosterLinkedInsAction(eventId);
        if (!result.ok) {
          toast.error(friendlyError(result.error, "Couldn’t look up LinkedIns"));
          return;
        }
        if (result.value.urls && Object.keys(result.value.urls).length > 0) {
          setFoundUrls((prev) => ({ ...prev, ...result.value.urls }));
        }
        toast.success(
          result.value.found > 0
            ? `Found ${result.value.found} new LinkedIn profile${result.value.found === 1 ? "" : "s"}`
            : "No additional LinkedIn profiles found"
        );
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t look up LinkedIns"));
      } finally {
        setBatchFinding(false);
      }
    });
  }

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      const activeLinkedin = foundUrls[row.id] || row.linkedinUrl;
      if (onlyWithLinkedin && !activeLinkedin) return false;
      // "People I know" is both senses of known: linked to this event, and already a contact.
      if (hideKnown && (row.contactId || matchById.has(row.id))) return false;
      if (!needle) return true;
      return [row.fullName, row.email, row.company, row.title, activeLinkedin, row.xHandle]
        .filter(Boolean)
        .some((field) => field!.toLowerCase().includes(needle));
    });
  }, [rows, query, hideKnown, onlyWithLinkedin, foundUrls, matchById]);

  // Already-linked people cannot be ticked: logging them again would be a button that claims
  // to do something and does not. A MATCHED row can — logging it puts this event on their
  // timeline.

  /**
   * Only ever act on rows the user can currently see.
   *
   * `selected` deliberately outlives filtering, so narrowing the search and widening it again
   * does not silently drop a selection. But acting on the raw set would submit people who are
   * off-screen — and the count beside the button would not match the ticks on screen. Both
   * read from here instead.
   */
  const actionable = useMemo(
    () => visible.filter((row) => !row.contactId && selected.has(row.id)).map((row) => row.id),
    [visible, selected]
  );

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function logSelected() {
    if (actionable.length === 0) return;
    if (actionable.length > MAX_LOGGED) {
      toast.error(`Pick up to ${MAX_LOGGED} people at a time`);
      return;
    }
    router.push(`/capture?eventId=${eventId}&attendees=${actionable.join(",")}`);
  }

  function disconnect(attendeeId: string) {
    // Tracked per row: one shared flag disabled every other row's controls too, so unlinking
    // one person froze the whole list with no indication of which row was working.
    setBusyRow(attendeeId);
    start(async () => {
      try {
        await removeSpokenToConnection(eventId, attendeeId);
        toast.success("Unlinked from this event — they’re still in your network");
        router.refresh();
      } catch (error) {
        toast.error(friendlyError(error, "Couldn’t unlink that person — try again?"));
      } finally {
        setBusyRow(null);
      }
    });
  }

  /**
   * "You spoke with them there" on a linked person, or not. Logging someone sets it and unlinking
   * clears it, but a person linked by a match, or logged by mistake, could only be fixed in chat.
   * It is what "People you met", events-together and their timeline read.
   */
  function toggleSpokeTo(row: RosterRow) {
    const next = !row.spokeTo;
    setBusyRow(row.id);
    start(async () => {
      try {
        await setSpokeTo(eventId, [row.id], next);
        toast.success(next ? "Marked as someone you talked to" : "Marked as someone you didn’t talk to");
        router.refresh();
      } catch (error) {
        toast.error(friendlyError(error, "Couldn’t save that — try again?"));
      } finally {
        setBusyRow(null);
      }
    });
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border/70 px-4 py-10 text-center">
        <p className="text-sm text-muted-foreground">
          No attendees yet. Paste or upload the guest list to get started.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search this roster"
            className="pl-9"
            aria-label="Search attendees"
          />
        </div>

        {missingLinkedInCount > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={batchFindLinkedIns}
            disabled={batchFinding}
            className="h-9 gap-1.5 border-primary/40 text-primary hover:bg-primary/5 text-xs font-medium"
          >
            {batchFinding ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Sparkles className="size-3.5 text-primary" />
            )}
            Find {missingLinkedInCount} Missing LinkedIns
          </Button>
        )}

        <Button
          variant={onlyWithLinkedin ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setOnlyWithLinkedin((v) => !v)}
          aria-pressed={onlyWithLinkedin}
          className="text-xs"
        >
          {onlyWithLinkedin ? "All profiles" : "Has LinkedIn"}
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => setHideKnown((v) => !v)}
          aria-pressed={hideKnown}
          className="text-xs"
        >
          {hideKnown ? "Show everyone" : "Hide people I know"}
        </Button>
        {selected.size > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())} className="text-xs">
            Clear selection
          </Button>
        ) : null}
      </div>

      <ul className="divide-y divide-border/70 rounded-2xl border border-border/70 bg-card">
        {visible.map((row) => {
          const connected = row.contactId !== null;
          const match = matchById.get(row.id);
          const seenBefore = historyById.get(row.id) ?? 0;
          const busy = busyRow === row.id;
          const who = row.fullName ?? row.email ?? "this guest";
          const linkedin = foundUrls[row.id] || row.linkedinUrl;
          const isFindingLinkedIn = findingRow === row.id;

          return (
            <li key={row.id} className="flex items-center gap-3 px-4 py-3">
              <Checkbox
                checked={selected.has(row.id)}
                onCheckedChange={() => toggle(row.id)}
                disabled={connected || busy}
                aria-label={`I met ${who}`}
              />
              <ContactAvatar
                contactId={row.contactId ?? match?.contactId}
                fullName={row.fullName ?? row.email ?? "Guest"}
                profileImageUrl={row.profileImageUrl}
                size="sm"
                className="size-8 shrink-0"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="flex items-center gap-1.5 truncate text-sm font-medium text-ink">
                    <span className="truncate">{row.fullName ?? row.email ?? "Unnamed guest"}</span>
                    {row.attendeeRole && ROLE_LABEL[row.attendeeRole] ? (
                      <span className="shrink-0 rounded-full border border-border/70 px-1.5 py-px text-3xs font-normal text-muted-foreground">
                        {ROLE_LABEL[row.attendeeRole]}
                      </span>
                    ) : null}
                  </p>

                  {/* LinkedIn Profile Badge / Automatic Finder */}
                  {linkedin ? (
                    <a
                      href={linkedin}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Open ${who}'s LinkedIn profile`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-3xs font-medium text-blue-600 transition-colors hover:bg-blue-500/20 dark:text-blue-400"
                    >
                      <ExternalLink className="size-2.5" aria-hidden />
                      LinkedIn
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => findLinkedIn(row.id)}
                      disabled={isFindingLinkedIn}
                      title={`Find ${who}'s LinkedIn profile with AI`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 px-1.5 py-0.5 text-3xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
                    >
                      {isFindingLinkedIn ? (
                        <Loader2 className="size-2.5 animate-spin" />
                      ) : (
                        <Sparkles className="size-2.5 text-primary" />
                      )}
                      Find LinkedIn
                    </button>
                  )}
                </div>

                <p className="truncate text-xs text-muted-foreground">
                  {[row.title, row.company].filter(Boolean).join(" · ") ||
                    row.email ||
                    SOURCE_LABEL[row.source]}
                </p>
              </div>

              {connected ? (
                <div className="flex shrink-0 items-center gap-2">
                  <IntentLink
                    href={`/contacts/${row.contactId}`}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    <Check className="size-3.5" aria-hidden />
                    {row.spokeTo ? "Talked to" : "In your network"}
                  </IntentLink>
                  <Button variant="ghost" size="xs" onClick={() => disconnect(row.id)} disabled={busy}>
                    {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                    Unlink
                  </Button>
                </div>
              ) : seenBefore ? (
                // The strongest signal this roster carries: not "who is this" but "you have
                // been in a room with them before and never said so". That belongs in front
                // of the source badge, which is bookkeeping by comparison.
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-ink"
                  title={`You have been at ${seenBefore} events with ${who}`}
                >
                  <Users className="size-3" aria-hidden />
                  {seenBefore}
                  {ordinalSuffix(seenBefore)} event together
                </span>
              ) : match ? (
                // Known, but not yet attached to this event. Still selectable: logging is
                // what adds this event to the timeline you already have for them.
                <IntentLink
                  href={`/contacts/${match.contactId}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-2xs text-muted-foreground hover:text-foreground"
                  title={`${match.contactName ?? "This person"} is already in your contacts`}
                >
                  <Users className="size-3" aria-hidden />
                  Already a contact
                </IntentLink>
              ) : (
                <span className="shrink-0 rounded-full border border-border/70 px-2 py-0.5 text-2xs text-muted-foreground">
                  {SOURCE_LABEL[row.source]}
                </span>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger
                  type="button"
                  aria-label={`Edit ${who}`}
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <MoreHorizontal className="size-4" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[9rem]">
                  <DropdownMenuItem onClick={() => setEditing(row)}>
                    <Pencil className="size-4" aria-hidden />
                    Edit details
                  </DropdownMenuItem>
                  {connected ? (
                    <DropdownMenuItem onClick={() => toggleSpokeTo(row)} disabled={busy}>
                      {row.spokeTo ? (
                        <MessageCircleOff className="size-4" aria-hidden />
                      ) : (
                        <MessageCircle className="size-4" aria-hidden />
                      )}
                      {row.spokeTo ? "Didn’t talk to them" : "Talked to them"}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>

      {visible.length === 0 ? (
        <EmptyState
          art="telescope"
          artSize={48}
          headingLevel={3}
          className="py-6"
          title="No one matches"
          description="Try a different name, or clear the search."
          action={
            <Button variant="outline" size="sm" onClick={() => setQuery("")}>
              Clear search
            </Button>
          }
        />
      ) : null}

      {actionable.length > 0 ? (
        <div className="sticky bottom-4 flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-card p-3 shadow-lg">
          <p className="text-sm text-muted-foreground">
            {actionable.length} {actionable.length === 1 ? "person" : "people"} selected
          </p>
          <Button onClick={logSelected}>
            <NotebookPen className="size-4" aria-hidden />
            Log these people
          </Button>
        </div>
      ) : null}

      {editing ? (
        // Keyed by row, so opening a second person's dialog MOUNTS A NEW ONE. Without this,
        // React reuses the instance and its state comes along: the previous person's typed
        // values, and — the reason this is a bug and not a blemish — an already-armed delete
        // confirmation, so one click could remove someone the user never confirmed.
        <EditAttendeeDialog
          key={editing.id}
          eventId={eventId}
          row={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

    </div>
  );
}
