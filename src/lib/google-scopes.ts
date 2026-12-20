/**
 * Which Google OAuth scopes each Orbit feature asks for, and how to read a stored grant.
 *
 * DB-free and client-safe on purpose: the OAuth start action, the callback, the panels that
 * choose between "Connect" and "Scan", the OAuth-error copy and the privacy policy's scope
 * table all read from here, so the policy cannot describe a scope the code does not request.
 *
 * Before this module the single Google grant asked for all six scopes whichever button was
 * pressed (audit B5). Each entry point now asks for its own scope plus the two identity
 * scopes, with `include_granted_scopes=true` so earlier grants carry forward.
 */
export const GOOGLE_SCOPES = {
  openid: "openid",
  email: "https://www.googleapis.com/auth/userinfo.email",
  contacts: "https://www.googleapis.com/auth/contacts.readonly",
  gmailRead: "https://www.googleapis.com/auth/gmail.readonly",
  gmailSend: "https://www.googleapis.com/auth/gmail.send",
  calendar: "https://www.googleapis.com/auth/calendar.readonly",
  // Adding the meetings chat sets up to the person's own calendar, only when they ask for it.
  // Events only — never the calendars themselves or their sharing. Sensitive, like `calendar`.
  calendarWrite: "https://www.googleapis.com/auth/calendar.events",
  // Only files the person picks in the Google Picker. Non-sensitive.
  drive: "https://www.googleapis.com/auth/drive.file",
  // Cloud notes: list recent Docs and read their first lines to spot notes about people you've met. Restricted —
  // production use needs Google's CASA assessment. The surface is released so Google's reviewers
  // can test it; until Google approves the scope, a grant shows the unverified-app screen and
  // counts toward the 100-user cap.
  driveRead: "https://www.googleapis.com/auth/drive.readonly",
} as const;

export type GoogleScope = (typeof GOOGLE_SCOPES)[keyof typeof GOOGLE_SCOPES];

export const GOOGLE_PURPOSES = ["contacts", "recruiter_scan", "send", "calendar", "calendar_write", "drive", "drive_scan", "email_intel"] as const;
export type GooglePurpose = (typeof GOOGLE_PURPOSES)[number];

const IDENTITY_SCOPES: readonly GoogleScope[] = [GOOGLE_SCOPES.openid, GOOGLE_SCOPES.email];

const PURPOSE_SCOPE: Record<GooglePurpose, GoogleScope> = {
  contacts: GOOGLE_SCOPES.contacts,
  recruiter_scan: GOOGLE_SCOPES.gmailRead,
  send: GOOGLE_SCOPES.gmailSend,
  calendar: GOOGLE_SCOPES.calendar,
  calendar_write: GOOGLE_SCOPES.calendarWrite,
  drive: GOOGLE_SCOPES.drive,
  drive_scan: GOOGLE_SCOPES.driveRead,
  email_intel: GOOGLE_SCOPES.gmailRead,
};

export function isGooglePurpose(value: unknown): value is GooglePurpose {
  return typeof value === "string" && (GOOGLE_PURPOSES as readonly string[]).includes(value);
}

export function requiredScopeFor(purpose: GooglePurpose): GoogleScope {
  return PURPOSE_SCOPE[purpose];
}

/** What one Connect asks for: the everyday features, never mail (see the spec's consent decision). */
export const GOOGLE_CONNECT_PURPOSES: readonly GooglePurpose[] = ["contacts", "calendar"];

/** The scopes one consent screen should ask for, identity included, each listed once. */
export function googleScopesFor(purposes: readonly GooglePurpose[]): GoogleScope[] {
  return [...new Set<GoogleScope>([...IDENTITY_SCOPES, ...purposes.map((p) => PURPOSE_SCOPE[p])])];
}

/**
 * Which of the requested purposes the grant does not cover. Google's granular consent lets
 * people untick boxes, so a connect can come back covering some of what it asked for.
 */
export function missingGooglePurposes(
  purposes: readonly GooglePurpose[],
  scopes: string | null | undefined
): GooglePurpose[] {
  return purposes.filter((purpose) => !grantCovers(purpose, scopes));
}

/**
 * How the purpose list rides in the OAuth state and comes back on the URL.
 *
 * The separator is `.` and not `+` because of the way back. RFC 6749 sends the state to the
 * redirect URI form-urlencoded, where a literal `+` decodes to a SPACE — so a provider that
 * decodes the value and echoes it raw hands back `contacts calendar`, the comparison against
 * the cookie in `consumeGmailOAuthState` fails, and every two-purpose Connect dies as
 * `oauth_failed`. `.` is unreserved in RFC 3986 and form decoding leaves it alone.
 */
export function serializeGooglePurposes(purposes: readonly GooglePurpose[]): string {
  return purposes.join(".");
}

/**
 * Tolerates a single purpose — a consent screen opened before the list shipped says just
 * `contacts` — and the `+` this used to join with, for a screen opened before that changed.
 */
export function parseGooglePurposes(raw: string | null | undefined): GooglePurpose[] {
  return (raw ?? "").split(/[.+]/).filter(isGooglePurpose);
}

/** Google returns granted scopes space-separated; so does `gmail_connections.scopes`. */
export function parseScopes(scopes: string | null | undefined): string[] {
  return (scopes ?? "").split(/\s+/).filter(Boolean);
}

/** Exact token match. The old `includes()` substring test would accept a look-alike. */
export function hasScope(scopes: string | null | undefined, scope: string): boolean {
  return parseScopes(scopes).includes(scope);
}

export function hasGmailReadScope(scopes: string | null | undefined): boolean {
  return hasScope(scopes, GOOGLE_SCOPES.gmailRead);
}

export function grantCovers(purpose: GooglePurpose, scopes: string | null | undefined): boolean {
  return hasScope(scopes, PURPOSE_SCOPE[purpose]);
}

/**
 * What to store after a token response: everything granted before plus everything Google
 * says it granted now. Never a hardcoded list — `""` when Google reported nothing, so an
 * absent `scope` can no longer be recorded as every scope granted.
 */
export function unionScopes(
  existing: string | null | undefined,
  granted: string | null | undefined
): string {
  return [...new Set([...parseScopes(existing), ...parseScopes(granted)])].join(" ");
}

/** Shown when Google's granular consent let the person untick the scope the feature needs. */
export function missingScopeMessage(purpose: GooglePurpose | null | undefined): string {
  switch (purpose) {
    case "contacts":
      return "Google didn’t grant contacts access — reconnect and allow it";
    case "calendar":
      return "Google didn’t grant calendar access — reconnect and allow it";
    case "calendar_write":
      return "Google didn’t grant permission to add events — reconnect and allow it";
    case "send":
      return "Google didn’t grant permission to send — reconnect and allow it";
    case "drive":
    case "drive_scan":
      return "Google didn’t grant Drive access — reconnect and allow it";
    default:
      return "Google didn’t grant mail access — reconnect and allow it";
  }
}
