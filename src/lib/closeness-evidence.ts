/**
 * How much Orbit actually knows about a contact, separate from how close they
 * are.
 *
 * The distinction exists because absent data is not a measurement. A fresh
 * LinkedIn import has no interactions, so every behavioural term reads the
 * same for everybody — and ranking people against each other on that produces
 * confident-looking noise. Worse, once one source is connected, whoever that
 * source happens to cover looks close purely by virtue of being covered.
 *
 * Evidence is derived on every request, never stored: it must move the instant
 * an interaction lands or a rating is set.
 */

import { daysAgo } from "@/lib/duplicates";

/** Contributions, summed then capped at 1. Starting values — tune against scripts/smoke-closeness.ts. */
export const EVIDENCE_WEIGHTS = {
  /** The user told us directly. The only signal that is about closeness rather than about our own reach. */
  stated: 0.6,
  /** Observed behaviour, saturating — the 20th logged touch teaches us little the 5th did not. */
  interactions: 0.4,
  /** A connected source could plausibly have seen this person. Weak by construction: being reachable is not being close. */
  coverage: 0.15,
} as const;

/** Below this a contact is barred from the top two rings — Inner and Core must be earned. */
export const EVIDENCE_FLOOR = 0.25;

/** Touch count at which interaction evidence is effectively saturated. */
const INTERACTION_SATURATION = 12;

export type EvidenceInput = {
  /**
   * The user has assessed this contact — see `resolveStatedStrength` in
   * `@/lib/closeness` for what counts. A boolean rather than the raw column
   * because "has been rated" and "was rated a 2" are different questions and
   * only the first one is evidence.
   */
  hasStatedCloseness?: boolean;
  /** Interactions in the trailing cadence window. */
  touchCount?: number | null;
  /**
   * Whether an `interactions` row exists for this contact at all, including
   * outside the cadence window.
   *
   * This MUST come from the interactions table. It is deliberately not derived
   * from `contacts.last_interaction_at`: every create path stamps that column
   * (`lastInteractionAt: metAt ?? now` in `contactInsertValues`), so it is
   * non-null for every imported contact and would hand a whole cold import
   * evidence it has not earned.
   */
  hasLoggedInteraction?: boolean;
  /** e.g. contact has an email address and Gmail is connected. */
  coveredByConnectedSource?: boolean;
};

/**
 * Whether a connected source could plausibly have observed this contact.
 *
 * One function because the predicate was previously written out twice — in
 * `closeness-cohort.ts` and `closeness-materialize.ts` — and two copies of a scoring rule
 * drift silently: the cohort would score a contact one way and the materializer another, and
 * nothing would fail.
 *
 * The rule is deliberately narrow. Coverage is a claim about *plausible reach*, weak by
 * construction, and the email requirement is what keeps it that way: mail and calendar invites
 * are both addressed by email, so "we have an address for them and a connected source that
 * uses addresses" is the honest bar.
 *
 * Two wider rules were considered and rejected:
 *
 *   - `mailConnected || calendarConnected` alone would cover every contact in the orbit,
 *     including people with no address at all — the exact inflation `closeness-cohort.ts`
 *     warns about for `userSettings.email`.
 *   - adding "…and we have seen an interaction" would be redundant: a single logged
 *     interaction already earns `EVIDENCE_WEIGHTS.interactions` (0.4), which clears
 *     `EVIDENCE_FLOOR` (0.25) on its own. It would move nobody across the floor and merely
 *     inflate contacts that are already evidenced.
 *
 * So adding calendar widens WHICH USERS get coverage — someone who granted calendar but not
 * mailbox access, or an Outlook user whose connection predates the mail scopes — without
 * widening which contacts inside a given user.
 */
export function isCoveredByConnectedSource(
  sources: { mailConnected: boolean; calendarConnected?: boolean },
  contact: { email?: string | null }
): boolean {
  return (sources.mailConnected || !!sources.calendarConnected) && !!contact.email;
}

