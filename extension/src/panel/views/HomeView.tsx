/**
 * Home: the panel beside a page that isn't about anyone it can act on.
 *
 * It replaces three dead ends: the unclicked-tab hint, "Orbit can't read this
 * page", and "Nothing to add here". Each said what the panel couldn't do and
 * stopped. Home says the same thing in one line and then is useful anyway,
 * because the panel's job is the user's network, not only the open tab:
 *
 *   hint     why this tab isn't being read, when that's the case
 *   due      what you owe people today, by the reminders page's own rule
 *   find     anyone: search, or the people you touched lately
 *   note     pick someone, jot what happened, done, from any page
 *
 * Same reading order as the known-contact view: what you owe before what you
 * know. Bands, not cards, per the rules in components/ui.tsx.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, MousePointerClick, Search } from "lucide-react";
import type { ContactSearchResult, HomeResponse } from "@contract";
import type { Asked, OrbitApi } from "@/lib/api";
import { browser } from "@/lib/browser";
import { cn } from "@/lib/cn";
import { APP_URL } from "@/lib/env";
import { shortAgo } from "@/lib/format";
import { Avatar, Button, Meta, MicroLabel, Section } from "../components/ui";
import type { HomeReason } from "../state/route";
import type { Done } from "../state/useDone";

/** How old Home's list may be before coming back to it loads it again. */
const STALE_MS = 5 * 60_000;

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function PersonRow({
  person,
  selected,
  disabled,
  onSelect,
}: {
  person: ContactSearchResult;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-[var(--radius)] px-2 py-1.5 text-left hover:bg-[var(--accent)]",
        selected ? "bg-[var(--accent)]" : "disabled:pointer-events-none disabled:opacity-50"
      )}
    >
      <Avatar src={person.photoUrl} name={person.fullName} size={28} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-[18px]">{person.fullName}</span>
        <span className="block truncate text-[11px] text-[var(--muted-foreground)]">
          {[person.title, person.company].filter(Boolean).join(" · ")}
        </span>
      </span>
    </button>
  );
}

function Hint({
  reason,
  detail,
  lostAccess,
  onOpenSettings,
}: {
  reason: HomeReason;
  detail: string | null;
  lostAccess: boolean;
  onOpenSettings?: () => void;
}) {
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => {
    if (reason === "no-grant") void browser().actionShortcut().then(setShortcut);
  }, [reason]);

  if (reason === "no-person") return null;

  if (reason === "unreadable") {
    return (
      <Section hairline={false}>
        <p className="text-[13px] font-medium leading-snug">
          {lostAccess ? "This page reloaded" : "Orbit can't read this page"}
        </p>
        <Meta className="mt-1 max-w-[38ch]">
          {lostAccess
            ? "Click the Orbit icon to read it again."
            : (detail ?? "Chrome doesn't let extensions read it.")}
        </Meta>
      </Section>
    );
  }

  return (
    <Section hairline={false}>
      <div className="flex items-start gap-2">
        <MousePointerClick size={15} className="mt-0.5 shrink-0 text-[var(--muted-foreground)]" />
        <div>
          <p className="text-[13px] font-medium leading-snug">
            Click the Orbit icon to read this tab
          </p>
          <Meta className="mt-1 max-w-[38ch]">
            Orbit reads a page only when you ask.{" "}
            {shortcut ? (
              <>
                Or press{" "}
                <kbd className="rounded border border-[var(--border)] px-1 font-sans">{shortcut}</kbd>.{" "}
              </>
            ) : null}
            {onOpenSettings ? (
              <button onClick={onOpenSettings} className="text-[var(--primary)] hover:underline">
                Choose sites Orbit follows
              </button>
            ) : null}
          </Meta>
        </div>
      </div>
    </Section>
  );
}

