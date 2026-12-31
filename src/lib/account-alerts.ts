import { AI_PROVIDERS, type AiProvider } from "@/lib/ai-providers";
import type { Plan, PlanSource } from "@/lib/plan-limits";
import { PLAN_CONFIG, PLAN_LABELS, planList, salePlansWith, type PlanConfig } from "@/lib/plans/plan-config";
import { CREDIT_PACK_PRICE_LABEL } from "@/lib/stripe-config";
import { integrationHref } from "@/components/settings/sections";

/**
 * What is wrong with an account, and how to say it to the person who owns it.
 *
 * PURE ON PURPOSE — no database import, directly or transitively, exactly like
 * `surfaces.ts`. The notifications panel is a client component and renders these; a client
 * component that imports anything reaching `@/db` fails the build with a `node:fs`
 * chunking error that names neither file. `src/lib/account-health.ts` is the server half
 * that loads the facts, the same split as `plan-limits.ts`/`entitlements.ts`.
 *
 * Two layers, because there are two audiences:
 *
 *  - `evaluateAccountHealth` takes plain already-fetched values (never Drizzle rows) and
 *    returns findings.
 *  - `toAccountAlerts` is the copy layer that turns findings into rows a user reads.
 *
 * RELATIONSHIP TO THE ADMIN INSPECTOR. `admin-user-detail.ts` computes its own health list
 * and deliberately does NOT call this. It is a diagnostic that should over-report; this is
 * a notification surface that must under-report, and four predicates differ as a result —
 * expired tokens, calendar severity, the onboarding gate, and the import window. The list
 * of differences and the reasoning for each is kept in one place, above that file's
 * `const health` declaration. Check both when changing either.
 *
 * ALERTS ARE NOT DISMISSIBLE. They clear only when the underlying condition is fixed.
 * That is what makes them trustworthy, and it is also the constraint every predicate here
 * has to respect: anything derived from a HISTORICAL row must be windowed, or a single bad
 * day becomes a permanent badge. See `IMPORT_ALERT_WINDOW_MS`.
 */
import { icsFailureLine, importFailureLine } from "@/lib/import-errors";
import { daysSince, linkedInRefreshLevel } from "@/lib/linkedin-export";

/** How many alerts the server will ever return. A pathological account cannot balloon the payload. */
export const MAX_ACCOUNT_ALERTS = 6;

/**
 * How many the panel shows before collapsing the rest behind "+N more".
 * Three rather than two since the rows became single-line — at ~28px each that is still
 * less height than the two four-line rows this replaced.
 */
export const ALERTS_COLLAPSED_VISIBLE = 3;

/**
 * How long an import may sit in `processing` before it is considered stuck.
 * Matches `STALLED_IMPORT_MS` in `admin-health.ts` and the inline 10 minutes at
 * `admin-user-detail.ts`. Deliberately NOT the cron stall threshold — `admin-system.ts`
 * explains why those two must not be reconciled.
 */
export const STALLED_IMPORT_MS = 10 * 60 * 1000;

/**
 * How far back a failed or stuck import still counts as a live problem.
 *
 * Load-bearing. Alerts cannot be dismissed, so without this an import that failed once in
 * March would sit in the panel forever with no way for the user to acknowledge it.
 */
export const IMPORT_ALERT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Fraction of the free contact cap at which the warning appears. */
export const CONTACT_CAP_WARN_RATIO = 0.9;

/** Share of a cycle's AI allowance used at which the heads-up appears. */
export const CREDITS_WARN_RATIO = 0.8;

/** Longest system-authored detail string (a provider error) shown verbatim in a body. */
const MAX_DETAIL_CHARS = 140;

export type HealthCode =
  | "ai.no_key"
  /**
   * Reserved, not implemented in v1. Anthropic has no embeddings API, so a user with a
   * perfectly valid Anthropic key still has broken semantic search unless they also hold
   * an OpenAI or Gemini key (see `resolveEmbeddingBackend` in `ai.ts`). Declaring the slot
   * now means adding it later is not a type change.
   */
  | "ai.no_embedding_key"
  | "connection.gmail"
  | "connection.outlook"
  | "connection.google_calendar"
  | "connection.microsoft_calendar"
  | "connection.apple_calendar"
  | "calendar.sync_error"
  | "import.failed"
  | "import.stalled"
  /** The last LinkedIn upload is a month old: new connections are not reaching Orbit. */
  | "import.linkedin_stale"
  | "email.send_failed"
  /** Orbit stopped emailing this account's address: it bounced for good, or marked us as spam. */
  | "email.address_blocked"
  | "plan.contact_cap_reached"
  | "plan.contact_cap_near"
  /** 80% of this cycle's AI allowance used (pricing v2). */
  | "plan.credits_near"
  /** The allowance is used and pack credits are now being spent. */
  | "plan.credits_on_packs"
  /** Nothing spendable left: included AI is paused until renewal or a pack. */
  | "plan.credits_out"
  /** REST API keys or webhooks kept on a plan without them (Pro, or Free after a downgrade). */
  | "plan.api_paused"
  | "billing.past_due";

