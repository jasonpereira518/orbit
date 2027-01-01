import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { Suspense } from "react";
import Link from "next/link";
import type { ContactSort, ContactsSearchEnrichment } from "@/lib/contacts-page";
import { Copy, Plus } from "lucide-react";
import { listContactLetters, listContactSchoolOptions } from "@/actions/contacts";
import { requireUserId } from "@/lib/auth";
import { ENRICHMENT_EMBED_TIMEOUT_MS, startContactRanking, type RankRun } from "@/lib/contact-ranking";
import { enrichContactsSearch, lexicalPageRef, listContactsPage } from "@/lib/contacts-page-query";
import {
  CONTACTS_PAGE_SIZE,
  isContactSort,
  parseQuietDays,
} from "@/lib/contacts-page";
import { getPlanOverview } from "@/actions/settings";
import { countDuplicates } from "@/actions/duplicates";
import { buttonVariants } from "@/components/ui/button";
import { ContactQuotaNotice } from "@/components/contacts/contact-quota-notice";
import { ContactsFilters } from "@/components/contacts/contacts-filters";
import { ContactsList } from "@/components/contacts/contacts-list";
import { PeopleListShell } from "@/components/contacts/people-list-shell";
import { RefreshContactsButton } from "@/components/contacts/refresh-contacts-button";
import { reportAndContinue } from "@/lib/report-error";
import { cn } from "@/lib/utils";
import { RenderStamp } from "@/components/layout/render-stamp";
import { RememberBackHref } from "@/components/layout/back-link";
import { tourAnchor } from "@/lib/tour/tour-anchors";

export const metadata = { title: "Contacts" };

