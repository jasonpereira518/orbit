import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { Suspense, cache } from "react";
import type { Metadata } from "next";
import { listContactPendingSendsAction } from "@/actions/email-compose";
import { PendingSends } from "@/components/email/pending-sends";
import type { PendingSend } from "@/lib/email/compose";
import { after } from "next/server";
import {
  getContactForProfile,
  getContactFollowUpSendOptions,
  listRelatedContacts,
} from "@/actions/contacts";
import { ContactBriefCard } from "@/components/contacts/contact-brief-card";
import { ContactExperienceSection } from "@/components/contacts/contact-experience-section";
import { ContactChangesList } from "@/components/contacts/contact-changes-list";
import { listContactChangesForUser } from "@/lib/contact-changes";
import { ContactFollowUpSection } from "@/components/contacts/contact-follow-up-section";
import { ContactMentionsSection } from "@/components/contacts/contact-mentions-section";
import { ContactProfileHero } from "@/components/contacts/contact-profile-hero";
import { openNameGuess } from "@/lib/contact-name-guess";
import { ContactProfileOverview } from "@/components/contacts/contact-profile-overview";
import { ContactRelatedPeople } from "@/components/contacts/contact-related-people";
import { ContactRemindersSection } from "@/components/contacts/contact-reminders-section";
import { ContactOpportunitiesSection } from "@/components/contacts/contact-opportunities-section";
import { ContactJobMatchesSection } from "@/components/contacts/contact-job-matches-section";
import { ContactStatPills } from "@/components/contacts/contact-stat-pills";
import { ContactTimeline } from "@/components/contacts/contact-timeline";
import { Reveal } from "@/components/motion/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { computeCloseness, formatInteractionFrequency } from "@/lib/closeness";
import { getContactCloseness } from "@/lib/closeness-cohort";
import { getConstellationConfig } from "@/lib/constellation-config";
import { constellationEligibility, userTagCount } from "@/lib/constellation-eligibility";
import { requireUserId } from "@/lib/auth";
import { getEventsWithContact } from "@/actions/events";
import { ContactEventsTogether } from "@/components/contacts/contact-events-together";
import { listOpenActionItems } from "@/lib/action-items";
import {
  generateAndStoreContactBrief,
  getContactBrief,
  isBriefStale,
  shouldAutoRefreshBrief,
} from "@/lib/contact-brief";
import { listContactMentions } from "@/lib/contact-mentions";
import { listOpportunitiesForContact } from "@/lib/contact-opportunities";
import { listJobMatchesForContact } from "@/lib/jobs/contact-matches";
import { getContactProfile } from "@/lib/contact-profile";
import { getWorkHistoryTracking } from "@/lib/job-changes";
import { getRelationshipHealth } from "@/lib/relationship-health-read";
import { formatHowMetSummary } from "@/lib/met-context";
import { getSettings } from "@/actions/settings";
import { isLoggedTouch, latestLoggedTouch } from "@/lib/interaction-provenance";
import { notFound, redirect } from "next/navigation";
import { resolveContactId } from "@/lib/contact-merge";
import { isUuid } from "@/lib/ids";
import { avatarRouteUrl } from "@/lib/contact-avatar-url";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";
import { RenderStamp } from "@/components/layout/render-stamp";
import { loadRelationshipContexts, type RelationshipContext } from "@/lib/relationship-context";

/**
 * Above the (main) layout's 60: "Find work history" runs a web search inside its server
 * action, and a searched answer can take up to two minutes. Server actions take the page's
 * limit, not the layout's.
 */
export const maxDuration = 300;

/**
 * Request-memoized so `generateMetadata` and the page share one read: the tab title costs no
 * extra query.
 */