/**
 * `error` means part of the product is dark right now. `warn` means this needs attention
 * but nothing is blocked. Only `error` lights the dot on the bell, so this distinction is
 * the only thing keeping that dot meaningful.
 */
export type HealthSeverity = "error" | "warn";

export type ConnectionFacts = {
  status: "active" | "needs_reauth";
  emailAddress: string;
  tokenExpiresAt: Date | null;
  hasRefreshToken: boolean;
};

/**
 * Everything the predicates need, as plain values. No Drizzle rows and no `userId`, which
 * is what keeps this module pure and testable without a database — `evaluateAccountHealth`
 * is a function of its input alone.
 */
export type HealthInput = {
  aiProvider: AiProvider;
  /**
   * Whether AI would run: a personal key for the selected provider, or — on Orbit Pro and Max —
   * Orbit's managed key (`aiReadyFromSettings`). Never a decrypted secret.
   */
  hasAiKey: boolean;
  onboardingCompletedAt: Date | null;
  /**
   * The guided tour's coach rail is on screen. The tour's own Capture and Chat stops explain
   * the key, so the bell stays quiet until the tour is over or exited.
   */
  tourActive?: boolean;

  /** null = no connection at all, or OAuth is unconfigured on this deployment. */
  gmail: ConnectionFacts | null;
  outlook: ConnectionFacts | null;
  /**
   * Google Calendar sync, only when the grant includes the calendar scope. Null for no
   * connection, no OAuth app, or a grant without calendar — a sync the user never asked
   * for being parked is not something to alert about.
   */
  googleCalendar: { paused: boolean; reason: string | null } | null;
  /**
   * Outlook Calendar sync, shaped and gated exactly like `googleCalendar` above — only when
   * the grant includes the calendar scope, null for no connection, no OAuth app, or a grant
   * without calendar.
   */
  microsoftCalendar: { paused: boolean; reason: string | null } | null;
  /**
   * iCloud calendar sync. Shaped like the other two, but NOT gated on scope — Apple grants no
   * scopes for a CalDAV app-specific password (see `apple_connections.scopes`'s own comment),
   * so calendar access is inherent to the connection existing at all. Null only for no
   * connection. `paused` covers both a sync that gave up after repeated failures AND a
   * revoked app-specific password — the connector maps that 401 to the same non-retryable
   * failure that disarms sync, so both read as the same "disarmed" state here. There is no
   * separate `connection.apple` alert the way `connection.gmail`/`connection.outlook` exist,
   * because Apple's connection has no other feature riding on it — this alert IS the signal.
   */
  appleCalendar: { paused: boolean; reason: string | null } | null;

  calendarErrorCount: number;
  calendarErrorLabel: string | null;
  calendarErrorDetail: string | null;

  importFailedCount: number;
  importFailedLabel: string | null;
  importFailedDetail: string | null;
  importStalledCount: number;
  importStalledLabel: string | null;
  importStalledRows: number | null;
  importStalledTotal: number | null;

  /**
   * Person-to-person emails (`email_sends`) that ended `failed`, windowed by the caller to
   * `EMAIL_FAILED_ALERT_WINDOW_MS`. Mail that didn't go is the one outcome the person can't
   * see from the screen they sent it from — they were told "Sending…" and moved on.
   */
  emailSendFailedCount: number;

  /** Why Orbit's own mail to this account's address is stopped. Null = it is not, or no address. */
  emailBlocked: "bounced" | "complained" | null;
  /** Which address that is, as a short keyed hash. It only tells one blocked address from the next. */
  emailBlockedKey?: string | null;

  plan: Plan;
  planSource: PlanSource;
  subscriptionStatus: "active" | "past_due" | "canceled" | null;
  subscriptionPeriodEnd: Date | null;
  /** null = unlimited, so the cap predicates do not apply. */
  contactLimit: number | null;
  /** null when `contactLimit` is null — the count is not queried for paid accounts. */
  contactCount: number | null;
  /**
   * The AI credit balance, in micros — Pro and Max accounts on included AI only. Absent or
   * null means the credit predicates do not apply.
   */
  /** Live REST API keys + webhook endpoints held on a plan that no longer includes them. */
  pausedApiItems?: number;
  /** The effective plan table (`getEffectivePlanConfig()`), so the copy names the plans the gates use. Code defaults when absent. */
  planConfig?: Record<Plan, PlanConfig>;
  /** Newest finished, not-undone LinkedIn upload (`getLastLinkedInImportAt`). Absent = skip. */
  lastLinkedInImportAt?: Date | null;
  /** `user_settings.linkedin_refresh_interval_days`: null = monthly, 0 = no refresh alert. */
  linkedInRefreshIntervalDays?: number | null;
  credits?: {
    allowanceGranted: number;
    allowanceRemaining: number;
    packRemaining: number;
    starterRemaining?: number;
    spendable: number;
    resetsAt: string | null;
  } | null;
};

