/**
 * Institutional and Company Affinity Scorer
 *
 * Scores shared schools, shared former employers, and target company status.
 * Range: 0 to 15 points.
 */

import { normalizeCompanyKey } from "@/lib/company-name";
import { sameSchool } from "@/lib/school-match";
import type { InstitutionalTies, RawCandidate, UserDiscoveryContext } from "../types";

export type InstitutionScoreResult = {
  score: number;
  institutionalTies: InstitutionalTies | null;
  reasons: string[];
};

export function scoreInstitutionalAffinity(
  candidate: RawCandidate,
  context: UserDiscoveryContext
): InstitutionScoreResult {
  let score = 0;
  const reasons: string[] = [];

  let matchedSchool: string | null = null;
  let matchedPastEmployer: string | null = null;
  let targetCompanyPriority: 1 | 2 | 3 | null = null;
  let matchedCompanyName: string | null = null;

  // 1. Check School / Alma Mater
  const candidateSchools = [...(candidate.schoolHistory || [])];
  if (candidate.signals) {
    for (const sig of candidate.signals) {
      if (sig.startsWith("Alum:") || sig.startsWith("School:")) {
        candidateSchools.push(sig.split(":")[1].trim());
      }
    }
  }

  for (const cSchool of candidateSchools) {
    const match = (context.schools || []).find((mine) => sameSchool(mine, cSchool));
    if (match) {
      score += 10;
      matchedSchool = match;
      reasons.push(`Fellow ${match} alum`);
      break;
    }
  }

  // 2. Check Shared Past Employer with User
  const candidateCompanyKeys = new Set<string>();
  if (candidate.company) {
    candidateCompanyKeys.add(normalizeCompanyKey(candidate.company));
  }
  for (const exp of candidate.experienceHistory || []) {
    candidateCompanyKeys.add(normalizeCompanyKey(exp.organization));
  }

  for (const uCompany of context.userPastCompanies || []) {
    const key = normalizeCompanyKey(uCompany);
    if (key && candidateCompanyKeys.has(key)) {
      score += 10;
      matchedPastEmployer = uCompany;
      // They may still work there, so not "former" for both.
      reasons.push(`You have both worked at ${uCompany}`);
      break;
    }
  }

  // 3. Check Target Company Priority
  const candidateCurrCompanyKey = candidate.company
    ? normalizeCompanyKey(candidate.company)
    : "";

  if (candidateCurrCompanyKey) {
    for (const tc of context.targetCompanies || []) {
      const tcKey = normalizeCompanyKey(tc.name);
      if (tcKey === candidateCurrCompanyKey) {
        matchedCompanyName = tc.name;
        if (tc.priority === 1) {
          score += 12;
          targetCompanyPriority = 1;
          reasons.push(`Works at your Dream target company (${tc.name})`);
        } else if (tc.priority === 2) {
          score += 8;
          targetCompanyPriority = 2;
          reasons.push(`Works at your Target company (${tc.name})`);
        } else {
          score += 5;
          targetCompanyPriority = 3;
          reasons.push(`Works at your Curious target company (${tc.name})`);
        }
        break;
      }
    }
  }

  // Cap at 15 points
  score = Math.min(15, Math.max(0, score));

  const ties: InstitutionalTies | null =
    matchedSchool || matchedPastEmployer || targetCompanyPriority
      ? {
          sharedSchool: matchedSchool,
          sharedPastEmployer: matchedPastEmployer,
          targetCompanyPriority,
          companyName: matchedCompanyName || candidate.company || null,
        }
      : null;

  return {
    score,
    institutionalTies: ties,
    reasons,
  };
}
