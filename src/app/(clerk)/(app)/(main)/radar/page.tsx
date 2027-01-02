import { Suspense } from "react";
import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { RenderStamp } from "@/components/layout/render-stamp";
import { RadarPageSkeleton } from "@/components/loading/page-skeletons";
import { RadarActivation } from "@/components/radar/activation/radar-activation";
import { RadarHeader } from "@/components/radar/radar-header";
import { RadarLocked } from "@/components/radar/radar-locked";
import { RadarView } from "@/components/radar/radar-view";
import { fetchRadar, fetchRadarActivation } from "@/actions/radar";

export const metadata = { title: "Radar" };

type Params = { focus?: string | string[] };

async function RadarBody({ searchParams }: { searchParams: Promise<Params> }) {
  // Radar is off by default: until it is turned on, the page is the Turn on screen and loads
  // nothing else (`fetchRadar` would build a list). Until the account has enough in it for that,
  // the page says what is missing.
  const activation = await fetchRadarActivation();
  if (activation.locked) return <RadarLocked counts={activation.locked} />;
  if (!activation.on) {
    return (
      <div className="mx-auto max-w-4xl">
        <RadarActivation faces={activation.faces} unseen={activation.unseen} />
      </div>
    );
  }
  const [{ page, networkStats }, params] = await Promise.all([fetchRadar(), searchParams]);
  const focus = typeof params.focus === "string" ? params.focus.slice(0, 64) : null;
  return (
    <RadarView
      recommendations={page.recommendations.map((r) => ({
        id: r.id,
        contactId: r.contactId,
        kind: r.kind,
        bucket: r.bucket,
        score: r.score,
        reasons: r.reasons,
        evidence: r.evidence,
        aiNote: r.aiNote,
        aiAngle: r.aiAngle,
        draft: r.draft,
        suggestedCalendarInvite: r.suggestedCalendarInvite,
        secondaryContactId: r.secondaryContactId,
        secondaryContactName: r.secondaryContactName,
        playType: r.playType,
        playState: r.playState,
        contactName: r.contactName,
        title: r.title,
        company: r.company,
        tier: r.tier,
        avatarUrl: r.avatarUrl,
      }))}
      lastRunAt={page.lastRunAt ? page.lastRunAt.toISOString() : null}
      nextRunAt={page.nextRunAt ? page.nextRunAt.toISOString() : null}
      aiAvailable={page.aiAvailable}
      hasContacts={page.hasContacts}
      settings={page.settings}
      autopilot={page.autopilotActions.map((a) => ({
        id: a.id,
        contactId: a.contactId,
        contactName: a.contactName,
        dueDate: a.dueDate,
      }))}
      changes={page.changes}
      signalsThisWeek={page.signalsThisWeek}
      inboxPeople={page.inboxPeople.map((p) => ({
        key: p.key,
        name: p.name,
        title: p.title,
        kind: p.kind,
        summary: p.summary,
        at: p.at.toISOString(),
      }))}
      focusId={focus}
      opportunities={page.opportunities}
      weekBuiltAt={page.weekBuiltAt ? page.weekBuiltAt.toISOString() : null}
      coldStart={page.coldStart}
      momentum={page.momentum}
      steeringContext={page.steeringContext}
      enrichingBatch={page.enrichingBatch}
      lastTrigger={page.lastTrigger}
      networkStats={networkStats ?? null}
    />
  );
}

export default async function RadarPage({ searchParams }: { searchParams: Promise<Params> }) {
  // The gate first, and only then any load: a viewer who sees "Coming soon" must not
  // trigger a first build. See `pageVisibilityGate` for why the page re-checks itself.
  const gate = await pageVisibilityGate("page.radar");
  if (gate) return gate;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <RenderStamp />
      <RadarHeader />
      <div className="reveal-mount" style={{ "--reveal-delay": "90ms" } as React.CSSProperties}>
        <Suspense fallback={<RadarPageSkeleton />}>
          <RadarBody searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}