export type HealthFinding = {
  code: HealthCode;
  severity: HealthSeverity;
  /** Interpolation values for whichever copy layer consumes this finding. */
  data: Record<string, string | number | null>;
};

export type AccountAlertKind =
  "ai_key" | "connection" | "calendar" | "import" | "email" | "billing" | "plan_limit";

export type AccountAlert = {
  /**
   * Stable and CONDITION-derived — never a row id, never a timestamp. Three things depend
   * on that: React keys stay put across the panel's 120s polls so nothing re-mounts under
   * the cursor; an aggregate alert ("3 imports didn't finish") has one id rather than
   * three; and the `alert:` prefix namespaces these away from panel item ids
   * (`reminder:`, `followup:`, …), which is what makes the desktop-notification leak
   * guard in the smoke test a one-line `startsWith` check.
   */
  id: string;
  code: HealthCode;
  kind: AccountAlertKind;
  severity: HealthSeverity;
  title: string;
  body: string | null;
  /** `external` = leaves the app shell, so the renderer uses `WarpLink` rather than `Link`. */
  cta: { label: string; href: string; external: boolean } | null;
  /** Whether the user may hide this. See `DISMISSIBLE_CODES` — NOT the same as severity. */
  dismissible: boolean;
  /**
   * The surface whose remedy this alert points at. `account-health.ts` drops the alert
   * entirely when an operator has hidden that surface — an alert the user cannot act on is
   * worse than silence. Null means the remedy is unconditionally reachable.
   */
  surfaceKey: string | null;
};

function truncate(value: string | null | undefined, max = MAX_DETAIL_CHARS) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function providerLabel(provider: AiProvider) {
  return AI_PROVIDERS.find((p) => p.id === provider)?.label ?? "AI";
}

/**
 * The predicates. Order of pushes is irrelevant — `sortAccountAlerts` decides display
 * order — but each `if` is deliberately independent so a new condition cannot accidentally
 * suppress an existing one.
 */
