"use client";

import { formatDay } from "@/lib/dates";
import { useState, useTransition, type ReactNode } from "react";
import { format } from "date-fns";
import { Sparkles } from "lucide-react";
import {
  formatExperienceDates,
  jobChangeSentence,
  type ExperienceEntry,
} from "@/lib/contact-profile-format";
import { findContactWorkHistory } from "@/actions/contact-profile";
import { ProfileSection } from "@/components/contacts/profile-section";
import { Button } from "@/components/ui/button";
import { ExpandableText } from "@/components/ui/expandable-text";
import { yearRange } from "@/lib/contact-profile-view";
import { cn } from "@/lib/utils";

/**
 * Client component: it has a collapsible About and a button wired to a server
 * action, so it needs `useState`/`useTransition`. That means it may import
 * only `@/lib/contact-profile-format` (pure, `import type`s from the schema)
 * — never `@/lib/contact-profile`, which reaches `@/db` and fails the build
 * with a `node:fs` chunking error that names neither file. The page loads the
 * data server-side and passes already-serializable props in below.
 */
export type ProfileExperienceEntry = ExperienceEntry & {
  id: string;
  description: string | null;
  location: string | null;
};

export type ExperienceSectionProps = {
  contactId: string;
  /** Null when nothing has been captured yet — the empty state is the entry point. */
  profile: {
    source: "extension" | "web" | "apollo" | "messages";
    capturedAt: string;
    warnings: string[];
    headline: string | null;
    about: string | null;
    skills: string[];
    certifications: string[];
    volunteering: string[];
    publications: string[];
    /** Already ordered by the server; do not re-sort. */
    experiences: ProfileExperienceEntry[];
  } | null;
  linkedinUrl: string | null;
  /** Work history is found by a web search on the person's own AI key. */
  canSearchWeb: boolean;
  /** Logged job moves, newest first — survives every history refresh. */
  moves: Array<{
    id: string;
    kind: "joined" | "left" | "title_change";
    fromOrg: string | null;
    fromTitle: string | null;
    toOrg: string | null;
    toTitle: string | null;
    detectedAt: string;
  }>;
  /**
   * When the background check looks at this contact again. Null unless it is a real date
   * ahead — the loader drops a lease or an overdue check (`getWorkHistoryTracking`).
   */
  nextCheckAt: string | null;
};

/** What to say when a search came back with nothing to store. */
function searchFailureCopy(outcome: string): string {
  switch (outcome) {
    case "unsure":
      return "Found pages that might be someone else with this name, so nothing was saved.";
    case "not_found":
      return "Couldn’t find their work history on the web.";
    case "no_anchor":
      return "Add their full name with a company, school or LinkedIn URL, so Orbit can tell them apart from people with the same name.";
    case "no_ai":
      return "Add an AI key in Settings to search the web for this.";
    case "rate_limited":
      return "That’s today’s work-history searches — try again tomorrow.";
    case "outranked":
      return "This profile came from LinkedIn directly and is kept as is.";
    default:
      return "Couldn’t search for their work history — try again?";
  }
}

function FindHistoryButton({
  contactId,
  label,
}: {
  contactId: string;
  label: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const { outcome } = await findContactWorkHistory(contactId);
            if (outcome !== "saved") setError(searchFailureCopy(outcome));
          });
        }}
      >
        <Sparkles className="size-3.5" aria-hidden />
        {pending ? "Searching the web…" : label}
      </Button>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** One kind of thing in the full history: its small heading, then whatever it holds. */
function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2.5">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </div>
  );
}

function Words({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <Part title={title}>
      <p className="type-support">{items.join(", ")}</p>
    </Part>
  );
}

function Entries({ title, entries }: { title: string; entries: ProfileExperienceEntry[] }) {
  if (!entries.length) return null;
  return (
    <Part title={title}>
      <ul className="space-y-3">
        {entries.map((entry) => (
          <li key={entry.id} className="text-sm">
            <p>{[entry.title, entry.organization].filter(Boolean).join(" at ")}</p>
            <p className="type-support">{[formatExperienceDates(entry), entry.location].filter(Boolean).join(" · ")}</p>
            {entry.description && <p className="type-support mt-1">{entry.description}</p>}
          </li>
        ))}
      </ul>
    </Part>
  );
}