const loadContactForProfile = cache((id: string) => getContactForProfile(id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const contact = await loadContactForProfile(id).catch(() => null);
  return { title: contact ? contact.preferredName || contact.fullName : "Contact" };
}

export default async function ContactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const gate = await pageVisibilityGate("page.contacts");
  if (gate) return gate;

  const { id } = await params;
  // A cut-off or mistyped link. Stopped here, before the dozen reads below each send
  // Postgres an id it rejects.
  if (!isUuid(id)) notFound();

  // Every side query needs only the route param — start them all before the
  // first await so nothing serializes behind getContactForProfile. The .catch wrappers
  // keep an eagerly-started promise from surfacing an unhandled rejection
  // (or racing notFound() into the error boundary on a bogus id); on
  // failure the section simply doesn't render.
  const sendOptionsPromise = getContactFollowUpSendOptions(id).catch(() => null);
  const pendingSendsPromise = listContactPendingSendsAction(id).catch((): PendingSend[] => []);
  // Guarded like the others: an unhandled getSettings() rejection would take the whole
  // page down for a section that only decides whether the add-notes card and the
  // experience section's "Find work history" button are enabled.
  const settingsPromise = getSettings().catch(() => ({
    hasApiKey: false,
    hasApolloKey: false,
  }));
  const relatedPromise = listRelatedContacts(id, 6).catch(() => []);
  // Started once and chained from below, rather than each `.then` re-calling
  // requireUserId(): the `after()` callback for brief regeneration needs the
  // resolved userId itself (a Server Component's `after` can't call
  // requireUserId()/auth() there — see the note below), so there needs to be
  // a single place upstream that resolves it during render.
  const userIdPromise = requireUserId();
  // Closeness is relative, so a single score needs the orbit's distribution — but only
  // the stored one plus this contact's own row, read in one parallel round. The
  // whole-network cohort (three sequential round trips and a scan of every contact) is
  // only the fallback when nothing usable is stored. See `getContactCloseness`.
  const cohortPromise = userIdPromise.then((userId) =>
    getContactCloseness(userId, id)
  );
  const mentionsPromise = userIdPromise
    .then((u) => listContactMentions(u, id))
    .catch(() => ({ mentionedIn: [], mentions: [] }));
  const nextStepsPromise = userIdPromise
    .then((u) => listOpenActionItems(u, id))
    .catch(() => []);
  // `.catch` is mandatory, not defensive: this promise is started before the first `await`,
  // and an eagerly-started rejection races `notFound()` into the error boundary. See the
  // comment at the top of this file.
  const opportunitiesPromise = userIdPromise
    .then((u) => listOpportunitiesForContact(u, id))
    .catch(() => []);
  // Same mandatory `.catch` as its neighbours — started before the first await, so an
  // unhandled rejection would race `notFound()` into the error boundary. The fallback is an
  // empty result rather than null: a feed outage should cost this section, not the page.
  const jobMatchesPromise = userIdPromise
    .then((u) => listJobMatchesForContact(u, id))
    .catch(() => ({ rows: [], hasMore: false }));
  const briefPromise = userIdPromise
    .then((u) => getContactBrief(u, id))
    .catch(() => null);
  const profilePromise = userIdPromise
    .then((u) => getContactProfile(u, id))
    .catch(() => null);
  const trackingPromise = userIdPromise
    .then((u) => getWorkHistoryTracking(u, id))
    .catch(() => ({ moves: [], nextCheckAt: null }));
  // Same mandatory `.catch`: a failed read costs the health pill, never the page.
  const healthPromise = userIdPromise
    .then((u) => getRelationshipHealth(u, id))
    .catch(() => null);
  // LinkedIn deep read, started with the other reads. An empty map when it is off or fails.
  const relationshipPromise = userIdPromise
    .then((u) => loadRelationshipContexts(u, [id]))
    .catch(() => new Map<string, RelationshipContext>());

  // notFound() must fire BEFORE any Suspense boundary renders so the route
  // still returns a real 404 status.
  const [contact, closenessCohort, constellationConfig] = await Promise.all([
    loadContactForProfile(id),
    cohortPromise,
    getConstellationConfig(),
  ]);
  if (!contact) {
    // Before 404ing: this may be a contact that was merged into another one. A merge deletes
    // the losing row (so ~100 unfiltered read sites cannot leak it), which would turn every
    // link, bookmark and stored id pointing at it into a dead end. `contact_merges` doubles
    // as an alias table, so the id still resolves — redirect to whoever survives.
    const survivorId = await requireUserId()
      .then((userId) => resolveContactId(userId, id))
      .catch(() => id);
    if (survivorId !== id) redirect(`/contacts/${survivorId}`);
    notFound();
  }

  const brief = await briefPromise;
  const briefStale = isBriefStale(brief, contact.lastInteractionAt);
  if (briefStale) {
    // Regenerate off the request path: the page renders the last-known brief
    // (or the empty state) immediately, and the next visit picks up the
    // refreshed one. Errors here must never surface to the response.
    //
    // The userId is resolved here, during render, and closed over below —
    // NOT read inside the after() callback. Outside demo mode, requireUserId()
    // calls Clerk's auth(), which awaits headers(); a Server Component's
    // after() callback cannot call request-time APIs like headers()/cookies()
    // (see node_modules/next/dist/docs/.../functions/after.md), so
    // `after(() => requireUserId().then(...))` would throw there and never
    // regenerate the brief in production.
    //
    // Gated on AI the way the dossier is (`shouldAutoRefreshBrief`): a refused refresh leaves
    // an AI-written brief stale, so without this every open would fire one more refusal. The
    // settings promise was started during render, so the callback only waits on it — no
    // request-time API is called inside after().
    const userId = await userIdPromise;
    const modelWritten = brief?.model != null;
    after(() =>
      settingsPromise
        .then((settings) => {
          const aiReady = "ai" in settings && settings.ai.ready;
          if (!shouldAutoRefreshBrief({ stale: true, goalsUnjudged: false, aiReady, modelWritten })) return null;
          return generateAndStoreContactBrief(userId, id);
        })
        .catch(() => null)
    );
  }

  // The contact arrives with its newest page of interactions. `interactionHistory` is null
  // when that page is the whole history — then everything below is derived from the rows,
  // exactly as it always was — and otherwise carries the whole-history aggregates, so none
  // of these facts changes for a contact whose older rows were left on the server.
  const history = contact.interactionHistory;
  // Same distinction the closeness model already makes: `lastInteractionAt` is stamped on
  // every create/import, so only an actual interactions row proves a touch happened.
  // AI-derived timeline events restate messages that are rows of their own, so they are
  // not touches here either.
  const hasLoggedInteraction = history
    ? history.loggedCount > 0
    : contact.interactions.some(isLoggedTouch);

  const closeness =
    closenessCohort.byId.get(contact.id) ??
    // Only reachable if the contact was created after the cohort query ran.
    //
    // This is a deliberately approximate fallback, not a second scoring path
    // pretending to be the real one. `statedCloseness`, `firstInteractionAt`
    // and `dateMet` are per-contact columns already sitting on `contact`
    // (getContactForProfile() has no `columns` restriction), so they're passed straight
    // through — no reason to score a rated contact as if unrated just because
    // it missed the cohort by a race.
    //
    // The four affinity fields (`emailDomainMatchesUser`, `companyConcentration`,
    // `schoolConcentration`, `coveredByConnectedSource`) are NOT reproduced here.
    // They are orbit-relative — computed in closeness-cohort.ts from every one
    // of the user's contacts (max company/school share across the whole orbit,
    // the user's own email domain, whether Gmail/Outlook is connected) — so
    // getting them right for one contact means re-running that whole scan, at
    // which point this "fallback" is just `getClosenessCohort` again with extra
    // steps. Left at their default (falsy/0), this contact's `prior` is a bit
    // more conservative than its peers until the next request rebuilds the
    // cohort and it takes its real place. An honestly-approximate fallback
    // beats one that silently claims full fidelity.
    computeCloseness(
      {
        relationshipScore: contact.relationshipScore,
        statedCloseness: contact.statedCloseness,
        lastInteractionAt: contact.lastInteractionAt,
        // From the interaction rows (or, past the first page, the whole-history
        // aggregate), skipping AI-derived rows: the same has-ever-interacted fact the
        // cohort builder derives from the interactions table — not the
        // `lastInteractionAt` stamp, which every create path writes.
        hasLoggedInteraction,
        firstInteractionAt: contact.firstInteractionAt,
        dateMet: contact.dateMet,
        createdAt: contact.createdAt,
        company: contact.company,
        title: contact.title,
        industry: contact.industry,
        howMet: contact.howMet,
        aiSummary: contact.aiSummary,
        keyFacts: contact.keyFacts,
        sharedInterests: contact.sharedInterests,
        tags: contact.tags,
      },
      closenessCohort.goals,
      {
        cohort: closenessCohort.cohort,
        touchCount: closenessCohort.touchCounts.get(contact.id) ?? 0,
      }
    );

  const howMetSummary = formatHowMetSummary({
    metContext: contact.metContext,
    dateMet: contact.dateMet,
    howMet: contact.howMet,
  });
  // LinkedIn deep read: how you met (quoted), the kind, where you overlapped. Null when it is off.
  const relationship = (await relationshipPromise).get(id) ?? null;

  const displayName = contact.preferredName || contact.fullName;
  // The rows are the newest first, so a logged touch among them is the newest one overall;
  // only when every loaded row is AI-derived does the answer lie in the older history.
  const latestInteraction = latestLoggedTouch(contact.interactions);
  const lastTouchAt =
    latestInteraction?.interactionDate ||
    history?.latestLoggedAt ||
    contact.lastInteractionAt;

  const frequencyLabel = formatInteractionFrequency(
    history
      ? history.recentLoggedTimes.map((t) => new Date(t))
      : contact.interactions.filter(isLoggedTouch).map((i) => i.interactionDate)
  );

  // Awaited once here rather than inline: both the brief card's next-steps list and the
  // timeline's per-interaction "N open" chips read the same rows.
  const nextSteps = await nextStepsPromise;
  const health = await healthPromise;

  const formInitial = {
    fullName: contact.fullName,
    preferredName: contact.preferredName || "",
    title: contact.title || "",
    company: contact.company || "",
    location: contact.location || "",
    school: contact.school || "",
    metContext: contact.metContext || "",
    dateMet: contact.dateMet
      ? new Date(contact.dateMet).toISOString().slice(0, 10)
      : "",
    howMet: contact.howMet || "",
    email: contact.email || "",
    phone: contact.phone || "",
    linkedinUrl: contact.linkedinUrl || "",
    website: contact.website || "",
    blueskyHandle: contact.blueskyHandle || "",
    mastodonAcct: contact.mastodonAcct || "",
    notes: contact.notes || "",
    industry: contact.industry || "",
    sharedInterests: contact.sharedInterests || [],
    relationshipScore: contact.relationshipScore,
    // Not for display — the Strength field renders `relationshipScore`. This is
    // how the form knows whether that number is an actual assessment or just
    // the import default, so it can avoid re-asserting a rating nobody made.
    statedCloseness: contact.statedCloseness,
    priorityLevel: contact.priorityLevel,
    tagNames: contact.tags,
  };

  const channels = {
    email: contact.email,
    phone: contact.phone,
    linkedinUrl: contact.linkedinUrl,
    website: contact.website,
  };

  return (
    <div className="space-y-6 pb-8">
      <RenderStamp />
      <div className="reveal-mount">
        <ContactProfileHero
          contactId={contact.id}
          displayName={displayName}
          fullName={contact.fullName}
          preferredName={contact.preferredName}
          nameGuess={openNameGuess(contact)}
          firstName={contact.firstName}
          title={contact.title}
          company={contact.company}
          school={contact.school}
          location={contact.location}
          profileImageUrl={
            // Same rule as the list's `clientAvatarUrlSql`: an inline `data:` image (up to
            // ~120 KB of base64) is served by `/api/avatars/{id}` instead of riding along in
            // this page's payload. The hero only needs to know a stored photo exists.
            contact.sharedAvatarUrl ??
            (contact.profileImageUrl?.trim().startsWith("data:image/")
              ? avatarRouteUrl(contact.id, null)
              : contact.profileImageUrl)
          }
          linkedinUrl={contact.linkedinUrl}
          source={contact.source}
          channels={channels}
          formInitial={formInitial}
        />
      </div>

      <div
        className="reveal-mount"
        style={{ "--reveal-delay": "60ms" } as React.CSSProperties}
      >
        <ContactStatPills
          closeness={closeness}
          lastTouchAt={lastTouchAt}
          hasLoggedInteraction={hasLoggedInteraction}
          health={health}
          constellation={
            constellationConfig.enabled
              ? {
                  contactId: contact.id,
                  pin: contact.constellationPin,
                  // What "Automatic" resolves to for this person right now, so the pill can
                  // answer "are they on my chart?" without opening the menu.
                  substantive: constellationEligibility(
                    closenessCohort.constellationSignals.get(contact.id),
                    {
                      pin: null,
                      hasNotesText: Boolean(contact.notes?.trim()),
                      statedCloseness: contact.statedCloseness,
                      priorityLevel: contact.priorityLevel,
                      nextFollowUpAt: contact.nextFollowUpAt,
                      userTagCount: userTagCount(contact.tags),
                    },
                    constellationConfig.thresholds
                  ).eligible,
                }
              : undefined
          }
        />
      </div>

      <div
        className="reveal-mount"
        style={{ "--reveal-delay": "90ms" } as React.CSSProperties}
      >
        <ContactBriefCard
          contactId={contact.id}
          standing={brief?.standing ?? null}
          nextStep={brief?.nextStep ?? null}
          recentDiscussions={brief?.recentDiscussions ?? []}
          nextSteps={nextSteps.map((item) => ({
            ...item,
            interactionDate: new Date(item.interactionDate).toISOString(),
          }))}
          stale={briefStale}
        />
      </div>

      <div
        className="reveal-mount"
        style={{ "--reveal-delay": "120ms" } as React.CSSProperties}
      >
        <ContactProfileOverview
          contactId={contact.id}
          aiSummary={contact.aiSummary}
          keyFacts={contact.keyFacts || []}
          sharedInterests={contact.sharedInterests || []}
          industry={contact.industry}
          // Whether a human actually set a 1-5, which `relationshipScore`'s non-null default
          // of 2 cannot express: the card shows "Not rated yet" rather than a made-up number.
          isRated={contact.statedCloseness != null}
          closeness={closeness}
          lastTouchAt={lastTouchAt}
          hasLoggedInteraction={hasLoggedInteraction}
          frequencyLabel={frequencyLabel}
          howMetSummary={howMetSummary}
          relationship={relationship}
        />
      </div>

      {/* Newer details Orbit found for what you typed (contact-info accuracy): answered here
          or on the Duplicates page. Renders nothing when none are waiting. */}
      <Suspense fallback={null}>
        <StreamedContactUpdates userId={userIdPromise} contactId={contact.id} />
      </Suspense>

      {/* No fallback: the section renders its own empty state, and a skeleton that
          resolves into an empty state reads as a glitch. */}
      <Suspense fallback={null}>
        <StreamedExperience
          data={profilePromise}
          tracking={trackingPromise}
          settings={settingsPromise}
          contactId={contact.id}
          linkedinUrl={contact.linkedinUrl}
        />
      </Suspense>

      <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}>
        <StreamedFollowUp
          sendOptions={sendOptionsPromise}
          contactId={contact.id}
          contactName={displayName}
          nextFollowUpAt={contact.nextFollowUpAt}
          phone={contact.phone}
        />
      </Suspense>

      {/* Emails to this person still on their way, or that didn't make it — the outbox rows
          the timeline won't show until they send. Renders nothing when there are none. */}
      <Suspense fallback={null}>
        <StreamedPendingSends
          contactId={contact.id}
          contactName={displayName}
          sends={pendingSendsPromise}
        />
      </Suspense>

      {/* Streamed so the settings read never blocks the rest of the profile. The timeline
          needs it: whether an AI key is configured decides whether logging an interaction
          extracts a summary or just files the note as written. */}
      <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
        <StreamedTimeline
          settings={settingsPromise}
          contactId={contact.id}
          contactName={displayName}
          interactions={contact.interactions.map((i) => ({
            id: i.id,
            interactionType: i.interactionType,
            interactionDate: i.interactionDate,
            sameDayOrder: i.sameDayOrder,
            notesPreview: i.notesPreview,
            aiSummary: i.aiSummary,
          }))}
          // Only past the first page: without it the timeline has the whole history and
          // derives its counts from the rows, as it always has.
          {...(history
            ? { totalCount: history.total, typeCounts: history.typeCounts }
            : {})}
          openActionItems={nextSteps.map((item) => ({
            id: item.id,
            interactionId: item.interactionId,
          }))}
        />
      </Suspense>

      <Reveal>
        <ContactRemindersSection reminders={contact.reminders ?? []} />
      </Reveal>

      {/* After Reminders and before Mentions: an opportunity is a commitment, like a
          reminder, rather than provenance, like a mention. Unlike mentions this section
          renders when empty — it carries an Add button, so the space earns itself. */}
      <Suspense fallback={<Skeleton className="h-28 w-full rounded-2xl" />}>
        <StreamedOpportunities
          data={opportunitiesPromise}
          contactId={contact.id}
          contactName={displayName}
        />
      </Suspense>

      {/* Directly after Opportunities, because it is downstream of one: a match exists only
          because an open internship or referral opportunity named this person's company.
          Reading them in the other order would present a job board that had appeared on
          somebody's profile for no stated reason.

          No fallback: renders nothing when empty, and a skeleton that collapses into
          nothing reads as a glitch. */}
      <Suspense fallback={null}>
        <StreamedJobMatches data={jobMatchesPromise} contactName={displayName} />
      </Suspense>

      {/* No fallback here: this section renders nothing when empty, and a
          skeleton that can collapse into nothing reads as a glitch. */}
      <Suspense fallback={null}>
        <StreamedMentions data={mentionsPromise} />
      </Suspense>

      {/* No fallback here: this section renders nothing when empty, and a
          skeleton that can collapse into nothing reads as a glitch. */}
      <Suspense fallback={null}>
        <StreamedRelated people={relatedPromise} subjectName={displayName} />
      </Suspense>

      {/* Where you know them from. Same rule: absent rather than empty. */}
      <Suspense fallback={null}>
        <StreamedEventsTogether contactId={contact.id} name={displayName} />
      </Suspense>
    </div>
  );
}