export function evaluateAccountHealth(
  input: HealthInput,
  now: Date = new Date(),
): HealthFinding[] {
  const findings: HealthFinding[] = [];
  const nowMs = now.getTime();

  // --- AI key -------------------------------------------------------------------------
  // Gated on completed onboarding, and on the guided tour not being on screen. A brand-new
  // account has no key by definition, and setup already asks for one; without this gate
  // anyone who abandons onboarding is met by a red dot before they have done anything at
  // all — and someone who skipped the key would see it during the very tour that explains it.
  if (!input.hasAiKey && input.onboardingCompletedAt !== null && !input.tourActive) {
    findings.push({
      code: "ai.no_key",
      severity: "error",
      data: {
        provider: input.aiProvider,
        providerLabel: providerLabel(input.aiProvider),
      },
    });
  }

  // --- Mailbox connections ------------------------------------------------------------
  // NOTE: `tokenExpiresAt < now` on its own is the NORMAL state and must never fire here.
  // `getValidAccessToken` refreshes transparently whenever a refresh token exists and
  // writes the row back to `active`, so alerting on plain expiry would flag every healthy
  // connected account within an hour. Only a missing refresh token is unrecoverable —
  // and that is already marked `needs_reauth` on next use, so this clause is really a
  // catch for accounts that have not made a call since the token lapsed.
  for (const [code, conn] of [
    ["connection.gmail", input.gmail],
    ["connection.outlook", input.outlook],
  ] as const) {
    if (!conn) continue;
    const dead =
      conn.status !== "active" ||
      (conn.tokenExpiresAt !== null &&
        conn.tokenExpiresAt.getTime() < nowMs &&
        !conn.hasRefreshToken);
    if (dead) {
      findings.push({
        code,
        severity: "error",
        data: { emailAddress: conn.emailAddress },
      });
    }
  }

  // --- Google Calendar sync -----------------------------------------------------------
  // Only on a healthy grant: a dead one already raises `connection.gmail`, and two alerts
  // for one reconnect is noise. `warn`, not `error` — calendar is one input among many.
  if (input.googleCalendar?.paused && input.gmail?.status === "active") {
    findings.push({
      code: "connection.google_calendar",
      severity: "warn",
      data: { reason: truncate(input.googleCalendar.reason) },
    });
  }

  // --- Outlook Calendar sync -----------------------------------------------------------
  // Same reasoning as Google's, above: only on a healthy grant, so a dead one raises
  // `connection.outlook` alone rather than that plus this.
  if (input.microsoftCalendar?.paused && input.outlook?.status === "active") {
    findings.push({
      code: "connection.microsoft_calendar",
      severity: "warn",
      data: { reason: truncate(input.microsoftCalendar.reason) },
    });
  }

  // --- iCloud Calendar sync -------------------------------------------------------------
  // NOT gated on a sibling connection the way Google's and Microsoft's are — Apple has no
  // `connection.apple` mailbox alert to defer to, since the connection exists only for
  // calendar sync. This finding is the only signal that connection ever raises, so it fires
  // whenever `appleCalendar.paused` is true, full stop.
  if (input.appleCalendar?.paused) {
    findings.push({
      code: "connection.apple_calendar",
      severity: "warn",
      data: { reason: truncate(input.appleCalendar.reason) },
    });
  }

  // --- Calendar feeds -----------------------------------------------------------------
  // `warn`, not `error` as the admin inspector has it. `lastSyncStatus` is sticky until the
  // next SUCCESSFUL sync, so one transient ICS 503 would otherwise pin a red dot on the
  // bell for days while nothing in the product is actually blocked.
  if (input.calendarErrorCount > 0) {
    findings.push({
      code: "calendar.sync_error",
      severity: "warn",
      data: {
        count: input.calendarErrorCount,
        label: input.calendarErrorLabel,
        detail: truncate(input.calendarErrorDetail),
      },
    });
  }

  // --- Imports ------------------------------------------------------------------------
  // Both windowed by the caller to `IMPORT_ALERT_WINDOW_MS`; see the constant.
  if (input.importFailedCount > 0) {
    findings.push({
      code: "import.failed",
      severity: "error",
      data: {
        count: input.importFailedCount,
        label: input.importFailedLabel,
        detail: truncate(input.importFailedDetail),
      },
    });
  }
  // --- Email -----------------------------------------------------------------------------
  if (input.emailSendFailedCount > 0) {
    findings.push({
      code: "email.send_failed",
      severity: "error",
      data: { count: input.emailSendFailedCount },
    });
  }
  // `warn`: someone who marked us as spam may well have meant it, so this never lights the bell.
  if (input.emailBlocked) {
    findings.push({
      code: "email.address_blocked",
      severity: "warn",
      data: { reason: input.emailBlocked, key: input.emailBlockedKey ?? null },
    });
  }
  if (input.importStalledCount > 0) {
    findings.push({
      code: "import.stalled",
      severity: "warn",
      data: {
        count: input.importStalledCount,
        label: input.importStalledLabel,
        rows: input.importStalledRows,
        total: input.importStalledTotal,
      },
    });
  }

  // Advisory: the bell nudges one refresh interval after the last upload (a month unless the
  // person chose otherwise), the dashboard card takes over at three (`linkedInRefreshLevel`). Dismissible, so the 7-day snooze is the cadence after that.
  if (input.lastLinkedInImportAt && linkedInRefreshLevel(input.lastLinkedInImportAt, now, input.linkedInRefreshIntervalDays)) {
    findings.push({
      code: "import.linkedin_stale",
      severity: "warn",
      data: { days: daysSince(input.lastLinkedInImportAt, now) },
    });
  }

  // --- Contact cap --------------------------------------------------------------------
  // The two are mutually exclusive by construction (`>=` vs `<`), never by ordering.
  if (input.contactLimit !== null && input.contactCount !== null) {
    const { contactLimit: limit, contactCount: used } = input;
    if (used >= limit) {
      findings.push({
        code: "plan.contact_cap_reached",
        severity: "error",
        data: { limit, used },
      });
    } else if (used >= Math.floor(limit * CONTACT_CAP_WARN_RATIO)) {
      findings.push({
        code: "plan.contact_cap_near",
        severity: "warn",
        data: { limit, used, remaining: limit - used },
      });
    }
  }

  // --- REST API and webhooks on a plan without them ------------------------------------
  if ((input.pausedApiItems ?? 0) > 0) {
    // `plans`: the plans on sale with the API, as one comma list, so the copy can name them.
    const plans = salePlansWith("api", input.planConfig ?? PLAN_CONFIG).join(",");
    findings.push({ code: "plan.api_paused", severity: "warn", data: { count: input.pausedApiItems ?? 0, plans } });
  }

  // --- AI credits ---------------------------------------------------------------------
  // Mutually exclusive by construction, most severe first. 80% and 100% of the allowance
  // are the two notices the plan promises; running on packs is the 100% notice for an
  // account that still has somewhere to go.
  if (input.credits) {
    const c = input.credits;
    const resetsAt = c.resetsAt;
    if (c.spendable <= 0) {
      findings.push({
        code: "plan.credits_out",
        severity: "error",
        // `packs`: whether this plan can buy one (not Lifetime), so the copy offers only what exists.
        data: { resetsAt, free: input.plan === "free" ? 1 : 0, packs: (input.planConfig ?? PLAN_CONFIG)[input.plan].features.creditPacks ? 1 : 0 },
      });
    } else if (c.allowanceGranted > 0 && c.allowanceRemaining <= 0 && c.packRemaining > 0) {
      findings.push({
        code: "plan.credits_on_packs",
        severity: "warn",
        data: { resetsAt, packCredits: Math.floor(c.packRemaining / 10_000) },
      });
    } else if (
      (c.starterRemaining ?? 0) <= 0 &&
      c.allowanceGranted > 0 &&
      c.allowanceGranted - c.allowanceRemaining >= Math.floor(c.allowanceGranted * CREDITS_WARN_RATIO)
    ) {
      findings.push({
        code: "plan.credits_near",
        severity: "warn",
        data: { resetsAt, left: Math.floor(Math.max(0, c.allowanceRemaining) / 10_000), free: input.plan === "free" ? 1 : 0 },
      });
    }
  }

  // --- Billing ------------------------------------------------------------------------
  // `planSource === "subscription"` is the honest expression of `subscriptionIsLive`
  // without importing the server module: `resolvePlan` only reports that source while the
  // subscription still grants access. It also correctly suppresses this for a comped or
  // Lifetime holder whose card happens to have bounced — they are losing nothing. Once the
  // subscription truly lapses the plan resolves to free, and the contact cap becomes the
  // honest alert instead of a stale "past due".
  if (
    input.subscriptionStatus === "past_due" &&
    input.planSource === "subscription"
  ) {
    findings.push({
      code: "billing.past_due",
      severity: "warn",
      data: {
        periodEnd: input.subscriptionPeriodEnd
          ? input.subscriptionPeriodEnd.toISOString()
          : null,
      },
    });
  }

  return findings;
}

