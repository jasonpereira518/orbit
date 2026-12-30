import {
  displayCompanyName,
  normalizeCompanyName,
  orgKey,
} from "@/lib/company-name";

/**
 * Exact aliases → one constellation cluster / canonical display name.
 * AWS and "Amazon Web Services" collapse together; Amazon retail stays separate.
 */
const EXACT_ALIAS_TO_CANONICAL: Record<string, string> = {
  aws: "Amazon Web Services",
  "amazon web services": "Amazon Web Services",
  "amazon web services (aws)": "Amazon Web Services",
  "amazon web services aws": "Amazon Web Services",
  amzn: "Amazon",

  meta: "Meta",
  "meta platforms": "Meta",
  "meta platforms inc": "Meta",
  "meta platforms, inc": "Meta",
  "meta platforms, inc.": "Meta",
  facebook: "Meta",
  "facebook inc": "Meta",

  google: "Google",
  alphabet: "Google",
  "alphabet inc": "Google",
  "google llc": "Google",
  "google inc": "Google",
  deepmind: "Google DeepMind",
  "google deepmind": "Google DeepMind",
  "google deep mind": "Google DeepMind",

  microsoft: "Microsoft",
  msft: "Microsoft",
  "microsoft corporation": "Microsoft",

  ibm: "IBM",
  "international business machines": "IBM",
  "international business machines corporation": "IBM",

  "jp morgan": "JPMorgan Chase",
  "j.p. morgan": "JPMorgan Chase",
  jpmorgan: "JPMorgan Chase",
  "jpmorgan chase": "JPMorgan Chase",
  "jp morgan chase": "JPMorgan Chase",

  bcg: "Boston Consulting Group",
  "boston consulting group": "Boston Consulting Group",

  bain: "Bain & Company",
  "bain & company": "Bain & Company",
  "bain and company": "Bain & Company",

  yc: "Y Combinator",
  "y combinator": "Y Combinator",

  a16z: "Andreessen Horowitz",
  "andreessen horowitz": "Andreessen Horowitz",

  sequoia: "Sequoia Capital",
  "sequoia capital": "Sequoia Capital",

  openai: "OpenAI",
  "open ai": "OpenAI",
};

/** Known corporate families — related names place near each other on the map. */
const FAMILY_ROOTS = [
  "amazon",
  "google",
  "microsoft",
  "meta",
  "facebook",
  "apple",
  "openai",
  "anthropic",
  "nvidia",
  "oracle",
  "salesforce",
  "ibm",
  "jpmorgan",
  "jp morgan",
  "goldman",
  "morgan stanley",
  "deloitte",
  "mckinsey",
  "bain",
  "bain capital", // its own firm since 1984, not part of Bain & Company
  "bcg",
  "accenture",
  "stripe",
  "uber",
  "airbnb",
  "netflix",
  "spotify",
  "adobe",
  "intel",
  "cisco",
  "databricks",
  "snowflake",
  "palantir",
  "tesla",
  "spacex",
  "deepmind",
] as const;

function stripTrailingInc(normalized: string) {
  return normalized
    .replace(/[.,']/g, "")
    .replace(/\s*\(.*\)\s*$/g, "")
    .replace(
      /\s+(inc|incorporated|llc|ltd|limited|corp|corporation|co|company)\.?$/i,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Canonical display name for constellation clustering.
 * Exact aliases (AWS ↔ Amazon Web Services) become one cluster.
 */
export function canonicalCompanyClusterName(
  raw: string | null | undefined
): string | null {
  const display = raw ? displayCompanyName(raw) : "";
  if (!display) return null;

  const normalized = stripTrailingInc(normalizeCompanyName(display));
  const aliased = EXACT_ALIAS_TO_CANONICAL[normalized];
  if (aliased) return aliased;

  // "Amazon Web Services (AWS)" style already stripped → check again
  const withoutAwsParen = stripTrailingInc(
    normalizeCompanyName(display.replace(/\(\s*aws\s*\)/gi, "").trim())
  );
  if (EXACT_ALIAS_TO_CANONICAL[withoutAwsParen]) {
    return EXACT_ALIAS_TO_CANONICAL[withoutAwsParen];
  }

  return displayCompanyName(display);
}

/**
 * Family key used to seat related companies near each other
 * (Google ↔ Google DeepMind, Amazon ↔ Amazon Web Services).
 */
export function companyFamilyKey(raw: string | null | undefined): string {
  const root = companyFamilyRoot(raw);
  if (root) return root;
  const canonical = canonicalCompanyClusterName(raw) || raw || "";
  const normalized = stripTrailingInc(normalizeCompanyName(canonical));
  if (!normalized) return "";

  // Fallback: first significant token (length ≥ 3)
  const token = normalized.split(/\s+/).find((t) => t.length >= 3);
  return token || normalized;
}

/**
 * The known family a company belongs to (Google DeepMind → "google"), or null.
 *
 * `companyFamilyKey` without its first-word fallback. That fallback is fine for ordering whole
 * clusters, but it would seat a lone "Bank of America" contact beside any "Bank of …" cluster,
 * so pulling individuals toward a cluster uses only the named roots.
 */
export function companyFamilyRoot(raw: string | null | undefined): string | null {
  const canonical = canonicalCompanyClusterName(raw) || raw || "";
  const normalized = stripTrailingInc(normalizeCompanyName(canonical));
  if (!normalized) return null;

  // Prefer longest matching known root
  let best: string | null = null;
  for (const root of FAMILY_ROOTS) {
    if (
      normalized === root ||
      normalized.startsWith(`${root} `) ||
      normalized.includes(` ${root} `)
    ) {
      if (!best || root.length > best.length) best = root;
    }
  }
  if (best) {
    // Normalize meta/facebook → meta, jp morgan variants → jpmorgan,
    // deepmind → google so Google DeepMind sits with Google
    if (best === "facebook") return "meta";
    if (best === "jp morgan" || best === "jpmorgan") return "jpmorgan";
    if (best === "deepmind") return "google";
    return best;
  }
  return null;
}

/** "Inc." in the scripts `orgKey` cannot read, written before the name or after it. */
const NON_LATIN_FORM = /株式会社|有限会社|合同会社|股份有限公司|有限责任公司|有限公司|주식회사|㈜|(?<!\p{L})(?:ООО|ОАО|ЗАО|ПАО|АО)(?!\p{L})/giu;

/** One company however it is written: "Ramp, Inc." and "Ramp", "a16z" and "Andreessen Horowitz". */
export function companyKey(raw: string | null | undefined): string {
  const name = canonicalCompanyClusterName(raw);
  if (!name) return "";
  // `orgKey` keeps Latin letters and digits only, so 楽天 is compared as written.
  return orgKey(name) || (/\p{L}/u.test(name) ? normalizeCompanyName(name.replace(NON_LATIN_FORM, " ")) || normalizeCompanyName(name) : "");
}

/** The key two employers are compared by: the known family, else the company. Empty for a blank name. */
export function employerKey(raw: string | null | undefined): string {
  return companyFamilyRoot(raw) ?? companyKey(raw);
}
