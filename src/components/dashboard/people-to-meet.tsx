"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { saveResearchedPerson } from "@/actions/web-research";
import { CardHead, DashCard } from "@/components/dashboard/section";
import { Button, buttonVariants } from "@/components/ui/button";
import { LINKEDIN_PROFILE, requestBrief } from "@/lib/research-client";
import { friendlyError } from "@/lib/errors";
import type { PersonToMeet } from "@/lib/people-to-meet";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * Loads after paint (a weekly web search can be slow) and renders nothing until there are rows.
 * A route, not a server action: Next runs a client's actions one at a time, so an action here
 * would hold every other dashboard action behind the search.
 */
export function PeopleToMeet() {
  const [result, setResult] = useState<{ people: PersonToMeet[]; canResearch: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/people-to-meet", { method: "POST", headers: { "x-orbit-research": "1" } })
      .then((r) => (r.ok ? (r.json() as Promise<{ people: PersonToMeet[]; canResearch: boolean }>) : null))
      .then((r) => live && r && setResult(r))
      .catch(() => {}); // a failed load is the same as nothing to show
    return () => {
      live = false;
    };
  }, []);
  if (!result?.people.length) return null;
  return (
    <DashCard className="@container/meet pb-1.5 sm:pb-1.5">
      <CardHead title="People to meet" />
      <ul className="grid gap-x-8 @3xl/meet:grid-cols-2">
        {result.people.map((p) => (
          <PersonToMeetRow key={p.url} person={p} canResearch={result.canResearch} />
        ))}
      </ul>
    </DashCard>
  );
}

function PersonToMeetRow({ person, canResearch }: { person: PersonToMeet; canResearch: boolean }) {
  const [briefKey, setBriefKey] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Save and Brief share one person brief (cached server-side), so Save never needs Brief first.
  const brief = async () => {
    if (briefKey) return briefKey;
    const url = person.url.replace(/[?#].*$/, "");
    const b = await requestBrief({
      kind: "person",
      fullName: person.name,
      company: person.company ?? "",
      linkedinUrl: LINKEDIN_PROFILE.test(url) ? url : "",
    });
    setBriefKey(b.key);
    if (b.dossier.kind === "person" && b.dossier.match === "confident") setSummary(b.dossier.summary ?? null);
    else setUnconfirmed(true);
    return b.key;
  };
  const run = (then: (key: string) => Promise<void>) =>
    start(async () => {
      try {
        await then(await brief());
      } catch (err) {
        toast.error(friendlyError(err, "That didn’t work — try again?"));
      }
    });
  const save = () =>
    run(async (key) => {
      const res = await saveResearchedPerson(key);
      if (!res.ok) return void toast.error(res.error);
      setSaved(res.value.contactId);
    });

  return (
    <li className="border-t border-border/70 py-3.5">
      <a
        href={person.url}
        target="_blank"
        rel="noopener noreferrer"
        className="type-row text-primary underline-offset-4 hover:underline"
      >
        {person.name}
      </a>
      {person.headline && <p className="type-support">{person.headline}</p>}
      <p className="mt-1.5 text-sm">{person.whyMatches}</p>
      {summary && <p className="type-support mt-1.5">{summary}</p>}
      {unconfirmed && <p role="status" className="type-support mt-1.5">Couldn’t confirm a match.</p>}
      {canResearch && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {saved ? (
            <Link href={`/contacts/${saved}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
              Saved — open
            </Link>
          ) : (
            <>
              <Button type="button" size="sm" disabled={pending} onClick={save}>
                Save
              </Button>
              {!summary && !unconfirmed && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => run(async () => {})}
                >
                  {pending ? "Preparing…" : "Brief"}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}