/**
 * Which alerts the user may hide, and — more to the point — which they may not.
 *
 * This is deliberately NOT severity. The two axes look alike and are not: severity says
 * how loudly to shout (only `error` lights the bell's dot), while this says whether the
 * alert is still true in a way that matters after you have read it. They cross over in
 * both directions, which is exactly why this is its own list:
 *
 *   - `import.failed` is an ERROR and IS dismissible. It is a fact about something that
 *     already happened; nothing in the product is unavailable because of it, and the
 *     import will not un-fail if you keep staring at it.
 *   - `billing.past_due` is a WARNING and is NOT dismissible. Access continues for now,
 *     so it is not an error — but hiding it is how someone loses Orbit Pro without
 *     noticing, and it disappears the moment the card is fixed.
 *
 * The test for a new code: is a capability unavailable right now, and does it stay
 * unavailable until this person acts? If yes it stays put. Anything historical, advisory,
 * or self-healing can be hidden.
 */
const DISMISSIBLE_CODES: ReadonlySet<HealthCode> = new Set<HealthCode>([
  // Already happened. The import is over; the row is a receipt, not a blocker.
  "import.failed",
  // Already happened, like a failed import: the email didn't go, and it won't go by staring.
  "email.send_failed",
  // Someone who marked an email as spam may have meant it, and is free to leave things so.
  "email.address_blocked",
  // Retried automatically by the stalled-import cron.
  "import.stalled",
  // Advisory: nothing is broken, the snapshot is just getting old.
  "import.linkedin_stale",
  // One input among several, and `lastSyncStatus` stays "error" until the next SUCCESS —
  // so a single transient feed failure would otherwise sit there for days.
  "calendar.sync_error",
  // Purely advisory: nothing is blocked until the cap is actually reached.
  "plan.contact_cap_near",
  // Advisory too: AI still runs (on the rest of the allowance, or on pack credits).
  "plan.credits_near",
  "plan.credits_on_packs",
  // The keys and endpoints are kept; nothing is lost by hiding the reminder.
  "plan.api_paused",
]);

/**
 * Non-dismissible, and why each one has to be:
 *   `ai.no_key` / `ai.no_embedding_key` — every AI feature is dark until a key exists.
 *   `connection.gmail` / `connection.outlook` / `connection.google_calendar` /
 *     `connection.microsoft_calendar` / `connection.apple_calendar` — sync and mailbox
 *     scans stay paused.
 *   `plan.contact_cap_reached` — no new contacts can be created at all.
 *   `plan.credits_out` — included AI is paused until the person acts or the cycle renews.
 *   `billing.past_due` — see the note above.
 */
export function isDismissible(code: HealthCode): boolean {
  return DISMISSIBLE_CODES.has(code);
}