/** Rows shown before the full history is opened. */
const AT_A_GLANCE = 6;

export function ContactExperienceSection({
  contactId,
  profile,
  linkedinUrl,
  canSearchWeb,
  moves,
  nextCheckAt,
}: ExperienceSectionProps) {
  // --- empty state: this section is the feature's entry point, not a blank space ---
  if (!profile) {
    return (
      <ProfileSection side title="Experience">
        <div className="space-y-3">
          <p className="type-support">
            Their roles, schools and About, so you can ask about any of it in chat.
          </p>
          {/* Without a LinkedIn URL the search looks for their profile by name and company or
              school, and saves only what matches (profile-match.ts); the server says if there
              isn't enough to go on. */}
          {canSearchWeb ? (
            <FindHistoryButton contactId={contactId} label={linkedinUrl ? "Find work history" : "Find their profile"} />
          ) : (
            // Honest rather than silent: without this, a contact with no AI key configured
            // just looks like there is no way to fill this in.
            <p className="type-support">
              Add an AI key in{" "}
              <a href="/settings" className="font-medium text-foreground underline-offset-4 hover:underline">
                Settings
              </a>{" "}
              to find their work history with a web search.
            </p>
          )}
        </div>
      </ProfileSection>
    );
  }

  const roles = profile.experiences.filter((e) => e.kind === "role");
  const education = profile.experiences.filter((e) => e.kind === "education");
  // Already ordered by the server, newest first: work, then school.
  const glance = [...roles, ...education].slice(0, AT_A_GLANCE);

  return (
    <ProfileSection side title="Experience">
      <ul className="space-y-2.5 text-[0.9375rem]/5.5">
        {glance.map((entry) => (
          <li key={entry.id} className="flex items-baseline justify-between gap-4" title={entry.title ?? undefined}>
            <span className="min-w-0">{entry.organization || entry.title}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{yearRange(entry)}</span>
          </li>
        ))}
      </ul>

      <details className={cn(glance.length > 0 && "mt-3")}>
        <summary className="type-support w-fit cursor-pointer rounded-md py-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
          Full history
        </summary>
        <div className="mt-3 space-y-5">
          {/* The headline is the one line the person wrote to describe themselves, and it is
              often the only prose a profile has. */}
          {profile.headline && <p className="text-sm font-medium">{profile.headline}</p>}
          {profile.about && <ExpandableText text={profile.about} lines={4} />}

          {moves.length > 0 && (
            <Part title="Career moves">
              <ul className="space-y-3">
                {moves.map((move) => (
                  <li key={move.id} className="text-sm">
                    <p>{jobChangeSentence(move)}</p>
                    <p className="type-support">Noticed {format(new Date(move.detectedAt), "MMM yyyy")}</p>
                  </li>
                ))}
              </ul>
            </Part>
          )}
          <Entries title="Roles" entries={roles} />
          <Entries title="Education" entries={education} />
          <Words title="Skills" items={profile.skills} />
          <Words title="Certifications" items={profile.certifications} />
          <Words title="Volunteering" items={profile.volunteering} />
          <Words title="Publications" items={profile.publications} />

          {/*
            Provenance, stated plainly. An inferred profile has no About and no
            skills, and without this line it reads as a person who wrote
            nothing about themselves — or as their LinkedIn page, which it is not.
          */}
          <p className="type-meta">
            {profile.source === "extension"
              ? `From LinkedIn · captured ${formatDay(profile.capturedAt)}`
              : profile.source === "web"
                ? `Found by web search · checked ${formatDay(profile.capturedAt)} · may be incomplete`
                : "From Apollo, not their LinkedIn page directly"}
            {nextCheckAt && ` · next check ~${format(new Date(nextCheckAt), "MMM yyyy")}`}
            {profile.warnings.length > 0 && " · This capture may be incomplete."}
          </p>
          {profile.source !== "extension" && linkedinUrl && canSearchWeb && (
            <FindHistoryButton contactId={contactId} label="Search again" />
          )}
        </div>
      </details>
    </ProfileSection>
  );
}