export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    company?: string;
    minScore?: string;
    followUp?: string;
    sort?: string;
    quiet?: string;
    letter?: string;
    tag?: string;
    /** Alumni of one school, or "@mine" for anyone who went to one of the user's. */
    school?: string;
    /** Marks one import's new people in the list (`ContactsList` draws them in yellow). */
    importId?: string;
  }>;
}) {
  const gate = await pageVisibilityGate("page.contacts");
  if (gate) return gate;

  const params = await searchParams;
  // An explicit `sort` always wins; `isContactSort` accepts every value the picker offers
  // plus `relevance`, which the picker deliberately does not (see `contacts-page.ts`).
  // Without one, a search still orders by relevance — main's behaviour, kept.
  const explicitSort = isContactSort(params.sort) ? params.sort : undefined;
  const sort: ContactSort = explicitSort ?? (params.q?.trim() ? "relevance" : "name");
  const quiet = parseQuietDays(params.quiet);

  const filters = {
    q: params.q,
    company: params.company,
    // A hand-edited `?minScore=abc` is NaN, which the list always ignored; drop it here, since
    // `listContactsPage` now refuses a non-number at its input boundary.
    minScore: params.minScore && Number.isFinite(Number(params.minScore)) ? Number(params.minScore) : undefined,
    followUp: params.followUp === "due" ? ("due" as const) : undefined,
    quiet: quiet ?? undefined,
    sort,
    letter: params.letter,
    tag: params.tag,
    school: params.school,
    importId: params.importId,
  };

  const filtersActive = Boolean(
    params.q?.trim() ||
      params.company?.trim() ||
      params.minScore ||
      params.followUp === "due" ||
      params.tag?.trim() ||
      params.school?.trim() ||
      quiet !== null
  );

  // The duplicates button streams in behind the list (`DuplicatesButton` below): its count
  // is a self-join over the whole network, two round trips deep, and it was the slowest
  // thing in this `Promise.all`, so it decided when the list appeared. The quota notice
  // stays here — it renders a line above the list for every free account, and arriving
  // late it would shove the list down after it had painted.
  // A search paints from its literal matches (`search: "lexical"`: one statement, no ranking or
  // count in front of it). The rest of the one-shot search — matches found by meaning and work
  // history, their labels, the final order and the exact count — is computed beside it and
  // streams in the same response as a promise: `ContactsList` folds it in when it lands and
  // the subtitle swaps "Showing matches" for the count. No second request, nothing removed.
  // When nobody matches every word literally, the first paint is the first answer of the ranking
  // that is running for the enrichment anyway, rather than an empty list.
  const userIdPromise = requireUserId();
  // One run for both, which the enrichment starts. Started ahead of the page, its statements would
  // hold up the page's own on a database with one connection.
  const q = params.q?.trim() ?? "";
  let run: RankRun | undefined;
  const ranking = (userId: string) =>
    (run ??= startContactRanking(userId, q, 80, { embedTimeoutMs: ENRICHMENT_EMBED_TIMEOUT_MS }));
  const pagePromise = userIdPromise.then((userId) =>
    // One page, not the whole network. Filtering, searching and ordering all happen in
    // Postgres now, so this costs the same whether the user knows 50 people or 50,000.
    listContactsPage(
      userId,
      { ...filters, limit: CONTACTS_PAGE_SIZE },
      { search: "lexical", instant: () => ranking(userId).instant }
    )
  );
  // Same condition as the page's own `searchPending`: a first page of 3+ characters.
  const enrichmentPromise: Promise<ContactsSearchEnrichment | null> | null =
    q.length >= 3
      ? userIdPromise
          .then((userId) =>
            enrichContactsSearch(
              userId,
              { ...filters, limit: CONTACTS_PAGE_SIZE },
              {
                // Built from the lexical page rather than re-running the literal search.
                lexicalPage: pagePromise.then(lexicalPageRef),
                rank: () => ranking(userId).final,
              }
            )
          )
          // A failed enrichment is "no enrichment": `ContactsList` asks the one-shot search.
          .catch(() => null)
      : null;

  const [page, letters, planOverview, schoolOptions] = await Promise.all([
    pagePromise,
    listContactLetters(),
    getPlanOverview(),
    listContactSchoolOptions(),
  ]);

  return (
    <PeopleListShell
      active="contacts"
      title="Contacts"
      subtitle={
        page.searchPending && enrichmentPromise ? (
          <Suspense fallback="Showing matches">
            <EnrichedSubtitle enrichmentPromise={enrichmentPromise} />
          </Suspense>
        ) : page.total === null
          ? "Your network"
          : // `total` counts what the filters matched, not the network. Calling a filtered
            // count "in your network" told someone with 24 contacts that they had 6 — and
            // the more prominent the filters get, the more often that reads as data loss.
            `${page.total.toLocaleString()} ${page.total === 1 ? "person" : "people"}${
              filtersActive ? " match" : " in your network"
            }`
      }
      actions={
        <>
          {/* No fallback: the button only exists when there are duplicates, so it arriving
              a beat late is indistinguishable from it being there. */}
          <Suspense fallback={null}>
            <DuplicatesButton />
          </Suspense>
          <RefreshContactsButton />
          <Link
            {...tourAnchor("contacts.add")}
            href="/contacts/new"
            className={cn(
              buttonVariants(),
              "bg-primary text-primary-foreground hover:bg-primary/90"
            )}
          >
            <Plus className="mr-1 h-4 w-4" />
            Add contact
          </Link>
        </>
      }
    >
      <RenderStamp />
      {/* So a profile's back link can return to this list as it was searched and sorted. */}
      <RememberBackHref />
      <div className="space-y-6">
        <ContactQuotaNotice
          used={planOverview.usage.used}
          limit={planOverview.usage.limit}
        />
        <ContactsFilters
          initialQ={params.q || ""}
          initialCompany={params.company || ""}
          initialMinScore={params.minScore || ""}
          initialFollowUp={params.followUp || ""}
          initialSort={sort}
          initialQuiet={quiet === null ? "" : String(quiet)}
          initialTag={params.tag || ""}
          initialSchool={params.school || ""}
          schoolOptions={schoolOptions}
          initialLetter={params.letter || ""}
          importId={params.importId}
        >
          {/*
            Keyed on the filters so a new query starts from a clean list rather than appending
            onto the previous one's pages. Note this is the *filter* identity, not the contact
            data — the list used to be keyed on the latter, which meant every keystroke tore
            down and rebuilt the whole subtree.
          */}
          <ContactsList
            key={[params.q, params.company, params.minScore, params.followUp, params.tag, params.school, String(quiet), sort, params.importId].join("|")}
            initialItems={page.items}
            initialCursor={page.nextCursor}
            total={page.total}
            filters={filters}
            availableLetters={letters}
            activeLetter={params.letter ?? null}
            enrichment={page.searchPending ? enrichmentPromise : null}
          />
        </ContactsFilters>
      </div>
    </PeopleListShell>
  );
}

/** "N people match" once the exact count is in; "Showing matches" if it never comes. */
async function EnrichedSubtitle({
  enrichmentPromise,
}: {
  enrichmentPromise: Promise<ContactsSearchEnrichment | null>;
}) {
  const enrichment = await enrichmentPromise;
  if (!enrichment) return "Showing matches";
  const { total } = enrichment;
  return `${total.toLocaleString()} ${total === 1 ? "person" : "people"} match`;
}

/** Cheap and capped; decides whether the review entry point appears at all. */
async function DuplicatesButton() {
  const duplicateCount = await countDuplicates().catch(reportAndContinue({ where: "page.contacts.count-duplicates" }, 0));
  if (duplicateCount <= 0) return null;
  return (
    <Link href="/contacts/duplicates" className={cn(buttonVariants({ variant: "outline" }))}>
      <Copy className="mr-1 h-4 w-4" aria-hidden />
      {duplicateCount >= 99
        ? "99+ duplicates"
        : `${duplicateCount} duplicate${duplicateCount === 1 ? "" : "s"}`}
    </Link>
  );
}
