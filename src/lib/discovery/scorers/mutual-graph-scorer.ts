/**
 * Mutual Connections and Warm Intro Graph Scorer
 *
 * Discovers potential introducers in the user's 1st-degree contacts who can introduce
 * the user to the candidate based on shared workplace tenure, shared events, or shared company.
 * Range: 0 to 25 points.
 */

import { normalizeCompanyKey } from "@/lib/company-name";
import type { IntroPath, RawCandidate } from "../types";

export type ContactNetworkNode = {
  contactId: string;
  fullName: string;
  company?: string | null;
  closenessTier?: "inner" | "mid" | "outer" | null;
  relationshipScore?: number | null;
  profileImageUrl?: string | null;
  linkedinUrl?: string | null;
  email?: string | null;
  experiences?: Array<{
    organization: string;
    organizationNormalized: string;
    title?: string | null;
    startYear?: number | null;
    endYear?: number | null;
    isCurrent?: boolean;
  }>;
  attendedEventIds?: string[];
};

export type MutualScoreResult = {
  score: number;
  bestIntroPath: IntroPath | null;
  reasons: string[];
};

type Tenure = { startYear?: number | null; endYear?: number | null; isCurrent?: boolean };

/** The years someone is known to have been there. A year nobody gave is not guessed. */
function knownYears(t: Tenure): { from: number; to: number } | null {
  const from = t.startYear ?? t.endYear;
  const to = t.isCurrent ? new Date().getFullYear() : (t.endYear ?? t.startYear);
  return from && to ? { from, to } : null;
}

/** The years two people are both known to have been there ("2022-2024"), or null. */
function yearsTogether(a: Tenure, b: Tenure): string | null {
  const [x, y] = [knownYears(a), knownYears(b)];
  if (!x || !y) return null;
  const from = Math.max(x.from, y.from);
  const to = Math.min(x.to, y.to);
  if (from > to) return null;
  return from === to ? `around ${from}` : `${from}-${to}`;
}

export function scoreMutualIntroPath(
  candidate: RawCandidate,
  contacts: ContactNetworkNode[]
): MutualScoreResult {
  let highestScore = 0;
  let bestIntroPath: IntroPath | null = null;
  const reasons: string[] = [];

  // Build candidate company map
  type CandidateOrg = {
    key: string;
    label: string;
    startYear?: number | null;
    endYear?: number | null;
    isCurrent?: boolean;
  };
  const candidateOrgs: CandidateOrg[] = [];

  const currentKey = candidate.company ? normalizeCompanyKey(candidate.company) : "";
  for (const exp of candidate.experienceHistory || []) {
    const key = normalizeCompanyKey(exp.organization);
    if (!key) continue;
    candidateOrgs.push({
      key,
      label: exp.organization,
      startYear: exp.startYear,
      endYear: exp.endYear,
      isCurrent: exp.isCurrent ?? (key === currentKey && !exp.endYear),
    });
  }
  // Their history knows the years; the bare company name only fills in when it says nothing.
  if (candidate.company && currentKey && !candidateOrgs.some((o) => o.key === currentKey)) {
    candidateOrgs.push({ key: currentKey, label: candidate.company, isCurrent: true });
  }

  const candidateSharedEventIds = new Set(
    (candidate.sharedEvents || []).map((e) => e.eventId)
  );

  for (const contact of contacts) {
    const tier = contact.closenessTier || "mid";
    const tierMultiplier = tier === "inner" ? 1.0 : tier === "mid" ? 0.8 : 0.5;
    const relScore = contact.relationshipScore || 50;

    let candidatePoints = 0;
    let contextDescription = "";
    let isDirectTenureOverlap = false;

    // 1. Check company tenure overlap with contact experiences
    for (const cExp of contact.experiences || []) {
      for (const org of candidateOrgs) {
        if (org.key !== cExp.organizationNormalized) continue;
        const years = yearsTogether(cExp, org);
        const bothCurrent = Boolean(cExp.isCurrent && org.isCurrent);
        const pts = years ? 22 : bothCurrent ? 16 : 10;
        if (pts <= candidatePoints) continue;
        candidatePoints = pts;
        isDirectTenureOverlap = years !== null;
        contextDescription = years
          ? `Colleagues at ${cExp.organization} (${years})`
          : bothCurrent
            ? `Both currently at ${org.label}`
            : `Both have worked at ${org.label}`;
      }
    }

    // Also check contact.company (CSV imported company)
    if (!candidatePoints && contact.company) {
      const contactCompanyKey = normalizeCompanyKey(contact.company);
      const matchedOrg = candidateOrgs.find((o) => o.key === contactCompanyKey);
      if (matchedOrg) {
        candidatePoints = 12;
        contextDescription = `Both associated with ${matchedOrg.label}`;
      }
    }

    // 2. Check event co-attendance between contact and candidate
    if (contact.attendedEventIds && candidateSharedEventIds.size > 0) {
      const commonEvents = contact.attendedEventIds.filter((id) =>
        candidateSharedEventIds.has(id)
      );
      if (commonEvents.length > 0) {
        const eventPoints = Math.min(18, 10 + commonEvents.length * 4);
        if (eventPoints > candidatePoints) {
          candidatePoints = eventPoints;
          contextDescription = commonEvents.length > 1 ? `Both at ${commonEvents.length} of the same events` : "Both at the same event";
          isDirectTenureOverlap = false;
        }
      }
    }

    if (candidatePoints > 0) {
      // Weight by relationship strength
      const weightedScore = Math.round(candidatePoints * tierMultiplier);
      // "High" is what the app words as a warm introduction, so it takes years they are known
      // to have worked together. The same large employer, or the same event, is a maybe.
      const feasibility: "high" | "medium" = isDirectTenureOverlap && tier !== "outer" ? "high" : "medium";

      if (weightedScore > highestScore) {
        highestScore = weightedScore;
        bestIntroPath = {
          introducerContactId: contact.contactId,
          introducerName: contact.fullName,
          introducerTier: tier,
          relationshipScore: relScore,
          relationshipContext: contextDescription,
          introFeasibility: feasibility,
          profileImageUrl: contact.profileImageUrl,
          linkedinUrl: contact.linkedinUrl,
          email: contact.email,
        };
      }
    }
  }

  // Cap at 25 points
  highestScore = Math.min(25, highestScore);

  if (bestIntroPath) {
    const { introducerName, relationshipContext, introFeasibility } = bestIntroPath;
    reasons.push(
      introFeasibility === "high"
        ? `Warm introduction available via ${introducerName} (${relationshipContext})`
        : `${introducerName} may know them (${relationshipContext})`
    );
  }

  return {
    score: highestScore,
    bestIntroPath,
    reasons,
  };
}