async function StreamedFollowUp({
  sendOptions,
  ...rest
}: {
  sendOptions: Promise<Awaited<
    ReturnType<typeof getContactFollowUpSendOptions>
  > | null>;
  contactId: string;
  contactName: string;
  nextFollowUpAt: Date | string | null;
  phone: string | null;
}) {
  const resolved = await sendOptions;
  if (!resolved) return null;
  return (
    <div className="reveal-mount">
      <ContactFollowUpSection {...rest} sendOptions={resolved} />
    </div>
  );
}

async function StreamedContactUpdates({ userId, contactId }: { userId: Promise<string>; contactId: string }) {
  const { suggestions } = await listContactChangesForUser(await userId, 20, contactId);
  return <ContactChangesList suggestions={suggestions} applied={[]} />;
}

async function StreamedPendingSends({
  contactId,
  contactName,
  sends,
}: {
  contactId: string;
  contactName: string;
  sends: Promise<PendingSend[]>;
}) {
  return <PendingSends contactId={contactId} contactName={contactName} sends={await sends} />;
}

async function StreamedTimeline({
  settings,
  ...rest
}: {
  settings: Promise<{ hasApiKey: boolean; ai?: { reason: AiAccessDenial | null } }>;
  contactId: string;
  contactName: string;
  interactions: React.ComponentProps<typeof ContactTimeline>["interactions"];
  totalCount?: number;
  typeCounts?: Record<string, number>;
  openActionItems: React.ComponentProps<
    typeof ContactTimeline
  >["openActionItems"];
}) {
  const { hasApiKey, ai } = await settings;
  return (
    <div className="reveal-mount">
      <ContactTimeline {...rest} hasApiKey={hasApiKey} aiReason={ai?.reason ?? null} />
    </div>
  );
}