const KIND_BY_CODE: Record<HealthCode, AccountAlertKind> = {
  "ai.no_key": "ai_key",
  "ai.no_embedding_key": "ai_key",
  "connection.gmail": "connection",
  "connection.outlook": "connection",
  "connection.google_calendar": "connection",
  "connection.microsoft_calendar": "connection",
  "connection.apple_calendar": "connection",
  "calendar.sync_error": "calendar",
  "import.failed": "import",
  "import.stalled": "import",
  "import.linkedin_stale": "import",
  "email.send_failed": "email",
  "email.address_blocked": "email",
  "plan.contact_cap_reached": "plan_limit",
  "plan.contact_cap_near": "plan_limit",
  "plan.credits_near": "plan_limit",
  "plan.credits_on_packs": "plan_limit",
  "plan.credits_out": "plan_limit",
  "plan.api_paused": "plan_limit",
  "billing.past_due": "billing",
};

/**
 * Display order, ranked by how much of the product is dark: no key kills every AI feature,
 * a dead mailbox kills sync, billing and caps block writes, a failed import is history,
 * and a calendar feed is one input among many.
 */
const KIND_RANK: Record<AccountAlertKind, number> = {
  ai_key: 0,
  connection: 1,
  billing: 2,
  plan_limit: 3,
  email: 4,
  import: 5,
  calendar: 6,
};

/** Fully deterministic tiebreak, so two calls a second apart never reorder the list. */
const CODE_RANK: HealthCode[] = [
  "ai.no_key",
  "ai.no_embedding_key",
  "connection.gmail",
  "connection.outlook",
  "connection.google_calendar",
  "connection.microsoft_calendar",
  "connection.apple_calendar",
  "billing.past_due",
  "plan.credits_out",
  "plan.contact_cap_reached",
  "plan.credits_on_packs",
  "plan.credits_near",
  "plan.contact_cap_near",
  "plan.api_paused",
  "email.send_failed",
  "email.address_blocked",
  "import.failed",
  "import.stalled",
  "import.linkedin_stale",
  "calendar.sync_error",
];