export function HomeView({
  reason,
  detail,
  lostAccess,
  userId,
  api,
  done,
  onSignIn,
  onReconnect,
  onOpenSettings,
  onDirtyChange,
}: {
  reason: HomeReason;
  detail: string | null;
  lostAccess: boolean;
  /** Who is signed in: null is nobody, undefined while the session is still loading. */
  userId: string | null | undefined;
  api: OrbitApi;
  done: Done;
  onSignIn: () => void;
  /** Given when Orbit can't be reached even to sign in. Tries that again. */
  onReconnect?: () => void;
  /** Without it, the link to the site switches is left out. */
  onOpenSettings?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [home, setHome] = useState<Asked<HomeResponse> | "loading" | "failed">("loading");
  const [query, setQuery] = useState("");
  /** The last search answered, and for which words. Null `results` is one that failed. */
  const [search, setSearch] = useState<{ q: string; results: ContactSearchResult[] | null } | null>(null);
  const [selected, setSelected] = useState<ContactSearchResult | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  // An unsaved note about someone holds the panel where it is, exactly as it
  // does on a contact: navigating must not silently drop it.
  const unsaved = note.trim() !== "";
  useEffect(() => onDirtyChange?.(unsaved), [unsaved, onDirtyChange]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(timer);
  }, [flash]);

  // Loads overlap: a note is saved, then a reminder is marked done. Only the
  // latest one asked for counts, since an older answer still lists that reminder.
  const askedRef = useRef(0);
  const askedAtRef = useRef(0);
  const loadHome = useCallback(async () => {
    const asked = ++askedRef.current;
    askedAtRef.current = Date.now();
    const answer = await api
      .home(Intl.DateTimeFormat().resolvedOptions().timeZone)
      .catch(() => "failed" as const);
    if (asked === askedRef.current) setHome(answer);
  }, [api]);

  // Whoever signs in next may be someone else, and nothing of the last account
  // may be waiting here for them. A note being written stays. This is for the
  // sign-in changing, not for `unsaved`, which is only read.
  useEffect(() => {
    askedRef.current++;
    setHome("loading");
    setQuery("");
    if (!unsaved) setSelected(null);
  }, [userId]);

  useEffect(() => {
    if (userId) void loadHome();
  }, [userId, loadHome, done.changes]);

  // The panel can stay open for days, and between tabs Orbit can't read this view stays up.
  // So coming back to it, or moving tab, loads a list that is old or from another day again.
  // The one on screen, and any note being typed, stay as they are meanwhile.
  useEffect(() => {
    if (!userId) return;
    const freshen = () => {
      const asked = new Date(askedAtRef.current);
      const now = new Date();
      const old = +now - +asked > STALE_MS || now.toDateString() !== asked.toDateString();
      if (old && !document.hidden) void loadHome();
    };
    const unsubscribe = browser().onTabChange(freshen);
    document.addEventListener("visibilitychange", freshen);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", freshen);
    };
  }, [userId, loadHome]);

  // Debounced, and each new search cancels the last, so answers can't cross.
  const q = query.trim();
  const isSearch = q.length >= 2;
  const unreachable = Boolean(onReconnect);
  useEffect(() => {
    if (!isSearch) return setSearch(null);
    // It would wait for a sign-in that isn't coming.
    if (unreachable) return setSearch({ q, results: null });
    const controller = new AbortController();
    const answered = (results: ContactSearchResult[] | null) => {
      if (!controller.signal.aborted) setSearch({ q, results });
    };
    const timer = window.setTimeout(() => {
      api.searchContacts(q, controller.signal).then(
        (found) => answered(found.results),
        () => answered(null)
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, isSearch, unreachable, api]);

  const closeNote = () => {
    setSelected(null);
    setNote("");
  };

  const saveNote = async () => {
    if (!selected || !unsaved || saving) return;
    setSaving(true);
    try {
      await api.logInteraction({ contactId: selected.id, rawNotes: note.trim() });
      setFlash(`Note added for ${firstName(selected.fullName)}`);
      closeNote();
      void loadHome();
    } catch {
      setFlash("Couldn't save that");
    } finally {
      setSaving(false);
    }
  };

  const hint = (
    <Hint reason={reason} detail={detail} lostAccess={lostAccess} onOpenSettings={onOpenSettings} />
  );
  // The first band under the panel's own rule needs no line of its own.
  const underHint = reason !== "no-person";

  // A session that ends mid-note leaves the note up, to be copied or cancelled.
  if (userId === null && !unsaved) {
    return (
      <div className="scroll-area flex-1">
        {hint}
        <Section title="Your orbit" hairline={underHint}>
          <Meta className="mb-2 max-w-[38ch]">
            Sign in to see what&apos;s due and find anyone in your orbit from here.
          </Meta>
          <Button size="sm" onClick={onSignIn}>
            Sign in to Orbit
          </Button>
        </Section>
      </div>
    );
  }

  const loaded = typeof home === "string" ? null : home;
  // Null once loaded: the plan has no Reminders, so there is nothing to say about them.
  const showDue = userId !== null && loaded?.dueReminders !== null;
  const due = loaded?.dueReminders?.filter((r) => !done.finishedSince(r.id, loaded.askedAt)) ?? [];
  const people = isSearch ? (search?.results ?? []) : (loaded?.recentContacts ?? []);
  const message = flash ?? done.message;

  return (
    <>
      <div className="scroll-area flex-1">
        {hint}

        {showDue ? (
          <Section title="Due" hairline={underHint}>
            {home === "failed" || unreachable ? (
              <Meta>
                Couldn&apos;t load your reminders. {unreachable ? "Orbit can't be reached. " : null}
                <button
                  onClick={() => {
                    if (onReconnect) return onReconnect();
                    setHome("loading");
                    void loadHome();
                  }}
                  className="text-[var(--primary)] hover:underline"
                >
                  Try again
                </button>
              </Meta>
            ) : !loaded ? (
              <Meta>Loading…</Meta>
            ) : due.length === 0 ? (
              <Meta>Nothing due today.</Meta>
            ) : (
              <>
                {due.map((reminder) => (
                  <div key={reminder.id} className="flex items-baseline gap-2 py-0.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] leading-[18px]">{reminder.title}</span>
                      {reminder.contact ? (
                        <span className="block truncate text-[11px] text-[var(--muted-foreground)]">
                          {reminder.contact.fullName}
                        </span>
                      ) : null}
                    </span>
                    <Meta
                      className={cn(
                        "shrink-0 whitespace-nowrap",
                        reminder.overdue && "!text-[var(--destructive)]"
                      )}
                    >
                      {reminder.overdue ? `${shortAgo(reminder.dueDate) ?? ""} late` : "today"}
                    </Meta>
                    <button
                      onClick={() => {
                        setFlash(null); // an older message would cover the Undo
                        void done.complete(reminder.id);
                      }}
                      disabled={done.busy}
                      aria-label={`Mark "${reminder.title}" done`}
                      className="shrink-0 text-[11px] text-[var(--primary)] hover:underline disabled:opacity-50"
                    >
                      Done
                    </button>
                  </div>
                ))}
                {loaded.dueReminderTotal > (loaded.dueReminders?.length ?? 0) ? (
                  <button
                    onClick={() => browser().openTab(`${APP_URL}/reminders`)}
                    className="mt-1 text-[11px] text-[var(--primary)] hover:underline"
                  >
                    All {loaded.dueReminderTotal} on Reminders
                  </button>
                ) : null}
              </>
            )}
          </Section>
        ) : null}

        <Section hairline={underHint || showDue}>
          <label className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-2 py-1.5 focus-within:border-[var(--ring)]">
            <Search size={13} className="shrink-0 text-[var(--muted-foreground)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find anyone in your orbit"
              aria-label="Find anyone in your orbit"
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--muted-foreground)]"
            />
          </label>

          {isSearch || people.length > 0 ? (
            <div className="mt-2">
              <MicroLabel className="mb-1">{isSearch ? "Matches" : "Recent"}</MicroLabel>
              {!isSearch ? null : search?.q !== q ? (
                people.length === 0 && <Meta>Searching…</Meta>
              ) : search.results === null ? (
                <Meta>Couldn&apos;t search. Type again to retry.</Meta>
              ) : search.results.length === 0 ? (
                <Meta>
                  No one matches &ldquo;{q}&rdquo;.{" "}
                  <button
                    onClick={() => browser().openTab(`${APP_URL}/contacts/new`)}
                    className="text-[var(--primary)] hover:underline"
                  >
                    Add someone
                  </button>
                </Meta>
              ) : null}
              <div className="space-y-0.5">
                {people.map((person) => (
                  <PersonRow
                    key={person.id}
                    person={person}
                    selected={selected?.id === person.id}
                    // The words in the box are about whoever is picked, so that can't change under them.
                    disabled={unsaved}
                    onSelect={() => setSelected(selected?.id === person.id ? null : person)}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </Section>
      </div>

      {selected ? (
        <div className="shrink-0 border-t border-[var(--border)] px-3 py-2.5">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <MicroLabel>Note about {firstName(selected.fullName)}</MicroLabel>
            <button
              onClick={() => browser().openTab(`${APP_URL}/contacts/${selected.id}`)}
              className="shrink-0 text-[11px] text-[var(--primary)] hover:underline"
            >
              Open in Orbit
            </button>
          </div>
          <textarea
            autoFocus
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void saveNote();
              if (e.key === "Escape" && !unsaved) closeNote();
            }}
            // Words added while it saves would be cleared along with the saved ones.
            readOnly={saving}
            placeholder="What happened?"
            className="w-full resize-none rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-2 text-[13px] leading-[18px] outline-none focus:border-[var(--ring)]"
          />
          <div className="mt-1.5 flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={saving} onClick={closeNote}>
              Cancel
            </Button>
            <Button size="sm" disabled={saving || !unsaved} onClick={() => void saveNote()}>
              Save note
            </Button>
          </div>
        </div>
      ) : null}

      {message ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center gap-1.5 border-t border-[var(--border)] px-3 py-3 text-[12px] text-[var(--primary)]"
        >
          <Check size={13} className="shrink-0" />
          {message}
          {!flash && done.undo ? (
            <button
              onClick={done.undo}
              className="ml-2 text-[var(--muted-foreground)] underline-offset-2 hover:text-[var(--foreground)] hover:underline"
            >
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