function clamp01(n: number) {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

export function computeEvidence(input: EvidenceInput): number {
  let evidence = 0;

  if (input.hasStatedCloseness) {
    evidence += EVIDENCE_WEIGHTS.stated;
  }

  const touches = Math.max(0, Math.floor(input.touchCount ?? 0));
  if (touches > 0 || input.hasLoggedInteraction) {
    // Same log shape as cadenceComponent, so evidence and cadence agree about
    // what "a lot of contact" means.
    const saturation =
      Math.log1p(Math.max(touches, 1)) / Math.log1p(INTERACTION_SATURATION);
    evidence += EVIDENCE_WEIGHTS.interactions * Math.min(1, saturation);
  }

  if (input.coveredByConnectedSource) {
    evidence += EVIDENCE_WEIGHTS.coverage;
  }

  return clamp01(evidence);
}

/** Contacts below the floor may not be placed above this ring, whatever their percentile. */
export const MAX_RING_WITHOUT_EVIDENCE = 3;

/**
 * The prior is clamped into a narrow mid band on purpose. It exists to order
 * the long tail, not to make claims about it — a guess must never be able to
 * produce a Core-orbit placement, and a compressed range is what guarantees
 * that no matter how the weights are later tuned.
 */
export const PRIOR_MIN = 0.3;
export const PRIOR_MAX = 0.6;

/**
 * Contributions to the prior, normalised against their own total.
 *
 * `age` dominates on purpose: a bare import (the worst case — nothing known
 * but a connection date) has every other term at zero, so whatever share
 * `age` does not carry is simply never spent. At the old 0.3 share, a pure
 * cold import collapsed into a single ~9-point band of the already-narrow
 * PRIOR_MIN..PRIOR_MAX range — see scripts/smoke-closeness.ts §14's
 * histogram. Weighting age this heavily is what lets connection recency alone
 * spread a day-one orbit across rings 1-3 instead of piling everyone into one
 * bin.
 *
 * That comes at a real cost, though: raising `age` here necessarily lowers
 * `emailDomain` + `companyConcentration` + `schoolConcentration`, so a
 * genuinely evidence-poor contact who *does* carry real affinity (a same-
 * domain, same-company colleague added the day you started a job, before any
 * interaction is logged) gets less credit for it than before. §18 of the
 * harness pins a floor under that gap — a real colleague must still
 * meaningfully outrank a same-age stranger — precisely so a future retune of
 * `age` can't silently erode it further. If you raise `age` again, re-check
 * that section, not just the cold-orbit histogram.
 */
/** Deep read: the weights real overlap takes in place of the two concentration terms. Starting values. */
const OVERLAP_PRIOR_WEIGHTS = { work: 0.2, school: 0.1 } as const;

const PRIOR_WEIGHTS = {
  age: 0.7,
  emailDomain: 0.15,
  companyConcentration: 0.08,
  schoolConcentration: 0.04,
  goalRelevance: 0.03,
} as const;

/** Connection age at which the age term is effectively maxed, in days (~5 years). */
const AGE_SATURATION_DAYS = 1825;

/** Mailbox brands that hand out addresses under a country's ending too: yahoo.fr, live.co.uk, gmx.de. */
const PUBLIC_EMAIL_BRAND = /^(?:gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|aol|gmx|wanadoo|tiscali)\.(?:com|net|(?:com?\.)?(?!io$|ai$|co$)[a-z]{2})$/;

const PUBLIC_EMAIL_DOMAINS = new Set([
  "icloud.com", "me.com", "mac.com", "privaterelay.appleid.com", "proton.me", "protonmail.com", "pm.me", "hey.com", "mail.com", "aim.com",
  "fastmail.com", "fastmail.fm", "tutanota.com", "tuta.com", "zoho.com", "zohomail.com", "hushmail.com", "duck.com", "mozmail.com",
  // Internet providers. Their own staff write from the company's domain (comcast.com, att.com).
  "comcast.net", "att.net", "verizon.net", "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "earthlink.net", "optonline.net",
  "frontiernet.net", "windstream.net", "centurylink.net", "juno.com", "netzero.net", "suddenlink.net", "tds.net", "rr.com", "telus.net", "shaw.ca", "sympatico.ca", "btinternet.com",
  "virginmedia.com", "ntlworld.com", "talktalk.net", "blueyonder.co.uk", "bigpond.com", "bigpond.net.au", "optusnet.com.au", "xtra.co.nz",
  // Mailboxes of one country.
  "web.de", "t-online.de", "freenet.de", "arcor.de", "posteo.de", "mailbox.org", "orange.fr", "wanadoo.fr", "free.fr", "laposte.net",
  "sfr.fr", "neuf.fr", "libero.it", "virgilio.it", "tin.it", "alice.it", "ziggo.nl", "kpnmail.nl", "planet.nl", "telenet.be", "skynet.be",
  "bluewin.ch", "wp.pl", "o2.pl", "onet.pl", "interia.pl", "seznam.cz", "mail.ru", "list.ru", "bk.ru", "inbox.ru", "yandex.ru", "yandex.com", "uol.com.br", "bol.com.br",
  "terra.com.br", "qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "sina.com", "naver.com", "hanmail.net", "daum.net",
  "docomo.ne.jp", "ezweb.ne.jp", "softbank.ne.jp", "rediffmail.com",
]);

/** True for consumer mailbox providers, where a shared domain means nothing. */
export function publicEmailDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase();
  return PUBLIC_EMAIL_DOMAINS.has(d) || PUBLIC_EMAIL_BRAND.test(d);
}