async function StreamedExperience({
  data,
  tracking,
  settings,
  contactId,
  linkedinUrl,
}: {
  data: Promise<Awaited<ReturnType<typeof getContactProfile>>>;
  tracking: Promise<Awaited<ReturnType<typeof getWorkHistoryTracking>>>;
  // Consumed here rather than awaited in the parent (unlike the brief's original
  // sketch): `settingsPromise` is meant to stream — StreamedAddNotes below awaits
  // the same promise inside its own Suspense boundary for the same reason — so
  // awaiting it in the page body above this component's JSX would block everything
  // that follows on the settings read finishing first.
  settings: Promise<{ hasApiKey: boolean }>;
  contactId: string;
  linkedinUrl: string | null;
}) {
  const [profile, { moves, nextCheckAt }, { hasApiKey }] = await Promise.all([data, tracking, settings]);
  return (
    <div className="reveal-mount">
      <ContactExperienceSection
        contactId={contactId}
        linkedinUrl={linkedinUrl}
        canSearchWeb={hasApiKey}
        moves={moves.map((m) => ({
          id: m.id,
          kind: m.kind,
          fromOrg: m.fromOrg,
          fromTitle: m.fromTitle,
          toOrg: m.toOrg,
          toTitle: m.toTitle,
          detectedAt: m.detectedAt.toISOString(),
        }))}
        nextCheckAt={nextCheckAt ? nextCheckAt.toISOString() : null}
        profile={
          profile && {
            source: profile.source,
            capturedAt: profile.capturedAt.toISOString(),
            warnings: profile.warnings,
            headline: profile.headline,
            about: profile.about,
            skills: profile.skills.map((s) => s.name),
            certifications: profile.certifications.map((c) => c.name),
            volunteering: profile.volunteering.map((v) => v.organization),
            publications: profile.publications.map((p) => p.title),
            experiences: profile.experiences,
          }
        }
      />
    </div>
  );
}