function str(value: string | number | null | undefined): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function int(value: string | number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function plural(n: number, one: string, many: string) {
  return n === 1 ? one : many;
}

/** Turns findings into the rows a user reads. The admin console keeps its own wording. */
export function toAccountAlerts(findings: HealthFinding[]): AccountAlert[] {
  const alerts: AccountAlert[] = [];

  for (const f of findings) {
    // A dismissal is stored by id. The next address to be blocked is a new problem, so it
    // gets an id of its own rather than inheriting the last one's snooze.
    const key = str(f.data.key);
    const base = {
      id: key ? `alert:${f.code}:${key}` : `alert:${f.code}`,
      code: f.code,
      kind: KIND_BY_CODE[f.code],
      severity: f.severity,
      dismissible: isDismissible(f.code),
    };

    switch (f.code) {
      case "ai.no_key": {
        alerts.push({
          ...base,
          title: `Add your ${str(f.data.providerLabel) ?? "AI"} API key`,
          body: "Capture, chat, suggestions and search stay switched off until Orbit has a key. Add your own key in Settings to keep AI running",
          cta: {
            label: "Open AI settings",
            href: integrationHref("ai"),
            external: false,
          },
          surfaceKey: "settings.ai",
        });
        break;
      }

      case "ai.no_embedding_key": {
        // Reserved; `evaluateAccountHealth` never emits this yet.
        alerts.push({
          ...base,
          title: "Semantic search needs an OpenAI or Gemini key",
          body: "Anthropic has no embeddings API, so search falls back to keywords until you add a second key.",
          cta: {
            label: "Open AI settings",
            href: integrationHref("ai"),
            external: false,
          },
          surfaceKey: "settings.ai",
        });
        break;
      }

      case "connection.gmail":
      case "connection.outlook": {
        const name = f.code === "connection.gmail" ? "Gmail" : "Outlook";
        const email = str(f.data.emailAddress);
        alerts.push({
          ...base,
          title: `Reconnect ${name}`,
          body: `${email ? `Your ${email} session` : "Your session"} expired. Contact sync and mailbox scans are paused until you sign in again.`,
          cta: {
            label: "Reconnect",
            // Straight at that account's page in the Integrations dialog.
            href: integrationHref(f.code === "connection.gmail" ? "google" : "microsoft"),
            external: false,
          },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "connection.google_calendar": {
        alerts.push({
          ...base,
          title: "Calendar sync is paused",
          body: "New meetings aren’t reaching Orbit. Reconnect Google to start calendar sync again.",
          cta: { label: "Reconnect", href: integrationHref("google"), external: false },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "connection.microsoft_calendar": {
        alerts.push({
          ...base,
          title: "Calendar sync is paused",
          body: "New meetings aren’t reaching Orbit. Reconnect Outlook to start calendar sync again.",
          cta: { label: "Reconnect", href: "/imports#import-outlook-contacts", external: false },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "connection.apple_calendar": {
        alerts.push({
          ...base,
          title: "Calendar sync is paused",
          body: "New meetings aren’t reaching Orbit. Your app-specific password may have been revoked at Apple — generate a new one in Settings to reconnect.",
          // Points at Settings, not /imports: there is no OAuth flow to send someone through
          // for Apple, and unlike Google and Microsoft, no Apple card exists on the imports
          // page to land on yet. `surfaceKey` is null for the same reason — there is no
          // registered surface to gate this on.
          cta: { label: "Open settings", href: "/settings", external: false },
          surfaceKey: null,
        });
        break;
      }

      case "calendar.sync_error": {
        const n = int(f.data.count) ?? 1;
        const label = str(f.data.label);
        alerts.push({
          ...base,
          title:
            n === 1
              ? `${label ?? "Calendar feed"} isn't syncing`
              : `${n} calendar feeds aren't syncing`,
          // `detail` is `calendar_subscriptions.last_sync_error` — provider prose, written for
          // whoever wrote the fetcher. Mapped rather than shown.
          body: icsFailureLine(str(f.data.detail)),
          cta: {
            label: "Check calendar feeds",
            // Settings → Integrations → Calendar feed is Orbit's OUTBOUND ICS feed. This alert is
            // about an INBOUND subscription in `calendar_subscriptions`, which is managed
            // on the imports page — the old link sent people to an unrelated card.
            href: "/imports#import-panel-calendar",
            external: false,
          },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "email.send_failed": {
        const n = int(f.data.count) ?? 1;
        alerts.push({
          ...base,
          title: n === 1 ? "An email didn't send" : `${n} emails didn't send`,
          body: "Nothing went out. Open the contact to send it again, or reconnect Gmail if it asks you to.",
          cta: { label: "Open contacts", href: "/contacts", external: false },
          surfaceKey: "page.contacts",
        });
        break;
      }

      case "email.address_blocked": {
        alerts.push({
          ...base,
          title: "Orbit can’t email you",
          body:
            f.data.reason === "complained"
              ? "An email from Orbit was marked as spam, so we stopped sending them, receipts included. Change your address to get them again."
              : "Your email address turned our mail away, so receipts and alerts can’t reach you. Change it to get them again.",
          cta: { label: "Change your email", href: "/settings#settings-profile", external: false },
          // Nobody can be locked out of their account details, so there is nothing to gate on.
          surfaceKey: null,
        });
        break;
      }

      case "import.failed": {
        const n = int(f.data.count) ?? 1;
        const label = str(f.data.label);
        const detail = str(f.data.detail);
        alerts.push({
          ...base,
          title:
            n === 1 ? "An import didn't finish" : `${n} imports didn't finish`,
          // `detail` is `imports.error_message` — raw Postgres and OAuth text. This is the
          // second place it reaches a person, and it is the one nobody was looking at.
          body:
            n === 1
              ? [label, detail ? importFailureLine(detail) : null]
                  .filter(Boolean)
                  .join(" — ") || null
              : "Open imports to see which ones and try again.",
          cta: {
            label: "Open imports",
            href: "/imports#import-history",
            external: false,
          },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "import.stalled": {
        const n = int(f.data.count) ?? 1;
        const label = str(f.data.label);
        const rows = int(f.data.rows) ?? 0;
        const total = int(f.data.total);
        alerts.push({
          ...base,
          title: n === 1 ? "An import is stuck" : `${n} imports are stuck`,
          body:
            n === 1
              ? `${label ?? "An import"} stopped at ${rows} of ${total ?? "?"} rows. Orbit retries stuck imports automatically, or you can restart it yourself.`
              : "Orbit retries stuck imports automatically, or you can restart them yourself.",
          cta: {
            label: "Open imports",
            href: "/imports#import-history",
            external: false,
          },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "import.linkedin_stale": {
        const days = int(f.data.days) ?? 30;
        alerts.push({
          ...base,
          title: "Time to refresh your LinkedIn export",
          body: `Your last LinkedIn import was ${days} days ago, so newer connections aren't in Orbit yet. Request a fresh export from LinkedIn (it takes about a day), then upload it.`,
          // In-app: the alert CTA renders as an app link, and /imports carries LinkedIn's
          // export link plus the upload panel.
          cta: { label: "Refresh LinkedIn", href: "/imports#import-panel-connections", external: false },
          surfaceKey: "page.imports",
        });
        break;
      }

      case "plan.contact_cap_reached": {
        const limit = int(f.data.limit) ?? 0;
        alerts.push({
          ...base,
          title: `You've reached the ${limit}-contact limit`,
          body: "Orbit won't add new people until you upgrade. Everything already in your orbit stays fully available — reads, edits and interaction logging are never gated.",
          cta: { label: "See plans", href: "/pricing", external: true },
          surfaceKey: null,
        });
        break;
      }

      case "plan.contact_cap_near": {
        const limit = int(f.data.limit) ?? 0;
        const used = int(f.data.used) ?? 0;
        const remaining = int(f.data.remaining) ?? Math.max(0, limit - used);
        alerts.push({
          ...base,
          title: `${remaining} ${plural(remaining, "contact", "contacts")} left on the free plan`,
          body: `You've added ${used} of ${limit}.`,
          cta: { label: "See plans", href: "/pricing", external: true },
          surfaceKey: null,
        });
        break;
      }

      case "plan.credits_near":
      case "plan.credits_on_packs":
      case "plan.credits_out": {
        const resets = str(f.data.resetsAt);
        const when = resets
          ? new Date(resets).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })
          : null;
        const left = int(f.data.left) ?? 0;
        const packs = int(f.data.packCredits) ?? 0;
        alerts.push({
          ...base,
          title:
            f.code === "plan.credits_out"
              ? "You’re out of AI credits"
              : f.code === "plan.credits_on_packs"
                ? "Your monthly AI credits are used"
                : `${left} ${plural(left, "credit", "credits")} left this ${f.data.free ? "month" : "cycle"}`,
          body:
            f.code === "plan.credits_out"
              ? `${f.data.free ? `Orbit’s AI refills${when ? ` on ${when}` : " next month"}` : `Included AI is paused${when ? ` until ${when}` : ""}`}. Nothing is charged automatically — ${f.data.packs ? `add a ${CREDIT_PACK_PRICE_LABEL} pack, or use your own key` : "add your own key to keep going"}.`
              : f.code === "plan.credits_on_packs"
                ? `Orbit is now using your pack credits (${packs} left)${when ? ` until your allowance resets on ${when}` : ""}.`
                : `You’ve used 80% of this ${f.data.free ? "month" : "cycle"}’s AI credits${when ? `; they reset on ${when}` : ""}.`,
          cta: { label: "View credits", href: integrationHref("ai"), external: false },
          surfaceKey: "settings.ai",
        });
        break;
      }

      case "plan.api_paused": {
        // Older findings carry no `plans`: they were written when only Max had the API.
        const listed = (str(f.data.plans) ?? "max").split(",").filter((p): p is Plan => p in PLAN_LABELS);
        const plans = listed.length ? listed : (["max"] as Plan[]);
        alerts.push({
          ...base,
          title: "Your API keys and webhooks are paused",
          body: `The REST API and webhooks are part of ${planList(plans)}. Your keys and endpoints are kept exactly as they are and start working again the moment you move to ${plans.map((p) => PLAN_LABELS[p]).join(" or ")}. The Claude and ChatGPT connector is unaffected.`,
          cta: { label: plans.length === 1 ? `See ${PLAN_LABELS[plans[0]]}` : "See plans", href: "/upgrade", external: true },
          surfaceKey: null,
        });
        break;
      }

      case "billing.past_due": {
        const periodEnd = str(f.data.periodEnd);
        const until = periodEnd ? new Date(periodEnd) : null;
        const readable =
          until && !Number.isNaN(until.getTime())
            ? until.toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })
            : null;
        alerts.push({
          ...base,
          title: "Your last payment didn't go through",
          body: readable
            ? `Your plan stays on until ${readable}. Update your card to keep it.`
            : "Update your payment method to keep your plan.",
          cta: {
            label: "Manage billing",
            href: "/settings#settings-plan",
            external: false,
          },
          surfaceKey: "settings.plan",
        });
        break;
      }
    }
  }

  return alerts;
}

/**
 * Severity, then how much of the product is dark, then a fixed code order.
 *
 * NO TIMESTAMPS anywhere in this comparison, deliberately. The panel re-fetches every 120
 * seconds; a time-ordered list would silently reorder itself between polls and move a
 * button out from under the cursor mid-reach.
 */
export function sortAccountAlerts(alerts: AccountAlert[]): AccountAlert[] {
  return [...alerts].sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    const kind = KIND_RANK[a.kind] - KIND_RANK[b.kind];
    if (kind !== 0) return kind;
    return CODE_RANK.indexOf(a.code) - CODE_RANK.indexOf(b.code);
  });
}

/** Whether the bell should carry its dot. Only `error` counts — see `HealthSeverity`. */
export function hasErrorAlert(alerts: readonly AccountAlert[]): boolean {
  return alerts.some((a) => a.severity === "error");
}