export type PriorInput = {
  firstInteractionAt?: Date | string | null;
  dateMet?: Date | string | null;
  createdAt?: Date | string | null;
  /** Contact's email domain equals the user's, and neither is a public provider. */
  emailDomainMatchesUser?: boolean;
  /** Share of the user's orbit at this contact's company, 0–1. */
  companyConcentration?: number;
  /** Share of the user's orbit at this contact's school, 0–1. */
  schoolConcentration?: number;
  /** Reuse of the existing goal-relevance component, 0–1. */
  goalRelevance?: number;
  /**
   * LinkedIn deep read: real overlap with the user's own jobs and schools (`overlapAffinity`),
   * when the user's history is known. It replaces the two orbit-relative concentration guesses,
   * with more weight, because it is a fact rather than an inference from the orbit's shape.
   */
  historyOverlap?: { work: number; school: number } | null;
};

/**
 * How long you have known someone, as a 0–1 term.
 *
 * A LinkedIn connection from 2014 that never became a conversation still means
 * more than one made last Tuesday — it survived. `firstInteractionAt` is
 * preferred, `dateMet` is the LinkedIn "Connected On" date, and `createdAt` is
 * a last resort that only orders import batches against each other.
 */
function ageComponent(input: PriorInput): number {
  const ref = input.firstInteractionAt || input.dateMet || input.createdAt;
  if (!ref) return 0;
  const days = daysAgo(ref);
  if (!Number.isFinite(days) || days <= 0) return 0;
  return Math.min(1, days / AGE_SATURATION_DAYS);
}

export function computePrior(input: PriorInput): number {
  const overlap = input.historyOverlap ?? null;
  // Where you have been together: known history (deep read) or, without it, the orbit's shape.
  const affinityTerms = overlap
    ? OVERLAP_PRIOR_WEIGHTS.work * clamp01(overlap.work) + OVERLAP_PRIOR_WEIGHTS.school * clamp01(overlap.school)
    : PRIOR_WEIGHTS.companyConcentration * clamp01(input.companyConcentration ?? 0) +
      PRIOR_WEIGHTS.schoolConcentration * clamp01(input.schoolConcentration ?? 0);
  const affinityWeight = overlap
    ? OVERLAP_PRIOR_WEIGHTS.work + OVERLAP_PRIOR_WEIGHTS.school
    : PRIOR_WEIGHTS.companyConcentration + PRIOR_WEIGHTS.schoolConcentration;

  const terms =
    PRIOR_WEIGHTS.age * ageComponent(input) +
    PRIOR_WEIGHTS.emailDomain * (input.emailDomainMatchesUser ? 1 : 0) +
    affinityTerms +
    PRIOR_WEIGHTS.goalRelevance * clamp01(input.goalRelevance ?? 0);

  const totalWeight =
    PRIOR_WEIGHTS.age +
    PRIOR_WEIGHTS.emailDomain +
    affinityWeight +
    PRIOR_WEIGHTS.goalRelevance;

  const normalised = clamp01(terms / totalWeight);
  return PRIOR_MIN + normalised * (PRIOR_MAX - PRIOR_MIN);
}