async function StreamedOpportunities({
  data,
  contactId,
  contactName,
}: {
  data: Promise<Awaited<ReturnType<typeof listOpportunitiesForContact>>>;
  contactId: string;
  contactName: string;
}) {
  const rows = await data;
  return (
    <div className="reveal-mount">
      <ContactOpportunitiesSection
        contactId={contactId}
        contactName={contactName}
        opportunities={rows.map((o) => ({
          id: o.id,
          kind: o.kind,
          label: o.label,
          status: o.status,
          direction: o.direction,
          dueDate: o.dueDate,
          sourceExcerpt: o.sourceExcerpt,
          sourceInteractionId: o.sourceInteractionId,
          createdBy: o.createdBy,
        }))}
      />
    </div>
  );
}

async function StreamedJobMatches({
  data,
  contactName,
}: {
  data: Promise<Awaited<ReturnType<typeof listJobMatchesForContact>>>;
  contactName: string;
}) {
  const { rows, hasMore } = await data;
  if (!rows.length) return null;
  return (
    <div className="reveal-mount">
      <ContactJobMatchesSection contactName={contactName} matches={rows} hasMore={hasMore} />
    </div>
  );
}

async function StreamedMentions({
  data,
}: {
  data: ReturnType<typeof listContactMentions>;
}) {
  const { mentionedIn, mentions } = await data;
  if (mentionedIn.length === 0 && mentions.length === 0) return null;
  return (
    <div className="reveal-mount">
      <ContactMentionsSection mentionedIn={mentionedIn} mentions={mentions} />
    </div>
  );
}

/**
 * Events this contact shares with the user.
 *
 * Read here rather than with the contact itself so a slow aggregate cannot hold up the page,
 * and failed rather than thrown: a missing section is a missing section, while a thrown error
 * would take the whole contact page with it.
 */
async function StreamedEventsTogether({
  contactId,
  name,
}: {
  contactId: string;
  name: string;
}) {
  const events = await getEventsWithContact(contactId).catch(() => []);
  if (events.length === 0) return null;
  return (
    <div className="reveal-mount">
      <ContactEventsTogether events={events} name={name} />
    </div>
  );
}

async function StreamedRelated({
  people,
  subjectName,
}: {
  people: ReturnType<typeof listRelatedContacts>;
  subjectName: string;
}) {
  const resolved = await people;
  if (resolved.length === 0) return null;
  return (
    <div className="reveal-mount">
      <ContactRelatedPeople people={resolved} subjectName={subjectName} />
    </div>
  );
}
