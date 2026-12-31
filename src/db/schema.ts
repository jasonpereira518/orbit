import {
  pgTable,
  text,
  timestamp,
  integer,
  real,
  boolean,
  jsonb,
  uuid,
  index,
  uniqueIndex,
  primaryKey,
  date,
  bigint,
} from "drizzle-orm/pg-core";
import type { VoiceConfig, VoiceHealthMap, VoiceProvider } from "@/lib/voice/config";
import type { MailId, MailMode } from "@/lib/orbit-mail/catalogue";
import { relations, sql } from "drizzle-orm";
import type {
  ContactSignalKind,
  ContactSignalPayload,
  RadarAiNote,
  RadarAutopilot,
  RadarAutopilotAction,
  RadarCalendarInvite,
  RadarDraft,
  RadarEvidence,
  RadarFeedbackAction,
  RadarModel,
  RadarOpportunityKind,
  RadarOpportunityStatus,
  RadarPlayState,
  RadarPlayType,
  RadarReason,
  RadarRunStatus,
  RadarRunTrigger,
  RadarSteering,
  RecommendationBucket,
  RecommendationKind,
  RecommendationStatus,
} from "@/lib/radar/types";
import type { AimKind, Field, Timeline } from "@/lib/about-you";
// Type-only, and that file imports nothing at all — so the wire shape and the stored shape
// cannot drift, without the schema dragging any runtime dependency behind it.
import type { ChatStep as ChatStepRecord } from "@/lib/chat-stream-protocol";
import type { ChatAttachment } from "@/lib/chat-attachments";
import type { EvidenceSource as EvidenceSourceRecord } from "@/lib/chat-evidence";
import type { StoredProposedAction as StoredProposedActionRecord } from "@/lib/chat-proposed-actions";
import type {
  EmailEventKind,
  EmailEventPerson,
  EmailThreadStatus,
  ThreadDecision,
} from "@/lib/email-intel/types";
import type { RecruiterStage } from "@/lib/recruiter-stages";
import type { MemorySourceKind } from "@/lib/memory-chunks";
import type { FeedbackTriage } from "@/lib/feedback-report";

/** Orbit ring a contact sits in. Mirrors `ClosenessBreakdown["tier"]` in `@/lib/closeness`. */
export type ClosenessTier = "inner" | "mid" | "outer";

/**
 * A user's raw-closeness distribution, stored so a single contact can be scored without
 * re-reading the whole network.
 *
 * `quantiles` is a 101-point sketch (p0..p100) of the evidenced raw scores rather than the
 * full sorted array the in-memory cohort uses. Percentile lookup interpolates between
 * breakpoints, which costs a little precision at the tails and buys a row that does not
 * grow with the network. Empty when no contact clears the evidence floor.
 */
export type ClosenessCohortSnapshot = {
  n: number;
  evidencedN: number;
  coverage: number;
  relativeWeight: number;
  quantiles: number[];
  /** Mean of the absolute raw scores. Unlike the blended mean it still moves with network health. */
  averageRaw: number;
  /**
   * Network-wide inputs the raw formula needs, carried here so one contact can be scored
   * without re-reading the network to derive them.
   *
   * These are snapshots, so a contact scored between recalibrations is measured against the
   * shape the orbit had at the last one. That is the same staleness the distribution itself
   * carries, and it resolves the same way.
   */
  maxCompany: number;
  maxSchool: number;
  userDomain: string | null;
  mailConnected: boolean;
  /**
   * Optional, deliberately. `snapshot` is jsonb and every row written before this key existed
   * would read a required field as `undefined`, so consumers use `?? false` until the row is
   * recalibrated. Making it required would break every stored cohort at once.
   */
  calendarConnected?: boolean;
  /**
   * LinkedIn deep read was on when this distribution was built, so a single-contact rescore
   * scores with depth and overlap too (`rescoreContact`). Optional for the same reason as
   * `calendarConnected`; absent reads as off.
   */
  deepRead?: boolean;
};

/**
 * Structural mirror of `ClosenessBreakdown` in `@/lib/closeness`.
 *
 * Declared here rather than imported so `schema.ts` keeps no dependency on the lib layer —
 * drizzle-kit (since removed) loaded this file directly and could not resolve the `@/` alias. A compile-time
 * assertion in `@/lib/closeness-materialize` keeps the two in step.
 */
export type StoredClosenessBreakdown = {
  raw: number;
  strength: number;
  recency: number;
  cadence: number;
  goalRelevance: number;
  evidence: number;
  prior: number;
  evidenced: number;
  knownWeightShare: number;
  closeness: number;
  percentile: number;
  orbitScore: number;
  tier: ClosenessTier;
};

import type {
  CaptureDecisions,
  CaptureIngestedBlock,
  CaptureJobResult,
  CaptureJobSource,
  CaptureJobStatus,
  IgnoredPersonReason,
} from "@/lib/capture/types";
import type { CaptureParseHints } from "@/lib/ai";
import type { MentionPick } from "@/lib/mentions/mention-picks";
import type { NameGuess } from "@/lib/contact-name-guess";
import type { NamePronunciation } from "@/lib/voice/say-as";
import type { FieldSources } from "@/lib/contact-fields";

export const userSettings = pgTable("user_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id").notNull().unique(),
  aiProvider: text("ai_provider").default("gemini"),
  geminiApiKeyEncrypted: text("gemini_api_key_encrypted"),
  openaiApiKeyEncrypted: text("openai_api_key_encrypted"),
  anthropicApiKeyEncrypted: text("anthropic_api_key_encrypted"),
  openrouterApiKeyEncrypted: text("openrouter_api_key_encrypted"),
  /**
   * The account's own TypeSafe key, for Jev — the decision model behind classification and
   * ranking steps (`src/lib/decisions/`). Optional and BYOK only: with none saved, those
   * steps run exactly as they did before Jev.
   */
  typesafeApiKeyEncrypted: text("typesafe_api_key_encrypted"),
  aiModel: text("ai_model").default("gemini-3.8-flash"),
  /**
   * The model this account was moved OFF when a default changed under it, so Settings can
   * say so once and offer the old one back. Null for everyone who chose their own.
   */
  aiModelMigratedFrom: text("ai_model_migrated_from"),
  /**
   * The user's own standing notes on how answers and drafts should read — tone, length,
   * sign-off. Free text they wrote, capped and cleaned by `src/lib/writing-instructions.ts`.
   * Null means none, and every prompt is then byte-identical to what it was before this
   * column existed. It is content, not a setting: a preferences purge clears it, and it is
   * never a credential, so it must not take a `_hash`/`_token`/`_secret` suffix (export
   * redacts those by name).
   */
  writingInstructions: text("writing_instructions"),
  /**
   * How the user writes, distilled from their recent sent mail (`@/lib/writing-style-profile`):
   * sentence length, greetings, sign-offs, words they use. Style only, never names or content;
   * the raw mail is never stored. NULL = never built (built lazily); "" = the user cleared it,
   * which also means "don't learn". Content like `writingInstructions`: a preferences purge
   * clears it, and it takes no `_hash`/`_token`/`_secret` suffix.
   */
  writingStyleProfile: text("writing_style_profile"),
  writingStyleProfileUpdatedAt: timestamp("writing_style_profile_updated_at", { withTimezone: true }),
  /**
   * True when Orbit wrote the stored profile, false once the person edited it, so only Orbit's
   * own is ever refreshed for them. Profiles from before this column read false: nobody knows.
   */
  writingStyleProfileAuto: boolean("writing_style_profile_auto").default(false).notNull(),
  /**
   * When Orbit began recording which sent messages were in their own words
   * (`@/lib/own-words-store`). NULL = not recording. Never moved once set; a preferences purge
   * clears it with the fingerprints, so it must not join `PRESERVED_SETTINGS_COLUMNS`.
   */
  ownWordsSince: timestamp("own_words_since", { withTimezone: true }),
  /**
   * Changes the user keeps making to Orbit's drafts, as short rules ("cuts the closing
   * pleasantry"), distilled from `draft_edits` (`@/lib/draft-edits`). Same states as the style
   * profile: NULL = none learned yet, "" = turned off (never relearned on its own), text = rules.
   * Content: a preferences purge clears it.
   */
  writingEditLessons: text("writing_edit_lessons"),
  writingEditLessonsUpdatedAt: timestamp("writing_edit_lessons_updated_at", { withTimezone: true }),
  /** Appended to email sent from Orbit (direct email). Plain text, and a sanitized HTML twin. */
  emailSignatureText: text("email_signature_text"),
  emailSignatureHtml: text("email_signature_html"),
  /** Which connected mailbox sends when more than one can. NULL = pick automatically. */
  defaultSendProvider: text("default_send_provider").$type<"gmail" | "outlook">(),
  onboardingCompletedAt: timestamp("onboarding_completed_at", {
    withTimezone: true,
  }),
  onboardingStep: text("onboarding_step"),
  wizardOfferedAt: timestamp("wizard_offered_at", { withTimezone: true }),
  wizardStep: text("wizard_step"),
  wizardCompletedAt: timestamp("wizard_completed_at", { withTimezone: true }),
  /**
   * Which first-run path the person chose on /onboarding: "tour" or "quick". Read by the
   * admin funnel only; nothing gates on it.
   */
  onboardingPath: text("onboarding_path").$type<"tour" | "quick">(),
  /**
   * In-app guided tour state. `tourStartedAt` is stamped by the stage → app handoff, in the
   * same UPDATE as `onboardingCompletedAt`, so the first-run gate never sees a half state.
   * `tourStop` is the current stop id (null before the handoff and after the finish);
   * `tourExitedAt` hides the coach rail while keeping the tour resumable; `tourCompletedAt`
   * ends it. Pure predicates over these live in `src/lib/tour/tour-state.ts`.
   */
  tourStartedAt: timestamp("tour_started_at", { withTimezone: true }),
  tourStop: text("tour_stop"),
  tourExitedAt: timestamp("tour_exited_at", { withTimezone: true }),
  tourCompletedAt: timestamp("tour_completed_at", { withTimezone: true }),
  /**
   * When the user said they asked LinkedIn for their data archive — set by "I've requested
   * it" in onboarding, never by merely opening LinkedIn's page. Write-once: re-requesting
   * does not move it. Only changes the reminder's copy; eligibility does not depend on it.
   */
  linkedinExportRequestedAt: timestamp("linkedin_export_requested_at", { withTimezone: true }),
  /**
   * When the full-screen "Is your LinkedIn export ready?" reminder was claimed for display.
   * Write-once, set by an atomic claim, which is what makes it one showing per account
   * across tabs and devices. See `src/lib/linkedin-export.ts`.
   */
  linkedinReminderShownAt: timestamp("linkedin_reminder_shown_at", { withTimezone: true }),
  /**
   * When the one-time "your AI credits are here" screen was shown — write-once, claimed in a
   * single conditional UPDATE so two tabs cannot both play it. See `src/lib/credits-intro.ts`.
   */
  creditsIntroShownAt: timestamp("credits_intro_shown_at", { withTimezone: true }),
  /** Cloud notes: extract new meeting notes found in Drive/OneDrive without asking (still reviewed on /capture). 0/1. */
  cloudNotesAutoExtract: integer("cloud_notes_auto_extract").default(0).notNull(),
  theme: text("theme").$type<"light" | "dark" | "system">(),
  ycModeEnabled: boolean("yc_mode_enabled").default(false),
  /**
   * Manual estimate feeding the Unit Economics LTV calculation. Orbit's subscriber count
   * is too small to derive a reliable churn rate from cancellation history, so this is
   * entered by hand like the expense/spend figures elsewhere in YC mode.
   */
  estimatedMonthlyChurnPct: real("estimated_monthly_churn_pct"),
  apolloApiKeyEncrypted: text("apollo_api_key_encrypted"),
  brightDataApiKeyEncrypted: text("bright_data_api_key_encrypted"),
  brightDataZone: text("bright_data_zone"),
  resendApiKeyEncrypted: text("resend_api_key_encrypted"),
  twilioAccountSidEncrypted: text("twilio_account_sid_encrypted"),
  twilioAuthTokenEncrypted: text("twilio_auth_token_encrypted"),
  twilioFromNumber: text("twilio_from_number"),
  desktopNotifiedIds: jsonb("desktop_notified_ids")
    .$type<string[]>()
    .default([]),
  /**
   * Whether this account wants desktop notifications — the account half of the setting; the
   * browser's own permission is per device and lives in the browser.
   *
   * Nullable on purpose, with no default. Before this column the preference lived only in
   * localStorage, so null means "never recorded": the first device to load adopts its local
   * value and writes it up, rather than a `false` default silently switching off everyone
   * who had turned notifications on.
   */
  desktopNotificationsEnabled: boolean("desktop_notifications_enabled"),
  /**
   * Schools the user attended, for the shared-alma-mater signal when ranking a roster.
   *
   * A plain list on this row rather than a table: nothing joins on it, it is read whole
   * every time, and it is three strings.
   */
  schools: jsonb("schools").$type<string[]>().default([]),
  socialLinks: jsonb("social_links")
    .$type<{
      linkedin?: string;
      twitter?: string;
      github?: string;
      website?: string;
    }>()
    .default({}),
  /**
   * The user's own email, mirrored from Clerk via the webhook. Clerk owns identity;
   * this copy exists so background jobs (which have no request context) can reach the
   * user without a Clerk API hop. No unique constraint — two accounts may legitimately
   * transit the same address.
   */
  email: text("email"),
  /**
   * The user's own name and avatar, mirrored from Clerk on the same events as `email`
   * above and for the same reason: the admin console renders from Postgres alone, and a
   * roster that had to ask Clerk for a display name would put a network call — and a new
   * failure mode — on the critical path of a page that currently has neither.
   *
   * `profileImageUrl` stores Clerk's CDN URL, not the bytes. It is public, it needs no
   * auth, and `user.updated` keeps it fresh, so downloading it into Blob storage would buy
   * nothing. Note that `next.config.ts` declares no `images.remotePatterns`, so this must
   * be rendered with a plain `<img>` (see `src/components/ui/avatar.tsx`) — `next/image`
   * would reject the host at runtime.
   *
   * Accounts predating this mirror have nulls until `scripts/backfill-clerk-identity.ts`
   * runs, so every read site needs an email-then-id fallback.
   */
  firstName: text("first_name"),
  lastName: text("last_name"),
  profileImageUrl: text("profile_image_url"),
  /**
   * How the user describes themselves, in their own words — role, what they are working on,
   * what they are looking for. Fed to every message Orbit drafts on their behalf.
   *
   * Free text rather than title/company columns on purpose: the useful version of this is a
   * sentence ("backend engineer moving into platform work, looking for a staff role"), and
   * structured fields would collect a job title nobody needed while missing the part that
   * makes an ask land. NULL means never written, and every prompt omits the block entirely
   * rather than saying "unknown" — a model told the sender is unknown writes around it.
   */
  senderBio: text("sender_bio"),
  /**
   * What the user's own LinkedIn export says about them: headline, industry, current role,
   * skills and the job titles they have alerts for. Written by the LinkedIn profile imports,
   * one key per file, so re-importing Skills.csv never touches the headline. The onboarding
   * About you step is the other writer: it owns `aim` (which the export's "remove" keeps), and
   * fills `profile`, `role` and `roleKeywords` only where they are empty.
   *
   * Deliberately NOT `sender_bio`: that is what the person typed, and an import must not
   * overwrite it. It feeds ranking (who to reach out to) and a fenced "about you" prompt block,
   * never the drafts' voice. NULL means nothing imported. Content, so a "preferences" wipe
   * clears it and the data export includes it.
   */
  careerProfile: jsonb("career_profile").$type<CareerProfile>(),
  /**
   * Whether a connected mailbox may be read for relationship activity. 0 by default.
   *
   * Opt-in rather than implied by the Gmail connection, which users make to import contacts,
   * sync a calendar or send a follow-up. Quietly turning that into "Orbit now reads who you
   * email and when" would be a surprise, and the fact that only metadata is stored is not a
   * reason to skip asking.
   */
  emailActivitySync: integer("email_activity_sync").notNull().default(0),
  /**
   * How this account arrived — captured on FIRST touch of a marketing page and persisted
   * on the first authenticated request. Write-once: a user who lands via a Reddit link,
   * browses for a week and finally signs up after a direct visit was acquired by Reddit,
   * and last-touch would credit the wrong channel every time.
   *
   * `signupAttributedAt` is what distinguishes "arrived directly" (attributed, all fields
   * null) from "predates this mirror" (never attributed). Without it the two are
   * indistinguishable and every channel rollup silently mixes them.
   */
  signupReferrer: text("signup_referrer"),
  signupUtmSource: text("signup_utm_source"),
  signupUtmMedium: text("signup_utm_medium"),
  signupUtmCampaign: text("signup_utm_campaign"),
  signupLandingPath: text("signup_landing_path"),
  signupAttributedAt: timestamp("signup_attributed_at", { withTimezone: true }),
  /**
   * Where `signup_*` came from: `cookie` (the `orbit_attr` first-touch cookie), `direct` (no
   * cookie on the first app render), or `waitlist` (copied from the waitlist row when the
   * account was created from an invite, because the cookie lives on the waitlist host and
   * never reaches the app host). Null on accounts attributed before this column existed.
   */
  signupAttributionSource: text("signup_attribution_source").$type<"cookie" | "direct" | "waitlist">(),
  /**
   * LAST touch before signup, beside the first touch above: the most recent landing that
   * carried a channel (the `orbit_attr_last` cookie, overwritten by `src/proxy.ts` on every
   * such landing). Written once, in the same UPDATE as `signup_*`, so it means "what brought
   * them back the time they signed up", never a later visit. `source` is the UTM source, else
   * the referrer host (the precedence `channelOf` uses); `at` is when that landing happened.
   * All null when the account had no last-touch cookie at signup.
   */
  lastTouchSource: text("last_touch_source"),
  lastTouchMedium: text("last_touch_medium"),
  lastTouchCampaign: text("last_touch_campaign"),
  lastTouchLandingPath: text("last_touch_landing_path"),
  lastTouchAt: timestamp("last_touch_at", { withTimezone: true }),
  /**
   * The per-tab analytics session id (the beacon's `pv_sid`) of the first signed-in render. It
   * lets an operator say "this account's first session came in on /pricing from Reddit"
   * without storing a visitor identity: it is the same random per-tab uuid page_views already
   * carries, written once, and it dies with the account.
   */
  signupSessionId: text("signup_session_id"),
  /**
   * Who this account is for the operator's own numbers. Null = a real customer. `internal` is
   * the operator, teammates and the showcase account; `tester` is someone invited to try the
   * product rather than to use it. Both are excluded from every product and revenue aggregate
   * by default (`src/lib/analytics-internal.ts`); comped is derived from `comped_plan`.
   */
  accountKind: text("account_kind").$type<"internal" | "tester">(),
  /**
   * When this account first had a personal AI key for any provider. Stamped by
   * `applyAiKeyChange` and never moved or cleared: the key columns carry no timestamp, so
   * without this "time to AI ready" is unknowable.
   */
  aiKeyAddedAt: timestamp("ai_key_added_at", { withTimezone: true }),
  /** The `site_invites` row this account was created from. Null for organic and pre-ledger accounts. */
  inviteId: uuid("invite_id"),
  /** The waitlist row this account came from, resolved at invite claim. Replaces email-match joins. */
  interestSignupId: uuid("interest_signup_id"),
  /**
   * Opaque bearer token for the read-only ICS reminder feed. Stored in plaintext
   * deliberately: the URL must stay re-displayable when the user adds a second device,
   * and `crypto.ts` uses a random IV per call so ciphertext could not be indexed for
   * lookup. Same sensitivity class as `calendar_subscriptions.ics_url`, which already
   * holds the user's Google secret iCal URL in plaintext.
   */
  calendarFeedToken: text("calendar_feed_token"),
  calendarFeedTokenCreatedAt: timestamp("calendar_feed_token_created_at", {
    withTimezone: true,
  }),
  calendarFeedLastFetchedAt: timestamp("calendar_feed_last_fetched_at", {
    withTimezone: true,
  }),
  /**
   * SHA-256 of the BCC logging address's token, hex — never the token itself.
   *
   * Same rule as `calendar_feed_token` two lines up, and for a sharper reason: that one is a
   * read credential, this one is a WRITE path. Anyone holding the plaintext can put
   * interactions in this account, so a copy of this table must not hand that over.
   */
  /*
   * Its UNIQUE index (`user_settings_inbound_log_token_uidx`, partial on NOT NULL) is
   * declared in `src/db/index.ts` rather than here, because this table is the two-argument
   * `pgTable` form with no index array. Uniqueness is load-bearing, not decorative: a
   * collision would route one person's mail into another's account.
   */
  inboundLogToken: text("inbound_log_token"),
  inboundLogTokenCreatedAt: timestamp("inbound_log_token_created_at", {
    withTimezone: true,
  }),
  /** Last message accepted at that address, for the "is this working?" line in settings. */
  inboundLogLastReceivedAt: timestamp("inbound_log_last_received_at", {
    withTimezone: true,
  }),
  /**
   * The opaque per-account identifier that rides on Deepgram's usage records for dictation
   * and voice notes, as `shortform:<speechTagId>` (see `src/lib/speech-tag-id.ts`).
   *
   * A random value stored here rather than the Clerk user id, because a tag leaves Orbit:
   * Deepgram's zero-retention flag covers audio and transcripts, not the usage records the
   * nightly reconciliation job reads back, so a raw account id in them would link every
   * dictation an account ever makes to that account, in a third party's system, forever.
   * A meeting needs no such column — it is already tagged with its own session uuid, which
   * is per-recording and therefore unlinkable on its own.
   *
   * Random and stored rather than an HMAC of the user id, because the job has to resolve a
   * tag for accounts with no `speech_usage` rows at all, which a stored value answers with
   * one indexed lookup. Minted lazily on the first tagged request, so no backfill is needed.
   *
   * Not a credential: it authenticates nothing and grants nothing, which is why it takes no
   * `_token` suffix. Deliberately NOT in `PRESERVED_SETTINGS_COLUMNS` (user-data.ts) — a
   * data delete drops the row, so the account's next dictation mints a fresh value and the
   * link to whatever Deepgram still holds is severed, which is the point of the delete.
   */
  speechTagId: text("speech_tag_id"),
  /**
   * Billing. Entitlements are resolved exclusively from these columns by
   * `src/lib/entitlements.ts` — never by calling Clerk's `has()` or Stripe at a gate.
   * Stripe sells both paid tiers (the Pro subscription and the one-time Lifetime), and
   * its webhook mirrors them here so that background jobs (which have no request
   * context) resolve the same plan the UI does. Same rationale as `email` above.
   */
  compedPlan: text("comped_plan").$type<"orbit" | "max" | "lifetime">(),
  lifetimePurchasedAt: timestamp("lifetime_purchased_at", { withTimezone: true }),
  /**
   * The Lifetime Checkout Session this account most recently opened, until it resolves.
   *
   * Not an entitlement and never read by `resolvePlan`. It exists for the gap between paying
   * and the webhook landing: when the AI gate is about to refuse a non-Lifetime account, a
   * session id here lets it ask Stripe whether that payment has in fact gone through — and
   * grant on the spot (paid), say "still clearing" (async payment), or refuse as usual
   * (abandoned). Set by `startLifetimeCheckout`; cleared by `setLifetimePurchase` and by the
   * gate once Stripe says the session is over. See `src/lib/lifetime-checkout.ts`.
   */
  lifetimeCheckoutSessionId: text("lifetime_checkout_session_id"),
  lifetimeCheckoutStartedAt: timestamp("lifetime_checkout_started_at", {
    withTimezone: true,
  }),
  stripeCustomerId: text("stripe_customer_id"),
  /** `orbit` = Orbit Pro. Read from the subscription price's lookup key (pricing v2). */
  subscriptionPlan: text("subscription_plan").$type<"orbit" | "max">(),
  subscriptionStatus: text("subscription_status").$type<
    "active" | "past_due" | "canceled"
  >(),
  subscriptionPeriodEnd: timestamp("subscription_period_end", {
    withTimezone: true,
  }),
  /**
   * What this subscription is worth per month, in cents.
   *
   * THE MIRROR IS OVERWRITE-ONLY, which is why this has to be stored rather than derived.
   * `monthlyValueCents` sees only these columns, so without it an annual subscriber at
   * $50/yr is indistinguishable from a monthly one at $5/mo and books as $5/mo forever.
   *
   * Stores the already-normalised monthly equivalent rather than the interval, because one
   * integer covers any interval, any `interval_count`, a price change, a grandfathered
   * price and a future coupon — and `monthlyValueCents` then needs no branching at all.
   *
   * Null means "never recorded", i.e. every row written before this column existed. That
   * reads as the monthly price, so no historical figure moves the day it ships.
   */
  subscriptionMonthlyCents: integer("subscription_monthly_cents"),
  /**
   * Display only — "12 annual / 30 monthly" on the Money screen. Nothing
   * correctness-critical reads this; `subscriptionMonthlyCents` above carries the money.
   */
  subscriptionInterval: text("subscription_interval").$type<"month" | "year">(),
  /**
   * `created` of the newest Stripe subscription event whose mirror write has been applied.
   *
   * Stripe does not deliver in order, and a retried `customer.subscription.updated` from
   * before a cancellation would otherwise re-grant Pro. `decideStripeEvent` ignores any
   * subscription-mirror event older than this (see `isStaleSubscriptionEvent`). Checkout
   * completions are gated by it but never advance it: Stripe stamps the subscription's own
   * events a second either side of the checkout, so letting checkout advance the clock would
   * make the real `customer.subscription.created` look stale.
   */
  subscriptionEventAt: timestamp("subscription_event_at", { withTimezone: true }),
  /**
   * Provenance for a comped plan. `compedPlan` alone is a fact with no story, and it
   * outranks every real billing signal in `resolvePlan` permanently — so six months later
   * "why is this account on Lifetime?" has to be answerable from the row itself.
   *
   * Deliberately no `compedUntil`: an expiry that no scheduled job enforces is a lie, and
   * enforcing one would mean `resolvePlan` has to consider time for comps, changing a
   * function every gate in the app depends on. `resolvePlan` already takes `now`, so this
   * stays cheap to add later.
   */
  compedNote: text("comped_note"),
  compedAt: timestamp("comped_at", { withTimezone: true }),
  compedBy: text("comped_by"),
  /**
   * Start of the subscription's current billing period. The managed-AI allowance resets at
   * each renewal, so the credit ledger needs the window, not just its end.
   */
  subscriptionPeriodStart: timestamp("subscription_period_start", { withTimezone: true }),
  /**
   * Founding pricing (pricing v2). Set when an account is created through a beta invitation
   * — a Clerk invite from the admin console or from a waitlist row — and never inferred
   * later: "was this person invited?" must be answerable from the row, not from Clerk.
   * Eligible accounts get the founding coupon on their FIRST paid subscription only.
   */
  foundingEligible: boolean("founding_eligible").default(false).notNull(),
  /** When the founding coupon was applied — the one-time claim. Null = not yet redeemed. */
  foundingRedeemedAt: timestamp("founding_redeemed_at", { withTimezone: true }),
  /** End of the three-cycle founding window; a tier switch inside it keeps the discount. */
  foundingWindowEndsAt: timestamp("founding_window_ends_at", { withTimezone: true }),
  /** The subscription the founding coupon is attached to. */
  foundingSubscriptionId: text("founding_subscription_id"),
  /**
   * Which AI a paid account runs on by default when it has both: `included` (Orbit's keys,
   * metered in credits) or `own` (the user's saved key, never metered). Null = the pre-v2
   * rule, where a saved personal key wins.
   */
  aiKeyPreference: text("ai_key_preference").$type<"included" | "own">(),
  /** The one-time "two packs plus Pro is about the price of Max" prompt, once shown. */
  maxNudgeSeenAt: timestamp("max_nudge_seen_at", { withTimezone: true }),
  /** The emails at 80% and 100% of the monthly credits. 1 = on (the default). */
  creditEmailEnabled: integer("credit_email_enabled").default(1).notNull(),
  /** The allowance cycle (its start) and level (80 or 100) last emailed — see `credits/notices.ts`. */
  creditNoticePeriodStart: timestamp("credit_notice_period_start", { withTimezone: true }),
  creditNoticeLevel: integer("credit_notice_level").default(0).notNull(),
  /**
   * SHA-256 of the unsubscribe token in the last credit email sent, so a link only works while
   * it is on the account (audit L-05; the same binding as `radarDigestUnsubTokenHash`).
   */
  creditEmailUnsubTokenHash: text("credit_email_unsub_token_hash"),
  /**
   * `updated_at` of the last Clerk `user.created` / `user.updated` applied to this row. An
   * event no newer than this is a replay or arrived out of order and is ignored (audit L-07).
   */
  clerkUserUpdatedAt: timestamp("clerk_user_updated_at", { withTimezone: true }),
  /**
   * The last time this human was present. Two writers, deliberately sharing one column:
   *
   *  - `POST /api/presence`, a ~45s heartbeat from every visible tab (`src/lib/presence.ts`).
   *    This is what makes "active now" answerable at all — a user reading and scrolling one
   *    open tab issues no server requests, so before the heartbeat they read as idle.
   *  - `ensureUserSettings` → `touchLastActive`, throttled to 15 minutes, which covers
   *    non-browser access and any request that arrives with the heartbeat not yet running.
   *
   * Keeping them on one column is what stops "last seen" and "active now" from drifting
   * into two nearly-identical timestamps that every read site has to reconcile. The
   * heartbeat makes the throttled writer almost always short-circuit, so this got *cheaper*
   * to maintain, not more expensive.
   *
   * Distinct from `updatedAt`, which means "settings changed" and is bumped by a dozen
   * unrelated writers — conflating the two would poison `updatedAt` for every future use.
   *
   * Null for every account that predates this column; admin surfaces fall back to a
   * derived last-write timestamp, so the roster is useful without a warm-up period.
   */
  lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
  /**
   * The person's own last use of Orbit. Unlike `lastActiveAt`, no background job stamps it,
   * so it can tell that someone has gone quiet.
   */
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  /**
   * Opt-in to the shared recruiter pool. Integer, not boolean, per house convention.
   *
   * Defaults to 0 for everyone, including accounts that predate it: the `recruiters`
   * table was globally readable before any consent existed, so the only defensible
   * migration is to start the pool empty and let it refill by explicit opt-in.
   *
   * The exchange is reciprocal — 0 means you contribute nothing and see only the
   * recruiters you added yourself. See `isViewerSharing` in `src/lib/recruiters.ts`.
   */
  recruiterSharing: integer("recruiter_sharing").default(0).notNull(),
  /**
   * When this account accepted the Terms of Service, and which version.
   *
   * Written once from Clerk's `user.created` webhook when Clerk's express-consent checkbox
   * recorded `legal_accepted_at`, otherwise by the guided-setup checkbox (`acceptTerms` in
   * src/actions/onboarding-wizard.ts). `termsVersion` is `TERMS_VERSION` from
   * src/lib/legal.ts at the moment of acceptance, so a later rewrite can tell who accepted
   * an older text.
   *
   * Preserved by every Settings data wipe (PRESERVED_SETTINGS_COLUMNS in user-data.ts):
   * deleting your contacts does not un-accept the terms you still use the product under.
   */
  termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
  termsVersion: text("terms_version"),
  /**
   * Whether LinkedIn timeline events are derived with the user's own AI key. Integer, not
   * boolean, per house convention. Defaults to 1 (schema v108): this used to be an opt-in
   * (audit A6) with a UI checkbox, but the owner decided deriving events should just happen
   * — the checkbox is gone and every account is on by default. Turning it on DOES spend the
   * user's own AI budget, one call per qualifying conversation, capped at
   * RATE_LIMITS.timelineBackfillDaily per day; that is a deliberate, informed choice, not an
   * oversight, so do not "fix" this back to defaulting off. There is deliberately no UI
   * left to flip it — the column survives only as an operator kill switch (set it to 0
   * directly in the database to stop the spend for one account) and cannot distinguish
   * "never touched" from "an account that explicitly declined it under the old opt-in", so
   * there is no way to honour a past decline. Read at the cron sweep's pending-users query
   * and the runner's own gate — see src/lib/linkedin-timeline-backfill.ts:212 and :300.
   */
  timelineBackfillEnabled: integer("timeline_backfill_enabled").default(1).notNull(),
  /**
   * Whether the hourly sweep keeps this account's contacts' work history current with web
   * searches on their own AI key (`/api/work-history/sweep`). Only the background sweep:
   * LinkedIn pulls and the profile's "Find work history" button run regardless. Integer
   * 0/1, not boolean, per this table's convention (see `timelineBackfillEnabled`).
   */
  workHistoryAutoEnabled: integer("work_history_auto_enabled").default(1).notNull(),
  /**
   * Email insights (docs/superpowers/specs/2026-09-30-email-intelligence-design.md). Opt-in,
   * so it defaults to 0 and is deliberately NOT in `PRESERVED_SETTINGS_COLUMNS`: consent must
   * not survive a data wipe. The cursor is the watermark (start of the last complete sweep);
   * next_at is both the schedule and the lease, the same pattern as `work_history_due_at`.
   */
  emailIntelEnabled: integer("email_intel_enabled").default(0).notNull(),
  emailIntelCursorAt: timestamp("email_intel_cursor_at", { withTimezone: true }),
  emailIntelNextAt: timestamp("email_intel_next_at", { withTimezone: true }),
  /**
   * Days between "refresh your LinkedIn export" nudges. Null = the default (30, monthly); 0 = off.
   * Read by `linkedInRefreshLevel`; set on the LinkedIn integration page.
   */
  linkedinRefreshIntervalDays: integer("linkedin_refresh_interval_days"),
  /**
   * 1 = chat may make its small, reversible changes itself (a note, a tag, a reminder, a
   * snooze, ticking something off) instead of asking first; each one lands as a done card
   * with Undo. Off by default. The gate is `shouldAutoApply` (`@/lib/chat-auto-apply`).
   * Integer 0/1 per this table's convention.
   */
  chatAutoApply: integer("chat_auto_apply").default(0).notNull(),
  /** 1 = analyze imported conversations with the relationship engine (on by default). */
  relationshipEngineEnabled: integer("relationship_engine_enabled").default(1).notNull(),
  /** Sender labels the owner picked as "me" in chat exports (WhatsApp has no "Me"). */
  chatSelfNames: jsonb("chat_self_names").$type<string[]>().default([]).notNull(),
  /**
   * One-shot marker: has this row already been force-flipped to
   * `timeline_backfill_enabled = 1` by the v108 migration? Exists only so that migration's
   * `UPDATE` runs exactly once per row rather than every time `alters` re-runs (every future
   * SCHEMA_VERSION bump or fingerprint change), which would otherwise silently undo an
   * operator's deliberate kill switch on its next sweep. Same shape as the
   * `ai_model_migrated_from` marker above it: a row created after v108 is born with this
   * column at its DEFAULT of 1, so the migration's
   * `WHERE timeline_backfill_forced_on = 0` never matches it either. Not in
   * `PRESERVED_SETTINGS_COLUMNS` on purpose: `purgeUserSettings` re-inserts unpreserved
   * columns at their column default, which is 1, so an unpreserved marker still lands on a
   * value the migration will never touch again — the flip still never re-runs.
   */
  timelineBackfillForcedOn: integer("timeline_backfill_forced_on").default(1).notNull(),
  /**
   * Operator suspension. Enforced in `requireUserId()` (`src/lib/auth.ts`) rather than in a
   * layout: actions are reachable by direct POST, so the gate has to sit at the one function
   * every page *and* every server action already calls.
   *
   * Deliberately a timestamp rather than a boolean — "when did this happen" is the first
   * question asked about a suspension, and `admin_audit_log` is the only other record.
   */
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  suspendedReason: text("suspended_reason"),
  suspendedBy: text("suspended_by"),
  /**
   * When this account was found to be allowed in while the site was in stealth: it existed
   * before stealth was switched on, it accepted an admin's invitation, or it is an admin.
   * Written once, the first time a stealth check needs the answer, so the Clerk lookup behind
   * it is paid once per account rather than once per request (`src/lib/site-access.ts`).
   * Null means "never checked", not "held" — held accounts are recomputed, never stored.
   */
  stealthClearedAt: timestamp("stealth_cleared_at", { withTimezone: true }),
  /**
   * Radar's nightly schedule for this account (`src/lib/radar/run.ts`). `radarNextAt` is a
   * floor, not a promise: GitHub's scheduler lags. `radarLeaseUntil` is the claim that stops
   * two overlapping passes from running one account twice. `radarLastRunAt` is also the
   * "has opened Radar" marker the claim reads while the page is coming-soon.
   */
  radarNextAt: timestamp("radar_next_at", { withTimezone: true }),
  radarLeaseUntil: timestamp("radar_lease_until", { withTimezone: true }),
  radarLastRunAt: timestamp("radar_last_run_at", { withTimezone: true }),
  /** 1 = the person paused Radar: no nightly run, no AI spend. Integer, per house convention. */
  radarPaused: integer("radar_paused").default(0).notNull(),
  /** What this account has taught Radar (`src/lib/radar/model.ts`). Rebuilt by every run. */
  radarModel: jsonb("radar_model").$type<RadarModel>(),
  /** Per-kind autopilot opt-in. Autopilot schedules and drafts; it never sends. */
  radarAutopilot: jsonb("radar_autopilot").$type<RadarAutopilot>().default({}).notNull(),
  /** 1 = the extension may save LinkedIn posts by known contacts as Radar activity. */
  radarCaptureLinkedinActivity: integer("radar_capture_linkedin_activity").default(0).notNull(),
  /** The Monday email. 1 = on (the default). The rest is its claim and unsubscribe state. */
  radarDigestEnabled: integer("radar_digest_enabled").default(1).notNull(),
  radarDigestTz: text("radar_digest_tz"),
  /** ISO week ("2026-W40") of the last digest sent, claimed in one statement before sending. */
  radarDigestLastWeek: text("radar_digest_last_week"),
  radarDigestUnsubTokenHash: text("radar_digest_unsub_token_hash"),
  /** 1 = the daily 5:00 AM local-time pass is enabled. Integer, per house convention. */
  radarDailyEnabled: integer("radar_daily_enabled").default(1).notNull(),
  /** 1 = automatically extract active projects from Gmail, calendar, notes. */
  radarAutoProjects: integer("radar_auto_projects").default(1).notNull(),
  /** When Radar's web lane (events, people to meet, programs) is next due for this account. */
  radarWebNextAt: timestamp("radar_web_next_at", { withTimezone: true }),
  /** Local day ("2026-11-11") of the last same-day Radar email, claimed before sending. */
  radarMomentLastDay: text("radar_moment_last_day"),
  /** 1 = email the person the day something on Radar won't keep (at most one a day). */
  radarMomentEmailEnabled: integer("radar_moment_email_enabled").default(1).notNull(),
  /**
   * When the person first pressed "Turn on Radar". Null = never: Radar is off by default and
   * spends nothing until then. On = set AND `radarPaused` = 0 (`radarIsOn` in run.ts).
   */
  radarEnabledAt: timestamp("radar_enabled_at", { withTimezone: true }),
  /**
   * When the person last opened the Radar page. Suggestions created after it are "new": the
   * nav's Radar icon pulses green while there are any (`countNewRadarSuggestions`).
   */
  radarOpenedAt: timestamp("radar_opened_at", { withTimezone: true }),
  /** Continuous event-driven Radar refresh triggers (`src/lib/radar/triggers.ts`). */
  radarDirtyAt: timestamp("radar_dirty_at", { withTimezone: true }),
  radarDirtyContactIds: jsonb("radar_dirty_contact_ids").$type<string[]>().default([]).notNull(),
  /** User-configured Radar v2 steering: focus topics, target roles/orgs, cadence mode. */
  radarSteering: jsonb("radar_steering").$type<RadarSteering>().default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  /**
   * One Stripe customer belongs to one account. Partial because NULL is the common value
   * (every free account, and Lifetime sessions that created no Customer). Checkout never
   * reuses a customer across accounts, so a violation means a hand edit or a dashboard
   * subscription carrying the wrong `orbit_user_id` — the webhook then 500s loudly instead
   * of `findUserIdByStripeCustomerId` silently picking one of two accounts.
   */
  uniqueIndex("user_settings_stripe_customer_uidx")
    .on(t.stripeCustomerId)
    .where(sql`${t.stripeCustomerId} is not null`),
  /**
   * The nightly reconciliation job turns a `shortform:<speechTagId>` tag back into an
   * account with this index, so the lookup is a direct hit rather than a scan of every
   * settings row. Unique because a tag that resolved to two accounts would reconcile one
   * account's Deepgram spend against the other's meter. Partial for the same reason as the
   * Stripe index above: null is the common value until an account first dictates.
   */
  uniqueIndex("user_settings_speech_tag_uidx")
    .on(t.speechTagId)
    .where(sql`${t.speechTagId} is not null`),
]);

export const companies = pgTable(
  "companies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("companies_user_idx").on(t.userId),
    uniqueIndex("companies_user_name_uidx").on(t.userId, t.nameNormalized),
  ]
);

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    fullName: text("full_name").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    preferredName: text("preferred_name"),
    /**
     * Set when `fullName` was read from a handle ("jsmith42", "john.doe") rather than given.
     * `weak` puts a "?" by the name to confirm or change it; null = never checked.
     * See `@/lib/contact-name-guess`.
     */
    nameGuess: jsonb("name_guess").$type<NameGuess>(),
    /**
     * How Cosmo says `fullName` (schema 258): Orbit's guess, broad American IPA, or `ipa: null`
     * for "said fine as is". A guess whose `name` is not the current `fullName` is stale and
     * ignored. Null = not guessed yet. Filled by the name sweep; see `@/lib/voice/say-as`.
     */
    namePronunciation: jsonb("name_pronunciation").$type<NamePronunciation>(),
    /**
     * Where each sourced field's value came from and when that fact was true (schema 240).
     * Null or a missing key = written before sources existed. See `@/lib/contact-fields`.
     */
    fieldSources: jsonb("field_sources").$type<FieldSources>(),
    company: text("company"),
    companyId: uuid("company_id").references(() => companies.id, {
      onDelete: "set null",
    }),
    title: text("title"),
    location: text("location"),
    school: text("school"),
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    /** Bare X/Twitter handle, no leading "@" — see normalizeXHandle in lib/duplicates. */
    xHandle: text("x_handle"),
    website: text("website"),
    /**
     * Public social handles the person chose to add, for Radar's post signals. Plain columns
     * rather than `contact_identities` kinds: the identity sync releases every kind it does not
     * derive itself, so a kind added only here would be wiped on the next edit.
     * `blueskyHandle` is a bare handle ("name.bsky.social"); `mastodonAcct` is "user@host".
     */
    blueskyHandle: text("bluesky_handle"),
    mastodonAcct: text("mastodon_acct"),
    profileImageUrl: text("profile_image_url"),
    /**
     * When we last tried, and failed, to find a photo for this contact.
     *
     * Without it the only memory of a failed lookup was the client's in-page `skipIds`,
     * so every page load re-attempted every unresolvable contact against every free
     * tier — thousands of pointless requests per visit on a large network. The backfill
     * skips a contact whose last attempt is inside AVATAR_RECHECK_DAYS.
     */
    profileImageCheckedAt: timestamp("profile_image_checked_at"),
    /**
     * Where `profileImageUrl` came from: google | outlook | gravatar | apollo | public |
     * extension | upload. Null = unknown (rows from before this column). Precedence when a
     * shared LinkedIn photo exists: upload > shared > this contact's own photo.
     */
    profileImageSource: text("profile_image_source"),
    /**
     * When this contact's avatar is next due a check or refresh (schema v262).
     * NULL = never checked (due now). Mirrors `workHistoryDueAt`.
     */
    profileImageDueAt: timestamp("profile_image_due_at", { withTimezone: true }),
    /**
     * Consecutive genuine misses (never incremented on 429/timeout/transient errors).
     * Drives exponential backoff: 14d -> 60d -> 180d. Reset by a found photo or identifier change.
     */
    profileImageMisses: integer("profile_image_misses").default(0).notNull(),
    /**
     * When this contact's work history is next due a web-search re-check. NULL = never
     * checked, which the sweep treats as due now. Also the sweep's lease: a claim pushes it
     * ten minutes out, so an abandoned claim comes back on its own. Set after every
     * research outcome by `researchContactWorkHistory` (lib/work-history-research.ts), on a
     * closeness-tiered, jittered interval — see `nextWorkHistoryDue`.
     */
    workHistoryDueAt: timestamp("work_history_due_at", { withTimezone: true }),
    /**
     * Automatic work-history checks in a row that found nobody (`not_found` / `unsure`).
     * At `WORK_HISTORY_MAX_MISSES` the sweep and LinkedIn-pull kicks stop asking; the
     * profile's own button still searches. Reset by a found history.
     */
    workHistoryMisses: integer("work_history_misses").default(0).notNull(),
    /**
     * The `linkedin_slug` those misses were against. A new LinkedIn URL is a new slug, so the
     * streak stops applying by itself — no contact writer has to remember to reset it.
     */
    workHistoryMissSlug: text("work_history_miss_slug"),
    /**
     * When Jev last skipped this contact's re-check or vetoed its verify search (schema 220).
     * Set, the next run asks neither gate — never two in a row — and any real search clears it.
     */
    workHistoryJevSkippedAt: timestamp("work_history_jev_skipped_at", { withTimezone: true }),
    relationshipScore: integer("relationship_score").default(2).notNull(),
    /**
     * Closeness the user actually asserted, 1–5. NULL means never rated —
     * which `relationshipScore` cannot express, because its default of 2 is
     * indistinguishable from a deliberate 2. Evidence weighting depends on
     * telling those apart. Kept in sync with `relationshipScore` on write.
     */
    statedCloseness: integer("stated_closeness"),
    priorityLevel: integer("priority_level").default(0).notNull(),
    source: text("source"),
    industry: text("industry"),
    /**
     * The user's manual override of constellation eligibility: `'in'` forces the contact onto
     * the star chart however little evidence there is, `'out'` keeps them off it however much
     * there is. NULL — the default — means "decide automatically", which
     * `relationship_score`'s non-null default could never express.
     *
     * Deliberately only affects what `/graph` draws. A pinned-out contact is still a full
     * member of the network everywhere else: `/contacts`, search, chat and the timeline.
     */
    constellationPin: text("constellation_pin").$type<"in" | "out">(),
    metContext: text("met_context"),
    dateMet: timestamp("date_met", { withTimezone: true }),
    howMet: text("how_met"),
    sharedInterests: jsonb("shared_interests").$type<string[]>().default([]),
    keyFacts: jsonb("key_facts").$type<string[]>().default([]),
    opportunities: jsonb("opportunities").$type<string[]>().default([]),
    firstInteractionAt: timestamp("first_interaction_at", { withTimezone: true }),
    lastInteractionAt: timestamp("last_interaction_at", { withTimezone: true }),
    nextFollowUpAt: timestamp("next_follow_up_at", { withTimezone: true }),
    followUpStatus: text("follow_up_status").default("none"),
    /*
     * `keep_in_touch_days` was built on this branch for exactly the job the four columns
     * below already do, and is dropped rather than merged alongside them. Main's model is
     * strictly richer — it records the phrase the user or a note used, when it was stated,
     * and (in `cadence_source`) WHICH of the two said it, a distinction this branch had no
     * way to express. Two columns meaning "how often should I speak to this person" is how
     * one of them silently stops being read.
     */
    /**
     * A recurring rhythm the notes actually stated — "check in monthly", "ping me every two
     * weeks". Written by the capture save when the model found the phrase and
     * `parseCadencePhrase` could resolve it; null otherwise, which means "nobody said".
     *
     * Days rather than a unit+count pair or an RRULE because every consumer already works in
     * days (`windowDueDate`, the idle thresholds in `src/lib/reminders.ts`), and "every two
     * weeks" and "biweekly" collapse to 14 with no ambiguity. "Monthly" is 30, which drifts
     * about five days a year — fine for a nudge, and exactly why this never creates a
     * recurring series. Only the NEXT occurrence is ever scheduled.
     *
     * Nothing to do with `cadence` in `src/lib/closeness.ts`, which is a touch-COUNT score
     * component. Same word, different noun — do not unify them.
     */
    cadenceDays: integer("cadence_days"),
    /** The phrase verbatim, so a suggestion can say: you said "check in monthly". */
    cadencePhrase: text("cadence_phrase"),
    cadenceSource: text("cadence_source").$type<"note" | "user">(),
    /** When it was last stated, so a newer note supersedes an older one rather than racing it. */
    cadenceSetAt: timestamp("cadence_set_at", { withTimezone: true }),
    aiSummary: text("ai_summary"),
    notes: text("notes"),

    /**
     * Materialized closeness. These are written by `src/lib/closeness-materialize.ts`, not
     * by any normal contact write, and are always the result of applying the user's stored
     * cohort snapshot to `closenessRaw`.
     *
     * They exist because closeness is cohort-relative: a contact's ring is its position in
     * the distribution formed by the whole network. Computing it on read meant every
     * surface had to load every contact to render any of them, which is what made the
     * contacts page O(network size). Storing the applied result is what lets a page of 50
     * be served without the other 4,950.
     *
     * Nullable on purpose — NULL means "never scored", which is how a contact created
     * before this shipped, or since the last recalibration, asks to be picked up.
     */
    closenessRaw: real("closeness_raw"),
    closeness: integer("closeness"),
    closenessTier: text("closeness_tier").$type<ClosenessTier>(),
    orbitScore: integer("orbit_score"),
    /** Evidence and prior are what `selectTriageCandidates` ranks on. */
    closenessEvidence: real("closeness_evidence"),
    closenessPrior: real("closeness_prior"),
    closenessComputedAt: timestamp("closeness_computed_at", { withTimezone: true }),
    /*
     * `closeness_breakdown jsonb` also exists on this table but is deliberately NOT declared
     * here — see `SCALE_DDL` in `src/db/index.ts`.
     *
     * It holds the full breakdown including component scores, and exactly one query needs
     * it. Declaring it would put it in the default select list of the 27 contact queries
     * that have no explicit projection, several of which scan the whole table, so every
     * import dedupe pass and knowledge-base load would start dragging a few hundred bytes
     * of JSON per contact across the wire to ignore it. Keeping it undeclared makes reading
     * it an explicit act — `readStoredCohortResult` asks for it in raw SQL.
     */

    /**
     * Generated columns. Postgres maintains all three; never write to them.
     *
     * `sortKey` is the keyset-pagination ordering column, and the reason contact paging can
     * be a total order in SQL rather than a `localeCompare` in JavaScript.
     * `linkedinSlug` replaces a leading-wildcard ILIKE across every user's contacts.
     * `searchTsv` is the weighted search vector; see `SCALE_DDL` in `src/db/index.ts` for
     * the weight classes and why the config is 'simple'.
     */
    sortKey: text("sort_key").generatedAlwaysAs(
      sql`lower(coalesce(nullif(trim(last_name), ''), nullif(split_part(trim(regexp_replace(full_name, '\\([^)]*\\)', '', 'g')), ' ', -1), ''), split_part(trim(full_name), ' ', -1)))`
    ),
    linkedinSlug: text("linkedin_slug").generatedAlwaysAs(
      sql`lower(nullif(split_part(split_part(split_part(split_part(coalesce(linkedin_url, ''), '/in/', 2), '?', 1), '#', 1), '/', 1), ''))`
    ),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),

    /**
     * Set when a write changed text the contact's embedding is built from.
     *
     * Imports no longer embed inline — they flag rows here and a backfill claims them. NULL
     * means "the stored embedding matches the current content", which is also true of a
     * contact that was never embedded and has no embedding row at all; the backfill treats
     * both the same way.
     */
    embeddingStaleAt: timestamp("embedding_stale_at", { withTimezone: true }),
  },
  (t) => [
    index("contacts_user_id_idx").on(t.userId),
    index("contacts_company_idx").on(t.userId, t.company),
    index("contacts_follow_up_idx").on(t.userId, t.nextFollowUpAt),
    index("contacts_user_sort_idx").on(t.userId, t.sortKey, t.fullName, t.id),
    index("contacts_user_updated_idx").on(t.userId, t.updatedAt),
    index("contacts_user_closeness_idx").on(t.userId, t.closeness.desc(), t.id.desc()),
    index("contacts_user_recent_idx").on(t.userId, t.updatedAt.desc(), t.id.desc()),
    index("contacts_user_last_touch_idx").on(
      t.userId,
      t.lastInteractionAt.desc().nullsLast(),
      t.id.desc()
    ),
    index("contacts_company_id_idx").on(t.companyId),
    // The browser extension resolves a profile to a contact on every panel open;
    // without these, each lookup is a full per-user scan.
    index("contacts_user_linkedin_idx").on(t.userId, t.linkedinUrl),
    index("contacts_user_x_idx").on(t.userId, t.xHandle),
  ]
);

/**
 * The identifiers that make a contact *that person*, one row per identifier.
 *
 * This table, not the matcher, is what actually prevents duplicates. `UNIQUE (user_id,
 * kind, value)` means a second contact cannot claim an identifier a first one already
 * holds — so two concurrent imports racing on the same LinkedIn profile resolve to one
 * contact instead of both passing a check-then-insert and both writing a row. Everything
 * in `src/lib/duplicates.ts` is advisory next to this constraint.
 *
 * Rows are written from `identityKeysFor` (`src/lib/duplicates.ts`) and nothing else. That
 * function is the single normalisation rule; `value` is stored already normalised, so a
 * lookup is an equality probe rather than a function call over the column.
 *
 * Multi-valued on purpose. `contacts.email` is a single column, which meant a person's
 * second address could only ever be represented as a second contact — a guaranteed
 * duplicate. `contacts.email` survives as the denormalised primary for display, search and
 * the `search_tsv` generated column; this table is the identity of record.
 *
 * Names are deliberately absent. A name is not an identity across contacts (two people
 * genuinely share one), so name similarity produces a `duplicateSuggestions` row for a
 * human instead of a constraint.
 */
export const contactIdentities = pgTable(
  "contact_identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** One of `IDENTITY_KINDS` in `@/lib/duplicates`. */
    kind: text("kind").$type<"email" | "linkedin_slug" | "phone_e164" | "x_handle">().notNull(),
    /** Already normalised by `identityKeysFor`. Never store a raw user-typed value here. */
    value: text("value").notNull(),
    /** Where this identifier came from, for debugging a surprising merge. */
    source: text("source"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    /**
     * The whole point of the table. Declared here for drizzle's benefit, but note the DDL
     * in `src/db/index.ts` must dedupe existing rows before creating it — an account that
     * already has two contacts sharing an email cannot satisfy this index on day one.
     */
    uniqueIndex("contact_identities_user_kind_value_uidx").on(t.userId, t.kind, t.value),
    /** Without this, deleting a contact scans the table (see `event_attendees_contact_idx`). */
    index("contact_identities_contact_idx").on(t.contactId),
  ]
);

/**
 * A completed merge: the losing contact, archived whole, and everything that moved.
 *
 * The loser's `contacts` row is **deleted**, not flagged. A `merged_into_id` column would
 * have to be excluded at every read site, and there are around a hundred of them with no
 * shared predicate helper — one miss and a merged contact reappears in the graph, in chat
 * retrieval, or in an export, permanently. Deleting the row makes it invisible everywhere
 * by construction, and this table is what makes that reversible rather than destructive.
 *
 * `loserSnapshot` is written with `to_jsonb(c)` over the whole row rather than a drizzle
 * select, because `closeness_breakdown` exists in the database but is deliberately not
 * declared in this file (see the note on `contacts.closenessEvidence`) — a typed select
 * would drop it silently.
 *
 * `repointed` maps child table name to the ids moved to the winner; `deleted` holds whole
 * rows that could not be moved because the winner already had an equivalent (a shared tag,
 * a duplicate mention, the loser's own brief). Unmerge replays both.
 *
 * Neither id column carries a foreign key. `loserContactId` cannot — that row is gone by
 * design. `winnerContactId` must not, because a cascade would destroy this archive the
 * moment the winner is itself merged into someone else; merges chain, and the chain is
 * kept walkable by path-compressing `winnerContactId` forward on every subsequent merge.
 */
export const contactMerges = pgTable(
  "contact_merges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** Always the surviving contact, kept current by path compression. No FK: see above. */
    winnerContactId: uuid("winner_contact_id").notNull(),
    /** The contact that no longer exists. No FK, and unique: a row can only be merged once. */
    loserContactId: uuid("loser_contact_id").notNull(),
    loserSnapshot: jsonb("loser_snapshot").$type<Record<string, unknown>>().notNull(),
    repointed: jsonb("repointed").$type<Record<string, string[]>>().default({}).notNull(),
    deleted: jsonb("deleted").$type<Record<string, unknown[]>>().default({}).notNull(),
    /**
     * `in_progress` until every statement has landed. Only relevant if a merge ever has to
     * run outside a single atomic batch; a stuck row means the loser is still alive with
     * some of its children already moved, which is recoverable by re-running the merge.
     */
    status: text("status").$type<"in_progress" | "done">().default("in_progress").notNull(),
    /** Why these two were considered the same person, for the undo list. */
    reason: text("reason"),
    confidence: real("confidence"),
    mergedAt: timestamp("merged_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    /** Also the alias lookup: old id in, surviving id out. */
    uniqueIndex("contact_merges_loser_uidx").on(t.loserContactId),
    index("contact_merges_user_idx").on(t.userId, t.mergedAt.desc()),
    index("contact_merges_winner_idx").on(t.userId, t.winnerContactId),
  ]
);

/**
 * Two contacts that look like the same person on their *names* alone.
 *
 * Only pairs the matcher was NOT confident about land here — below
 * `DUPLICATE_MERGE_CONFIDENCE`, which in practice means a bare full-name match. Anything at
 * or above it (an identifier, name + company, name + title) is merged automatically and
 * recorded in `contactMerges` instead, where it can be undone.
 *
 * What used to happen was worse than either: calendar sync merged at 0.60 — a bare name —
 * with no record and no way back, so two different people who shared a name were silently
 * collapsed and nothing showed it.
 *
 * The pair is stored ordered (`contactAId < contactBId`) so "A and B" and "B and A" are one
 * row rather than two, and `dismissed` is persisted rather than inferred — otherwise the
 * review page re-proposes a pair the user has already rejected, forever.
 */
export const duplicateSuggestions = pgTable(
  "duplicate_suggestions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** The lower of the two uuids, so the pair has one canonical spelling. */
    contactAId: uuid("contact_a_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    contactBId: uuid("contact_b_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** The matcher's tier label, e.g. "Same name + company". */
    reason: text("reason").notNull(),
    confidence: real("confidence").notNull(),
    status: text("status")
      .$type<"pending" | "merged" | "dismissed">()
      .default("pending")
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("duplicate_suggestions_pair_uidx").on(t.userId, t.contactAId, t.contactBId),
    index("duplicate_suggestions_pending_idx")
      .on(t.userId, t.confidence.desc())
      .where(sql`status = 'pending'`),
  ]
);

/**
 * What Orbit changed on a contact, and what it would change if asked (schema 240): the
 * "Changed by Orbit" list with undo, and field suggestions waiting for a yes. `kind` is
 * "field" here; the names plan adds "rename" / "remove". Blank fills from imports and address
 * books are not logged (import revert covers them).
 */
/**
 * What Orbit drafted next to what the user actually sent or copied, so the changes they keep
 * making can be learned (`@/lib/draft-edits`). Only pairs that differ are kept, and only the
 * newest 30 per user: these are messages to other people. A preferences purge deletes them.
 */
export const draftEdits = pgTable(
  "draft_edits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** Where the draft was edited: chat | compose | follow_up | outreach. */
    surface: text("surface").notNull(),
    /** email | linkedin | other. */
    kind: text("kind").notNull(),
    aiText: text("ai_text").notNull(),
    finalText: text("final_text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** Set once a learning pass has read it; unread pairs are what triggers the next pass. */
    learnedAt: timestamp("learned_at", { withTimezone: true }),
  },
  (t) => [index("draft_edits_user_idx").on(t.userId, t.createdAt.desc())]
);

/**
 * Messages that left and were not in the person's own words, as one-way hashes of their word
 * runs, never the text (`@/lib/own-words`). The same text coming back in a LinkedIn import or
 * their sent mail is then not taken for theirs. `created_at` is when the text last left, and
 * each is kept `RETENTION.draftFingerprintsDays` from then; a preferences purge deletes them.
 */
export const draftFingerprints = pgTable(
  "draft_fingerprints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /**
     * The cleaned, normalised text hashed (`ownText`, then `plainWords`), so one draft sent twice
     * keeps one row, dated by the latest, even if only a quoted reply, a link or punctuation differs.
     */
    textHash: text("text_hash").notNull(),
    runs: text("runs").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("draft_fingerprints_user_text_uidx").on(t.userId, t.textHash)]
);

/**
 * One row per email Orbit itself sends: which one, for what, and what became of it. Never a
 * subject, a text, an address or a contact's name. Rows are kept `RETENTION.orbitEmailsDays`
 * and go with the account.
 */
export const orbitEmails = pgTable(
  "orbit_emails",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    mail: text("mail").notNull(),
    mailGroup: integer("mail_group").notNull(),
    /** What this one is for, so the same thing is never sent twice. */
    occasion: text("occasion").notNull(),
    /** The person's own calendar day, such as "2026-12-31". */
    localDay: text("local_day").notNull(),
    /**
     * sending: a run has it. sent: Resend accepted it. refused: Resend said no, so nothing went
     * out. unclear: it may have gone out, but the answer was lost. retrying: a run has it again
     * after an unclear try, or after a run that died, so it may have gone out already.
     */
    status: text("status").$type<"sending" | "retrying" | "sent" | "refused" | "unclear">().default("sending").notNull(),
    refusals: integer("refusals").default(0).notNull(),
    resendId: text("resend_id"),
    /** When the key in use was first claimed: a refused email gets a new key, and this starts again. */
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    complainedAt: timestamp("complained_at", { withTimezone: true }),
    cameBackAt: timestamp("came_back_at", { withTimezone: true }),
    turnedOffAt: timestamp("turned_off_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("orbit_emails_occasion_uidx").on(t.userId, t.mail, t.occasion),
    // Group 1 gets one email a day. One Resend turned down never left, so it doesn't use it up.
    uniqueIndex("orbit_emails_one_a_day_uidx")
      .on(t.userId, t.localDay)
      .where(sql`${t.mailGroup} = 1 AND ${t.status} <> 'refused'`),
    index("orbit_emails_resend_idx").on(t.resendId).where(sql`${t.resendId} IS NOT NULL`),
    index("orbit_emails_created_idx").on(t.createdAt),
  ]
);

/**
 * Addresses that bounced or complained, as one-way hashes. No account in it on purpose: it
 * outlives one, so a complaint still counts if the same address signs up again.
 */
export const mailBlockedAddresses = pgTable("mail_blocked_addresses", {
  addressHash: text("address_hash").primaryKey(),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const contactChanges = pgTable(
  "contact_changes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").default("field").notNull(),
    /** `FieldKey` for kind "field". */
    field: text("field"),
    before: jsonb("before"),
    after: jsonb("after"),
    /** `FieldSource` that made or offered the change. */
    source: text("source"),
    status: text("status")
      .$type<"applied" | "suggested" | "undone" | "accepted" | "dismissed">()
      .default("applied")
      .notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("contact_changes_user_idx").on(t.userId, t.createdAt.desc()),
    uniqueIndex("contact_changes_open_suggestion_uidx")
      .on(t.contactId, t.field)
      .where(sql`status = 'suggested'`),
  ]
);

/**
 * The per-user closeness distribution that `contacts.closeness*` was applied against.
 *
 * `snapshot` holds a fixed-size quantile sketch rather than the full sorted score array, so
 * this row stays the same size whether the user has 50 contacts or 50,000. `dirtyAt` is set
 * by writes that invalidate the distribution and cleared by recalibration.
 */
export const closenessCohorts = pgTable("closeness_cohorts", {
  userId: text("user_id").primaryKey(),
  snapshot: jsonb("snapshot").$type<ClosenessCohortSnapshot>().default({} as ClosenessCohortSnapshot).notNull(),
  contactCount: integer("contact_count").default(0).notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true }).defaultNow().notNull(),
  dirtyAt: timestamp("dirty_at", { withTimezone: true }),
  /** Bumped by every dirty mark; a recalibration clears `dirtyAt` only if it has not moved. */
  dirtySeq: bigint("dirty_seq", { mode: "number" }).default(0).notNull(),
  /** The background recalibration currently holding this user, and until when. */
  recalcClaim: text("recalc_claim"),
  recalcLeaseUntil: timestamp("recalc_lease_until", { withTimezone: true }),
});

/**
 * Each contact's constellation-eligibility tallies (`constellationSignalAggregates`), kept by
 * triggers on `interactions` (`TOUCH_COUNT_DDL` in `src/db/index.ts`). Never written by the
 * app. A contact with no counted interaction may have no row: read a missing row as zeros.
 */
export const contactTouchCounts = pgTable("contact_touch_counts", {
  contactId: uuid("contact_id")
    .primaryKey()
    .references(() => contacts.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  noteInteractions: integer("note_interactions").default(0).notNull(),
  meetingInteractions: integer("meeting_interactions").default(0).notNull(),
  messageInbound: integer("message_inbound").default(0).notNull(),
  messageOutbound: integer("message_outbound").default(0).notNull(),
  messageUndirected: integer("message_undirected").default(0).notNull(),
  total: integer("total").default(0).notNull(),
});

/**
 * A per-user counter that moves whenever anything the constellation draws changes, kept by
 * row triggers (`CONSTELLATION_VERSION_DDL` in `src/db/index.ts`). Never written by the app:
 * read by `readConstellationVersion` so a refetch can skip an unchanged network.
 */
export const constellationVersions = pgTable("constellation_versions", {
  userId: text("user_id").primaryKey(),
  seq: bigint("seq", { mode: "number" }).default(0).notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }).defaultNow().notNull(),
});

export const userGoals = pgTable(
  "user_goals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    text: text("text").notNull(),
    progress: text("progress"),
    category: text("category"),
    active: integer("active").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("user_goals_user_idx").on(t.userId)]
);

export const userProjects = pgTable(
  "user_projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    summary: text("summary"),
    topics: jsonb("topics").$type<string[]>().default([]).notNull(),
    status: text("status").$type<"active" | "dormant" | "completed">().default("active").notNull(),
    detectedFrom: text("detected_from").$type<"gmail" | "calendar" | "notes" | "manual">().notNull(),
    sourceRefs: jsonb("source_refs").$type<Array<{ type: string; id: string; snippet?: string }>>().default([]),
    confidence: integer("confidence").default(80).notNull(),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("user_projects_user_status_idx").on(t.userId, t.status),
    index("user_projects_user_activity_idx").on(t.userId, t.lastActivityAt),
  ]
);

/**
 * Radar's Opportunities lane: events near the person, people to meet, openings and programs.
 * No contact row on purpose: nothing here enters `contacts` until the person saves it.
 * `related_contact_ids` are people they already know who connect to it (who is going, who can
 * introduce, who works there). One row per (user, dedupe_key), so a search that finds the same
 * thing again updates it. See docs/superpowers/specs/2026-11-10-radar-analyst-design.md.
 */
export const radarOpportunities = pgTable(
  "radar_opportunities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    kind: text("kind").$type<RadarOpportunityKind>().notNull(),
    title: text("title").notNull(),
    url: text("url"),
    why: text("why"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    evidence: jsonb("evidence").$type<RadarEvidence[]>().default([]).notNull(),
    relatedContactIds: uuid("related_contact_ids").array().notNull().default(sql`'{}'`),
    score: integer("score").default(0).notNull(),
    baseScore: integer("base_score"),
    aiDelta: integer("ai_delta"),
    bucket: text("bucket").$type<RecommendationBucket>(),
    playType: text("play_type").$type<RadarPlayType>(),
    aiNote: jsonb("ai_note").$type<RadarAiNote>(),
    draft: jsonb("draft").$type<RadarDraft>(),
    inputsHash: text("inputs_hash"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    seenCount: integer("seen_count").default(0).notNull(),
    actedAt: timestamp("acted_at", { withTimezone: true }),
    outcomeAt: timestamp("outcome_at", { withTimezone: true }),
    status: text("status").$type<RadarOpportunityStatus>().default("found").notNull(),
    dismissReason: text("dismiss_reason"),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("radar_opportunities_user_dedupe_uidx").on(t.userId, t.dedupeKey),
    index("radar_opportunities_user_status_idx").on(t.userId, t.status),
  ]
);

/**
 * Web push subscriptions, one per browser or installed app the person allowed notifications
 * on. `endpoint` is the push service URL and is unique; `p256dh` and `auth` are the browser's
 * public keys for encrypting a message to it. A subscription the push service rejects for good
 * (404/410) is deleted; `failure_count` counts other failures in a row.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    failureCount: integer("failure_count").default(0).notNull(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_uidx").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
  ]
);

/**
 * Things the person asked Orbit to keep in mind across chats. Read into every chat prompt
 * (fenced as data). See `@/lib/chat-memory` for the only two ways one is written.
 */
export const chatMemories = pgTable(
  "chat_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    text: text("text").notNull(),
    /** The chat it was saved from, when it came from a card. Not a foreign key: the memory outlives the chat. */
    sourceThreadId: uuid("source_thread_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("chat_memories_user_idx").on(t.userId, t.createdAt)]
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("tags_user_id_idx").on(t.userId)]
);

export const contactTags = pgTable(
  "contact_tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [index("contact_tags_contact_idx").on(t.contactId)]
);

export const interactions = pgTable(
  "interactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    interactionType: text("interaction_type").default("note").notNull(),
    interactionDate: timestamp("interaction_date", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /** Manual order among interactions on the same calendar day (lower = earlier in list when date desc). */
    sameDayOrder: integer("same_day_order").default(0).notNull(),
    source: text("source"),
    externalId: text("external_id"),
    noteBatchId: uuid("note_batch_id"),
    /**
     * The import job that INSERTED this row, or NULL for anything a person logged directly.
     *
     * This is what makes an import revertible without guesswork: the undo deletes exactly
     * the rows carrying its own id and nothing else. It is set in the insert VALUES and
     * deliberately NOT in the engine's `onConflictDoUpdate` set clause, so a row that
     * already existed keeps whatever provenance it had — a re-import that merely refreshes
     * a manually-logged interaction does not thereby claim it, and reverting that import
     * will not delete a note the user wrote by hand.
     *
     * A bare uuid rather than a declared foreign key, matching `noteBatchId` directly above
     * it: `interactions` is created before `imports` in the bootstrap DDL template, so a
     * REFERENCES clause in its CREATE TABLE would name a table that does not exist yet. A
     * dangling id costs nothing here — it is only ever compared for equality, and a purged
     * import simply stops matching.
     */
    importId: uuid("import_id"),
    rawNotes: text("raw_notes"),
    aiSummary: text("ai_summary"),
    topics: jsonb("topics").$type<string[]>().default([]),
    actionItems: jsonb("action_items").$type<string[]>().default([]),
    sentiment: text("sentiment"),
    /**
     * Who sent it: `'in'` (them) or `'out'` (the user). Only ever set for
     * `interaction_type = 'linkedin_message'`; NULL everywhere else, and NULL on message rows
     * imported before this column existed.
     *
     * NULL genuinely means "we don't know", and that is load-bearing rather than defensive:
     * the sender was never persisted by earlier imports and cannot be recovered from the
     * stored rows, so a re-upload of the LinkedIn export is the only backfill path. Readers
     * must therefore treat "has messages, all directions NULL" as a distinct case from "has
     * a real two-sided exchange" — see `src/lib/constellation-eligibility.ts`.
     */
    direction: text("direction").$type<"in" | "out">(),
    /** True when they wrote it themselves (`@/lib/own-words-store`). NULL = not known to be theirs, and never a style example. */
    ownWords: boolean("own_words"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("interactions_contact_idx").on(t.contactId),
    index("interactions_user_idx").on(t.userId),
    index("interactions_user_type_idx").on(t.userId, t.interactionType),
    index("interactions_user_contact_type_date_idx").on(
      t.userId,
      t.contactId,
      t.interactionType,
      t.interactionDate
    ),
    /*
     * Constellation eligibility counts inbound and outbound LinkedIn messages per contact, in
     * the same `group by contact_id` the closeness cohort already runs. That aggregate is an
     * index-only scan on `interactions_user_contact_type_date_idx` — until `direction` joins
     * the predicate, which is not in that index and would send every row to the heap.
     *
     * Partial rather than a fourth column on the composite: `direction` is NULL for every
     * interaction type except `linkedin_message`, so a full index would carry the whole table
     * to serve one slice of it, on a table the import engine bulk-inserts into.
     */
    index("interactions_user_contact_direction_idx")
      .on(t.userId, t.contactId, t.direction)
      .where(sql`interaction_type = 'linkedin_message'`),
    // Soft unique for import dedupe; NULLs allowed (manual notes have no externalId).
    uniqueIndex("interactions_user_external_uidx").on(t.userId, t.externalId),
    // ADMIN_V2_STATEMENTS: the activity union's per-account time scan.
    index("interactions_user_created_idx").on(t.userId, t.createdAt),
  ]
);

export type ReminderActionKind =
  | "call"
  | "email"
  | "meet"
  | "task"
  | "follow_up";

export type ReminderPriority = "critical" | "high" | "normal" | "low";
export type ReminderCategory =
  | "action_item"
  | "next_step"
  | "waiting_on"
  | "cadence_followup";

export const reminderLists = pgTable(
  "reminder_lists",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    position: integer("position").default(0).notNull(),
    isInbox: integer("is_inbox").default(0).notNull(),
    /** A key into `LIST_ICONS` (src/lib/reminder-list-style.ts); null = the default glyph. */
    icon: text("icon"),
    /** A key into `LIST_COLORS`; null = untinted. */
    color: text("color"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("reminder_lists_user_idx").on(t.userId),
    uniqueIndex("reminder_lists_user_name_uidx").on(t.userId, t.nameNormalized),
  ]
);

export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "cascade",
    }),
    listId: uuid("list_id").references(() => reminderLists.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    description: text("description"),
    dueDate: timestamp("due_date", { withTimezone: true }),
    status: text("status").default("pending").notNull(),
    reminderType: text("reminder_type").default("manual").notNull(),
    actionKind: text("action_kind")
      .$type<ReminderActionKind>()
      .default("task")
      .notNull(),
    priority: text("priority")
      .$type<ReminderPriority>()
      .default("normal")
      .notNull(),
    category: text("category")
      .$type<ReminderCategory>()
      .default("action_item")
      .notNull(),
    timingRationale: text("timing_rationale"),
    importanceReason: text("importance_reason"),
    createdBy: text("created_by").default("user").notNull(),
    /** Set when the reminder came out of a note paste; links to the results page and drives "From notes". */
    noteBatchId: uuid("note_batch_id"),
    /**
     * The import job that created this reminder, or NULL for one a person wrote. Only the
     * calendar adapter produces these (post-meeting follow-ups); reverting that import
     * deletes exactly the rows it made. See the same column on `interactions`, including
     * why this is a bare uuid rather than a declared foreign key.
     */
    importId: uuid("import_id"),
    sourceInteractionId: uuid("source_interaction_id").references(() => interactions.id, { onDelete: "set null" }),
    actionItemId: uuid("action_item_id"),
    sourceExcerpt: text("source_excerpt"),
    rawDatePhrase: text("raw_date_phrase"),
    dateBasis: text("date_basis").$type<ReminderDateBasis>(),
    /**
     * Whether the notes SAID this ("explicit") or Orbit inferred it from what was discussed
     * ("implied").
     *
     * Deliberately not another `reminder_type` value: that column encodes DATE provenance
     * (manual / extracted_date / ai_suggested) and is read by `TYPE_LABELS` in
     * `reminder-card.tsx` and by the collision rule in `note-batch-save.ts`. Overloading it
     * would break both, and the two facts are orthogonal — an implied step can still carry
     * an extracted date.
     */
    origin: text("origin").$type<ReminderOrigin>().default("explicit").notNull(),
    /** 0-100, matching `suggested_reminders`. Only ever set on AI-produced rows. */
    confidenceScore: integer("confidence_score"),
    /** `buildSuggestionItemHash(sourceHash, dueIso, title)`; soft-unique per user (NULLs allowed) so a re-paste cannot recreate a reminder. */
    itemHash: text("item_hash"),
    /**
     * The calendar event this reminder is about (a prep or post-meeting reminder): the
     * provider's per-instance id. Not a `calendar_events` FK — that table keeps only a
     * two-week window, and a reminder outlives it.
     */
    calendarEventKey: text("calendar_event_key"),
    /**
     * When the person marked this done. `updated_at` moves on any edit, so "completed when"
     * was unanswerable. Set by the three completion paths, cleared on reopen. Rows already
     * done before the column existed were backfilled from `updated_at` (approximate).
     */
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("reminders_user_status_idx").on(t.userId, t.status),
    index("reminders_user_priority_idx").on(t.userId, t.priority, t.status),
    index("reminders_due_idx").on(t.userId, t.dueDate),
    index("reminders_list_idx").on(t.userId, t.listId),
    uniqueIndex("reminders_user_item_hash_uidx").on(t.userId, t.itemHash),
    // Created by SCALE_DDL; declared here so the two never disagree again.
    index("reminders_user_contact_idx").on(t.userId, t.contactId),
    // ADMIN_V2_STATEMENTS (v187): the activity union's per-account time scan.
    index("reminders_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * Dated commitments the AI pulled out of captured notes, staged for review.
 *
 * These are deliberately NOT rows in `reminders`: an unconfirmed extraction must never
 * reach `listDueNotificationItems`, which fires OS desktop notifications. Confirming a
 * row here inserts into `reminders` and back-links via `reminderId`.
 */
export const suggestedReminders = pgTable(
  "suggested_reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** Set null rather than cascade — a deleted contact shouldn't silently drop the item. */
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    /** Groups everything extracted from one capture submission. */
    captureBatchId: uuid("capture_batch_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    /** The date text verbatim as written in the note, e.g. "Sept 2". */
    rawDatePhrase: text("raw_date_phrase").notNull(),
    /** Resolved absolute date, pinned to local noon. Never null — absolute dates only. */
    dueDate: timestamp("due_date", { withTimezone: true }).notNull(),
    /** 1 when the note stated no year and we inferred the nearest future one. */
    yearInferred: integer("year_inferred").default(0).notNull(),
    /** The sentence the commitment came from — this is what makes it auditable. */
    sourceExcerpt: text("source_excerpt").notNull(),
    /** sha256 of the normalized source note, so a re-paste is recognized. */
    sourceHash: text("source_hash").notNull(),
    /** sha256(sourceHash|isoDate|normalizedTitle) — the per-item dedupe key. */
    itemHash: text("item_hash").notNull(),
    actionKind: text("action_kind")
      .$type<ReminderActionKind>()
      .default("task")
      .notNull(),
    priority: text("priority")
      .$type<ReminderPriority>()
      .default("normal")
      .notNull(),
    category: text("category")
      .$type<ReminderCategory>()
      .default("action_item")
      .notNull(),
    timingRationale: text("timing_rationale"),
    importanceReason: text("importance_reason"),
    /** 0-100, matching aiSuggestions.confidenceScore's scale. */
    confidenceScore: integer("confidence_score"),
    /** pending | confirmed | discarded */
    status: text("status").default("pending").notNull(),
    reminderId: uuid("reminder_id").references(() => reminders.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("suggested_reminders_user_status_idx").on(t.userId, t.status),
    index("suggested_reminders_user_priority_idx").on(t.userId, t.priority, t.status),
    index("suggested_reminders_batch_idx").on(t.captureBatchId),
    uniqueIndex("suggested_reminders_user_item_uidx").on(t.userId, t.itemHash),
  ]
);

export type ReminderDateBasis = "absolute" | "relative" | "vague" | "window";

/**
 * Where a reminder's *content* came from: the notes said it, or Orbit inferred it from what
 * was discussed. Orthogonal to `reminderType`, which says where its DATE came from.
 *
 * Every row written before this shipped reads as `"explicit"`, which is correct — implied
 * items did not exist, so nothing pre-existing can be one.
 */
export type ReminderOrigin = "explicit" | "implied";

/**
 * What one confirmed note paste produced, rendered by `/capture/[batchId]`. Stored as a
 * snapshot: the rows it points at may later be edited or dismissed, and the page shows
 * live status alongside this record of what was created.
 */
export type NoteBatchResult = {
  participants: { contactId: string; interactionId: string | null; name: string; created: boolean; duplicate: boolean }[];
  mentions: { interactionId: string; contactId: string; text: string; confidence: number; matchedBy: string }[];
  unresolvedMentions: { text: string; context: string | null }[];
  actionItems: { id: string; contactId: string; text: string; reminderId: string | null }[];
  reminders: {
    id: string;
    contactId: string | null;
    title: string;
    dueIso: string;
    dateBasis: ReminderDateBasis;
    rawDatePhrase: string | null;
    sourceExcerpt: string | null;
    priority?: ReminderPriority;
    category?: ReminderCategory;
    timingRationale?: string | null;
    importanceReason?: string | null;
  }[];
  /**
   * Typed opportunities the batch opened.
   *
   * OPTIONAL, and it has to stay that way: every batch saved before this shipped has a
   * `result` jsonb with no such key, and `/capture/[batchId]` renders straight off this
   * snapshot. A required field would make those pages throw on `undefined.map`.
   */
  opportunities?: { id: string; contactId: string; kind: string; label: string; dueIso: string | null }[];
  /** Offers the note took back, with the status Undo returns each to. Absent when there were none. */
  takenBack?: { id: string; contactId: string; was: "open" | "in_progress" }[];
  skipped: { relative: number; unverifiable: number; past: number; duplicate: number };
  /** Present only when the batch came from a recorded meeting (`/meetings`). */
  meeting?: NoteBatchMeeting;
};

/** The call-level half of a meeting batch — what no per-person card can carry. */
export type NoteBatchMeeting = {
  sessionId: string;
  title: string;
  summary: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: { text: string; owner: string | null }[];
  blockers: { text: string; owner: string | null }[];
  openQuestions: { text: string; askedBy: string | null }[];
  durationMs: number;
  startedAtIso: string;
};

/** One confirmed paste of notes — the unit the results page and Undo operate on. */
export const noteBatches = pgTable(
  "note_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    sourceHash: text("source_hash").notNull(),
    sourceText: text("source_text").notNull(),
    entryPoint: text("entry_point").$type<"capture" | "profile" | "relationship">().default("capture").notNull(),
    seedContactId: uuid("seed_contact_id"),
    /** The date relative phrases were counted from. */
    anchorDate: timestamp("anchor_date", { withTimezone: true }).notNull(),
    anchorBasis: text("anchor_basis").$type<"note" | "hint" | "upload">().default("upload").notNull(),
    /**
     * `saving` while a runner writes it, `saved` once every step landed, `failed` when an
     * attempt threw (`result` holds what landed; `saveNoteBatch` can resume it), `undone`
     * after the person reverted it. Readers that mean "a finished capture" ask for `saved`.
     */
    status: text("status").$type<"saving" | "saved" | "failed" | "undone">().default("saved").notNull(),
    result: jsonb("result").$type<NoteBatchResult>().notNull(),
    /**
     * How the notes got in — typed, voice, photos, a calendar invite, an email. Only ever a
     * label for the capture history (so "that voice note from Tuesday" is findable by its
     * icon); nothing branches on it. Empty on batches saved before it existed, which the
     * history renders as plain notes rather than guessing.
     */
    inputSources: jsonb("input_sources").$type<CaptureSourceKind[]>().default([]).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (t) => [
    index("note_batches_user_created_idx").on(t.userId, t.createdAt),
    index("note_batches_user_source_idx").on(t.userId, t.sourceHash),
  ]
);

export type CaptureSourceKind = "text" | "voice" | "photo" | "calendar" | "email" | "file";

/**
 * A photo attached to a capture — a whiteboard, a business card, a page of handwritten
 * notes — kept so the capture history can show the original next to what was extracted.
 *
 * Written at UPLOAD time, not at save time, with `note_batch_id` null until the capture is
 * saved. Re-sending the bytes with the save would double every upload and push the save
 * over the server-action body limit that `src/lib/capture-limits.ts` exists to police. The
 * cost is orphans: a photo whose capture was never saved. The daily cron prunes those (see
 * `pruneUnattachedCapturePhotos`), and nothing reads an unattached row except its owner's
 * own paste step.
 *
 * Same storage discipline as `feedback_screenshots`: `storage` is a real discriminator,
 * Blob objects get a random suffix and are only ever served through the owner-checked
 * `/api/capture/photos/[photoId]` route, and the bytes are re-encoded server-side (which
 * also strips EXIF, GPS included) so `content_type` is always one Orbit produced.
 */
export const capturePhotos = pgTable(
  "capture_photos",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Carried directly: the serving route's owner check and `smoke-purge` both key on it. */
    userId: text("user_id").notNull(),
    noteBatchId: uuid("note_batch_id").references(() => noteBatches.id, { onDelete: "cascade" }),
    /** Order within the upload it arrived in. */
    position: integer("position").notNull().default(0),
    /** The name the file had on the user's device, for the alt text and the download. */
    fileName: text("file_name"),
    storage: text("storage").$type<"blob" | "inline">().notNull(),
    blobUrl: text("blob_url"),
    /** Raw base64, no `data:` prefix — see `feedback_screenshots.inline_data`. */
    inlineData: text("inline_data"),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    width: integer("width"),
    height: integer("height"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("capture_photos_batch_idx").on(t.noteBatchId, t.position),
    index("capture_photos_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/** A contact named in a note they were not a participant of. Shown on both profiles. */
export const interactionMentions = pgTable(
  "interaction_mentions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    interactionId: uuid("interaction_id").notNull().references(() => interactions.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    mentionText: text("mention_text").notNull(),
    confidence: real("confidence").notNull(),
    matchedBy: text("matched_by").$type<"exact_name" | "name_company" | "first_name_unique" | "user_pick" | "decision">().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("interaction_mentions_interaction_contact_uidx").on(t.interactionId, t.contactId),
    index("interaction_mentions_user_contact_idx").on(t.userId, t.contactId),
  ]
);

/**
 * One row per action item extracted from (or typed into) an interaction, with completion
 * state. `interactions.action_items` stays as a write-through denorm for existing readers;
 * this table is the source of truth for "open next steps".
 */
export const actionItems = pgTable(
  "action_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    interactionId: uuid("interaction_id").notNull().references(() => interactions.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    position: integer("position").default(0).notNull(),
    status: text("status").$type<"open" | "done">().default("open").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** sha256(interactionId + "|" + lower(btrim(text))) — btrim semantics (ASCII spaces only), mirrored by actionItemHash in src/lib/action-items.ts. */
    itemHash: text("item_hash").notNull(),
    reminderId: uuid("reminder_id").references(() => reminders.id, { onDelete: "set null" }),
    /**
     * Who owes this: "me" (the account owner) or "them" (the contact). Written by the
     * relationship engine from conversations; null on capture items and on rows that predate it.
     */
    owedBy: text("owed_by").$type<"me" | "them">(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("action_items_user_item_hash_uidx").on(t.userId, t.itemHash),
    index("action_items_user_contact_status_idx").on(t.userId, t.contactId, t.status),
  ]
);

/**
 * What kind of possibility an opportunity is. Plain `text` with no CHECK and no `pgEnum`,
 * like every other enum in this file, so widening it needs no DDL and no version bump.
 * Labels, hints and the alias table that repairs model output live in
 * `src/lib/opportunity-kinds.ts`, which imports these unions rather than restating them.
 */
export type OpportunityKind =
  | "internship"
  | "job"
  | "referral"
  | "introduction"
  | "startup_lead"
  | "mentor"
  | "investor"
  | "speaker"
  | "customer"
  | "collaboration"
  | "advice"
  | "other";

/** `withdrawn` and `expired` are Orbit's own, set by `@/lib/stale-offers`; the rest a person picks. */
export type OpportunityStatus = "open" | "in_progress" | "landed" | "passed" | "dismissed" | "withdrawn" | "expired";

/** Which side is offering. Null is common and correct — most notes do not say. */
export type OpportunityDirection = "they_offer" | "you_ask";

/**
 * A concrete possibility a conversation surfaced: an internship, a referral someone offered,
 * an intro they promised, a company worth chasing.
 *
 * Replaces the untyped `contacts.opportunities` string array, which had no UI, no status and
 * no way to hang a reminder off it — and which `updateContactForUser` overwrote wholesale, so
 * a second note about the same person silently deleted the first note's opportunities. That
 * column survives as a DERIVED mirror with exactly one writer
 * (`syncContactOpportunityMirror`), because four readers predate this table.
 */
export const contactOpportunities = pgTable(
  "contact_opportunities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<OpportunityKind>().notNull(),
    /** 3-10 words in the note's own vocabulary. Never a sentence, never the date. */
    label: text("label").notNull(),
    status: text("status").$type<OpportunityStatus>().default("open").notNull(),
    direction: text("direction").$type<OpportunityDirection>(),
    /**
     * `set null`, not cascade: deleting an interaction corrects the record of a conversation,
     * it does not assert the opportunity never existed.
     */
    sourceInteractionId: uuid("source_interaction_id").references(() => interactions.id, { onDelete: "set null" }),
    noteBatchId: uuid("note_batch_id"),
    /** The verbatim sentence it came from — the same auditability contract as `reminders.source_excerpt`. */
    sourceExcerpt: text("source_excerpt"),
    dueDate: timestamp("due_date", { withTimezone: true }),
    rawDatePhrase: text("raw_date_phrase"),
    /** 0-100, matching `ai_suggestions` and `suggested_reminders`. */
    confidenceScore: integer("confidence_score"),
    createdBy: text("created_by").$type<"ai" | "user">().default("user").notNull(),
    /**
     * `buildOpportunityItemHash(sourceHash, contactId, kind, label)`. Soft-unique per user
     * with NULLs allowed, exactly like `reminders.item_hash`: re-pasting a note to fix a typo
     * must not duplicate somebody's pipeline, and a hand-added row (hash null) can never
     * collide with anything.
     */
    itemHash: text("item_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    index("contact_opportunities_user_contact_idx").on(t.userId, t.contactId, t.status),
    index("contact_opportunities_user_status_due_idx").on(t.userId, t.status, t.dueDate),
    /** The job-feed matcher's only read: every open internship/referral, across all users. */
    index("contact_opportunities_status_kind_idx").on(t.status, t.kind),
    uniqueIndex("contact_opportunities_user_item_hash_uidx").on(t.userId, t.itemHash),
  ]
);

export type MeetingSessionStatus = "recording" | "ended" | "analyzed" | "saved" | "discarded";
export type MeetingSegmentEngine = "deepgram" | "whisper" | "gemini" | "silent";

/**
 * One recorded call on `/meetings`. Holds the text of the meeting while it is
 * still happening, so a crashed or closed tab can pick up where it left off — audio is
 * never stored, only what it was transcribed to. `digest` is the analysis
 * (`src/lib/meeting-digest.ts`), written once the call ends.
 */
export const meetingSessions = pgTable(
  "meeting_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title"),
    attendees: jsonb("attendees").$type<{ name: string; email?: string | null }[]>().default([]).notNull(),
    /** `displaySurface` of the shared track: "browser" (a tab) or "monitor"/"window". */
    captureSurface: text("capture_surface"),
    includesMic: integer("includes_mic").default(1).notNull(),
    /**
     * A random id minted per recorder instance. A second tab that tries to push chunks into a
     * session another tab is recording gets a 409 instead of interleaving its audio.
     */
    recorderId: text("recorder_id"),
    status: text("status").$type<MeetingSessionStatus>().default("recording").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    durationMs: integer("duration_ms").default(0).notNull(),
    /**
     * Milliseconds of this meeting's clock that Orbit did NOT pay Deepgram for — a chunk
     * that fell through to the user's own Whisper or Gemini key when Deepgram errored, and
     * a silent chunk, which is never sent anywhere at all.
     *
     * The meeting meter counts Orbit's Deepgram spend, and both metering paths book
     * `durationMs - offDeepgramMs` rather than the raw elapsed clock. It is stored as the
     * complement (what Deepgram did not carry) rather than as the covered total because a
     * fallback chunk raises this by exactly what it raises `durationMs` by, which leaves the
     * difference flat — so the number both paths book only ever grows, and the
     * `greatest(...)` high-water upsert in `recordSpeechSeconds` still converges on one
     * value instead of the two paths each adding their own.
     *
     * Only the chunk-recovery path moves it. Live segments arrive over an open Deepgram
     * socket that is billed for the whole time it is open, including its silences, and the
     * recorder's coverage gate never uploads a chunk for a stretch the live path carried.
     */
    offDeepgramMs: integer("off_deepgram_ms").default(0).notNull(),
    /** Highest segment seq stored, so a resumed recorder continues numbering after it. */
    lastSeq: integer("last_seq").default(-1).notNull(),
    digest: jsonb("digest").$type<MeetingDigest>(),
    digestError: text("digest_error"),
    noteBatchId: uuid("note_batch_id"),
    /** The calendar event this was recorded from, when started from one (provider instance id). */
    calendarEventKey: text("calendar_event_key"),
    /** That event's recurring series, so the next occurrence can open with "last time". */
    calendarSeriesId: text("calendar_series_id"),
    /** The notes box from the call (`SideNotes`), saved as typed; edited later on /meetings. */
    userNotes: text("user_notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("meeting_sessions_user_status_idx").on(t.userId, t.status)]
);

/** One transcribed chunk (~60s) of a meeting. `(session_id, seq)` makes a re-upload a no-op. */
export const meetingTranscriptSegments = pgTable(
  "meeting_transcript_segments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => meetingSessions.id, { onDelete: "cascade" }),
    /** Denormalised so `scripts/smoke-purge.ts` discovers the table — see `feedbackScreenshots`. */
    userId: text("user_id").notNull(),
    seq: integer("seq").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    text: text("text").notNull(),
    engine: text("engine").$type<MeetingSegmentEngine>().notNull(),
    /** Deepgram diarization label ("0", "1", ...), null for engines that don't diarize. */
    speaker: text("speaker"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("meeting_segments_session_seq_uidx").on(t.sessionId, t.seq),
    index("meeting_segments_user_idx").on(t.userId),
  ]
);

/**
 * Metered speech-to-text on Orbit's key. One row per meeting session (updated as segments
 * land) or per short-form recording. Seconds, not requests: Deepgram bills per second and
 * the plan caps are hours.
 */
export const speechUsage = pgTable(
  "speech_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    kind: text("kind").$type<"meeting" | "shortform">().notNull(),
    seconds: integer("seconds").default(0).notNull(),
    source: text("source").$type<"stream" | "file">().notNull(),
    sessionId: uuid("session_id"),
    requestId: text("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("speech_usage_user_created_idx").on(t.userId, t.createdAt),
    uniqueIndex("speech_usage_session_uidx").on(t.sessionId),
  ]
);

export type SpeechUsageRow = typeof speechUsage.$inferSelect;

/** The stored analysis of a meeting. Mirrors `meetingDigestSchema` in `src/lib/meeting-digest.ts`. */
export type MeetingDigest = {
  title: string;
  summary: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: { text: string; owner: string | null; duePhrase: string | null; sourceExcerpt: string | null }[];
  blockers: { text: string; owner: string | null; sourceExcerpt: string | null }[];
  openQuestions: { text: string; askedBy: string | null; sourceExcerpt: string | null }[];
  participants: { name: string; present: boolean; context: string | null }[];
  datedQuotes: string[];
  notes: string;
  /** The calendar invite's agenda, item by item, and whether the call got to it. Absent before v156. */
  agenda?: { item: string; covered: boolean }[];
};

/** The structured profile brief. 1:1 with contacts; kept off `contacts` because that table is scanned whole on hot paths. */
export const contactBriefs = pgTable("contact_briefs", {
  contactId: uuid("contact_id").primaryKey().references(() => contacts.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  standing: text("standing").notNull(),
  recentDiscussions: jsonb("recent_discussions").$type<{ interactionId: string; dateIso: string; line: string }[]>().default([]).notNull(),
  generatedAt: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
  basisInteractionId: uuid("basis_interaction_id"),
  /**
   * One imperative clause naming the most useful thing to do next, or null when nothing is
   * open. Distinct from `standing`, which says where things are; this says what to do about
   * it, and it is the only part of the brief written with the contact's open commitments and
   * opportunities in front of the model.
   */
  nextStep: text("next_step"),
  model: text("model"),
  /**
   * sha256 of what the model was asked (system prompt + assembled inputs). A regeneration
   * whose inputs hash the same returns this brief instead of paying for the same answer
   * (`generateAndStoreContactBrief`). Null for the deterministic no-model fallback, which
   * must be replaced as soon as a model can run.
   */
  inputHash: text("input_hash"),
  /**
   * How this person bears on the user's active goals, as the model judged it. `judged` is the
   * ids of the goals it was shown, so a goal added since is detectable as "this fit is out of
   * date" (`goalFitOutOfDate` in lib/contact-brief.ts) without guessing from timestamps; a
   * goal deleted since needs no regeneration, readers simply drop items whose goal is gone.
   * `items` holds only goals that genuinely fit, each with a one-sentence reason. Null means
   * never judged: a brief written before goals existed, or by the deterministic no-model
   * fallback. Deliberately NOT the same as an empty `items`, which says "looked, and nothing
   * here maps to your goals".
   */
  goalFit: jsonb("goal_fit").$type<{ judged: string[]; items: { goalId: string; why: string }[] } | null>(),
});

export type RelationshipTopic = { label: string; lastDiscussedAt: string };

/** An unresolved loop too old to remind about. `key` is stable: sha256(interactionId|lower(text)) prefix. */
export type RelationshipOpenThread = {
  key: string;
  text: string;
  owedBy: "me" | "them" | null;
  sinceIso: string;
  interactionId: string;
  excerpt: string;
};

/** A stated date that passed within the flag lookback — offered, never written. */
export type RelationshipRunFlag = {
  key: string;
  contactId: string;
  title: string;
  dueDateIso: string;
  sourceExcerpt: string;
  interactionId: string;
};

export type RelationshipRunStatus = "queued" | "running" | "waiting_key" | "done" | "failed" | "undone";

export const RELATIONSHIP_KINDS = [
  "coworker", "classmate", "friend", "family", "mentor", "mentee",
  "recruiter", "client", "investor", "collaborator", "acquaintance",
] as const;
export type RelationshipKind = (typeof RELATIONSHIP_KINDS)[number];
export type DatePrecision = "day" | "month" | "year";
/** How you met, from one quoted message. `date` is YYYY-MM-DD; for month/year precision it is the 1st. */
export type RelationshipOrigin = {
  text: string;
  date: string | null;
  precision: DatePrecision | null;
  /** One of the six `met_context` values, or null. */
  context: string | null;
  excerpt: string;
  interactionId: string;
  runId: string;
  /** What the contact's met fields held before this run wrote them; null when it wrote nothing. */
  replaced: {
    howMet: string | null;
    dateMet: string | null;
    metContext: string | null;
    /** Set only when the run moved first_interaction_at: what it was, and what the run set. */
    firstInteractionAt?: string | null;
    widenedTo?: string;
  } | null;
};
export type RelationshipKindRecord = { kind: RelationshipKind; excerpt: string; interactionId: string; removed?: true };

/**
 * The relationship engine's memory of one relationship. "Pending" is NOT stored here: a
 * contact is pending when it has message interactions newer than the watermark (see
 * src/lib/relationship-engine/pending.ts).
 */
export const relationshipDigests = pgTable(
  "relationship_digests",
  {
    contactId: uuid("contact_id").primaryKey().references(() => contacts.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    whatTheyDo: text("what_they_do"),
    workingOn: text("working_on"),
    summary: text("summary"),
    topics: jsonb("topics").$type<RelationshipTopic[]>().default([]).notNull(),
    openThreads: jsonb("open_threads").$type<RelationshipOpenThread[]>().default([]).notNull(),
    messageCount: integer("message_count").default(0).notNull(),
    sources: jsonb("sources").$type<string[]>().default([]).notNull(),
    watermarkAt: timestamp("watermark_at", { withTimezone: true }),
    watermarkInteractionId: uuid("watermark_interaction_id"),
    historyTruncatedBefore: timestamp("history_truncated_before", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    /** Set while this contact's window is out at a provider batch; keeps it out of the pending set. */
    batchJobId: uuid("batch_job_id"),
    batchPendingUntil: timestamp("batch_pending_until", { withTimezone: true }),
    runId: uuid("run_id"),
    /** Deep read: how you met, from one quoted message. The first one found wins. */
    origin: jsonb("origin").$type<RelationshipOrigin>(),
    /** Deep read: the kind of relationship, quoted. `removed` sticks. */
    relationship: jsonb("relationship").$type<RelationshipKindRecord>(),
    /** Short phrases capturing what they need or can offer (`src/lib/relationship-engine/`). */
    needs: jsonb("needs").$type<string[]>().default([]).notNull(),
    offers: jsonb("offers").$type<string[]>().default([]).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("relationship_digests_user_idx").on(t.userId)]
);
export type RelationshipDigestRow = typeof relationshipDigests.$inferSelect;

/** One engine run: the unit of progress, counts, flags and Undo (via `note_batch_id`). */
export const relationshipRuns = pgTable(
  "relationship_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    importId: uuid("import_id"),
    status: text("status").$type<RelationshipRunStatus>().default("queued").notNull(),
    claimToken: text("claim_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    inlineUsed: integer("inline_used").default(0).notNull(),
    processed: integer("processed").default(0).notNull(),
    skipped: integer("skipped").default(0).notNull(),
    failed: integer("failed").default(0).notNull(),
    remindersCreated: integer("reminders_created").default(0).notNull(),
    factsAdded: integer("facts_added").default(0).notNull(),
    openThreadsAdded: integer("open_threads_added").default(0).notNull(),
    flags: jsonb("flags").$type<RelationshipRunFlag[]>().default([]).notNull(),
    noteBatchId: uuid("note_batch_id"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("relationship_runs_user_status_idx").on(t.userId, t.status),
    // One active run per user, enforced: two concurrent first passes cannot both insert.
    uniqueIndex("relationship_runs_one_active_uidx")
      .on(t.userId)
      .where(sql`${t.status} in ('queued', 'running', 'waiting_key')`),
  ]
);
export type RelationshipRunRow = typeof relationshipRuns.$inferSelect;

/** One entry on a LinkedIn profile: a job, or a school. */
export type ContactExperienceKind = "role" | "education";
/**
 * Where a stored profile came from. Drives precedence in `saveContactProfile`: an
 * extension capture is a page the user actually looked at and always outranks the two
 * inferences — `"web"`, a work history the person's own AI model assembled from a web
 * search (`lib/work-history-research.ts`, the producer every LinkedIn pull uses), and
 * `"apollo"`, a third-party dataset that no longer has a producer but whose stored rows
 * remain. The inferences replace each other; neither replaces an extension capture.
 *
 * `"extension"` currently has NO producer — the browser capture path was removed before
 * merge because its DOM readers had never run against a real LinkedIn page. The value and
 * its precedence rule are kept deliberately, and are covered by
 * `scripts/smoke-contact-profile.ts`, so restoring that path is additive rather than
 * another change to the stored shape.
 */
export type ContactProfileSource = "extension" | "web" | "apollo" | "messages";

/** `user_settings.career_profile`. Every key is optional: each import writes only its own. */
export type CareerProfile = {
  profile?: { headline?: string; summary?: string; industry?: string; location?: string };
  role?: { title: string; company: string };
  skills?: string[];
  /** Job titles from saved job alerts and the export's job-seeker preferences, de-duplicated. */
  roleKeywords?: string[];
  /** What the person said they want, from the onboarding About you step. */
  aim?: {
    kind: AimKind;
    timeline: Timeline | null;
    field: Field | null;
    setAt: string;
  };
  /** The confirm screen's "Your major(s)", at most 3. A jsonb key, so no DDL. */
  majors?: string[];
  /** The city the person typed in Settings (Radar's events near you). Beats `profile.location`, which an import sets; kept when imports are removed. */
  city?: string;
  /** The hashtags the person uses most in their own LinkedIn posts (Shares.csv), at most 8. Imported, so "Remove imported details" clears it. */
  postTopics?: string[];
  /** Certifications, honors, projects, volunteering, organizations, publications. Display only. */
  background?: CareerBackgroundEntry[];
  /** Every role in Positions.csv, in LinkedIn's order (newest first). Deep read only. */
  positions?: CareerPosition[];
  /** Every school in Education.csv with degree and years. Deep read only. */
  education?: CareerEducation[];
  importedAt?: string;
  /** How Cosmo says the user's own name (the name sweep's guess); not imported, so kept by "Remove imported details". */
  namePronunciation?: NamePronunciation;
  /** This user's ElevenLabs pronunciation dictionary and the hash of the rules it holds (Cosmo). */
  voiceDictionary?: { id: string; versionId: string; hash: string };
  /** The deep read's launch catch-up looked at this person's kept export for their history (deep-read-catch-up.ts). Kept by "Remove imported details", so the catch-up never writes it back. */
  historyCheckedAt?: string;
};

/** A LinkedIn date cell: "May 2026" or "2020". `month` is 1–12. */
export type CareerYearMonth = { year: number; month?: number };

export type CareerPosition = {
  title: string;
  company: string;
  start?: CareerYearMonth;
  /** Absent means the role is current. */
  end?: CareerYearMonth;
  location?: string;
  description?: string;
};

export type CareerEducation = { school: string; degree?: string; start?: CareerYearMonth; end?: CareerYearMonth };

export type CareerBackgroundEntry = {
  kind: "certification" | "honor" | "project" | "volunteering" | "organization" | "publication";
  title: string;
  org?: string;
  /** As LinkedIn writes it: "Mar 2024". */
  start?: string;
  end?: string;
};

export type ProfileSkill = { name: string };
export type ProfileCertification = { name: string; issuer: string | null; year: number | null };
export type ProfileVolunteering = { organization: string; role: string | null; years: string | null };
export type ProfilePublication = { title: string; publisher: string | null; year: number | null };

/**
 * The prose half of a captured LinkedIn profile. Roles and schools live in
 * `contactExperiences` because they are queried structurally; everything here is read
 * whole or not at all.
 *
 * Deliberately NOT a jsonb column on `contacts`: that table has 27 queries with no
 * explicit projection, several of which scan it end to end, and every one of them would
 * start dragging profile blobs across the wire to ignore them. Same reasoning as
 * `closeness_breakdown` above.
 */
export const contactProfiles = pgTable(
  "contact_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    headline: text("headline"),
    about: text("about"),
    skills: jsonb("skills").$type<ProfileSkill[]>().default([]).notNull(),
    certifications: jsonb("certifications").$type<ProfileCertification[]>().default([]).notNull(),
    volunteering: jsonb("volunteering").$type<ProfileVolunteering[]>().default([]).notNull(),
    publications: jsonb("publications").$type<ProfilePublication[]>().default([]).notNull(),
    source: text("source").$type<ContactProfileSource>().notNull(),
    sourceUrl: text("source_url"),
    /** The adapter that read this page, so DOM churn is visible in the data. */
    adapterVersion: text("adapter_version"),
    /** Extractor diagnostics; a non-empty list drives the "may be incomplete" notice. */
    warnings: jsonb("warnings").$type<string[]>().default([]).notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("contact_profiles_contact_uidx").on(t.userId, t.contactId)]
);

/**
 * One role or school. Both kinds share a table: they differ by four nullable columns and
 * are always read together as one date-ordered list.
 *
 * Dates are stored as parts, never as a `Date`. LinkedIn frequently shows a year with no
 * month, and a synthesized `2019-01-01` would claim a precision the source does not have —
 * which any future overlap comparison would silently inherit.
 */

export const contactExperiences = pgTable(
  "contact_experiences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ContactExperienceKind>().notNull(),
    organization: text("organization").notNull(),
    /** `normalizeCompanyKey` output — what "who worked at X" matches on. */
    organizationNormalized: text("organization_normalized").notNull(),
    title: text("title"),
    fieldOfStudy: text("field_of_study"),
    location: text("location"),
    description: text("description"),
    startYear: integer("start_year"),
    startMonth: integer("start_month"),
    endYear: integer("end_year"),
    endMonth: integer("end_month"),
    isCurrent: boolean("is_current").default(false).notNull(),
    /** Captured page order, so entries with no dates keep their relative position. */
    sortIndex: integer("sort_index").default(0).notNull(),
    source: text("source").$type<ContactProfileSource>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("contact_experiences_contact_idx").on(t.userId, t.contactId, t.sortIndex),
    index("contact_experiences_org_idx").on(t.userId, t.organizationNormalized),
  ]
);

export type ContactJobChangeKind = "joined" | "left" | "title_change";

/**
 * The durable log of a contact's job moves — "left Stripe, joined Ramp as Staff PM".
 *
 * `contact_experiences` is replaced wholesale on every capture, so it only ever holds the
 * latest snapshot; this table is what remembers the transitions between snapshots. Rows
 * are written by `recordJobChanges` (lib/job-changes.ts) and never rewritten. The unique
 * `dedupe_key` makes re-detecting the same move a no-op.
 *
 * NOT named `contact_job_changes`: open PR #187 (sub-agent-testing-feedback, schema v66)
 * defines a table by that name with a different shape, and its preview build already
 * created it on the shared preview database — where `CREATE TABLE IF NOT EXISTS` then
 * silently kept the other shape and this table's indexes failed the migration. The same
 * collision would reach production if both merged.
 */
export const contactCareerMoves = pgTable(
  "contact_career_moves",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .references(() => contacts.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind").$type<ContactJobChangeKind>().notNull(),
    fromOrg: text("from_org"),
    fromTitle: text("from_title"),
    toOrg: text("to_org"),
    toTitle: text("to_title"),
    startedYear: integer("started_year"),
    startedMonth: integer("started_month"),
    source: text("source").$type<ContactProfileSource>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("contact_career_moves_dedupe_uidx").on(t.userId, t.contactId, t.dedupeKey),
    index("contact_career_moves_contact_idx").on(t.userId, t.contactId, t.detectedAt),
  ]
);

export type ImportStats = {
  skipped?: number;
  /**
   * Rows that parsed fine but could not be saved because the user's plan contact limit
   * was already full. Distinct from `skipped` (malformed/unusable rows) so the UI can
   * offer an upgrade rather than an error.
   */
  blockedByPlan?: number;
  messagesImported?: number;
  meetingsLogged?: number;
  remindersCreated?: number;
  /**
   * Interactions the engine's bulk insert actually wrote this run (see
   * `ImportAdapter.interactions` in `import-engine.ts`) — every adapter that produces
   * interaction rows shares this one counter rather than each getting its own per-type field
   * the way `messagesImported`/`meetingsLogged` used to (and, once an import type moved onto
   * the engine, silently stopped being written — see those two fields' history). Counts rows
   * the insert's `ON CONFLICT DO UPDATE ... RETURNING` touched, which includes both brand-new
   * interactions and existing ones refreshed by a re-upload — see that insert's own comment
   * for why "touched this run," not "brand-new only," is the honest thing to count once the
   * insert stopped being a plain `DO NOTHING`.
   */
  interactionsLogged?: number;
  /**
   * A LinkedIn export (`import_type = 'linkedin_export'`): files kept in `import_files`, files
   * too big to keep, files that stayed on the device because they are private, and what the
   * parsed extras added outside `interactions` (target companies, background entries).
   */
  filesSaved?: number;
  filesTooLarge?: number;
  filesPrivate?: number;
  targetsAdded?: number;
  backgroundAdded?: number;
  /**
   * Rows the engine isolated as unwritable and marked `import_job_rows.status = 'failed'`
   * (see `writeWithNarrowing`/`onBadRow` in `import-engine.ts`). Distinct from both
   * `skipped` (rows that parsed but had nothing to attach to) and `blockedByPlan` (rows
   * refused by the contact cap): these are rows the database itself rejected, and
   * isolating them is the whole point of chunk narrowing.
   *
   * Without this counter the isolation is invisible — a job that dropped 20 poison rows
   * reports "completed, 480 created" and never mentions the 20, which is worse than the
   * pre-narrowing behavior of failing loudly.
   */
  failedRows?: number;
  contactsEnriched?: number;
  eventsProcessed?: number;
  /** Contact ids touched during a multi-chunk messages import. */
  touchedContactIds?: string[];

  // --- Gmail recruiter scan ---
  /** Set once the mailbox sweep has enumerated every candidate sender. */
  discoveryComplete?: boolean;
  /**
   * Gmail pagination cursor, persisted every page so a time-boxed exit resumes where it
   * stopped instead of re-walking the mailbox from the start.
   */
  gmailPageToken?: string | null;
  /**
   * Outlook recruiter scan's equivalent of `gmailPageToken` — but Graph pagination hands
   * back a full `@odata.nextLink` URL rather than a bare token, so this stores that whole
   * URL and is refetched directly on resume, same as the calendar connector's cursor.
   */
  outlookNextLink?: string | null;
  /** Messages examined during discovery — the denominator users actually feel. */
  messagesScanned?: number;
  /** Senders that survived the heuristic prefilter and became work rows. */
  candidateSenders?: number;
  /** Senders the classifier confirmed and wrote to the recruiter tables. */
  recruitersFound?: number;
  /** Senders the classifier rejected or scored below the confidence floor. */
  sendersRejected?: number;
  /**
   * Window this job resolved at its first invocation, as an ISO string, plus whether it
   * ignored the watermark. Frozen into the job rather than recomputed per invocation: a
   * continuation that re-derived "24 months ago" would use a slightly different boundary
   * than the pages already walked, leaving a seam of unread mail.
   */
  scanAfter?: string;
  scanIsFull?: boolean;
  /** Recruiting cycle mode requested for the scan. */
  cycle?: "current" | "july" | "august" | "january";
  /**
   * Job start, used to advance the watermark on completion. Deliberately the start and not
   * the finish — mail that arrived mid-scan was never in this job's result set.
   */
  scanStartedAt?: string;

  // --- Google Drive import ---
  docsRead?: number;
  /** Docs skipped because the same text was already saved from an earlier import. */
  docsAlreadyImported?: number;
  /**
   * Past-due commitments worth a look (see `drive-reminder-rules.ts`). Shown in the import's
   * detail sheet; nothing is written for one unless the person makes it a reminder.
   */
  flaggedCommitments?: {
    id: string;
    key: string;
    title: string;
    personName: string | null;
    contactId: string | null;
    dueDateIso: string;
    sourceExcerpt: string;
    actionKind: ReminderActionKind;
    docName: string;
  }[];

  /** Wall-clock milliseconds across every invocation of this job. */
  durationMs?: number;
  /** SQL statements issued across every invocation. The cost this work exists to bound. */
  statements?: number;
  /**
   * Why this import stopped, as one of `ImportFailureCode` in `src/lib/import-errors.ts`.
   *
   * Classified where the error was thrown, from the error *instance* — a `ReauthRequiredError`
   * or a Postgres `code` — which the stored message has already thrown away. The renderers
   * fall back to classifying `error_message` when this is absent, so every row written before
   * this existed still reads properly and no backfill is needed.
   *
   * Lives in `stats` rather than a column of its own precisely because it needs no DDL and no
   * SCHEMA_VERSION bump.
   */
  errorCode?: string;

  /**
   * The moment this job made its last write, frozen by the engine when it marks the import
   * `completed` or `failed`. Undo reads it to tell the interactions this import wrote from
   * the ones that arrived after it; `updated_at` cannot stand in, because an admin retry
   * bumps that long after the run. Absent on imports written before this field existed, and
   * undo falls back to `updated_at` for those. See `lib/imports/import-undo.ts`.
   */
  runEndedAt?: string;

  /** Set when an import was undone: when, and what went. See `lib/imports/import-undo.ts`. */
  undoneAt?: string;
  undoneRemoved?: number;
  undoneKept?: number;
};

export const imports = pgTable("imports", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id").notNull(),
  importType: text("import_type").notNull(),
  fileName: text("file_name"),
  status: text("status").default("pending").notNull(),
  totalRows: integer("total_rows"),
  rowsProcessed: integer("rows_processed").default(0),
  contactsCreated: integer("contacts_created").default(0),
  contactsUpdated: integer("contacts_updated").default(0),
  duplicatesFound: integer("duplicates_found").default(0),
  errorMessage: text("error_message"),
  /**
   * How many times the stalled-import backstop has resumed this job. Self-continuations
   * do not count — only the cron picking up a job that went quiet. Past 3 the job is
   * marked failed with a message rather than retried forever (see src/lib/import-stall.ts).
   */
  stallResumes: integer("stall_resumes").default(0).notNull(),
  stats: jsonb("stats").$type<ImportStats>().default({}),
  /**
   * Set once `revertImport` has run. Non-null is the whole "this import has been undone"
   * flag: the history row renders as reverted, and a second revert is refused rather than
   * re-running against rows whose contacts are already gone.
   *
   * Deliberately not a `status` value. `status` describes how the *job* ended (done,
   * failed, cancelled) and the stall backstop, the resume path and the progress UI all
   * branch on it; a reverted import is still a job that completed, and overloading the
   * column would have every one of those readers treat an unknown status as a stall.
   */
  revertedAt: timestamp("reverted_at", { withTimezone: true }),
  /** What the revert actually managed to undo — see `ImportRevertStats`. */
  revertStats: jsonb("revert_stats").$type<ImportRevertStats>(),
  /**
   * The runner that currently owns this job, and until when. `runImportJob` claims the row
   * before it touches a chunk and renews the lease per chunk; a second runner (the stall
   * backstop, an admin retry, a duplicate continuation kick) finds a live lease and leaves.
   * Without this, two invocations re-claimed the same `processing` rows and every name-only
   * row was created twice (audit H-04). Same shape as `capture_jobs.claim_token`.
   */
  claimToken: text("claim_token"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * The outcome of a revert, recorded because a revert is never unconditionally total and the
 * user has to be told what it left behind.
 *
 * `contactsKept` and `mergesKept` are the honest half: a contact the user has edited since
 * the import is NOT deleted and a merge they have edited over is NOT rolled back, because
 * undoing the import must not destroy work done after it — which is the entire defect class
 * the revert exists to serve in the first place.
 */
export type ImportRevertStats = {
  /** Contacts the import created and the revert deleted. */
  contactsDeleted?: number;
  /** Contacts the import created that were edited afterwards, so they were left in place. */
  contactsKept?: number;
  /** Contacts the import merged into, restored to their pre-import column values. */
  mergesReverted?: number;
  /** Merged-into contacts edited after the import, left exactly as they are. */
  mergesKept?: number;
  /** Interactions the import inserted and the revert deleted. */
  interactionsDeleted?: number;
  /** Reminders the import inserted and the revert deleted. */
  remindersDeleted?: number;
  /**
   * Rows written before the `outcome` column existed (schema v34). Their contact id is
   * known but not whether the import created that person or folded into someone who was
   * already there, so they are counted and skipped — deleting a merged-into contact is
   * exactly the harm this feature exists to avoid.
   */
  rowsUnknown?: number;
};

/** One row of a LinkedIn connections CSV. Rows written before the payload became a
 *  union carry no `kind`, so it stays optional and absence means LinkedIn. */
export type LinkedInImportRowPayload = {
  kind?: "linkedin_connection";
  index: number;
  firstName: string;
  lastName: string;
  url?: string;
  email?: string;
  company?: string;
  position?: string;
  connectedOn?: string;
};

/**
 * One candidate sender from a Gmail recruiter scan — the unit of work is the *sender*,
 * not the message, because classification and summarization both need the whole
 * conversation with a person to say anything useful.
 */
export type GmailSenderRowPayload = {
  kind: "gmail_sender";
  email: string;
  name: string;
  firm: string | null;
  /** Capped at scan time; the classifier only reads the most recent few. */
  messageIds: string[];
};

/** One picked Google Doc or Slides deck in a Drive import. `contactIds` is written on success. */
export type DriveFileRowPayload = {
  kind: "drive_file";
  fileId: string;
  name: string;
  mimeType: string;
  /** ISO. Also the date anchor for the parse: "next Tuesday" means next from when it was written. */
  modifiedTime: string;
  /** Everyone the doc's save touched. The row's own `contact_id` holds only the first. */
  contactIds?: string[];
  /**
   * `hashSourceNote` of the exported text, written only when the row finishes (`done`). A
   * done row carrying it is the proof a later import uses to skip the unchanged doc.
   */
  sourceHash?: string;
  /**
   * How many runs have started reading this row. Bumped before the export; a row that has
   * been started twice without finishing is skipped rather than retried, so a doc that kills
   * the function can't loop forever.
   */
  attempts?: number;
  /** How many times Google's rate limit sent this row back to wait for a later run. */
  rateLimitHandoffs?: number;
};

/**
 * One candidate sender from an Outlook recruiter scan — mirrors `GmailSenderRowPayload`
 * exactly. The unit of work is the sender, not the message, for the same reason: the
 * classifier needs the whole conversation with a person, not one message in isolation.
 */
export type OutlookSenderRowPayload = {
  kind: "outlook_sender";
  email: string;
  name: string;
  firm: string | null;
  /** Capped at scan time; the classifier only reads the most recent few. */
  messageIds: string[];
};

/** One row of a Google People API contacts fetch, snapshotted for the engine to process. */
export type GoogleContactRowPayload = {
  kind: "google_contact";
  resourceName: string;
  fullName: string;
  firstName: string;
  lastName: string;
  company: string;
  title: string;
  email: string;
  phone: string;
  photoUrl: string;
};

/** One row of an Outlook/Microsoft Graph contacts fetch, snapshotted for the engine to
 *  process. No `photoUrl` — unlike Google People, the Graph contacts endpoint this import
 *  reads from doesn't carry a photo URL alongside the contact fields. */
export type OutlookContactRowPayload = {
  kind: "outlook_contact";
  id: string;
  fullName: string;
  firstName: string;
  lastName: string;
  company: string;
  title: string;
  email: string;
  phone: string;
};

/**
 * One contact from an uploaded address-book file — a vCard or a Google/Outlook contacts CSV —
 * already normalized by `parseContactsFile` (`src/lib/contacts-file.ts`), so this shape is the
 * same whichever of those formats it came from and the adapter never needs to know.
 *
 * No `photoUrl`, unlike Google: a vCard carries its photo inline as base64, and that is
 * stripped before upload rather than stored. `notes` is the card's NOTE (or the CSV's Notes
 * column) and is written on create only — see `contactsFileAdapter`.
 */
export type ContactsFileRowPayload = {
  kind: "contacts_file_contact";
  fullName: string;
  firstName: string;
  lastName: string;
  company: string;
  title: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  notes: string;
};

/**
 * One resolved conversation from a LinkedIn Messages export, snapshotted once at parse
 * time so the engine never re-parses the CSV or re-fetches contacts per conversation.
 * `messages[].id` is a hash of (conversationId, date, content) computed at parse time —
 * see `linkedInMessageExternalId` in `src/actions/imports.ts` — and is carried straight
 * through to `interactions.externalId`, which is the entire dedupe mechanism for a
 * re-imported CSV: `linkedinUrl: ""` marks a conversation with no resolvable LinkedIn
 * profile, which the adapter's `identity()` turns into a skipped row.
 */
export type LinkedInMessageThreadRowPayload = {
  kind: "linkedin_message_thread";
  conversationId: string;
  fullName: string;
  firstName: string;
  lastName: string;
  linkedinUrl: string;
  /**
   * `sentAt` is `null` — never a sentinel date — when the CSV's timestamp column could not
   * be parsed. It used to be written as `new Date(0).toISOString()`, which reads downstream
   * as a perfectly valid 1970-01-01: `messageDateRange` accepted it, so one unparseable
   * message pinned the contact's `first_interaction_at` to the epoch, and because
   * `bulkMergeContactsForUser` widens that column with `LEAST`, no later import could ever
   * pull it back. `null` is excluded from the range instead, which is what "we don't know
   * when this was sent" actually means.
   */
  /**
   * `direction` is optional, not merely nullable, and that distinction is load-bearing: these
   * payloads are persisted as JSONB in `import_job_rows`, so a job queued or stalled before
   * this field existed resumes through the current adapter with the key absent entirely. The
   * adapter must resolve that to null — never to a guess — so those rows read as "unknown"
   * rather than being permanently mislabelled by a deploy boundary.
   */
  messages: {
    id: string;
    body: string;
    sentAt: string | null;
    direction?: "in" | "out" | null;
  }[];
};

/**
 * One (calendar event, attendee) pair — the unit of work for a calendar import.
 *
 * Calendar ingest never creates contacts (`createsContacts: false` on the adapter): it only
 * annotates people already in the network, matching each attendee against the duplicate
 * index and logging a meeting where one matches. The adapter seam takes one identity per row
 * (`identity(payload): DuplicateProbe | null`), and a calendar event has N attendees — rather
 * than widen the seam to `identities(): DuplicateProbe[]` for this one consumer,
 * `confirmCalendarImport` explodes each windowed event into one job row per (event, attendee)
 * pair, organizer included. Progress therefore counts pairs, not events: a 100-event file
 * with 3 attendees each is 300 rows.
 *
 * `eventUid` plus the contact id the engine resolves is what keys `interactions.externalId`
 * (see `calendarMeetingExternalId` in `src/lib/import-adapters/calendar.ts`) — that pair, not
 * `eventUid` alone, is what keeps N attendees of the same event from colliding on the
 * `(user_id, external_id)` unique index.
 */
export type CalendarEventRowPayload = {
  kind: "calendar_event";
  eventUid: string;
  summary: string;
  description: string;
  location: string;
  start: string | null;
  end: string | null;
  attendeeName: string;
  attendeeEmail: string;
  /** Snapshotted once at ingest (from the confirm call's own option) so the per-row adapter
   *  functions don't need any job-level state beyond the payload. */
  createFollowUps: boolean;
};

export type ChatConversationRowPayload = {
  kind: "chat_conversation";
  source: "whatsapp" | "imessage";
  conversationKey: string;
  isGroup: boolean;
  title: string;
  participant: { key: string; displayName: string; phoneE164: string | null; email: string | null };
  /** Picked or auto-linked in the preview. Must name one of the user's contacts; re-verified by the engine. */
  resolvedContactId?: string | null;
  /** 1:1 → true. Group member → true only if the user ticked "add as contact". */
  createIfUnmatched: boolean;
  sessions: { startAt: string; endAt: string; messageCount: number; direction: "in" | "out" | null; transcript: string }[];
};

/**
 * One per-person note from a kept LinkedIn export (`import_type = 'linkedin_export'`): a
 * connection-request message, a note the user wrote in LinkedIn, or a recommendation. Matched
 * to someone already in Orbit and never creates anyone — see `linkedinSignalsAdapter`.
 */
export type LinkedInSignalRowPayload = {
  kind: "linkedin_signal";
  signal: "invitation_sent" | "invitation_received" | "note" | "recommendation_received" | "recommendation_given";
  /** Stable across re-uploads of the same export; the interaction's dedupe key. */
  externalKey: string;
  date: string | null;
  fullName: string;
  linkedinUrl: string | null;
  company: string | null;
  title: string | null;
  text: string;
};

export type ImportJobRowPayload =
  | LinkedInSignalRowPayload
  | LinkedInImportRowPayload
  | GmailSenderRowPayload
  | OutlookSenderRowPayload
  | GoogleContactRowPayload
  | OutlookContactRowPayload
  | ContactsFileRowPayload
  | LinkedInMessageThreadRowPayload
  | ChatConversationRowPayload
  | CalendarEventRowPayload
  | DriveFileRowPayload;

export function isGmailSenderRow(
  payload: ImportJobRowPayload
): payload is GmailSenderRowPayload {
  return payload.kind === "gmail_sender";
}

export function isDriveFileRow(payload: ImportJobRowPayload): payload is DriveFileRowPayload {
  return payload.kind === "drive_file";
}

export function isOutlookSenderRow(
  payload: ImportJobRowPayload
): payload is OutlookSenderRowPayload {
  return payload.kind === "outlook_sender";
}

export const importJobRows = pgTable(
  "import_job_rows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    importId: uuid("import_id")
      .notNull()
      .references(() => imports.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    rowIndex: integer("row_index").notNull(),
    payload: jsonb("payload").$type<ImportJobRowPayload>().notNull(),
    status: text("status").default("pending").notNull(),
    contactId: uuid("contact_id"),
    /**
     * Whether this row's `contactId` names someone the import CREATED or someone who was
     * already in the network and the import MERGED into. Both statuses are `done` and both
     * carry a contact id, so without this column the two are indistinguishable — and that
     * is precisely the distinction an undo turns on. Deleting a merged-into contact would
     * destroy a person the user had before the import ever ran.
     *
     * NULL on every row written before schema v34, and on rows that never reached a
     * contact (pending, skipped, failed). `revertImport` counts a NULL on a done row as
     * unknown and leaves that contact alone rather than guessing.
     */
    outcome: text("outcome").$type<ImportRowOutcome>(),
    /**
     * For `outcome: "merged"` rows only: what the contact's merge-affected columns held
     * immediately BEFORE this import overwrote them. See `ImportRevertSnapshot`.
     */
    revertSnapshot: jsonb("revert_snapshot").$type<ImportRevertSnapshot>(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("import_job_rows_import_status_idx").on(t.importId, t.status),
  ]
);

/**
 * The raw files of a LinkedIn export, kept so Orbit can read them again when it learns a
 * new one. Hung off the export's own `imports` row (`import_type = 'linkedin_export'`), so
 * deleting that row, or the account, takes them with it.
 *
 * Only the latest export's files are kept: saving a new export drops the old one's. Files
 * LinkedIn includes that Orbit has no business holding (receipts, ID verification, the
 * sign-up IP) never leave the browser — see `linkedInExportRole`.
 *
 * `gz` is the file gzipped in the browser, base64 — text rather than bytea so the Neon
 * HTTP driver and PGlite hand back the same thing. A whole export is ~300 KB this way.
 */
export const importFiles = pgTable(
  "import_files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    importId: uuid("import_id")
      .notNull()
      .references(() => imports.id, { onDelete: "cascade" }),
    /** Path inside the export, e.g. `Connections.csv` or `Jobs/Saved Jobs.csv`. */
    path: text("path").notNull(),
    /** Uncompressed size. */
    byteSize: integer("byte_size").notNull(),
    /** `parsed`: Orbit reads it. `stored`: kept, not read (yet). */
    role: text("role").$type<"parsed" | "stored">().notNull(),
    gz: text("gz").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("import_files_user_idx").on(t.userId),
    uniqueIndex("import_files_import_path_uidx").on(t.importId, t.path),
  ]
);

/** What an import did with a row: made a new person, or folded into an existing one. */
export type ImportRowOutcome = "created" | "merged";

/**
 * The pre-merge value of every column `bulkMergeContactsForUser` can write, plus the stamp
 * that says whether restoring them is still safe.
 *
 * Exactly the sixteen columns in that function's `SET` clause and no others — a snapshot
 * wider than the write would restore fields the import never touched, which is its own kind
 * of data loss. Keep the two in step: a column added to the merge must be added here, or a
 * revert will silently leave that column at its imported value.
 *
 * `mergedAt` is the `updated_at` the merge itself stamped. At revert time it is compared
 * against the contact's current `updated_at`: if they differ, someone has edited this person
 * since the import, and the snapshot is NOT applied. An undo that overwrites work done after
 * the thing being undone is not an undo.
 */
export type ImportRevertSnapshot = {
  mergedAt: string;
  company: string | null;
  companyId: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
  /** Absent on snapshots taken before schema 157. */
  profileImageSource?: string | null;
  source: string | null;
  howMet: string | null;
  metContext: string | null;
  dateMet: string | null;
  firstInteractionAt: string | null;
  lastInteractionAt: string | null;
  /** The sourced fields merges may fill since schema 240. Absent on older snapshots = leave alone. */
  location?: string | null;
  school?: string | null;
  xHandle?: string | null;
  website?: string | null;
  industry?: string | null;
  fieldSources?: FieldSources | null;
};

export const calendarSubscriptions = pgTable(
  "calendar_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    label: text("label").default("Calendar"),
    icsUrl: text("ics_url").notNull(),
    selfEmail: text("self_email"),
    enabled: integer("enabled").default(1).notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastSyncStatus: text("last_sync_status"),
    lastSyncError: text("last_sync_error"),
    lastSyncStats: jsonb("last_sync_stats").$type<{
      scanned?: number;
      matched?: number;
      created?: number;
      updated?: number;
      contactsCreated?: number;
      skipped?: number;
    }>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("calendar_subscriptions_user_idx").on(t.userId)]
);

export const aiSuggestions = pgTable(
  "ai_suggestions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    suggestionType: text("suggestion_type").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    relatedContactIds: jsonb("related_contact_ids").$type<string[]>().default([]),
    confidenceScore: integer("confidence_score"),
    status: text("status").default("pending").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ai_suggestions_user_idx").on(t.userId, t.status)]
);

/**
 * Radar's ranked recommendations: at most one live row per (user, contact, kind).
 *
 * Written only by the per-user run (`src/lib/radar/run.ts`) and by the person's own clicks.
 * `reasons` and `evidence` are what the deterministic scorer produced; `ai_note` is the
 * optional one-line why, kept while `inputs_hash` is unchanged. Terminal rows (accepted,
 * dismissed, expired) are history for suppression and are pruned after 90 days.
 */
export const recommendations = pgTable(
  "recommendations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<RecommendationKind>().notNull(),
    score: integer("score").notNull(),
    bucket: text("bucket").$type<RecommendationBucket>().notNull(),
    reasons: jsonb("reasons").$type<RadarReason[]>().default([]).notNull(),
    evidence: jsonb("evidence").$type<RadarEvidence[]>().default([]).notNull(),
    status: text("status").$type<RecommendationStatus>().default("pending").notNull(),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    runId: uuid("run_id"),
    inputsHash: text("inputs_hash").notNull(),
    /** Hash of the fenced dossier + goals sent to `radar.analyst`, preventing stale async batch writes. */
    dossierHash: text("dossier_hash"),
    aiNote: jsonb("ai_note").$type<RadarAiNote>(),
    /** The scorer's own number, before learning and the rerank moved it to `score`. */
    baseScore: integer("base_score"),
    /** What the bounded AI rerank added or took away (±15), and its one-line angle. */
    aiDelta: integer("ai_delta"),
    aiAngle: text("ai_angle"),
    /** A message written ahead of time for a Today card (`RadarDraft`). */
    draft: jsonb("draft").$type<RadarDraft>(),
    /** What autopilot scheduled for this card, so Undo can reverse exactly that. */
    autopilot: jsonb("autopilot").$type<RadarAutopilotAction>(),
    /** A suggested calendar invite, prepared ahead of time so the user can send/confirm in 1 click. */
    suggestedCalendarInvite: jsonb("suggested_calendar_invite").$type<RadarCalendarInvite>(),
    /** Second contact for Connect / double-opt-in intro plays. */
    secondaryContactId: uuid("secondary_contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** Play execution pattern & multi-step state (e.g. double-opt-in intro progress). */
    playType: text("play_type").$type<RadarPlayType>(),
    playState: jsonb("play_state").$type<RadarPlayState>(),
    /** Reactive pinning deadline once the user has seen or started acting on a card. */
    pinnedUntil: timestamp("pinned_until", { withTimezone: true }),
    /** Impressions: stamped when the card is rendered on /radar or in the briefing. */
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    seenCount: integer("seen_count").default(0).notNull(),
    /** When the person acted on it, and when a conversation followed an accept (≤ 14 days). */
    actedAt: timestamp("acted_at", { withTimezone: true }),
    outcomeAt: timestamp("outcome_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    // v2 of the live index: `auto_applied` is live too. Renamed rather than altered, so a
    // database that already has the v1 index (predicate without it) builds the new one.
    uniqueIndex("recommendations_live_v2_uidx")
      .on(t.userId, t.contactId, t.kind)
      .where(sql`${t.status} in ('pending', 'snoozed', 'auto_applied')`),
    index("recommendations_user_status_score_idx").on(t.userId, t.status, t.score.desc()),
  ]
);

/**
 * One row per Radar run for one account: when, why it ran, and what it wrote. The page's
 * "Updated 6h ago" stamp and the operator's view of the nightly pass both read it. No FK:
 * it outlives nothing, and the account purge deletes it explicitly.
 */
export const radarRuns = pgTable(
  "radar_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    trigger: text("trigger").$type<RadarRunTrigger>().notNull(),
    status: text("status").$type<RadarRunStatus>().default("running").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    stats: jsonb("stats").$type<Record<string, number | boolean | string>>().default({}).notNull(),
    error: text("error"),
    /** Where a running run is: the stage's label, 0-100 (monotonic), and "3 of 5" when the stage counts. */
    stage: text("stage"),
    progress: integer("progress").default(0).notNull(),
    detail: text("detail"),
  },
  (t) => [index("radar_runs_user_started_idx").on(t.userId, t.startedAt.desc())]
);

/**
 * What a person did with a recommendation. The next run reads it so a dismissal sticks and
 * "not for this person" is permanent. `kind` null means every kind for that contact.
 */
export const recommendationFeedback = pgTable(
  "recommendation_feedback",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    recommendationId: uuid("recommendation_id"),
    kind: text("kind").$type<RecommendationKind>(),
    action: text("action").$type<RadarFeedbackAction>().notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("recommendation_feedback_user_contact_idx").on(
      t.userId,
      t.contactId,
      t.createdAt.desc()
    ),
  ]
);

/**
 * Dated facts about one contact from outside Orbit's own tables: a headline about their
 * company, a public post, one the extension saved. (Job moves have their own log,
 * `contact_career_moves`.) Written by the producers in `src/lib/radar/signals/`,
 * read by the per-user run, deduplicated per account by `dedupe_hash` so the same fact seen
 * twice is one row. `payload` is sanitized, length-capped third-party text.
 */
export const contactSignals = pgTable(
  "contact_signals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ContactSignalKind>().notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    source: text("source").notNull(),
    /** The global news item behind a `company_news` signal. No FK: items are pruned. */
    externalItemId: uuid("external_item_id"),
    payload: jsonb("payload").$type<ContactSignalPayload>().default({}).notNull(),
    dedupeHash: text("dedupe_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("contact_signals_dedupe_uidx").on(t.userId, t.dedupeHash),
    index("contact_signals_user_occurred_idx").on(t.userId, t.occurredAt.desc()),
  ]
);

export type AudienceFilters = {
  titles?: string[];
  locations?: string[];
  industries?: string[];
  keywords?: string;
  seniorities?: string[];
  organizationNames?: string[];
  organizationDomains?: string[];
};

export type OutreachSequenceStep = {
  delayDays: number;
  intent?: string;
};

export type CampaignBackgroundJob = {
  status: "idle" | "running" | "completed" | "failed";
  phase?: "news_scan" | "people_discovery" | "drafting" | "followups" | "completed";
  startedAt?: string;
  completedAt?: string;
  prospectsAdded?: number;
  followUpsGenerated?: number;
  message?: string;
  error?: string;
};

export const outreachCampaigns = pgTable(
  "outreach_campaigns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    status: text("status").default("draft").notNull(),
    audienceQuery: text("audience_query"),
    audienceFilters: jsonb("audience_filters").$type<AudienceFilters>().default({}),
    messageIntent: text("message_intent"),
    replyCta: text("reply_cta"),
    tone: text("tone").default("professional"),
    defaultChannel: text("default_channel").default("email"),
    sequenceSteps: jsonb("sequence_steps")
      .$type<OutreachSequenceStep[]>()
      .default([]),
    lastSearchSource: text("last_search_source"),
    backgroundJob: jsonb("background_job").$type<CampaignBackgroundJob | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("outreach_campaigns_user_idx").on(t.userId, t.status)]
);

export const outreachProspects = pgTable(
  "outreach_prospects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => outreachCampaigns.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    fullName: text("full_name").notNull(),
    title: text("title"),
    company: text("company"),
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    location: text("location"),
    enrichment: jsonb("enrichment").$type<Record<string, unknown>>().default({}),
    status: text("status").default("suggested").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("outreach_prospects_campaign_idx").on(t.campaignId),
    uniqueIndex("outreach_prospects_campaign_external_uidx").on(
      t.campaignId,
      t.externalId
    ),
  ]
);

export const outreachMessages = pgTable(
  "outreach_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    prospectId: uuid("prospect_id")
      .notNull()
      .references(() => outreachProspects.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    subject: text("subject"),
    body: text("body").notNull().default(""),
    status: text("status").default("draft").notNull(),
    stepIndex: integer("step_index").default(0).notNull(),
    parentMessageId: uuid("parent_message_id"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    outcome: text("outcome"),
    outcomeNotes: text("outcome_notes"),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    lastActionAt: timestamp("last_action_at", { withTimezone: true }),
    errorMessage: text("error_message"),
    /** Resend's email id for an email send (Twilio's SID for SMS). The Resend webhook matches on it. */
    deliveryId: text("delivery_id"),
    /**
     * The sent email's RFC Message-ID when Orbit knows it (it sets its own for Gmail sends), and
     * Gmail's thread id: a sequence's later steps reply to them so they land in the same thread.
     * A Resend send keeps neither here; the follow-up asks Resend for it by `deliveryId`.
     */
    rfcMessageId: text("rfc_message_id"),
    /** The body as Orbit drafted it, before any edit: a send compares against it (`draft_edits`). */
    aiBody: text("ai_body"),
    providerThreadId: text("provider_thread_id"),
    /**
     * Resend engagement for an email sent on Orbit's Resend account, from the webhook
     * (`email.delivered` / `email.opened` / `email.clicked`). First timestamp wins; NULL means
     * not (yet) seen, or the account's own Resend key sent it (its webhooks never reach Orbit).
     */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Partial (delivery_id IS NOT NULL) in the DDL: the Resend webhook's lookup.
    index("outreach_messages_delivery_idx").on(t.deliveryId),
    index("outreach_messages_prospect_idx").on(t.prospectId),
    index("outreach_messages_status_idx").on(t.status),
    index("outreach_messages_outcome_idx").on(t.outcome),
    index("outreach_messages_scheduled_idx").on(t.scheduledFor),
  ]
);

/**
 * The user's own writing, cut into passages that can be retrieved on their own.
 *
 * Why a table of its own rather than more `source_type` rows in `contact_embeddings`: the
 * semantic arm there selects `contact_id ... order by distance` with a 4x overscan and keeps
 * the best row per contact, so several rows per contact would spend that overscan on
 * duplicates of one person and move a recall floor that is currently measured and passing.
 * And `contact_embeddings.contact_id` is NOT NULL, while a passage may name four people or
 * none.
 *
 * The same warning as `contactEmbeddings` applies to `embedding_vector`: it is created and
 * indexed at runtime by `migratePgvector`, is deliberately absent from this declaration, and
 * a schema-diffing tool (`drizzle-kit push`, since removed) would drop it. Migrations here are
 * hand-written SQL on purpose.
 */
export const memoryChunks = pgTable(
  "memory_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    sourceKind: text("source_kind").$type<MemorySourceKind>().notNull(),
    sourceId: uuid("source_id").notNull(),
    /** The passage's primary subject. Null when nobody has been resolved from it yet. */
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    /** Everyone named in it, including mentions — what makes a dinner note findable from any guest. */
    contactIds: uuid("contact_ids").array().notNull().default(sql`'{}'`),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    chunkIndex: integer("chunk_index").default(0).notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    /**
     * md5 of the source this chunk set was built from — the same value on every chunk of one
     * source. The sweep claims an interaction that has no chunk carrying the hash of its
     * CURRENT text, which covers "never indexed" and "indexed, then edited" in one predicate.
     * Nullable because v79 rows predate it; they read as stale once and are re-chunked.
     */
    sourceHash: text("source_hash"),
    /**
     * The hash that was embedded, which is the staleness predicate: a chunk is pending when
     * `embedded_hash IS DISTINCT FROM content_hash`. Per chunk, so editing paragraph three
     * of a note does not re-embed paragraphs one and two, and so it never contends with the
     * contact-grained `contacts.embedding_stale_at` that five writers already stamp.
     */
    embeddedHash: text("embedded_hash"),
    embedding: jsonb("embedding").$type<number[]>(),
    /**
     * The embedding model that produced `embedding`, e.g. "text-embedding-3-small". Vectors
     * from two models are not comparable, and nothing else records which one a row holds, so
     * a backend switch used to leave old-space vectors silently queryable. NULL on rows that
     * predate this column, which read as "unknown, re-embed".
     */
    embeddingModel: text("embedding_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("memory_chunks_source_uidx").on(t.userId, t.sourceKind, t.sourceId, t.chunkIndex),
    index("memory_chunks_user_date_idx").on(t.userId, t.occurredAt),
  ]
);

export type MemoryChunk = typeof memoryChunks.$inferSelect;

export const contactEmbeddings = pgTable(
  "contact_embeddings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id"),
    embedding: jsonb("embedding").$type<number[]>().notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash"),
    /** The model that produced `embedding`; see `memoryChunks.embeddingModel`. NULL = unknown. */
    embeddingModel: text("embedding_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("embeddings_user_idx").on(t.userId),
    index("embeddings_contact_idx").on(t.contactId),
    /**
     * Mirrors the hand-written `CREATE UNIQUE INDEX` in `src/db/index.ts` (both the PGlite
     * migration body and the Neon `alters` list) and in
     * `scripts/migrate-embedding-stale.ts`. All four must agree on name AND column list.
     *
     * Nothing at runtime reads this declaration — Orbit's migrations are hand-written SQL,
     * deliberately, because a schema-diffing tool (`drizzle-kit push`, since
     * removed) drops the runtime-managed `embedding_vector` column. A stale declaration here
     * would be a loaded gun if such a tool were ever reintroduced: it would recreate whatever
     * this says against whatever `DATABASE_URL` resolves to.
     *
     * `source_id` is in the key because that is the real uniqueness contract.
     * `upsertContactEmbedding` (`src/lib/search.ts`) keys its existence check on all four
     * columns, and `calendar-sync.ts` writes one `"meeting"` row per meeting with a
     * distinct `source_id`. Dropping it makes the migration's dedupe delete every meeting
     * embedding but the newest per contact, and makes each later meeting write raise a
     * unique violation that `upsertContactEmbedding`'s blanket `catch {}` swallows.
     * `source_id` is nullable and Postgres indexes NULLs as distinct, so rows written
     * without one stay unconstrained — matching the writer, which skips its existence
     * check when no `source_id` is supplied.
     */
    uniqueIndex("embeddings_user_contact_source_id_uidx").on(
      t.userId,
      t.contactId,
      t.sourceType,
      t.sourceId
    ),
  ]
);

/**
 * Rows the embedding provider refused on their own, after the backfill bisected a failing
 * batch down to a single text.
 *
 * Without a mark, one poison row fails its 200-row batch on every hourly pass forever and
 * holds 199 healthy rows hostage with it. A profile row is also un-flagged
 * (`contacts.embedding_stale_at = NULL`), so an edit re-stamps it and it gets another try; a
 * meeting has no flag, so `PENDING_MEETINGS` in `embedding-backfill.ts` excludes anything
 * listed here. `failed_at` is the last failure; `error_kind` is `classifyAiError`'s token.
 * Purged with the `insights` category.
 */
export const embeddingFailures = pgTable(
  "embedding_failures",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    sourceType: text("source_type").$type<"profile" | "meeting" | "memory_chunk">().notNull(),
    sourceId: text("source_id").notNull(),
    errorKind: text("error_kind"),
    failedAt: timestamp("failed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("embedding_failures_source_uidx").on(t.userId, t.sourceType, t.sourceId),
  ]
);

export type RecruiterLinkStatus =
  | "planned"
  | "contacted"
  | "active"
  | "archived";

export type RecruiterLinkSource = "manual" | "gmail" | "outlook" | "chat";

/** Crowdsourced canonical recruiter profile (global, not user-scoped). */
export const recruiters = pgTable(
  "recruiters",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    fullName: text("full_name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    firm: text("firm"),
    firmNormalized: text("firm_normalized"),
    specialty: jsonb("specialty").$type<string[]>().default([]),
    email: text("email"),
    emailNormalized: text("email_normalized"),
    linkedinUrl: text("linkedin_url"),
    phone: text("phone"),
    /**
     * Who created this canonical row. Backfilled from the earliest link written within 120
     * seconds of the row (Phase 0's `CREATOR_LINK_WINDOW_SECONDS`); null means the creator could not be determined (legacy rows).
     * `rederiveSharedRecruiterPii` treats a non-null creator as "every shared contact field
     * must be vouched for by a pooled link". Set to `deleted-account` when the creator's data
     * is purged, so the strict rule keeps applying.
     */
    createdByUserId: text("created_by_user_id"),
    avgRating: integer("avg_rating").default(0).notNull(),
    ratingCount: integer("rating_count").default(0).notNull(),
    logCount: integer("log_count").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("recruiters_name_idx").on(t.nameNormalized),
    index("recruiters_firm_idx").on(t.firmNormalized),
    index("recruiters_email_idx").on(t.emailNormalized),
    index("recruiters_rating_idx").on(t.avgRating, t.logCount),
  ]
);

/** Personal relationship to a shared recruiter — unlocks PII for this user. */
export const userRecruiterLinks = pgTable(
  "user_recruiter_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    recruiterId: uuid("recruiter_id")
      .notNull()
      .references(() => recruiters.id, { onDelete: "cascade" }),
    status: text("status")
      .$type<RecruiterLinkStatus>()
      .default("planned")
      .notNull(),
    personalRating: integer("personal_rating"),
    notes: text("notes"),
    source: text("source")
      .$type<RecruiterLinkSource>()
      .default("manual")
      .notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    /**
     * Per-recruiter exception to the global `user_settings.recruiter_sharing` opt-in.
     * Only consulted when the global toggle is on, so the default of 1 is inert until
     * the user opts in — it can never widen visibility on its own.
     */
    sharedToPool: integer("shared_to_pool").default(1).notNull(),
    /**
     * Private-to-the-owner summary of this relationship, written by the Gmail scan.
     * Deliberately on the link and never on `recruiters`: the canonical row is shared,
     * and a summary distilled from someone's inbox carries salary talk, rejections, and
     * other detail that must never reach the pool. `toPublicRecruiter` never emits it.
     */
    aiSummary: text("ai_summary"),
    companiesMentioned: jsonb("companies_mentioned").$type<string[]>().default([]),
    rolesDiscussed: jsonb("roles_discussed").$type<string[]>().default([]),
    /** Specific role being interviewed for, extracted from recruiter threads or manually logged. */
    roleInterviewingFor: text("role_interviewing_for"),
    firstEmailAt: timestamp("first_email_at", { withTimezone: true }),
    lastEmailAt: timestamp("last_email_at", { withTimezone: true }),
    emailCount: integer("email_count").default(0).notNull(),
    /** Most recent Gmail thread with this recruiter, so replies thread correctly. */
    gmailThreadId: text("gmail_thread_id"),
    /**
     * This user's own contact details for the recruiter. Contact details live HERE, per link:
     * the canonical `recruiters` row carries only what sharing users contributed to the pool.
     * `toPublicRecruiter` reads these first, then pooled values (audit A8).
     */
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("user_recruiter_links_user_idx").on(t.userId),
    index("user_recruiter_links_recruiter_idx").on(t.recruiterId),
    uniqueIndex("user_recruiter_links_user_recruiter_uidx").on(
      t.userId,
      t.recruiterId
    ),
  ]
);

export type RecruiterMessageIntent =
  | "set_up_chat"
  | "route_to_person"
  | "upcoming_drops"
  | "interview_resources";

export type RecruiterMessageStatus = "draft" | "queued" | "sent" | "failed";

/**
 * An outbound email to a recruiter, drafted by the LLM and sent through the user's own
 * Gmail. Rows persist after sending: they are the send-rate ledger the daily cap counts,
 * and the record of what was actually said.
 */
export const recruiterMessages = pgTable(
  "recruiter_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    recruiterId: uuid("recruiter_id")
      .notNull()
      .references(() => recruiters.id, { onDelete: "cascade" }),
    intent: text("intent").$type<RecruiterMessageIntent>().notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status")
      .$type<RecruiterMessageStatus>()
      .default("draft")
      .notNull(),
    gmailMessageId: text("gmail_message_id"),
    gmailThreadId: text("gmail_thread_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("recruiter_messages_user_idx").on(t.userId, t.status),
    index("recruiter_messages_recruiter_idx").on(t.recruiterId),
    // Backs the daily send cap, which counts this user's sends since midnight.
    index("recruiter_messages_sent_idx").on(t.userId, t.sentAt),
  ]
);

/**
 * Tracks credit-based contact reveals for shared community recruiters.
 * When unlocked, contact details (email, LinkedIn) remain permanently viewable by this user.
 */
export const recruiterContactUnlocks = pgTable(
  "recruiter_contact_unlocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    recruiterId: uuid("recruiter_id")
      .notNull()
      .references(() => recruiters.id, { onDelete: "cascade" }),
    costCredits: integer("cost_credits").default(1).notNull(),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("recruiter_contact_unlocks_user_idx").on(t.userId),
    index("recruiter_contact_unlocks_recruiter_idx").on(t.recruiterId),
    uniqueIndex("recruiter_contact_unlocks_user_recruiter_uidx").on(
      t.userId,
      t.recruiterId
    ),
  ]
);

/**
 * Where a provider's incremental sync left off. Opaque and provider-shaped, keyed by
 * resource so one column serves every resource a provider exposes — Google Calendar's
 * `syncToken`/`pageToken` today, Gmail's `historyId` and Graph's `deltaLink` later,
 * without another migration.
 *
 * `pageToken` is stored alongside `syncToken` on purpose: Google only returns
 * `nextSyncToken` on the FINAL page of a run, so a run stopped mid-chain by the time
 * budget must resume from the page it reached or it would lose every event before it.
 */
export type CalendarSyncCursor = {
  syncToken?: string | null;
  pageToken?: string | null;
  windowStart?: string | null;
  windowEnd?: string | null;
};

/**
 * Where an event provider's listing left off.
 *
 * Both Luma and Eventbrite paginate with an opaque forward cursor, so one shape covers
 * them. `syncedThrough` is the high-water mark of event start times already ingested: a
 * finished pass clears `cursor` and advances it, and the next pass asks only for events
 * after it rather than replaying the whole calendar.
 */
export type EventProviderSyncCursor = {
  cursor?: string | null;
  syncedThrough?: string | null;
  /**
   * The mailbox scan's own position: how far back has been covered, and Gmail's page token
   * mid-listing.
   *
   * It lives here rather than on `gmail_connections.sync_cursor` because that column belongs
   * to the calendar sync, which writes `{ calendar }` over the whole jsonb on every run — a
   * second consumer there would have its position silently erased twice an hour.
   */
  gmail?: { after?: number; pageToken?: string | null } | null;
};

/**
 * A connector's incremental cursor. Deliberately open: a DAV connector stores a ctag, a
 * Graph connector a delta link, a CRM an updated-since timestamp. One jsonb column beats a
 * column per provider, and the shape is the connector's business.
 */
export type ConnectorSyncCursor = {
  /** Opaque provider cursor: delta link, page token, sync token. */
  cursor?: string | null;
  /** DAV collection tag, for connectors that poll a collection. */
  ctag?: string | null;
  /** High-water mark for `updated_since`-style APIs. */
  syncedThrough?: string | null;
  /**
   * The OAuth client id a dynamically registered client was issued (Granola's MCP). Public,
   * not a secret — but a refresh is refused without the client that obtained the token.
   */
  clientId?: string | null;
  /** Granola: sync only notes in these folders. Absent or empty means every note. */
  folderIds?: string[] | null;
  /** Granola: notes still being written when last seen (no summary yet), re-fetched each pass until they close. */
  deferredIds?: string[] | null;
  /** Notion: the workspace this grant belongs to, and the people database being synced. */
  notion?: NotionCursor | null;
};

/** The `PersonRecord` fields a Notion database column can fill. */
export type NotionPersonField =
  | "fullName"
  | "email"
  | "phone"
  | "linkedinUrl"
  | "company"
  | "title"
  | "location"
  | "notes";

export type NotionCursor = {
  workspaceId: string | null;
  workspaceName: string | null;
  workspaceIcon: string | null;
  /** The people database (a Notion data source) synced into contacts; null means none chosen. */
  dataSourceId?: string | null;
  dataSourceTitle?: string | null;
  /** Field → Notion property id (ids survive a column rename). */
  mapping?: Partial<Record<NotionPersonField, string>> | null;
};

export type ProviderSyncCursor = {
  /** Explicitly nullable, not merely optional: "no cursor yet" and "cursor deliberately
   *  cleared after a 410" are the same state, and callers pass it around as `| null`. */
  calendar?: CalendarSyncCursor | null;
  /**
   * Google Contacts' delta position. Safe to keep beside `calendar` ONLY because the Google
   * lane now writes this whole object once per run (see `syncGoogleConnection`) instead of
   * each capability overwriting the jsonb with its own single key — which is the erasure the
   * Gmail-scan comment above describes, and the reason that cursor had to live elsewhere.
   */
  contacts?: {
    syncToken?: string | null;
    pageToken?: string | null;
    /** Microsoft only: when the read in progress began, so its watermark survives resumed runs. */
    readStartedAt?: string | null;
    /**
     * People the plan's contact cap held back. Kept here, on the cursor that already exists,
     * so surfacing "N more waiting" needs no new column and no schema version. A sync that
     * finds room again (`headroom` above zero) re-reads the whole book and resets this.
     */
    blockedByPlan?: number | null;
  } | null;
  /** Google: when the contacts lane last finished a pass, for the Google page's "synced X ago". */
  contactsSyncedAt?: string | null;
  /**
   * Google: when the Email activity pass last STARTED and finished cleanly. Its own key because
   * `last_synced_at` is stamped by the calendar/contacts lane before the mailbox pass runs, so
   * reading it there made every pass search for mail newer than "right now" and find none.
   */
  mailboxSyncedAt?: string | null;
  /**
   * Google: an Email activity pass that ran out of pages part-way. `mailboxSyncedAt` waits until
   * the last page is read, or the mail on the unread ones would never be looked at.
   */
  mailboxPage?: { since: string; startedAt: string; pageToken: string } | null;
  /** Same nullability rule as `calendar` above — a cleared cursor is a real state. */
  luma?: EventProviderSyncCursor | null;
  eventbrite?: EventProviderSyncCursor | null;
};

/**
 * Continuous-sync bookkeeping, shared byte-for-byte by every provider connection table.
 *
 * A function rather than a shared object because each `pgTable` needs its own column
 * builder instances — reusing one object across two tables aliases them.
 *
 * Deliberately NOT folded into the existing `status` column. That one is about *consent*
 * and has exactly two values on purpose (see its comment below); `admin-system.ts` counts
 * `status <> 'active'` as "needs reauth", so a transient `'syncing'` there would report
 * every actively-syncing connection as broken. `syncStatus` is about a *run*. The two are
 * orthogonal and must stay separate.
 */
function syncStateColumns() {
  return {
    /** Provider-shaped incremental cursor. Null until the first successful sync. */
    syncCursor: jsonb("sync_cursor").$type<ProviderSyncCursor>(),
    /**
     * When this connection next becomes eligible for a sync run, or NULL for "not
     * scheduled" — never connected, disarmed after repeated failure, or awaiting reauth.
     * A floor, never a promise: the scheduler is driven by GitHub Actions, whose cron
     * routinely lags 5-30 minutes.
     */
    nextSyncAt: timestamp("next_sync_at", { withTimezone: true }),
    /**
     * `'paused'` is written only by `pauseSync` (Gmail/Outlook meetings switch, see
     * `provider-connections.ts`) — event provider connections never take that state. Plain
     * `text` with no CHECK constraint, so this widened union is a type-level fact only; it
     * needs no migration and no `SCHEMA_VERSION` bump.
     */
    syncStatus: text("sync_status").$type<"idle" | "syncing" | "error" | "paused">(),
    /**
     * Lease timestamp, set when a run claims this row. Load-bearing: without it
     * `syncStatus = 'syncing'` latches forever the first time an invocation is killed
     * mid-run, and the connection is never swept again. The claim predicate treats a
     * lease older than its term as reclaimable.
     */
    syncStartedAt: timestamp("sync_started_at", { withTimezone: true }),
    /** Last failure, truncated on write like every other error column here. */
    syncError: text("sync_error"),
    /** Consecutive failures: the backoff exponent and the give-up counter. */
    syncFailures: integer("sync_failures").notNull().default(0),
  };
}

/**
 * Per-user watermark for the Gmail recruiter scan.
 *
 * Separate from `gmail_connections` on purpose: disconnecting and reconnecting Gmail must
 * not silently reset the watermark and trigger a surprise full re-scan on the user's own
 * API key. The connection is a credential; this is scan history.
 */
export const recruiterScanState = pgTable(
  "recruiter_scan_state",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull().unique(),
    /**
     * Start of the next incremental window. Advanced only when a scan reaches `completed`,
     * so a job that fails or is cancelled half-way re-reads its window rather than skipping
     * the messages it never got to.
     */
    lastScanAt: timestamp("last_scan_at", { withTimezone: true }),
    lastFullScanAt: timestamp("last_full_scan_at", { withTimezone: true }),
    /**
     * Classifier generation that produced the cached verdicts. Bumping
     * `RECRUITER_PROMPT_VERSION` in code invalidates every cache entry — that is the
     * mechanism behind the manual "re-scan everything" action.
     */
    promptVersion: integer("prompt_version").default(1).notNull(),
    /** How far back a full scan reaches. User-adjustable; 24 months by default. */
    windowMonths: integer("window_months").default(24).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("recruiter_scan_state_user_idx").on(t.userId)]
);

/**
 * Cloud notes: one row per drive Orbit is watching for meeting notes. The row existing IS the
 * opt-in — created when the Drive/OneDrive read grant lands, deleted on disconnect. Keeps its
 * own change cursor: `gmail_connections.sync_cursor` belongs to calendar sync.
 */
export const cloudNoteSources = pgTable(
  "cloud_note_sources",
  {
    userId: text("user_id").notNull(),
    provider: text("provider").$type<"google" | "microsoft">().notNull(),
    /** Drive `changes` page token / Graph delta link. Null until the first pass. */
    cursor: text("cursor"),
    /** Set once the first pass has looked back 30 days; later finds are never `from_backfill`. */
    backfilledAt: timestamp("backfilled_at", { withTimezone: true }),
    nextScanAt: timestamp("next_scan_at", { withTimezone: true }).defaultNow().notNull(),
    /** The claim that stops two overlapping cron runs scanning one drive. */
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    lastScanAt: timestamp("last_scan_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.provider] }), index("cloud_note_sources_due_idx").on(t.nextScanAt)]
);

/**
 * Cloud notes: one row per doc found (or picked) in a drive. The dedupe, the notification
 * panel row and the review dialog all read this. `dismissed` never comes back.
 */
export const cloudNoteFiles = pgTable(
  "cloud_note_files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    provider: text("provider").$type<"google" | "microsoft">().notNull(),
    fileId: text("file_id").notNull(),
    name: text("name").notNull(),
    webUrl: text("web_url"),
    modifiedAt: timestamp("modified_at", { withTimezone: true }),
    status: text("status").$type<"found" | "queued" | "dismissed">().default("found").notNull(),
    /** Why it looked like notes — shown as the hint in the dialog and picker. */
    reason: text("reason"),
    detectedBy: text("detected_by").$type<"rules" | "decision" | "picked">().default("rules").notNull(),
    /** Found by the first look-back, not as a new doc: auto-extract never runs on these. */
    fromBackfill: integer("from_backfill").default(0).notNull(),
    captureJobId: uuid("capture_job_id"),
    /** Stamped once the toast has fired, so it fires once across devices. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("cloud_note_files_user_file_uidx").on(t.userId, t.provider, t.fileId),
    index("cloud_note_files_user_status_idx").on(t.userId, t.status),
  ]
);

export const gmailConnections = pgTable(
  "gmail_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull().unique(),
    emailAddress: text("email_address").notNull(),
    accessTokenEncrypted: text("access_token_encrypted").notNull(),
    refreshTokenEncrypted: text("refresh_token_encrypted"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes"),
    /**
     * Exactly two values. NOT "expired"/"revoked": disconnecting deletes the row, so a
     * third value nothing ever writes would recreate the bug this replaced — the column
     * was previously written only as "active", making every health check on it dead code.
     *
     * `needs_reauth` is written only on a token-level rejection (no refresh token, or the
     * provider returning invalid_grant), never on a transport failure — a provider outage
     * must not flag every account. Cleared by re-running OAuth, which is the only way back.
     */
    status: text("status").$type<"active" | "needs_reauth">().default("active").notNull(),
    /** Last time this connection produced a usable access token. */
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    ...syncStateColumns(),
    /**
     * The Google page's per-feature switches. Each pauses only its own lane of the sync
     * (`syncGoogleConnection`); the connection itself stays armed, so turning meetings off no
     * longer stops background contacts sync or email-activity logging with it.
     */
    calendarSyncEnabled: integer("calendar_sync_enabled").default(1).notNull(),
    contactsSyncEnabled: integer("contacts_sync_enabled").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("gmail_connections_user_idx").on(t.userId),
    index("gmail_connections_due_idx")
      .on(t.nextSyncAt)
      .where(sql`next_sync_at is not null`),
  ]
);

export const outlookConnections = pgTable(
  "outlook_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull().unique(),
    emailAddress: text("email_address").notNull(),
    accessTokenEncrypted: text("access_token_encrypted").notNull(),
    refreshTokenEncrypted: text("refresh_token_encrypted"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes"),
    /**
     * Exactly two values. NOT "expired"/"revoked": disconnecting deletes the row, so a
     * third value nothing ever writes would recreate the bug this replaced — the column
     * was previously written only as "active", making every health check on it dead code.
     *
     * `needs_reauth` is written only on a token-level rejection (no refresh token, or the
     * provider returning invalid_grant), never on a transport failure — a provider outage
     * must not flag every account. Cleared by re-running OAuth, which is the only way back.
     */
    status: text("status").$type<"active" | "needs_reauth">().default("active").notNull(),
    /** Last time this connection produced a usable access token. */
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    ...syncStateColumns(),
    /** The Microsoft page's per-feature switches, as on `gmailConnections` (v194). */
    calendarSyncEnabled: integer("calendar_sync_enabled").default(1).notNull(),
    contactsSyncEnabled: integer("contacts_sync_enabled").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("outlook_connections_user_idx").on(t.userId),
    index("outlook_connections_due_idx")
      .on(t.nextSyncAt)
      .where(sql`next_sync_at is not null`),
  ]
);

/**
 * An iCloud CalDAV connection.
 *
 * Shaped like `gmail_connections` / `outlook_connections` — same status column, same
 * `syncStateColumns()` — so `provider-connections.ts` can treat all three alike. The
 * difference is the credential: Apple has no OAuth for CalDAV, so this holds an
 * app-specific password the user generated at appleid.apple.com, encrypted at rest.
 * It is long-lived and revocable only by the user, at Apple.
 */
export const appleConnections = pgTable(
  "apple_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull().unique(),
    /** The Apple ID itself, which is also the calendar owner's address for self-detection. */
    emailAddress: text("email_address").notNull(),
    appPasswordEncrypted: text("app_password_encrypted").notNull(),
    /** Resolved once at connect time; re-resolved only on a reconnect. */
    principalUrl: text("principal_url"),
    calendarHomeUrl: text("calendar_home_url"),
    /**
     * Always null. Apple grants no scopes for a CalDAV app-specific password — this column
     * exists only so the shared claim SQL in `provider-connections.ts` (which does
     * `RETURNING id, user_id, email_address, scopes, sync_cursor, sync_failures` for every
     * provider, and whose header explicitly rejects per-provider branching) can stay
     * provider-agnostic. A dead column costs less than a special case.
     */
    scopes: text("scopes"),
    /** Same two values, same reasoning, as the other connection tables. */
    status: text("status").$type<"active" | "needs_reauth">().default("active").notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    ...syncStateColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("apple_connections_user_idx").on(t.userId),
    index("apple_connections_due_idx").on(t.nextSyncAt).where(sql`next_sync_at is not null`),
  ]
);

/**
 * One row per calendar Orbit could read, for every provider.
 *
 * Before this, the cursor lived on the connection and each provider synced exactly one
 * calendar — Google's `primary`, Graph's default. iCloud accounts routinely hold several with
 * no obvious primary, so the choice becomes the user's and the cursor moves down here.
 *
 * `provider` + `connectionId` rather than a foreign key: the three connection tables are
 * separate by design (see `provider-connections.ts`), so there is no single parent to
 * reference. Deletes are handled explicitly in `user-data.ts`.
 */
export const calendarSources = pgTable(
  "calendar_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    provider: text("provider").$type<"google" | "microsoft" | "apple">().notNull(),
    connectionId: uuid("connection_id").notNull(),
    /** The provider's own id: `primary`, a Graph calendar id, or a CalDAV collection path. */
    calendarId: text("calendar_id").notNull(),
    displayName: text("display_name"),
    color: text("color"),
    /** True for subscribed and other people's calendars. Sub-project 2 must not write to these. */
    readOnly: integer("read_only").notNull().default(0),
    enabled: integer("enabled").notNull().default(1),
    syncCursor: jsonb("sync_cursor").$type<CalendarSyncCursor>(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("calendar_sources_user_idx").on(t.userId),
    uniqueIndex("calendar_sources_conn_cal_uidx").on(t.connectionId, t.calendarId),
  ]
);

/** `response` is the guest's own RSVP (accepted / tentative / declined / needsAction); absent on older rows. */
export type CalendarEventAttendee = { name: string; email: string; contactId: string | null; response?: string | null };

/**
 * A mirror of the near calendar — two days back to two weeks ahead — rewritten on every sync
 * pass (`src/lib/calendar-events.ts`). Not history: `interactions` is that. This is what
 * "what's on tomorrow" and "prep me for my 3pm" read without a Google round-trip.
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => calendarSources.id, { onDelete: "cascade" }),
    /** The provider's per-INSTANCE id. A recurring series shares one iCalUID across instances. */
    providerEventId: text("provider_event_id").notNull(),
    icalUid: text("ical_uid"),
    seriesId: text("series_id"),
    title: text("title").notNull().default(""),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }),
    allDay: boolean("all_day").notNull().default(false),
    location: text("location"),
    /** The invite's description as plain text, capped — the agenda the summarizer checks against. */
    agenda: text("agenda"),
    conferenceUrl: text("conference_url"),
    conferenceKind: text("conference_kind"),
    attendees: jsonb("attendees").$type<CalendarEventAttendee[]>().notNull().default([]),
    attendeeCount: integer("attendee_count").notNull().default(0),
    guestsHidden: boolean("guests_hidden").notNull().default(false),
    selfResponse: text("self_response"),
    organizerEmail: text("organizer_email"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("calendar_events_source_event_uidx").on(t.sourceId, t.providerEventId),
    index("calendar_events_user_start_idx").on(t.userId, t.startAt),
  ]
);

export type ChatRecommendation = {
  contact_id?: string | null;
  recruiter_id?: string | null;
  name: string;
  reason: string;
  suggested_action: string;
  draft_message: string | null;
  /**
   * The draft as the person last left it on the card: written on demand, edited or rewritten.
   * Shown in place of `draft_message`, which stays the model's original. See `saveDraftEdit`.
   */
  edited_draft?: string | null;
};

export const chatThreads = pgTable(
  "chat_threads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title"),
    /** Freeform context the user types for this conversation only — never extracted into contacts. */
    contextNote: text("context_note"),
    /**
     * The client turn id of the last answer the person stopped on purpose (audit L-25). A
     * dropped connection and a Stop look the same to the server; this is how it tells them
     * apart: only a stopped turn's question is discarded. See `markTurnStopped`.
     */
    stoppedTurnId: text("stopped_turn_id"),
    /**
     * Messages the person sent to steer the answer being written, keyed by its client turn
     * id. The running turn reads them between lookup rounds (`readTurnSteers`); a new turn's
     * first steer replaces the last turn's. See `addTurnSteer`.
     */
    pendingSteer: jsonb("pending_steer").$type<{ turnId: string; notes: { id: string; text: string }[] }>(),
    /** When the person pinned this conversation to the top of their history; null when not pinned. */
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    /** When the person archived it: out of the history list and search, in the Archived view. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /**
     * Set on a temporary chat: never listed, searched or remembered from, deleted when the
     * person leaves it, and by `listChatThreads` once this time passes. See `@/lib/chat-threads`.
     */
    temporaryUntil: timestamp("temporary_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("chat_threads_user_idx").on(t.userId),
    index("chat_threads_user_updated_idx").on(t.userId, t.updatedAt),
  ]
);

export const orbitVoiceSessions = pgTable("orbit_voice_sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id").notNull(),
  threadId: uuid("thread_id").notNull().references(() => chatThreads.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  toolCalls: integer("tool_calls").default(0).notNull(),
  scope: jsonb("scope").$type<Record<string, Array<[string, string]>>>().default({}).notNull(),
  timeZone: text("time_zone").default("UTC").notNull(),
  provider: text("provider").$type<VoiceProvider>().default("elevenlabs").notNull(),
  fallback: boolean("fallback").default(false).notNull(),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  outcome: text("outcome").$type<"starting" | "connected" | "ended" | "failed">().default("starting").notNull(),
  /** Started as a Cosmo call (feature.cosmo released for this person then): it may apply small changes. */
  cosmo: boolean("cosmo").default(false).notNull(),
  /** Why this call may not apply anything more (an injection signal in a lookup). Sticky. */
  taintedBy: text("tainted_by"),
  /** Changes this call applied without a click; capped by VOICE_AUTO_APPLY_CAP. */
  autoApplied: integer("auto_applied").default(0).notNull(),
}, (t) => [index("orbit_voice_sessions_user_idx").on(t.userId), index("orbit_voice_sessions_thread_idx").on(t.threadId)]);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => chatThreads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    role: text("role").$type<"user" | "assistant">().notNull(),
    content: text("content").notNull(),
    recommendations: jsonb("recommendations").$type<ChatRecommendation[]>(),
    /**
     * People the user attached to this question with the composer's `+` or `@`.
     *
     * Stored so a reloaded thread can mark the same `@Name` spans it marked when the
     * message was sent. Without it the mark had to be re-derived from the text alone by a
     * shape heuristic, which over-reaches on "@Marcus Webb Who else" — capitalised words
     * after a name look like part of it.
     *
     * The name is kept alongside the id deliberately: the message text is frozen, so the
     * name that appears in it is a fact about this message, not about who the contact is
     * now. Renaming a contact must not unmark a question that used their old name.
     */
    attachedContacts: jsonb("attached_contacts")
      .$type<Array<{ id: string; name: string }>>()
      .default([]),
    /**
     * The stages this answer actually ran — see `ChatStep` in `@/lib/chat-stream-protocol`.
     *
     * Persisted rather than recomputed because it is a record of one particular run: the
     * counts, durations and people it names describe the network as it was when the
     * question was asked. Re-deriving it later would quietly answer a different question.
     */
    activity: jsonb("activity").$type<ChatStepRecord[]>().default([]),
    /**
     * Every source this answer actually cited, keyed by its `[eN]` id — see
     * `@/lib/chat-evidence`. Ids, and where the cited words sit in the source, never a copy
     * of the note or interaction text: the popover that shows a citation re-reads the live
     * record, user-scoped, so nothing here duplicates the most private table in the schema.
     */
    evidence: jsonb("evidence").$type<Record<string, EvidenceSourceRecord>>().default({}),
    /**
     * Actions this answer PROPOSED — log a note, set a reminder, schedule a follow-up —
     * never ones it took. See `@/lib/chat-proposed-actions` for the shape and validation, and
     * `commitProposedAction` (@/actions/chat-actions) for the only path that turns one into a
     * real write, which always starts with a person's own click.
     */
    proposedActions: jsonb("proposed_actions").$type<StoredProposedActionRecord[]>().default([]),
    /** Thumbs on the answer. Null until the user says something. */
    feedback: text("feedback").$type<"up" | "down">(),
    /** The optional note a thumbs-down can carry. */
    feedbackNote: text("feedback_note"),
    /**
     * Whether this answer answered — see `labelAnswer` in `@/lib/chat-abstention`. Assistant
     * rows only; null on user rows and on answers stored before v182.
     */
    answerOutcome: text("answer_outcome").$type<"answered" | "partial" | "abstained">(),
    /**
     * The next questions this answer offered — rule-derived by `deriveFollowUps`, never
     * model-written. Stored so the chips survive a reload; empty on rows from before v196.
     */
    followUps: jsonb("follow_ups").$type<string[]>().default([]),
    /**
     * The id the client minted for the turn that wrote this question, so a Stop that reaches
     * the server after the question was saved can find and discard it. Null on assistant rows,
     * versioned turns and every row from before SCHEMA_VERSION 174. Assistant proposal
     * rows may carry chat/voice origin markers; finalized voice turns carry their session
     * and transcript revision so late retries cannot overwrite a correction.
     */
/**
     * Files attached to this question: their names and the text read from them (never the
     * bytes). Only on user rows. See `@/lib/chat-attachments`.
     */
    attachments: jsonb("attachments").$type<ChatAttachment[]>(),
        clientTurnId: text("client_turn_id"),
    /**
     * Groups the versions of one turn — a user row and its assistant reply share a `slot`.
     * Every row created from SCHEMA_VERSION 80 onward gets one at insert; a row from before
     * that has `slot` null and is its own slot, backfilled the first time it is edited or
     * regenerated (see `resolveVersionTarget` in `@/lib/chat-versions`). Only the LAST turn
     * in a thread ever grows more than one version — editing an older turn discards what
     * came after it instead (see `chat-versions.ts`).
     */
    slot: uuid("slot"),
    version: integer("version").default(1).notNull(),
    /**
     * Which version of its slot is the one shown and the one prior-turn context reads. A
     * new version is inserted INACTIVE and flipped in one statement once its answer is
     * ready, so a stopped or failed regenerate leaves the version it was replacing active.
     */
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("chat_messages_thread_idx").on(t.threadId),
    index("chat_messages_user_idx").on(t.userId),
    index("chat_messages_slot_idx").on(t.slot),
    // Guards the version-flip statement rather than application logic: two regenerate
    // clicks racing to claim "version 2" of the same slot can only ever produce one row —
    // one PER ROLE, since a version is a pair, a user row and an assistant row, both
    // legitimately sharing the same (slot, version).
    uniqueIndex("chat_messages_slot_version_role_uidx")
      .on(t.slot, t.version, t.role)
      .where(sql`slot is not null`),
    // ADMIN_V2_STATEMENTS: the activity union's per-account time scan.
    index("chat_messages_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * One row per AI provider call, written fire-and-forget from `src/lib/ai.ts`.
 *
 * Mostly not a cost ledger — AI is BYOK on every plan but Lifetime, so most spend is the
 * user's. Its jobs are showing which accounts are actually using the product and which are
 * failing, and — for `key_owner = 'orbit'` rows, the calls the AI gate ran on a managed key
 * for a Lifetime account — being the meter the managed allowance is enforced against
 * (`managedUsageThisMonth` in `src/lib/ai-access.ts`).
 *
 * Booleans are integers to match the house convention (`enabled`, `active`, `year_inferred`).
 * There is no FK on `user_id`: nothing in this schema has one, because it is a Clerk id.
 */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** Dotted call-site id, e.g. "capture.parse", "chat.answer", "search.embed". */
    operation: text("operation").notNull(),
    /** "typesafe" is the decision model (Jev), which is not a selectable chat provider. */
    provider: text("provider").$type<"gemini" | "openai" | "anthropic" | "openrouter" | "typesafe" | "deepgram">().notNull(),
    model: text("model").notNull(),
    kind: text("kind")
      .$type<"completion" | "multimodal" | "embedding" | "transcription" | "decision">()
      .notNull(),
    /**
     * Null means the provider did not report a count — Whisper bills per second of audio
     * and Gemini's embed endpoint returns no usage metadata. Null is information; a
     * fabricated zero is a lie that would get summed.
     */
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    /**
     * USD × 1e6. Integers because floats accumulate error across SUM and `numeric` comes
     * back as a string anyway. Null when the model is absent from the price table — a
     * blank cell beats a confidently wrong dollar figure.
     */
    estimatedCostMicros: integer("estimated_cost_micros"),
    /** Hosted web searches the call ran (`webSearchJson`); null for every other call. */
    webSearches: integer("web_searches"),
    /**
     * Whether `estimated_cost_micros` is Orbit's own estimate from `ai-pricing.ts` or a
     * figure the provider reported. OpenRouter returns `usage.cost` on every response;
     * `ai-pricing.ts` has no OpenRouter slugs at all and is known to run about 5× low for
     * the ones it does have, so blending the two in one column without a source would make
     * that error invisible.
     */
    costSource: text("cost_source").$type<"estimated" | "reported">().default("estimated").notNull(),
    /**
     * Whose key paid for it. "orbit" = one of Orbit's managed keys, which the AI gate issues
     * only to Lifetime and demo accounts; every row of it counts against the account's
     * monthly managed allowance.
     */
    keyOwner: text("key_owner").$type<"user" | "orbit">().notNull(),
    success: integer("success").notNull().default(1),
    /** Stable machine code, not the user-facing message — that is unqueryably high-cardinality. */
    errorKind: text("error_kind"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("usage_events_user_created_idx").on(t.userId, t.createdAt),
    index("usage_events_created_idx").on(t.createdAt),
    index("usage_events_model_idx").on(t.provider, t.model),
  ]
);

/**
 * One submitted provider batch (`src/lib/ai-batch.ts`).
 *
 * Background work — LinkedIn enrichment, timeline events, the recruiter scan — is nobody's
 * foreground, and every provider bills a batch at half price. The trade is latency: results
 * arrive minutes to a day later, so the work has to survive being left half-done, which is
 * what this row is. It holds what the results have to be mapped back onto (`payload`), what
 * the provider needs deleting afterwards (`provider_meta`), and the estimate the managed
 * allowance reserves while the batch is in flight.
 */
export const aiBatchJobs = pgTable(
  "ai_batch_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** The `operation` every request in this batch records, e.g. "recruiter.scan". */
    operation: text("operation").notNull(),
    provider: text("provider").$type<"gemini" | "openai" | "anthropic">().notNull(),
    model: text("model").notNull(),
    /** Whose key paid, exactly as `usage_events` means it. */
    keyOwner: text("key_owner").$type<"user" | "orbit">().notNull(),
    /** The provider's own id for the batch. */
    providerBatchId: text("provider_batch_id").notNull(),
    /**
     * submitted → the provider has it; applied → results written back; failed/cancelled are
     * terminal and hand the work back to the feature's ordinary path.
     */
    status: text("status").$type<"submitted" | "applied" | "failed" | "cancelled">().notNull().default("submitted"),
    requestCount: integer("request_count").notNull(),
    /** Pessimistic estimate at batch prices; the managed allowance counts it while in flight. */
    estCostMicros: integer("est_cost_micros"),
    /** What the applier needs to map each `custom_id` back onto (contact ids, sender rows…). */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** Provider-side leftovers to delete once results are in (OpenAI's input/output files). */
    providerMeta: jsonb("provider_meta").$type<Record<string, string>>(),
    attempts: integer("attempts").notNull().default(0),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("ai_batch_jobs_user_idx").on(t.userId, t.status),
    index("ai_batch_jobs_status_idx").on(t.status, t.createdAt),
    uniqueIndex("ai_batch_jobs_provider_batch_uidx").on(t.provider, t.providerBatchId),
  ]
);

/**
 * AI answers keyed by exactly what was asked (`src/lib/ai-result-cache.ts`).
 *
 * For call sites whose answer is a pure function of their inputs and gets asked again: the
 * recruiter classifier on a re-scan, the extension re-reading a profile it read yesterday,
 * the same follow-up draft asked for again. `input_hash` covers the operation's prompt
 * version and every input, so a changed prompt or new mail is a miss by construction. Pruned after 30
 * days by the process-stalled sweep; per-user, and purged with the account's AI data.
 */
export const aiResultCache = pgTable(
  "ai_result_cache",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    operation: text("operation").notNull(),
    inputHash: text("input_hash").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("ai_result_cache_key_uidx").on(t.userId, t.operation, t.inputHash),
    index("ai_result_cache_created_idx").on(t.createdAt),
  ]
);

/**
 * Privileged admin actions. Small by construction — the admin console performs exactly two
 * kinds of write: comping a plan, and revealing one redacted record.
 *
 * Comps are why this exists. `comped_plan` outranks every real billing signal in
 * `resolvePlan`, has no expiry, and no webhook will ever correct it; `updated_at` is bumped
 * by a dozen unrelated writers, so without this table there is no record a comp happened.
 *
 * Action names, all written by `src/actions/admin.ts`:
 *   comp.grant · comp.revoke
 *   record.reveal · reveal.grant · reveal.revoke
 *   import.retry · import.cancel
 *   onboarding.reset · integration.disconnect · calendar.enable · calendar.disable
 *   account.suspend · account.unsuspend · account.delete
 *   export.download
 *   account.view · contact.view · auth.sign_in_link
 */
export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    adminUserId: text("admin_user_id").notNull(),
    /** One of the names listed in this table's doc comment. */
    action: text("action").notNull(),
    targetUserId: text("target_user_id"),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().default({}),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("admin_audit_log_created_idx").on(t.createdAt),
    index("admin_audit_log_target_idx").on(t.targetUserId),
    index("admin_audit_log_action_idx").on(t.action, t.createdAt),
    // Serves `recordAccountView`'s throttle lookup (admin_user_id + target_user_id +
    // action, filtered on created_at) — the only admin-console query that leads with
    // admin_user_id. Runs on every account-inspector page view.
    index("admin_audit_log_admin_target_idx").on(t.adminUserId, t.targetUserId, t.createdAt),
  ]
);

/**
 * What an account holder did to their own account's security surface (audit L-23): API keys
 * created and revoked, data exported, accounts connected and disconnected, the plan changing,
 * and the account being deleted. The admin console's own actions stay in `admin_audit_log`.
 *
 * Keyed by `subject_user_id`, not `user_id`, on purpose, for the reason `admin_audit_log`
 * uses `target_user_id`: the row recording a self-deletion has to outlive the deletion, so
 * this table is outside the purge sweep. It holds ids and labels only — never a token, a key,
 * an email body or anyone's contact data.
 *
 * Action names, all written through `src/lib/account-audit.ts`:
 *   api_key.create · api_key.revoke · data.export · account.delete
 *   integration.connect · integration.disconnect · plan.change · webhook.secret_rotate
 */
export const accountAuditLog = pgTable(
  "account_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subjectUserId: text("subject_user_id").notNull(),
    /** Who did it: the person, or a system path acting for them (Stripe, Clerk). */
    actor: text("actor").$type<"user" | "stripe" | "clerk" | "system">().notNull(),
    action: text("action").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("account_audit_log_subject_idx").on(t.subjectUserId, t.createdAt),
    index("account_audit_log_action_idx").on(t.action, t.createdAt),
  ]
);

/**
 * One row per scheduled-job invocation.
 *
 * The row is written at START, not only at the end. Without that, "the cron never fired"
 * and "the cron fired and died" are the same observation — no row — and they need
 * completely different responses. A lambda killed at `maxDuration` never runs its
 * `finally`, so an end-only write loses precisely the runs worth seeing.
 *
 * A crashed run therefore leaves `status='running'` forever; that is resolved on read by
 * `deriveCronRunState`, not by a second cron watching the first.
 */
/**
 * Keys a user issues to let a third party act as them over the public API and MCP server.
 *
 * Stored as a SHA-256 hash, NOT with `src/lib/crypto.ts`, and the difference is deliberate.
 * The BYOK keys in `user_settings` must be reversible because Orbit presents them to Gemini
 * and OpenAI; a key Orbit issues is only ever *compared*, so keeping it recoverable buys
 * nothing and costs everything — `ENCRYPTION_SECRET` sits in the same environment as
 * `DATABASE_URL`, so one dump would yield live credentials for every user. Hashing also makes
 * the value indexable: `encrypt()` uses a random IV, so its ciphertext differs every call and
 * verification would degrade into a table scan.
 *
 * Plain SHA-256 rather than bcrypt or argon2 because the secret is 32 bytes of CSPRNG output,
 * not a human-chosen password. There is no dictionary to slow an attacker down, and a KDF
 * would add real latency to every single API request.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** What the user called it, so they can tell two keys apart when revoking one. */
    name: text("name").notNull(),
    /**
     * `api` for a bearer credential; `mcp_url` for one embedded in an MCP endpoint path,
     * because claude.ai's connector UI accepts a URL and OAuth but has no header field.
     */
    kind: text("kind").$type<"api" | "mcp_url">().default("api").notNull(),
    /** Leading public segment, kept in clear so Settings can show `orb_live_7f3a9c2b…`. */
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: jsonb("scopes").$type<Array<"read" | "write">>().default(["read"]).notNull(),
    /** Written at most once a minute — see `touchApiKeyLastUsed`. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // The entire verification path is this one lookup, so it must be a unique index rather
    // than a scan: it runs on every API and MCP request.
    uniqueIndex("api_keys_hash_uidx").on(t.keyHash),
    index("api_keys_user_idx").on(t.userId),
  ]
);

/**
 * A message an assistant wrote, waiting for the user to approve or reject it.
 *
 * THE TABLE IS THE SAFETY CONTROL, not a queue for convenience. The MCP server has a
 * `request_send` tool and no send tool: an agent can only ever write a row here, and the
 * transition from row to sent email happens in a Clerk-authenticated server action a human
 * triggers, after reading the recipient and the body. An agent talked into exfiltration by a
 * poisoned note still cannot send anything — it can only ask, visibly, in the user's own
 * inbox of pending drafts.
 *
 * It is NOT `outreach_messages`. Those hang off a prospect and a campaign, so reusing them
 * would mean inventing a fake campaign per conversation. But sent rows here DO count toward
 * the same daily send limit (`countSendsToday`), or an assistant would be a way around a cap
 * the rest of the product respects.
 */
export const agentSendRequests = pgTable(
  "agent_send_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** Null when the agent wrote to an address that is not in the user's network. */
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    channel: text("channel").$type<"email">().default("email").notNull(),
    toEmail: text("to_email").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    /**
     * pending → sending → sent, or pending → rejected | expired.
     *
     * A send that fails goes back to `pending` with `error_message` set, because the usual
     * cause is a mailbox that is not connected yet and the draft should survive being fixed.
     * `failed` is therefore reserved rather than written — kept in the union so a future
     * terminal failure has a name and does not get spelled as something else.
     *
     * `sending` exists so the claim that takes a row out of `pending` is the same statement
     * that proves nobody else has it: two approve clicks, or a click racing the expiry
     * sweep, must not both reach Resend.
     */
    status: text("status")
      .$type<"pending" | "sending" | "sent" | "rejected" | "failed" | "expired">()
      .default("pending")
      .notNull(),
    /** Which assistant asked, when the client told us. Shown on the approval card. */
    clientName: text("client_name"),
    errorMessage: text("error_message"),
    deliveryId: text("delivery_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /**
     * A pending draft is a standing offer to send something, so it must not stand forever:
     * an approval clicked weeks later would send a message whose context is long gone.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("agent_send_requests_user_status_idx").on(t.userId, t.status, t.createdAt),
    index("agent_send_requests_contact_idx").on(t.contactId),
  ]
);

export type AgentSendRequest = typeof agentSendRequests.$inferSelect;

/**
 * One scanning session, handed from a signed-in desktop to a phone that is not signed in.
 *
 * WHY A TABLE AND NOT A SIGNED TOKEN. A stateless JWT would carry the grant without
 * storage, but the phone has to hand something BACK, and the desktop has to notice — so
 * there has to be a row for the transcript to land in and for polling to read. Given a row
 * exists anyway, storing the hash buys single-use and revocation for free.
 *
 * `transcript` holds text only. The photos are transcribed inside the request that carries
 * them and are never written anywhere — going via a phone must not silently upgrade
 * ephemeral capture media into stored user imagery.
 */
export const captureHandoffs = pgTable(
  "capture_handoffs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** SHA-256 of the token. The token itself exists only in the QR code. */
    tokenHash: text("token_hash").notNull(),
    status: text("status")
      .$type<"pending" | "uploading" | "ready" | "claimed">()
      .default("pending")
      .notNull(),
    transcript: text("transcript"),
    pageCount: integer("page_count").default(0).notNull(),
    /** The `photos:7/8` label, so the desktop can report partial success too. */
    sources: text("sources"),
    error: text("error"),
    /** The capture job the phone's pages append to; the desktop polls that job, not this row. */
    captureJobId: uuid("capture_job_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Every request on the phone path is this one lookup.
    uniqueIndex("capture_handoffs_token_uidx").on(t.tokenHash),
    index("capture_handoffs_expiry_idx").on(t.expiresAt),
  ]
);

/**
 * A durable capture: one paste, recording, scan or meeting on its way to becoming
 * contacts. The /capture page is a view over this row, so navigating away, reloading or
 * closing the tab loses nothing — extraction and saving run server-side, and every card
 * decision is written here as it is made.
 *
 * Text only. Media (audio, photos) is transcribed inside the upload request and dropped,
 * the same promise `meeting_sessions` and `capture_handoffs` make; `ingested_blocks` holds
 * what the transcription produced, in arrival order.
 *
 * No transactions on neon-http, so every state change is one guarded UPDATE: the runner
 * claims a row by writing `claim_token` and only the holder may write the outcome.
 */
export const captureJobs = pgTable(
  "capture_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    sourceKind: text("source_kind").$type<CaptureJobSource>().notNull(),
    status: text("status").$type<CaptureJobStatus>().default("queued").notNull(),
    entryPoint: text("entry_point").$type<"capture" | "profile">().default("capture").notNull(),
    seedContactId: uuid("seed_contact_id"),
    /** Typed or pasted text as the person gave it. Null for media-only jobs. */
    inputText: text("input_text"),
    inputHints: jsonb("input_hints").$type<CaptureParseHints>().default({}).notNull(),
    /** Transcribed media, in arrival order. */
    ingestedBlocks: jsonb("ingested_blocks").$type<CaptureIngestedBlock[]>().default([]).notNull(),
    sources: jsonb("sources").$type<string[]>().default([]).notNull(),
    /**
     * Shared by every job from one multi-file drop; null for an ordinary single capture.
     *
     * Load-bearing beyond grouping: `queueCaptureJob` discards every other reviewable job
     * when a new one starts, because a second Extract would otherwise orphan cards nobody
     * can get back to. A batch has a queue UI that CAN get back to all of them, so that rule
     * is skipped exactly when this is set.
     */
    batchGroupId: uuid("batch_group_id"),
    /** The original filename, for the queue row. `sources` holds provenance ("photos:3"), not names. */
    sourceLabel: text("source_label"),
    /**
     * Contacts the person picked with `@` while writing, carried to the save so an explicit
     * choice never goes back through fuzzy name resolution.
     *
     * Deliberately NOT folded into `input_hints`: a contact id is not a parse hint, and
     * anything on an AI-facing type eventually finds its way into a prompt.
     */
    mentionPicks: jsonb("mention_picks").$type<MentionPick[]>().default([]).notNull(),
    /** `capture_photos` ids stored at upload, attached to the batch when the job saves. */
    photoIds: jsonb("photo_ids").$type<string[]>().default([]).notNull(),
    /**
     * SHA-256 (hex) of each ORIGINAL file this job was read from, hashed in the browser
     * before any preparation (`src/lib/capture/file-hash.ts`). Appended per upload part.
     *
     * What lets a file dropped again be recognised as already captured
     * (`findCapturedFiles`) instead of being read, billed and filed twice. A text[] with a
     * GIN index rather than a side table because the only question ever asked of it is "do
     * any of these hashes appear in any of this user's jobs" — an `&&` overlap, which GIN
     * answers from the index.
     */
    sourceFileHashes: text("source_file_hashes").array().default(sql`'{}'`).notNull(),
    transcriptionEngine: text("transcription_engine"),
    /** The assembled corpus the model read, and its dedupe hash. Written by the runner only. */
    sourceText: text("source_text"),
    sourceHash: text("source_hash"),
    meetingSessionId: uuid("meeting_session_id"),
    /**
     * The `events` row this capture debriefs — set when it was opened from an event ("Log who
     * you met"). The save marks every saved person as met on that event. Not in `input_hints`
     * for the same reason as `mentionPicks`; a bare uuid, re-checked against the user at save.
     */
    eventId: uuid("event_id"),
    result: jsonb("result").$type<CaptureJobResult>(),
    decisions: jsonb("decisions").$type<CaptureDecisions>().default({}).notNull(),
    claimToken: text("claim_token"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    noteBatchId: uuid("note_batch_id"),
    error: text("error"),
    /** Backstop resumes by the stall sweep; past a small cap the job is failed instead. */
    stallResumes: integer("stall_resumes").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("capture_jobs_user_status_idx").on(t.userId, t.status, t.updatedAt),
    index("capture_jobs_stall_idx").on(t.status, t.updatedAt),
    index("capture_jobs_user_batch_idx").on(t.userId, t.batchGroupId),
    index("capture_jobs_source_file_hashes_idx").using("gin", t.sourceFileHashes),
    // ADMIN_V2_STATEMENTS (v187): the activity union's per-account time scan.
    index("capture_jobs_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * People a capture set aside: cards swiped away, skipped for later, or names the notes
 * only mentioned. One row per (user, normalized name) — the latest capture's context wins —
 * and the row disappears the moment a contact with that name exists, so "Add as contact"
 * from the list and adding them anywhere else both clear it.
 */
export const ignoredPeople = pgTable(
  "ignored_people",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** `normalizePersonKey(displayName)` — lowercased, trimmed, whitespace collapsed. */
    nameKey: text("name_key").notNull(),
    displayName: text("display_name").notNull(),
    reason: text("reason").$type<IgnoredPersonReason>().notNull(),
    /** The note's words about them, capped, so the list can say why they came up. */
    context: text("context"),
    company: text("company"),
    captureJobId: uuid("capture_job_id"),
    noteBatchId: uuid("note_batch_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("ignored_people_user_name_uidx").on(t.userId, t.nameKey)]
);

/**
 * Replay protection for non-idempotent writes.
 *
 * `POST /v1/events` needs none — `ingestEvents` keys on `interactions.external_id`, so the
 * event id IS the idempotency key. `POST /v1/contacts` has no natural key, so it honours an
 * `Idempotency-Key` header: the same key with the same body replays the stored response, and
 * the same key with a DIFFERENT body is a client bug and answers 409.
 */
export const apiIdempotencyKeys = pgTable(
  "api_idempotency_keys",
  {
    userId: text("user_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    statusCode: integer("status_code").notNull(),
    responseBody: jsonb("response_body"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("api_idempotency_uidx").on(t.userId, t.idempotencyKey)]
);

/**
 * Where a user wants Orbit to POST when something happens — the "trigger" half of a Zapier,
 * Make or n8n integration.
 *
 * `secretEncrypted` uses `src/lib/crypto.ts`, the deliberate opposite of `api_keys` above:
 * Orbit must re-read this value to sign every delivery, and show it once more if the user
 * loses it, so it has to be recoverable.
 */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    url: text("url").notNull(),
    secretEncrypted: text("secret_encrypted").notNull(),
    eventTypes: jsonb("event_types").$type<string[]>().default([]).notNull(),
    description: text("description"),
    /**
     * `pending` until a verification POST is acknowledged, so a typo'd URL never silently
     * collects nothing. `disabled` after repeated failure — see `consecutiveFailures`.
     */
    status: text("status").$type<"pending" | "active" | "disabled">().default("pending").notNull(),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("webhook_endpoints_user_idx").on(t.userId)]
);

/**
 * One queued delivery. Durability lives here, not in the attempt.
 *
 * The row is written synchronously inside the request that caused the event; the immediate
 * attempt is a best-effort optimisation on top. That ordering is what makes a delivery
 * survive the invocation being killed mid-flight.
 *
 * Deliberately NOT the existing `webhook_deliveries` table, which records INBOUND deliveries
 * from Clerk, Stripe and Resend and is bucketed by a closed source union that feeds the
 * `webhook.invalid_streak` alert. Putting customer-endpoint failures there would page Orbit
 * at 3am because someone's Zapier URL went down.
 */
export const outboundWebhookDeliveries = pgTable(
  "outbound_webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    /** Stable across retries; receivers dedupe on it, and so does the unique index below. */
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status")
      .$type<"pending" | "delivered" | "failed" | "dead">()
      .default("pending")
      .notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastStatusCode: integer("last_status_code"),
    /** First 200 characters only. The response body is an exfiltration channel. */
    lastError: text("last_error"),
    lastAttemptedAt: timestamp("last_attempted_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    /** The drain that owns this row, and until when (audit M-03). See `claimDueDeliveries`. */
    claimedBy: text("claimed_by"),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Makes enqueue idempotent: a retried write cannot double-deliver the same event.
    uniqueIndex("outbound_deliveries_endpoint_event_uidx").on(t.endpointId, t.eventId),
    // The drain's only scan.
    index("outbound_deliveries_due_idx").on(t.status, t.nextAttemptAt),
    index("outbound_deliveries_user_created_idx").on(t.userId, t.createdAt),
  ]
);

export const cronRuns = pgTable(
  "cron_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Dotted job id, same convention as `usage_events.operation`. */
    job: text("job").notNull(),
    status: text("status")
      .$type<"running" | "ok" | "partial" | "failed">()
      .default("running")
      .notNull(),
    trigger: text("trigger")
      .$type<"schedule" | "manual">()
      .default("schedule")
      .notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    /** Job-specific counters. jsonb so a second cron needs no migration. */
    stats: jsonb("stats").$type<Record<string, number | boolean>>().default({}).notNull(),
    error: text("error"),
  },
  (t) => [
    index("cron_runs_job_started_idx").on(t.job, t.startedAt),
    index("cron_runs_started_idx").on(t.startedAt),
  ]
);

/**
 * Fixed-window rate-limit counters, one row per (scope, key) — see `src/lib/rate-limit.ts`.
 * In Postgres rather than memory because a serverless instance's memory is neither shared
 * nor durable. Bounded by scopes × users; rows are tiny and reused every window.
 */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    bucket: text("bucket").primaryKey(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).defaultNow().notNull(),
    count: integer("count").default(0).notNull(),
  },
  // v176: `pruneRateLimitBuckets` deletes by age; a range scan, not a sequential one.
  (t) => [index("rate_limit_buckets_window_started_idx").on(t.windowStartedAt)]
);

/**
 * One row per known ops condition (`src/lib/ops-alerts.ts`), keyed by condition id.
 *
 * This is what turns a ten-minute sweep into something a human can stand to have in Slack:
 * the sweep announces a condition when it opens, reminds on a per-severity cadence while it
 * persists, and announces the recovery — and it can only do that by remembering what it
 * said last time. A dozen rows at most; bounded by the condition catalogue, not by traffic.
 */
export const opsAlertState = pgTable("ops_alert_state", {
  /** Condition id, e.g. `webhook.invalid_streak:clerk`. */
  id: text("id").primaryKey(),
  severity: text("severity").$type<"critical" | "warning" | "info">().notNull(),
  active: boolean("active").default(true).notNull(),
  openedAt: timestamp("opened_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastNotifiedAt: timestamp("last_notified_at", { withTimezone: true }),
  notifyCount: integer("notify_count").default(0).notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * The internship/job feeds Orbit watches, and the state that makes re-reading them cheap.
 *
 * GLOBAL, not per-user — one feed serves everybody, the same way `cron_runs` and
 * `ops_alert_state` are global. Nothing user-specific is ever sent to the source: the
 * request is an unauthenticated GET of a public file. The obvious "optimisation" — asking
 * the source only about the companies we care about — would leak every user's
 * target-company list to a third party, and must not be built.
 */
export const jobFeedSources = pgTable("job_feed_sources", {
  /** Stable, chosen id (e.g. "simplify.summer2027"), not generated — see `src/lib/jobs/feed-sources.ts`. */
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  url: text("url").notNull(),
  /** Matched against each listing's `terms`, e.g. "Summer 2027". */
  season: text("season").notNull(),
  /** The operator kill switch. A deploy re-seeds rows but never re-enables a disabled one. */
  enabled: boolean("enabled").default(true).notNull(),
  /** Conditional-GET state. A 304 is a header exchange and costs nothing, which is the steady state. */
  etag: text("etag"),
  lastModified: text("last_modified"),
  lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }),
  /** Last 200 (not 304). A season that has ended stops changing, which is how rot is detected. */
  lastChangedAt: timestamp("last_changed_at", { withTimezone: true }),
  /**
   * Unix SECONDS, matching the feed's own units — the incremental cursor.
   *
   * Keyed on each listing's `date_updated`, never `date_posted`: a posting can be flipped
   * inactive or have its URL corrected without `date_posted` moving, and those are exactly
   * the changes worth re-reading.
   */
  lastMaxDateUpdated: integer("last_max_date_updated").default(0).notNull(),
  lastStatus: text("last_status").$type<JobFeedStatus>(),
  lastError: text("last_error"),
  consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
  bytesLastFetched: integer("bytes_last_fetched"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type JobFeedStatus =
  | "ok"
  | "not_modified"
  | "too_large"
  | "http_error"
  | "schema_drift"
  | "unreachable";

/**
 * One normalised posting from a feed. Global, like its source.
 *
 * Every string here is third-party text that ends up in something a user reads, so it is
 * sanitized at ingest (`src/lib/jobs/listing-schema.ts`) and never written into
 * `contacts.notes`, `interactions.raw_notes` or `contacts.ai_summary` — those are read
 * verbatim into the chat prompt and the contact embedding.
 */
export const jobPostings = pgTable(
  "job_postings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceId: text("source_id").notNull().references(() => jobFeedSources.id, { onDelete: "cascade" }),
    /**
     * The feed's own id. `text`, NOT `uuid`, even though the source documents it as one: it
     * is third-party input, and typing the column turns a single malformed row into a failed
     * batch insert. The same call `interactions.external_id` already makes.
     */
    externalId: text("external_id").notNull(),
    companyName: text("company_name").notNull(),
    /** `jobCompanyKeys().primary` — what the matcher joins on. */
    companyKey: text("company_key").notNull(),
    /** Stored, but never rendered as a link by anything in the notification path. */
    companyUrl: text("company_url"),
    title: text("title").notNull(),
    url: text("url").notNull(),
    terms: jsonb("terms").$type<string[]>().default([]).notNull(),
    locations: jsonb("locations").$type<string[]>().default([]).notNull(),
    active: boolean("active").default(true).notNull(),
    isVisible: boolean("is_visible").default(true).notNull(),
    /** Absent in some forks of the feed. Parsed defensively; null is a normal value. */
    sponsorship: text("sponsorship"),
    datePosted: timestamp("date_posted", { withTimezone: true }).notNull(),
    dateUpdated: timestamp("date_updated", { withTimezone: true }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    /** The ingest idempotency key, and the upsert target. */
    uniqueIndex("job_postings_source_external_uidx").on(t.sourceId, t.externalId),
    /** The matcher's read, and the backfill read when a company becomes newly watched. */
    index("job_postings_company_key_idx").on(t.companyKey, t.datePosted),
    /** Retention pruning, whenever it is added. Cheap to declare now. */
    index("job_postings_date_updated_idx").on(t.dateUpdated),
  ]
);

/**
 * One posting, one contact, one notification — forever.
 *
 * Not keyed on (user, posting): two contacts at the same company are two genuinely different
 * reasons to reach out, and collapsing them would silently pick one. Volume is controlled by
 * aggregating into a single suggestion per contact per run, not by throwing matches away.
 *
 * A match the volume guard suppressed is still WRITTEN, with `status: "suppressed"` and no
 * suggestion. The unique index then permanently blocks a re-notification — which is the
 * right answer, because "we already decided this one was noise" is a decision worth keeping —
 * and the row is the only record of why the user was never told.
 */
export const jobPostingMatches = pgTable(
  "job_posting_matches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    postingId: uuid("posting_id").notNull().references(() => jobPostings.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    /**
     * The `contact_opportunities` row that made this company watched. Deliberately not a
     * foreign key: closing or deleting an opportunity should not erase the record of why the
     * user was told something.
     */
    opportunityId: uuid("opportunity_id"),
    companyKey: text("company_key").notNull(),
    matchKind: text("match_kind").$type<"internship" | "referral">().notNull(),
    /** The `ai_suggestions` row this fed. Null when the volume guard suppressed it. */
    suggestionId: uuid("suggestion_id"),
    status: text("status").$type<"notified" | "suppressed" | "dismissed">().default("notified").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("job_posting_matches_user_posting_contact_uidx").on(t.userId, t.postingId, t.contactId),
    index("job_posting_matches_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * One row per inbound webhook delivery, including the ones that are rejected or ignored.
 *
 * A silently dropped `subscriptionItem.*` event desyncs billing from `user_settings`, which
 * every entitlement gate reads and nothing ever reconciles — so "an event arrived and
 * nothing happened" has to be a recordable outcome, not an absence.
 *
 * Deliberately NO unique index on (source, event_id). Every handler is already idempotent,
 * so a unique constraint would buy nothing and would destroy the retry count — and
 * "this event was delivered six times" is the single most useful thing this table says.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: text("source").default("clerk").notNull(),
    /**
     * The `svix-id` header. Clerk's event body carries no delivery id — `data.id` is the
     * resource — and this header is stable across retries and readable before signature
     * verification, which is what makes the rejection path recordable at all.
     */
    eventId: text("event_id"),
    /** Null when verification failed: there is no trustworthy body to read a type from. */
    eventType: text("event_type"),
    outcome: text("outcome")
      .$type<"handled" | "ignored" | "invalid" | "error">()
      .notNull(),
    /** Low-cardinality machine code, so this groups cleanly. See WEBHOOK_REASONS. */
    reason: text("reason"),
    targetUserId: text("target_user_id"),
    /** `data.id` — the Clerk resource, not the delivery. */
    resourceId: text("resource_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("webhook_deliveries_created_idx").on(t.createdAt),
    index("webhook_deliveries_event_idx").on(t.eventId),
    index("webhook_deliveries_target_idx").on(t.targetUserId),
    index("webhook_deliveries_type_created_idx").on(t.eventType, t.createdAt),
  ]
);

/**
 * Failures that would otherwise vanish into a `catch {}`.
 *
 * Scoped deliberately narrowly — see `src/lib/error-events.ts` for the closed list of
 * call sites and, more importantly, the list of failures that must NOT be recorded here
 * because they are already captured elsewhere. This is not a logging framework, and the
 * moment it becomes one it should be replaced by a real one.
 *
 * `source` and `kind` are low-cardinality so both group cleanly; `message` is free text
 * and can only ever appear in a most-recent list, never in a GROUP BY.
 */
export const errorEvents = pgTable(
  "error_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Dotted call-site id, e.g. "oauth.gmail.callback". */
    source: text("source").notNull(),
    kind: text("kind").notNull(),
    /** Null when the failure has no user — config errors, unauthenticated callbacks. */
    userId: text("user_id"),
    /** Verbatim system output, truncated. Same class as `imports.error_message`. */
    message: text("message"),
    context: jsonb("context").$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("error_events_created_idx").on(t.createdAt),
    index("error_events_source_created_idx").on(t.source, t.createdAt),
    index("error_events_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * What users told us, unaggregated.
 *
 * Deliberately one table for three kinds rather than three tables: they are read together
 * ("what has anyone said lately?"), they share a shape, and at this volume the verbatims
 * matter far more than any per-kind aggregate. `score` is only meaningful for `pmf`.
 *
 * This is the only place in the schema that holds prose written by a user ABOUT ORBIT
 * rather than about a third party — which makes it the one free-text column an operator
 * can read without the privacy question that governs `contacts.notes`.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /**
     * `pmf` — the Sean Ellis question. `freeform` — unprompted. `churn_reason` — captured
     * at cancellation, the most valuable and least available of the three.
     */
    kind: text("kind").$type<"pmf" | "freeform" | "churn_reason">().notNull(),
    /** PMF only: 3 very disappointed, 2 somewhat, 1 not. Null for the other kinds. */
    score: integer("score"),
    text: text("text"),
    /**
     * The subject line someone gives a new message. Required from the in-app form; older
     * reports, PMF and churn answers have none, and readers fall back to the text.
     */
    subject: text("subject"),
    /**
     * Which part of Orbit this is about, prefilled from the route and confirmable by the
     * person writing. A column rather than a `context` key because the two are different
     * things: `context` is what the SERVER observed, this is what the PERSON asserted, and
     * only this one is a filter facet and a GROUP BY in the console.
     *
     * Plain text with no CHECK, like `kind` — the closed list the form offers and the
     * server validates against is `FEEDBACK_AREAS` in `src/lib/feedback-submission.ts`,
     * so adding an area needs no DDL and no `SCHEMA_VERSION` bump.
     */
    area: text("area"),
    /**
     * What kind of remark it is: `bug` | `idea` | `confusing` | `praise`. Orthogonal to
     * `area` — one says what happened, the other says where — and both are filters.
     */
    category: text("category"),
    /**
     * Triage state. `new` on arrival for every kind, including the fire-and-forget PMF and
     * churn rows: they should surface in the console exactly like everything else.
     */
    status: text("status").$type<"new" | "triaged" | "resolved">().notNull().default("new"),
    /**
     * When the status last moved. One timestamp rather than a `triaged_at`/`resolved_at`
     * pair, which would start disagreeing the first time something is reopened.
     */
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    /** Operator id. Never a display name — the audit log resolves that. */
    statusChangedBy: text("status_changed_by"),
    /** What was done about it. Operator prose, not the user's. */
    resolutionNote: text("resolution_note"),
    /**
     * The AI triage pass's reading of the report — one-line summary, severity, and an earlier
     * open report it repeats. Null until the pass has run, and for good if it never could
     * (no operator account, AI unavailable). See `src/lib/feedback-triage.ts`.
     */
    triage: jsonb("triage").$type<FeedbackTriage>(),
    /**
     * Bonus AI credits the operator has thanked them with on this report, added up across
     * every thank-you (each its own `adj:feedback:<id>:<uuid>` grant).
     */
    thanksCredits: integer("thanks_credits"),
    /** When the reporter last opened the conversation. Operator messages after it are unread. */
    userReadAt: timestamp("user_read_at", { withTimezone: true }),
    /** When the operator last opened it. The reporter's messages after it are unread. */
    operatorReadAt: timestamp("operator_read_at", { withTimezone: true }),
    /** When the reporter last unwrapped a thank-you. Gifts sent after it are still wrapped. */
    thanksSeenAt: timestamp("thanks_seen_at", { withTimezone: true }),
    /**
     * Each side's last keystroke in the conversation, for the typing dots. A row column rather
     * than server memory because a serverless deploy has none shared between requests; "typing"
     * means within the last few seconds (`TYPING_FRESH_MS` in feedback-thread.ts).
     */
    userTypingAt: timestamp("user_typing_at", { withTimezone: true }),
    operatorTypingAt: timestamp("operator_typing_at", { withTimezone: true }),
    /** Where they were when they said it — route, plan, contact count. */
    context: jsonb("context").$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("feedback_kind_created_idx").on(t.kind, t.createdAt),
    index("feedback_user_created_idx").on(t.userId, t.createdAt),
    // Drives both the console's default filter and the nav's unresolved badge, and the
    // badge runs on every admin page render.
    index("feedback_status_created_idx").on(t.status, t.createdAt),
  ]
);

/**
 * Annotated screenshots attached to one feedback entry.
 *
 * A child table rather than a key in `feedback.context` because these are the largest
 * values a user can put in this schema: `recentFeedback` and the console's list query both
 * `select()` the parent bare, so an inline payload in the jsonb bag would ride along into
 * every list read and out into the RSC payload. Same discipline as
 * `src/lib/contact-avatar-url.ts` — the bytes stay server-side and are served through
 * `/api/feedback/screenshots/[shotId]`.
 *
 * `storage` is a real discriminator rather than a prefix to sniff off `blob_url`. Blob when
 * a store is configured, inline base64 otherwise — the same fork `persistAvatar` takes,
 * made explicit here because the two cases are cleaned up differently: a blob object has to
 * be deleted out of band, an inline row goes with its parent.
 */
export const feedbackScreenshots = pgTable(
  "feedback_screenshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    feedbackId: uuid("feedback_id")
      .notNull()
      .references(() => feedback.id, { onDelete: "cascade" }),
    /**
     * Denormalised from the parent. Two reasons, both load-bearing: the serving route's
     * owner check becomes one indexed read instead of a join, and `scripts/smoke-purge.ts`
     * only discovers tables that carry `user_id` — a cascade alone would leave this table
     * permanently outside the leak sweep.
     */
    /**
     * The conversation message it was sent with; null for the opening report's screenshots.
     * No foreign key: the messages table is created after this one, and a message only goes
     * away with its report, whose delete already cascades here.
     */
    messageId: uuid("message_id"),
    userId: text("user_id").notNull(),
    /** 0-based, the order they were attached in. The gallery renders in this order. */
    position: integer("position").notNull().default(0),
    /** What the user wrote about THIS shot. The whole point of annotating them. */
    note: text("note"),
    storage: text("storage").$type<"blob" | "inline">().notNull(),
    /**
     * Vercel Blob URL when `storage = 'blob'`. Written with a random suffix, unlike
     * avatars: their deterministic path makes the public URL guessable from an id that
     * appears in the DOM, and a screenshot of somebody's contact list must not be.
     */
    blobUrl: text("blob_url"),
    /**
     * Raw base64 when `storage = 'inline'`, with NO `data:` prefix. The prefix would be
     * pure overhead and an invitation to hand this column to a client component.
     */
    inlineData: text("inline_data"),
    /** Sniffed from the bytes on the server. The client's declared mime is discarded. */
    contentType: text("content_type").notNull(),
    /** Decoded size, recorded so cost and retention questions need not decode anything. */
    byteSize: integer("byte_size").notNull(),
    width: integer("width"),
    height: integer("height"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("feedback_screenshots_feedback_idx").on(t.feedbackId, t.position),
    index("feedback_screenshots_user_idx").on(t.userId),
  ]
);

/**
 * The conversation on one feedback report, between the reporter and the operator.
 *
 * Opens when the operator first replies — the report itself is the opening message and stays
 * on `feedback.text`. See `src/lib/feedback-thread.ts`.
 */
export const feedbackMessages = pgTable(
  "feedback_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    feedbackId: uuid("feedback_id")
      .notNull()
      .references(() => feedback.id, { onDelete: "cascade" }),
    /**
     * The REPORTER, whoever wrote this message — denormalised so the purge finds every row of
     * a deleted account's conversations, operator replies included, and the smoke-purge sweep
     * (which only discovers tables with `user_id`) covers the table.
     */
    userId: text("user_id").notNull(),
    author: text("author").$type<"user" | "operator">().notNull(),
    body: text("body").notNull(),
    /** Bonus credits this operator reply carried as a thank-you; the gift card renders under it. */
    credits: integer("credits"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("feedback_messages_feedback_idx").on(t.feedbackId, t.createdAt),
    index("feedback_messages_user_idx").on(t.userId),
  ]
);

/**
 * The landing page's "Interest list" — a mailing-list opt-in, not a signup gate. Anonymous,
 * so there's no `userId`: the only identity is the email itself.
 *
 * Deliberately not Clerk's `joinWaitlist()`. That call requires the whole instance's sign-up
 * mode to be "Waitlist", which would block this app's normal, already-live sign-up flow —
 * so this owns its own table instead, the same way `feedback` and `webhookDeliveries` do.
 */
export const interestListSignups = pgTable(
  "interest_list_signups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Normalized (trimmed + lowercased) by the server action before insert — the unique
     * index is a plain column, not a `lower()` expression, to stay covered by
     * `smoke-schema-ddl.ts`'s index-parity check the way `companies.nameNormalized` does. */
    email: text("email").notNull(),
    /** First-touch acquisition signal, same shape as `user_settings.signup_*`. */
    referrer: text("referrer"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    landingPath: text("landing_path"),
    /** Opaque, same convention as `user_settings.calendar_feed_token` — mints the one-click
     * unsubscribe link without exposing the row's uuid or requiring a session. */
    /**
     * Plaintext, only on rows written before v177 and not yet backfilled
     * (`src/lib/interest-list-tokens.ts`). New rows keep the hash for lookups and the
     * ciphertext for building the link again in a later email (audit L-05).
     */
    unsubscribeToken: text("unsubscribe_token"),
    unsubscribeTokenHash: text("unsubscribe_token_hash"),
    unsubscribeTokenEncrypted: text("unsubscribe_token_encrypted"),
    unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
    /**
     * Which planet the welcome email showed. Stored rather than recomputed so the note's
     * "you got Mercury" postscript stays true forever, and so the day-3 follow-up can show
     * the same one. See `WELCOME_PLANETS`.
     */
    welcomePlanet: text("welcome_planet"),
    /**
     * When the day-3 follow-up went out. Null means "still owed one"; the sweep claims a
     * row by stamping this before it sends, so a crash mid-batch cannot double-send.
     */
    followUpSentAt: timestamp("follow_up_sent_at", { withTimezone: true }),
    /**
     * Opaque token behind the public share link (`/interest?ref=…`) and the personal ticket
     * page (`/interest?me=…`). Separate from `unsubscribeToken` on purpose: this one is
     * designed to be pasted into public places, that one must never be. Nullable because
     * rows predate it; `joinInterestListCore` mints one the next time the address is
     * submitted.
     */
    shareToken: text("share_token"),
    /** Hash and ciphertext of the share token; the plaintext above only on pre-v177 rows. */
    shareTokenHash: text("share_token_hash"),
    shareTokenEncrypted: text("share_token_encrypted"),
    /**
     * The row whose share link brought this signup in — the referrer's `id`. Written once,
     * on insert, never on a rejoin. No FK, like every other cross-row reference here.
     */
    referredById: uuid("referred_by_id"),
    /**
     * The highest referral tier (its `at`) this row has been mailed about. Raised with a
     * conditional update before the mail goes out, so each tier is mailed once (audit L-20).
     */
    referralTierMailed: integer("referral_tier_mailed").notNull().default(0),
    /**
     * The name on the pass, collected in the join's second step. Null until then — and for
     * every row from before the step existed, and for anyone who left after step one.
     * Written once (`saveInterestListNameCore` only fills a null), so a shared link cannot
     * be used to rename someone.
     */
    firstName: text("first_name"),
    lastName: text("last_name"),
    /**
     * The public referral path, `/waitlist/<slug>`: the address's local part, with a numeric
     * suffix when two addresses share one (`sam`, `sam-2`). Claimed lazily by
     * `claimReferralSlug` the first time a ticket is read, so rows from before it existed get
     * one too. Never changes once set — links already sent must keep working — and is kept
     * after someone leaves, so their old link cannot be re-issued to a stranger.
     */
    referralSlug: text("referral_slug"),
    /**
     * How many times this person opened their own pass (`?me=` / re-entered their email to
     * see standing). Debounced in `recordPassCheck` so a refresh or the progress poll cannot
     * inflate it. Null `passLastCheckedAt` means they have never come back to look.
     */
    passCheckCount: integer("pass_check_count").default(0).notNull(),
    passLastCheckedAt: timestamp("pass_last_checked_at", { withTimezone: true }),
    /**
     * When an operator adds someone from an in-person event, the event name shown in the
     * welcome email ("you filled out the interest form at …"). Null for ordinary web signups.
     */
    signupEventLabel: text("signup_event_label"),
    /** The per-tab analytics session id at join time (the beacon's `pv_sid`), when the page sent one. */
    joinSessionId: text("join_session_id"),
    /** The account this person became, set when an invite is claimed. Replaces the email-equality join. */
    userId: text("user_id"),
    /** When that happened. Time-to-convert from the waitlist is `converted_at - created_at`. */
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("interest_list_signups_email_uidx").on(t.email),
    uniqueIndex("interest_list_signups_referral_slug_uidx").on(t.referralSlug),
    uniqueIndex("interest_list_signups_token_uidx").on(t.unsubscribeToken),
    index("interest_list_signups_created_idx").on(t.createdAt),
    uniqueIndex("interest_list_signups_share_token_uidx").on(t.shareToken),
    uniqueIndex("interest_list_signups_unsub_hash_uidx").on(t.unsubscribeTokenHash),
    uniqueIndex("interest_list_signups_share_hash_uidx").on(t.shareTokenHash),
    index("interest_list_signups_referred_by_idx").on(t.referredById),
  ]
);

/**
 * One row per voter in the waitlist page's feature poll. `voterKey` is the identity:
 * `signup:<interest_list_signups.id>` when the visitor came in on a resolving `?me=` pass,
 * otherwise `cookie:<id>` from the `wp_voter` cookie. It is unique, so a vote is an upsert
 * and changing your mind moves the row rather than adding one.
 *
 * `optionId` is validated against `POLL_OPTIONS` in `lib/waitlist-poll.ts` before insert, and
 * is deliberately not constrained here: the option list is code, and retiring an option
 * must not need a migration. Votes for an id no longer listed are ignored by the tally.
 * `signupId` has no FK, like every other cross-row reference in the interest-list tables.
 */
export const waitlistPollVotes = pgTable(
  "waitlist_poll_votes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The voter's top pick (most stars; ties to authored order). Kept for the admin console
     * and older readers; the tally reads `stars`. */
    optionId: text("option_id").notNull(),
    voterKey: text("voter_key").notNull(),
    signupId: uuid("signup_id"),
    /**
     * Stars per option id, e.g. `{"network-chat": 2, "events": 1}` (v134). Null on votes cast
     * before stars existed: those count as the whole base budget on `option_id`.
     */
    stars: jsonb("stars").$type<Record<string, number>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("waitlist_poll_votes_voter_uidx").on(t.voterKey),
    index("waitlist_poll_votes_option_idx").on(t.optionId),
  ]
);

/**
 * An operator-composed note to the interest list — the "occasional note on what's new" the
 * landing page promises, which the two automated emails do not cover.
 *
 * The body is stored as plain text, not HTML: the operator writes prose and the send wraps
 * it in the same shell the welcome note uses, so a broadcast cannot drift from the product's
 * look or ship broken markup to a whole list.
 */
export const broadcasts = pgTable(
  "broadcasts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    /** `draft` until a send starts, `sending` while it runs, then `sent`. */
    status: text("status").$type<"draft" | "sending" | "sent">().default("draft").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    recipientCount: integer("recipient_count").default(0).notNull(),
    sentCount: integer("sent_count").default(0).notNull(),
    failedCount: integer("failed_count").default(0).notNull(),
  },
  (t) => [index("broadcasts_created_idx").on(t.createdAt)]
);

/**
 * One row per (broadcast, recipient), which is what makes a send resumable and at-most-once.
 *
 * Without it, a send that dies halfway can only be retried by mailing everyone again —
 * double-sending a broadcast to the whole list being about the worst failure this feature
 * has. The unique index is the guarantee: a second attempt cannot re-insert a recipient it
 * already has.
 */
export const broadcastRecipients = pgTable(
  "broadcast_recipients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    broadcastId: uuid("broadcast_id").notNull(),
    signupId: uuid("signup_id").notNull(),
    /** Denormalised so the record survives the signup row being deleted. */
    email: text("email").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("broadcast_recipients_pair_uidx").on(t.broadcastId, t.signupId),
    index("broadcast_recipients_broadcast_idx").on(t.broadcastId),
  ]
);

/**
 * Money, as events rather than as a headcount.
 *
 * The console previously derived MRR as `subscribers × $5`, which cannot see a mid-month
 * cancellation, a refund, or a plan change — it reports the same number the day before and
 * the day after someone leaves. This table records what each billing webhook MEANT
 * financially; `webhook_deliveries` already records that one arrived.
 *
 * `mrrDeltaCents` is signed and is the whole point: summing it over a period gives real
 * MRR movement. One-time revenue (Lifetime) carries `amountCents` with a zero delta, so it
 * never inflates a recurring figure.
 *
 * UNIQUE ON (source, event_id), unlike `webhook_deliveries` which deliberately has no such
 * constraint. That table wants the retry count — "this was delivered 6 times" is its best
 * signal. Here a redelivery would double-count money, and correctness must not depend on
 * every future reader remembering to deduplicate. The retry information is not lost; it
 * still lives one table over.
 */
/**
 * What a billing event meant financially.
 *
 * Declared here rather than in `billing-events.ts` because the column's `$type` and the
 * module's union were previously spelled out separately, in two files, with nothing
 * keeping them in step — a kind added to one and forgotten in the other type-checks
 * cleanly and mis-sorts money at runtime.
 *
 * `kind` is a plain `text` column with no CHECK and no `pgEnum`, so adding a member here
 * needs no DDL and no `SCHEMA_VERSION` bump.
 *
 * `payment` is recurring cash actually received (an invoice paid). It is deliberately
 * distinct from `lifetime`, which is one-time cash: folding the two together is the
 * easiest way to produce a "one-time revenue" figure that quietly includes subscription
 * renewals.
 */
export type BillingEventKind =
  | "new"
  | "expansion"
  | "contraction"
  | "churn"
  | "reactivation"
  | "lifetime"
  /** A $5 credit pack (pricing v2): one-time cash, never MRR. */
  | "credit_pack"
  | "payment"
  | "refund"
  | "payment_failed";

export const billingEvents = pgTable(
  "billing_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: text("source").$type<"clerk" | "stripe">().notNull(),
    /** The provider's delivery id — `svix-id` for Clerk, the event id for Stripe. */
    eventId: text("event_id").notNull(),
    kind: text("kind").$type<BillingEventKind>().notNull(),
    userId: text("user_id"),
    /** Cash moved, always positive. Zero for a pure status change. */
    amountCents: integer("amount_cents").default(0).notNull(),
    /** Signed change to recurring revenue. Zero for one-time and non-recurring events. */
    mrrDeltaCents: integer("mrr_delta_cents").default(0).notNull(),
    /** When it counts, which is not always when it arrived — webhooks lag and retry. */
    effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("billing_events_source_event_uidx").on(t.source, t.eventId),
    index("billing_events_effective_idx").on(t.effectiveAt),
    index("billing_events_user_effective_idx").on(t.userId, t.effectiveAt),
    index("billing_events_kind_effective_idx").on(t.kind, t.effectiveAt),
  ]
);

/**
 * What Orbit pays to keep the lights on, one row per provider per month.
 *
 * Entered by hand rather than pulled from an API. Five numbers a month does not justify a
 * third-party integration, an auth flow and a new failure mode — and the shape of this
 * table does not change when it eventually does, so automating later costs nothing now.
 *
 * Without this, "money out" is AI spend only, which is mostly the USER's spend (production
 * is strictly BYOK) — so gross margin was not merely unknown, it was systematically
 * misleading.
 */
export const infraCosts = pgTable(
  "infra_costs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: text("provider").notNull(),
    /** First day of the month it covers, so ordering and range queries are plain dates. */
    periodMonth: timestamp("period_month", { withTimezone: true }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("infra_costs_provider_month_uidx").on(t.provider, t.periodMonth),
    index("infra_costs_month_idx").on(t.periodMonth),
  ]
);

/**
 * Every time a plan gate refused someone.
 *
 * NOT an error, and deliberately not stored as one. A free user hitting a paywall is the
 * product working; filing it under `error_events` would put "someone wanted to pay us" on
 * the Health screen next to broken OAuth tokens and corrupt the meaning of both.
 *
 * This is the only evidence of demand for a feature the user could not reach. A wall
 * somebody bounces off repeatedly is a feature they would pay for; a wall nobody ever
 * reaches is in the wrong tier. Neither fact is knowable from `usage_events`, which by
 * definition only records what did happen.
 *
 * `plan` is denormalised on purpose — the point of the row is what their plan was AT THE
 * TIME, and reading it back off `user_settings` later gives the answer for today instead.
 */
export const gateEvents = pgTable(
  "gate_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** A `FeatureKey` from `@/lib/entitlements`, or "contacts" for the free cap. */
    feature: text("feature").notNull(),
    plan: text("plan").$type<"free" | "orbit" | "max" | "lifetime">().notNull(),
    /**
     * The cheapest plan that would have let them through (`unlockPlanFor`). Null on rows
     * written before pricing v2.
     */
    unlockPlan: text("unlock_plan").$type<"free" | "orbit" | "max">(),
    /** Route or action that hit the wall, for locating it in the product. */
    context: jsonb("context").$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("gate_events_feature_created_idx").on(t.feature, t.createdAt),
    index("gate_events_user_created_idx").on(t.userId, t.createdAt),
    // ADMIN_V2_STATEMENTS (v187): the retention prune deletes by created_at.
    index("gate_events_created_idx").on(t.createdAt),
  ]
);

/**
 * Managed-AI credits (pricing v2). 1 credit = $0.01 of model cost at Orbit's provider rates,
 * stored as cost-micros (1 credit = 10,000 micros) so a settlement is exact to the call.
 *
 * One row per grant: a cycle's allowance, a purchased pack, or an admin adjustment. The grant
 * rows ARE the balance — there is no denormalised total to drift. Spendable credit is the sum
 * of `micros_remaining` over active grants that are usable right now:
 *  - allowance: inside [period_start, period_end); it never rolls over.
 *  - pack: while the account is on a plan with managed AI. A downgrade FREEZES packs by this
 *    rule alone — nothing is written, so a resubscribe finds them exactly as they were.
 *  - starter: always (a Free account's one-time grant, `starter:<user>`).
 * Consumption spends allowance first, then starter, then adjustments, then packs oldest-first.
 *
 * `grant_key` is the idempotency key: `pack:cs:<checkout session>` for a pack (so a retried
 * webhook grants once), `allowance:<user>:<period start>` for an allowance.
 *
 * `user_id` is nullable so "delete all my data" (which keeps the account) can anonymise the
 * rows the way it anonymises `billing_events`. Deleting the account itself deletes them
 * (audit M-09): their keys embed the account id, and the money record is `billing_events`.
 */
export const creditGrants = pgTable(
  "credit_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id"),
    kind: text("kind").$type<"allowance" | "starter" | "pack" | "adjustment">().notNull(),
    grantKey: text("grant_key").notNull(),
    /** The plan whose allowance this is (allowance rows only). */
    plan: text("plan").$type<"free" | "orbit" | "max" | "lifetime">(),
    microsGranted: integer("micros_granted").notNull(),
    microsRemaining: integer("micros_remaining").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }),
    periodEnd: timestamp("period_end", { withTimezone: true }),
    /** What the buyer paid, in cents (packs only) — the liability is priced from this. */
    amountCents: integer("amount_cents"),
    /** The Stripe object behind a pack (`cs_…`), so a refund or dispute can find it. */
    stripeRef: text("stripe_ref"),
    status: text("status").$type<"active" | "revoked">().default("active").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
    /** Unused micros taken back by the revocation. */
    microsRevoked: integer("micros_revoked"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("credit_grants_key_uidx").on(t.grantKey),
    index("credit_grants_user_idx").on(t.userId, t.kind, t.status),
    index("credit_grants_stripe_ref_idx").on(t.stripeRef),
  ]
);

/**
 * One row per account that has ever held credits. It carries no balance: it exists to be
 * LOCKED. Placing a hold first touches this row inside the same atomic batch, so two
 * concurrent calls for one account serialise and the second sees the first's hold. That is
 * the whole in-flight guard — at zero credits at most the one call already running finishes.
 */
export const creditAccounts = pgTable("credit_accounts", {
  userId: text("user_id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * A managed-AI call in flight: its estimated cost is held against the balance until the
 * call settles at its real token cost, then the row is deleted. A hold whose call died
 * without settling simply expires — it is never charged.
 */
export const creditHolds = pgTable(
  "credit_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    micros: integer("micros").notNull(),
    operation: text("operation").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("credit_holds_user_idx").on(t.userId, t.expiresAt),
    index("credit_holds_expires_idx").on(t.expiresAt),
  ]
);

/**
 * Per-plan monthly meters that are counts rather than money or audio seconds: hosted Apollo
 * enrichments today. One row per (user, meter, period), incremented atomically with a
 * conditional upsert so the cap holds under concurrency. `period_key` is `YYYY-MM` (UTC).
 */
export const planMeterUsage = pgTable(
  "plan_meter_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    meter: text("meter").$type<"hosted_enrichment">().notNull(),
    periodKey: text("period_key").notNull(),
    used: integer("used").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("plan_meter_usage_uidx").on(t.userId, t.meter, t.periodKey)]
);

/**
 * Surfaces an operator has hidden from every user. The one genuinely global table in the
 * schema — no `user_id`, because the whole point is that it applies to everybody.
 *
 * PRESENCE IS THE FLAG: a row exists only for a hidden surface, and unhiding deletes it.
 * Storing a boolean per surface instead would mean seeding a row for every entry in
 * `SURFACES`, so adding a surface to that registry would need a migration before it could
 * be toggled. This way the registry is free to grow in a single commit.
 *
 * `surface_key` is a key from `@/lib/surfaces` and deliberately has no foreign key to
 * anything — a key retired from the registry leaves a harmless orphan row rather than
 * blocking the deploy that retired it.
 */
/**
 * The global constellation filter: whether `/graph` shows only people the user has actually
 * engaged with, and how much LinkedIn back-and-forth counts as engagement.
 *
 * A single row, pinned by a CHECK the way `schema_migrations` is. Not a key on
 * `app_surface_flags`, which is a row-presence-means-hidden set with nowhere to put an
 * integer — and whose writer validates every key against the pure `SURFACES` registry, so a
 * non-surface key smuggled in there would surface in every nav filter and route guard.
 *
 * Operator-scoped on purpose: this is a product decision about what the chart means, in the
 * same spirit as `app_surface_flags`, not a per-user preference.
 */
export const constellationSettings = pgTable("constellation_settings", {
  id: integer("id").primaryKey().default(1),
  filterEnabled: boolean("filter_enabled").notNull().default(true),
  /** Inbound/outbound `linkedin_message` counts a contact needs to qualify on messages alone. */
  minInboundMessages: integer("min_inbound_messages").notNull().default(3),
  minOutboundMessages: integer("min_outbound_messages").notNull().default(3),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** The admin who last changed it. Kept for the audit trail's benefit, not read by the app. */
  updatedBy: text("updated_by"),
});

/**
 * Site-wide switches an operator flips from the admin console. A single row, pinned by a
 * CHECK the way `constellation_settings` is.
 *
 * `stealth_enabled` is null until an admin first touches it, and null defers to the
 * `SITE_STEALTH` env var — so a deployment that has never been toggled keeps behaving the
 * way its environment says. `stealth_since` is when stealth was last switched ON: accounts
 * created after it need an invitation to get in (`src/lib/site-access.ts`).
 */
/**
 * The brand color Orbit learned for a company or school outside the curated table in
 * `src/lib/brand-colors.ts` — from the organization's own website icon, or the official
 * color Wikidata records for it. Global rather than per user: an organization's color is a
 * public fact, and learning Acme's color once serves everyone who knows someone there.
 *
 * `name_key` is `normalizeCompanyName` (trimmed, lowercased, whitespace collapsed), which
 * SQL can compute too, so a user's companies and schools join to it without a round trip.
 * A lookup that found nothing is still a row (`hex` null), so it is not retried on every
 * page load; `src/lib/org-brand-learn.ts` retries those after a while.
 */
export const orgBrandColors = pgTable(
  "org_brand_colors",
  {
    nameKey: text("name_key").notNull(),
    kind: text("kind").$type<"company" | "school">().notNull(),
    name: text("name").notNull(),
    hex: text("hex"),
    domain: text("domain"),
    source: text("source").$type<"wikidata_color" | "icon" | "none">().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("org_brand_colors_key_uidx").on(t.nameKey, t.kind)]
);

/**
 * Cross-user LinkedIn photo cache, keyed by the profile slug (`contacts.linkedin_slug`, so
 * reads JOIN on it). Global: no user_id. `imageUrl` null = looked and found nothing. Public
 * lookups (Unavatar, Microlink) only; never an extension capture (those stay with the
 * account) nor a mailbox or enrichment provider's photo.
 * A row is deleted once no contact in any account carries the slug; `blockedAt` rows stay
 * (admin takedown) so the slug is never fetched again.
 */
export const linkedinAvatars = pgTable(
  "linkedin_avatars",
  {
    slug: text("slug").primaryKey(),
    imageUrl: text("image_url"),
    source: text("source").$type<"linkedin_direct" | "unavatar" | "microlink" | "extension">().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
    checkMisses: integer("check_misses").default(0).notNull(),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    blockedBy: text("blocked_by"),
  },
  (t) => [
    index("linkedin_avatars_resolved_at_idx").on(t.resolvedAt),
    index("linkedin_avatars_next_check_idx").on(t.nextCheckAt),
  ]
);

/**
 * Cross-user photo cache for people found by email (`src/lib/shared-avatars.ts`), the email
 * twin of `linkedinAvatars`: keyed by sha256 of the lowercased, trimmed address, never the
 * address itself. Public lookups (Gravatar, Libravatar) only; never a Google/Outlook mailbox photo, an
 * extension capture or an upload. `imageUrl` null = looked and found nothing. Deleted once no
 * contact in any account has the address; `blockedAt` rows stay (admin takedown).
 */
export const emailAvatars = pgTable("email_avatars", {
  emailHash: text("email_hash").primaryKey(),
  imageUrl: text("image_url"),
  source: text("source").$type<"gravatar" | "libravatar">().notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
  nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
  checkMisses: integer("check_misses").default(0).notNull(),
  blockedAt: timestamp("blocked_at", { withTimezone: true }),
  blockedBy: text("blocked_by"),
});

/**
 * Work history found by a public web search (`src/lib/public-work-history.ts`), shared across
 * accounts by LinkedIn profile slug like `linkedinAvatars`: only confident web answers, never
 * an extension capture, a typed field or an import. A blocked row (admin takedown) has no answer
 * and stops the slug being shared or rewritten.
 */
export const publicWorkHistory = pgTable("public_work_history", {
  slug: text("slug").primaryKey(),
  answer: jsonb("answer").$type<{ headline: string | null; experiences: unknown[]; sources: Array<{ url: string; title: string | null }> }>(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
  blockedAt: timestamp("blocked_at", { withTimezone: true }),
  blockedBy: text("blocked_by"),
});

export const siteSettings = pgTable("site_settings", {
  id: integer("id").primaryKey().default(1),
  stealthEnabled: boolean("stealth_enabled"),
  stealthSince: timestamp("stealth_since", { withTimezone: true }),
  /**
   * Whether the waitlist page shows its "Take it for a spin" product demo. Null means never
   * set, which reads as ON: the switch exists to take the demo down, not to put it up.
   */
  waitlistDemoEnabled: boolean("waitlist_demo_enabled"),
  /**
   * The admin console's managed-AI switch. True = paused: Pro and Max fall back to "add your
   * own key" and no call runs on Orbit's provider keys. Null = never set, which reads as
   * running everywhere (`managedAiPausedDefault`). The `ORBIT_MANAGED_AI=off` env kill switch
   * still wins over this.
   */
  managedAiPaused: boolean("managed_ai_paused"),
  /**
   * The admin console's web-search switch. True = no hosted web search runs for anyone, on
   * any key (`src/lib/web-search-budget.ts`). Null = never set, which reads as running.
   */
  webSearchPaused: boolean("web_search_paused"),
  /** Orbit Voice is opt-in, including for admins. No row/null means off. */
  orbitVoiceEnabled: boolean("orbit_voice_enabled").default(false),
  orbitVoiceChangedAt: timestamp("orbit_voice_changed_at", { withTimezone: true }),
  orbitVoiceConfig: jsonb("orbit_voice_config").$type<VoiceConfig>(),
  orbitVoiceHealth: jsonb("orbit_voice_health").$type<VoiceHealthMap>(),
  /** Orbit's own emails: who each one is switched on for, by email id. Absent = its default. */
  mailModes: jsonb("mail_modes").$type<Partial<Record<MailId, MailMode>>>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  /** The admin who last changed it. Kept for the audit trail's benefit, not read by the app. */
  updatedBy: text("updated_by"),
});

export const appSurfaceFlags = pgTable("app_surface_flags", {
  surfaceKey: text("surface_key").primaryKey(),
  hiddenAt: timestamp("hidden_at", { withTimezone: true }).defaultNow().notNull(),
  /** The admin who hid it. Kept for the audit trail's benefit, not read by the app. */
  hiddenBy: text("hidden_by").notNull(),
});

/**
 * Manually-entered spend, for the YC-mode Runway page's burn calculation. No integration
 * exists to pull this automatically — Orbit has no bank/accounting connection.
 */
export const startupExpenses = pgTable(
  "startup_expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    category: text("category").notNull(),
    amountUsd: real("amount_usd").notNull(),
    incurredAt: timestamp("incurred_at", { withTimezone: true }).notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // `loadRunwayMetrics` filters and sorts on this column on every Runway page load.
  (t) => [index("startup_expenses_incurred_idx").on(t.incurredAt)]
);

/** Point-in-time cash-on-hand entries. The latest row is "current" cash for Runway. */
export const cashSnapshots = pgTable(
  "cash_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    balanceUsd: real("balance_usd").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // `loadRunwayMetrics` reads only the latest row (`ORDER BY as_of DESC LIMIT 1`).
  (t) => [index("cash_snapshots_as_of_idx").on(t.asOf)]
);

/** Manually-logged acquisition spend by channel, for the Unit Economics CAC calculation. */
export const acquisitionSpend = pgTable(
  "acquisition_spend",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channel: text("channel").notNull(),
    amountUsd: real("amount_usd").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // `loadUnitEconomics` sums rows by `created_at` (see that function's comment for why it's
  // not `period_start`/`period_end`), on every Unit Economics page load.
  (t) => [index("acquisition_spend_created_idx").on(t.createdAt)]
);

export const fundraisingRounds = pgTable(
  "fundraising_rounds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    targetUsd: real("target_usd").notNull(),
    status: text("status").$type<"open" | "closed">().notNull().default("open"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("fundraising_rounds_created_idx").on(t.createdAt)]
);

/** No FK-cascade delete: closing/deleting a round should not silently erase commitments. */
export const fundraisingInvestors = pgTable(
  "fundraising_investors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    roundId: uuid("round_id").notNull().references(() => fundraisingRounds.id),
    name: text("name").notNull(),
    amountUsd: real("amount_usd").notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull(),
    /**
     * When the money actually landed. `null` means committed but not wired.
     *
     * Without this the page summed commitments and called the result "Raised", which is
     * the optimistic reading — a term sheet and a bank transfer are not the same event.
     * Rows written before this column existed read as not-yet-received rather than being
     * backfilled from `committed_at`, because assuming every past commitment wired would
     * invent a fact to make an old number look better.
     */
    receivedAt: timestamp("received_at", { withTimezone: true }),
    note: text("note"),
  },
  (t) => [
    // The FK `loadFundingTotals` buckets investors by in JS today — indexed so a
    // future SQL-side join or per-round lookup doesn't inherit an unindexed scan.
    index("fundraising_investors_round_idx").on(t.roundId),
    index("fundraising_investors_committed_idx").on(t.committedAt),
  ]
);

/**
 * Money the company was given that costs no equity: grants, competition prizes, cloud and
 * model credits, accelerator cash, and loans.
 *
 * Kept as its own table rather than folded into `fundraising_investors` because the
 * lifecycles genuinely differ. A commitment is measured against a round's target and has a
 * `NOT NULL` round FK; non-dilutive money has no round, no target, and can *expire*. The
 * two meet in `computeCapitalTotals`, which is the single place that decides what counts.
 *
 * `kind` and `form` look like two discriminators for one idea and are not — do not collapse
 * them. `form` is not derivable from `kind`: some grants are disbursed as compute credits,
 * some prizes are credit packages, some accelerator awards are cash. **`form` changes the
 * arithmetic** (in-kind never enters a cash total); `kind` is only a label to group by.
 *
 * Amounts are `real` USD to match every other number in the YC-mode subsystem
 * (`startup_expenses`, `cash_snapshots`, `acquisition_spend`, `fundraising_investors`).
 * The `amount_cents` integers elsewhere exist because those numbers arrive from Stripe as
 * integer cents — that is fidelity at an API boundary, not a house style to copy here.
 */
export const nonDilutiveFunding = pgTable(
  "non_dilutive_funding",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Who gave it: "AWS Activate", "Anthropic", "UNC CS Founded". */
    source: text("source").notNull(),
    kind: text("kind")
      .$type<"credit" | "grant" | "prize" | "accelerator" | "loan" | "other">()
      .notNull(),
    form: text("form").$type<"cash" | "in_kind">().notNull().default("cash"),
    /**
     * Loans and revenue-based financing. Stored rather than derived from `kind === "loan"`
     * so that a grant with a clawback clause can be marked repayable too.
     */
    repayable: boolean("repayable").notNull().default(false),
    repaidUsd: real("repaid_usd").notNull().default(0),
    amountUsd: real("amount_usd").notNull(),
    awardedAt: timestamp("awarded_at", { withTimezone: true }).notNull(),
    /** `null` means awarded but not yet landed (or, for credits, not yet activated). */
    receivedAt: timestamp("received_at", { withTimezone: true }),
    /** Credits expire and grants have use-by dates. Expired money counts as nothing. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // The Funding page lists newest-award-first; nothing filters on the other dates, so they
  // stay unindexed until something does.
  (t) => [index("non_dilutive_funding_awarded_idx").on(t.awardedAt)]
);

export const contactsRelations = relations(contacts, ({ one, many }) => ({
  interactions: many(interactions),
  reminders: many(reminders),
  contactTags: many(contactTags),
  embeddings: many(contactEmbeddings),
  brief: one(contactBriefs, { fields: [contacts.id], references: [contactBriefs.contactId] }),
  profile: one(contactProfiles, {
    fields: [contacts.id],
    references: [contactProfiles.contactId],
  }),
  experiences: many(contactExperiences),
  opportunities: many(contactOpportunities),
}));

export const tagsRelations = relations(tags, ({ many }) => ({
  contactTags: many(contactTags),
}));

export const contactTagsRelations = relations(contactTags, ({ one }) => ({
  contact: one(contacts, {
    fields: [contactTags.contactId],
    references: [contacts.id],
  }),
  tag: one(tags, {
    fields: [contactTags.tagId],
    references: [tags.id],
  }),
}));

export const interactionsRelations = relations(interactions, ({ one, many }) => ({
  contact: one(contacts, {
    fields: [interactions.contactId],
    references: [contacts.id],
  }),
  mentions: many(interactionMentions),
  actionItems: many(actionItems),
}));

export const noteBatchesRelations = relations(noteBatches, ({ many }) => ({
  reminders: many(reminders),
}));
export const interactionMentionsRelations = relations(interactionMentions, ({ one }) => ({
  interaction: one(interactions, { fields: [interactionMentions.interactionId], references: [interactions.id] }),
  contact: one(contacts, { fields: [interactionMentions.contactId], references: [contacts.id] }),
}));
export const actionItemsRelations = relations(actionItems, ({ one }) => ({
  interaction: one(interactions, { fields: [actionItems.interactionId], references: [interactions.id] }),
  contact: one(contacts, { fields: [actionItems.contactId], references: [contacts.id] }),
}));
export const contactBriefsRelations = relations(contactBriefs, ({ one }) => ({
  contact: one(contacts, { fields: [contactBriefs.contactId], references: [contacts.id] }),
}));
export const contactOpportunitiesRelations = relations(contactOpportunities, ({ one }) => ({
  contact: one(contacts, { fields: [contactOpportunities.contactId], references: [contacts.id] }),
  interaction: one(interactions, { fields: [contactOpportunities.sourceInteractionId], references: [interactions.id] }),
}));

export const reminderListsRelations = relations(reminderLists, ({ many }) => ({
  reminders: many(reminders),
}));

export const remindersRelations = relations(reminders, ({ one }) => ({
  contact: one(contacts, {
    fields: [reminders.contactId],
    references: [contacts.id],
  }),
  list: one(reminderLists, {
    fields: [reminders.listId],
    references: [reminderLists.id],
  }),
  noteBatch: one(noteBatches, { fields: [reminders.noteBatchId], references: [noteBatches.id] }),
}));

export const suggestedRemindersRelations = relations(
  suggestedReminders,
  ({ one }) => ({
    contact: one(contacts, {
      fields: [suggestedReminders.contactId],
      references: [contacts.id],
    }),
  })
);

export const contactEmbeddingsRelations = relations(
  contactEmbeddings,
  ({ one }) => ({
    contact: one(contacts, {
      fields: [contactEmbeddings.contactId],
      references: [contacts.id],
    }),
  })
);

export const contactProfilesRelations = relations(contactProfiles, ({ one }) => ({
  contact: one(contacts, {
    fields: [contactProfiles.contactId],
    references: [contacts.id],
  }),
}));

export const contactExperiencesRelations = relations(contactExperiences, ({ one }) => ({
  contact: one(contacts, {
    fields: [contactExperiences.contactId],
    references: [contacts.id],
  }),
}));

export const outreachCampaignsRelations = relations(
  outreachCampaigns,
  ({ many }) => ({
    prospects: many(outreachProspects),
  })
);

export const outreachProspectsRelations = relations(
  outreachProspects,
  ({ one, many }) => ({
    campaign: one(outreachCampaigns, {
      fields: [outreachProspects.campaignId],
      references: [outreachCampaigns.id],
    }),
    contact: one(contacts, {
      fields: [outreachProspects.contactId],
      references: [contacts.id],
    }),
    messages: many(outreachMessages),
  })
);

export const outreachMessagesRelations = relations(
  outreachMessages,
  ({ one }) => ({
    prospect: one(outreachProspects, {
      fields: [outreachMessages.prospectId],
      references: [outreachProspects.id],
    }),
  })
);

export const chatThreadsRelations = relations(chatThreads, ({ many }) => ({
  messages: many(chatMessages),
}));

export const chatMessagesRelations = relations(chatMessages, ({ one }) => ({
  thread: one(chatThreads, {
    fields: [chatMessages.threadId],
    references: [chatThreads.id],
  }),
}));

export const recruitersRelations = relations(recruiters, ({ many }) => ({
  links: many(userRecruiterLinks),
}));

export const userRecruiterLinksRelations = relations(
  userRecruiterLinks,
  ({ one }) => ({
    recruiter: one(recruiters, {
      fields: [userRecruiterLinks.recruiterId],
      references: [recruiters.id],
    }),
    contact: one(contacts, {
      fields: [userRecruiterLinks.contactId],
      references: [contacts.id],
    }),
  })
);

/**
 * Rolling-window request counters for the browser extension API.
 *
 * One row per user. The AI window is tracked separately and kept much tighter
 * because those calls spend the user's own provider credits.
 */
export const extensionUsage = pgTable("extension_usage", {
  userId: text("user_id").primaryKey(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  requestCount: integer("request_count").default(0).notNull(),
  aiWindowStartedAt: timestamp("ai_window_started_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  aiCount: integer("ai_count").default(0).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  /** First authenticated request ever. Written once; `window_started_at` is overwritten every minute. */
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
  /** The extension build that made the latest request (`X-Orbit-Extension-Version`), semver only. */
  version: text("version"),
});

/* ==================================================================================
 * Events — conferences, meetups and parties you attended.
 *
 * NAMING, read this before adding anything here. "Event" means two different things in
 * this codebase and they must not be conflated:
 *
 *   - `NetworkEvent` (`src/lib/ingest/events.ts`) is an *interaction* — a meeting, an
 *     email, a call — the unit every connector produces and `ingestEvents` writes to the
 *     `interactions` table. `POST /api/v1/events` ingests those.
 *   - `events` (this table) is a *place you went*: a conference with a public page, a
 *     cover image, and a guest list.
 *
 * The two meet in exactly one spot, and it is deliberate: connecting an attendee produces
 * a `NetworkEvent` whose `externalIdBase` is `evt:<eventId>` and whose interaction lands
 * with `interaction_type = 'event'` — a value `src/lib/interaction-types.ts` already
 * defines as "Met them at a conference, talk or mixer". Nothing in `src/lib/events/` may
 * export a type named `NetworkEvent`.
 * ================================================================================== */

export const events = pgTable(
  "events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    /**
     * Nullable on purpose. A roster pasted from a badge scan months later often arrives
     * before anyone remembers the date, and refusing the row over a missing date would
     * push the user back to free-text notes — the exact thing this table replaces.
     */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    timezone: text("timezone"),
    venue: text("venue"),
    city: text("city"),
    /** The public event page. Also the enrichment input and the "more info" link. */
    url: text("url"),
    /**
     * Whether you ran this event or merely turned up — a column, not just UI copy, because
     * it decides what Orbit can honestly offer. A full guest list is reachable through a
     * provider API only for `hosted`; for `attended` the roster is always pasted or
     * uploaded. Keeping it in the schema is what stops that distinction from drifting.
     */
    role: text("role").$type<"attended" | "hosted">().default("attended").notNull(),
    /** How the event row itself got here, as distinct from how its roster did. */
    source: text("source")
      .$type<"manual" | "page" | "luma" | "eventbrite">()
      .default("manual")
      .notNull(),
    provider: text("provider").$type<"luma" | "eventbrite">(),
    providerEventId: text("provider_event_id"),
    description: text("description"),
    /**
     * Who ran it, from the page's `organizer`. Inert by design: displayed on the event and
     * never folded into contacts, so reading a page still creates no people.
     */
    organizerName: text("organizer_name"),
    organizerUrl: text("organizer_url"),
    /**
     * `eventAttendanceMode`. Earns a column because it changes what an interaction MEANS —
     * "met them there" reads differently for a Zoom room — and because it explains a blank
     * venue on an online event instead of leaving it looking like failed enrichment.
     */
    attendanceMode: text("attendance_mode").$type<"offline" | "online" | "mixed">(),
    /** Durable Blob URL once persisted; falls back to the remote URL without Blob storage. */
    coverImageUrl: text("cover_image_url"),
    coverSourceUrl: text("cover_source_url"),
    /** Raw derived accent as `#rrggbb`. NEVER rendered directly — clamped for contrast first. */
    themeColor: text("theme_color"),
    themeSource: text("theme_source").$type<"meta" | "jsonld" | "image" | "hash">(),
    /** 0/1 per house convention. Set when the user picks a colour, which then sticks. */
    themeLocked: integer("theme_locked").default(0).notNull(),
    /** As the host reports it. May legitimately exceed the number of roster rows we hold. */
    attendeeCount: integer("attendee_count"),
    notes: text("notes"),
    /**
     * Which discovery source put this event here, or null when the user added it themselves.
     *
     * Separate from `source` because enrichment overwrites that with `'page'` the moment it
     * reads the event's own link. `source` therefore answers "what was this row last read
     * from"; this answers "how did it get here", which is what the card's badge shows and
     * what makes an auto-added event explainable rather than mysterious.
     */
    discoveredVia: text("discovered_via").$type<
      "gcal" | "ics" | "luma_ics" | "partiful_ics" | "gmail"
    >(),
    /** What the user said they would do, where the source reported it. */
    rsvpStatus: text("rsvp_status").$type<
      "going" | "maybe" | "waitlist" | "invited" | "cancelled"
    >(),
    /**
     * Whether `role` is the user's own statement or something we worked out.
     *
     * Discovery has to guess — a calendar invite does not say whether you are running the
     * event — and a later signal (the host API listing it) is allowed to correct a guess.
     * It is never allowed to correct the user, so an edit sets this to `'user'` and the
     * promotion path skips those rows.
     */
    roleSource: text("role_source").$type<"user" | "inferred">(),
    /**
     * "Not mine" — a soft hide, so the undo is one click and the row keeps its roster.
     *
     * Hiding also has to be REMEMBERED, or the next sync of the same feed adds it straight
     * back. That part is `event_aliases`: the keys stay, pointing at this dismissed row.
     */
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    /**
     * What kind of event this is, where we can tell.
     *
     * Earns a column because it changes who is worth talking to: a recruiter at a career
     * fair is the single most useful person in the room, and the same recruiter at a party
     * is just another guest.
     */
    kind: text("kind").$type<"career_fair" | "conference" | "meetup" | "party" | "other">(),
    /** Queue + lease for background enrichment. Null means nothing is owed. */
    enrichDueAt: timestamp("enrich_due_at", { withTimezone: true }),
    enrichAttempts: integer("enrich_attempts").default(0).notNull(),
    enrichedAt: timestamp("enriched_at", { withTimezone: true }),
    enrichError: text("enrich_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("events_user_idx").on(t.userId),
    /**
     * The list order. `id` trails the sort key to make the ordering total — the same
     * lesson `contacts_user_sort_idx` records, without which keyset pagination can drop
     * or repeat a row when two events share a start time.
     */
    index("events_user_starts_idx").on(t.userId, t.startsAt, t.id),
    /** The enrichment queue's claim. Partial: almost no event is ever waiting to be read. */
    index("events_enrich_due_idx").on(t.enrichDueAt).where(sql`enrich_due_at is not null`),
    /** Connector idempotency: re-syncing a provider updates the row rather than adding one. */
    uniqueIndex("events_provider_uidx")
      .on(t.userId, t.provider, t.providerEventId)
      .where(sql`provider_event_id is not null`),
  ]
);

/**
 * Every key any source has ever used to name an event, and what it resolved to.
 *
 * Three discovery sources can report the same event in one pass and none of them agrees with
 * the others about its name: a Google Calendar invite knows an `iCalUID`, a Luma feed knows
 * `evt-abc`, a confirmation email knows a message id and a link. Deduping on the event's URL
 * alone fails on the first of those and on any link with a personal token in it.
 *
 * So every key is written here against one unique index, and the index — not application
 * logic — decides the winner when two sources race inside the same pass.
 *
 * ## A null `event_id` is a tombstone, and that is the point
 *
 * "Not mine" would otherwise be the most frustrating button in the product: the next sync of
 * the same calendar feed adds the event straight back, every fifteen minutes, forever. The
 * keys survive the dismissal, so discovery can recognise a re-report and drop it.
 *
 * `ON DELETE SET NULL` rather than CASCADE is what extends that to a hard delete: deleting an
 * event leaves its keys behind with nothing to point at, which reads as "this was deliberately
 * removed" instead of "never seen". A user who pastes the link again by hand overrides it —
 * that is an explicit statement, and it re-points the alias.
 */
export const eventAliases = pgTable(
  "event_aliases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /**
     * `provider` — `luma:evt-abc`, the platform's own id, the strongest key there is.
     * `url` — the canonical event URL, for sources that only ever saw a link.
     * `source_ref` — the source's OWN id (`gcal:<iCalUID>`, `gmail:<messageId>`,
     *   `ics:<UID>`), which is what makes re-reading the same feed idempotent even when the
     *   event's public identity is still unknown.
     */
    kind: text("kind").$type<"provider" | "url" | "source_ref">().notNull(),
    value: text("value").notNull(),
    /** Null = tombstone: dismissed or deleted, and never to be re-added by a sync. */
    eventId: uuid("event_id").references(() => events.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    /**
     * Why we believe this key names this event — a subject line, a sender domain, a calendar
     * summary. Shown when the user asks "why is this here?", and deliberately never a message
     * body: this table must not become a copy of the user's mail.
     */
    evidence: jsonb("evidence").$type<Record<string, unknown>>().default({}).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("event_aliases_user_kind_value_uidx").on(t.userId, t.kind, t.value),
    /** An index on the FK, for the same reason `event_attendees_contact_idx` exists. */
    index("event_aliases_event_idx").on(t.eventId).where(sql`event_id is not null`),
  ]
);

export const eventAttendees = pgTable(
  "event_attendees",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Denormalised from the event: every query here filters on it, and there are no user FKs. */
    userId: text("user_id").notNull(),
    fullName: text("full_name"),
    email: text("email"),
    company: text("company"),
    title: text("title"),
    linkedinUrl: text("linkedin_url"),
    xHandle: text("x_handle"),
    phone: text("phone"),
    attendeeRole: text("attendee_role").$type<"attendee" | "host" | "speaker">(),
    /** Which acquisition path produced this row. Rendered as a badge, so it must be honest. */
    source: text("source")
      .$type<"paste" | "csv" | "screenshot" | "page" | "calendar" | "extension" | "luma" | "eventbrite">()
      .default("paste")
      .notNull(),
    /** The provider's own guest id, where there is one. */
    externalRef: text("external_ref"),
    /**
     * The same person, across DIFFERENT events.
     *
     * `identityKey` below cannot do this: it keys on the string it was given, so two
     * spellings of one LinkedIn URL are two keys. That is right for its job — making a
     * re-paste idempotent against a unique index, where renormalising would break every
     * stored row — and useless for "have I met them before".
     *
     * The kinds match `contact_identities.kind`, so the aggregate can join a roster row to a
     * contact through that table's unique index rather than reimplementing the matching.
     */
    /**
     * The optional AI line: why this person is worth finding, and an opener.
     *
     * Cached with `inputsHash` — a fingerprint of the facts it was written from — so it is
     * regenerated when those change and never on a re-render. Without that, every page load
     * of a 200-person roster would be 200 model calls against the user's own key.
     */
    aiNote: jsonb("ai_note").$type<{
      why: string;
      opener: string;
      inputsHash: string;
      generatedAt: string;
    }>(),
    personKeyKind: text("person_key_kind").$type<
      "linkedin_slug" | "email" | "x_handle" | "platform_user" | "name"
    >(),
    personKeyValue: text("person_key_value"),
    /** 0/1. Set by the human, never by a sync — see `contactId`. */
    spokeTo: integer("spoke_to").default(0).notNull(),
    /**
     * Null until the user marks this person as someone they spoke to and connects them.
     *
     * A background provider sync fills this table but NEVER writes this column: nobody
     * becomes a contact without a human saying so. That is what keeps a 900-person
     * conference from silently consuming a free user's contact allowance.
     */
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    /**
     * Mirrors `participantIdentityKey` in `src/lib/ingest/events.ts` — strongest signal
     * first (linkedin > email > handle > name). Stored rather than computed so re-pasting
     * the same list is idempotent against the unique index below, and so this table's
     * notion of "same person" cannot drift from ingest's.
     */
    identityKey: text("identity_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("event_attendees_event_idx").on(t.eventId),
    index("event_attendees_user_idx").on(t.userId),
    /** Re-importing the same roster updates rows instead of duplicating them. */
    uniqueIndex("event_attendees_identity_uidx").on(t.eventId, t.identityKey),
    /**
     * An index on the FK. `contacts_company_id_idx` and `contact_tags_tag_idx` were both
     * added to fix exactly this omission — without it, deleting a contact scans this table.
     */
    index("event_attendees_contact_idx").on(t.contactId).where(sql`contact_id is not null`),
    /** What "people you keep seeing" groups on, across a whole roster history. */
    index("event_attendees_person_idx")
      .on(t.userId, t.personKeyKind, t.personKeyValue)
      .where(sql`person_key_value is not null`),
  ]
);

/**
 * Which companies were at an event, and in what capacity.
 *
 * The question a career fair makes obvious: "Stripe was there" is more useful than thirty
 * names, because it connects to everything Orbit already knows — who you know there, who used
 * to work there, and whether it is somewhere you are trying to get.
 *
 * Only CURATED companies get rows here: hosts, sponsors, exhibitors, and the employer lists a
 * user pastes from a fair. Attendee employers are NOT written — a 900-person conference would
 * otherwise create hundreds of `companies` rows nobody asked for, one per typo'd job title.
 * Those are grouped live from `event_attendees.company_key` instead.
 */
export const eventCompanies = pgTable(
  "event_companies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /**
     * `employer` is the career-fair case — the company was there to recruit — which reads
     * very differently from sponsoring a conference, and changes who is worth talking to.
     */
    role: text("role").$type<"host" | "sponsor" | "exhibitor" | "employer">().notNull(),
    source: text("source")
      .$type<"page" | "paste" | "screenshot" | "ai" | "manual">()
      .notNull(),
    /** Where this came from, in the user's terms: "booth 12", "from the event page". */
    evidence: text("evidence"),
    /** Wrong ones are hidden rather than deleted, so an AI mistake is one click undone. */
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("event_companies_event_company_role_uidx").on(t.eventId, t.companyId, t.role),
    /** "Where else have I seen this company" — and an index on the FK, as ever. */
    index("event_companies_user_company_idx").on(t.userId, t.companyId),
  ]
);

/**
 * The companies the user is actually trying to reach.
 *
 * A table rather than a jsonb list on `user_settings` because relevance scoring and the event
 * company panel both JOIN on it — jsonb cannot be indexed for that, and the alternative is
 * loading every target into memory on every scored roster row.
 */
export const targetCompanies = pgTable(
  "target_companies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /** 1 dream, 2 target, 3 curious. Weighted differently when ranking who to talk to. */
    priority: integer("priority").default(2).notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("target_companies_user_company_uidx").on(t.userId, t.companyId)]
);

export const eventProviderConnections = pgTable(
  "event_provider_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /**
     * Which SOURCE this row connects to, not merely which company.
     *
     * `luma` is a host API key; `luma_ics` is the user's personal feed of everything they
     * registered for. Same platform, different data, and a user can have both — which is why
     * they are separate values under the `(user_id, provider)` unique index rather than one
     * row with a mode flag.
     */
    provider: text("provider")
      .$type<"luma" | "eventbrite" | "luma_ics" | "partiful_ics" | "gmail">()
      .notNull(),
    /**
     * Luma authenticates with a user-supplied API key scoped to one calendar; Eventbrite
     * uses OAuth. One table with a discriminator rather than two near-identical ones —
     * unlike Gmail/Outlook, these two genuinely differ in their credential shape, so the
     * difference is worth naming instead of hiding behind duplicate columns.
     *
     * `ics` is a secret URL and nothing else. `google_grant` stores no secret at all: the
     * row's existence IS the opt-in, and the token comes from `gmail_connections`.
     */
    authKind: text("auth_kind")
      .$type<"api_key" | "oauth" | "ics" | "google_grant">()
      .notNull(),
    /** Calendar or organisation name, shown so the user can tell two connections apart. */
    label: text("label"),
    /** Luma calendar api id / Eventbrite organization_id. */
    accountRef: text("account_ref"),
    apiKeyEncrypted: text("api_key_encrypted"),
    accessTokenEncrypted: text("access_token_encrypted"),
    refreshTokenEncrypted: text("refresh_token_encrypted"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes"),
    /**
     * Exactly two values, matching the Gmail/Outlook rule: disconnecting deletes the row,
     * so a third value nothing writes would be dead code. Distinct from `syncStatus` below
     * — this is about *consent*, that one is about a *run*.
     */
    status: text("status").$type<"active" | "needs_reauth">().default("active").notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    ...syncStateColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("event_provider_connections_user_uidx").on(t.userId, t.provider),
    index("event_provider_connections_due_idx")
      .on(t.nextSyncAt)
      .where(sql`next_sync_at is not null`),
  ]
);

/**
 * Every connector credential that is not Gmail or Outlook.
 *
 * One table with a `connector_id` discriminator, unlike `gmail_connections` /
 * `outlook_connections`, which are byte-identical twins kept apart only because migrating
 * them is a one-way door (see `provider-connections.ts`). Nothing here is deployed yet, so
 * the generic shape costs nothing and saves ~20 near-identical tables.
 *
 * `capabilities` is the enabled-capability list, and the reason write-back is opt-in: a
 * connection can hold a scope without Orbit acting on it, so revoking a capability is a row
 * update rather than an OAuth round trip.
 */
export const connectorConnections = pgTable(
  "connector_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    /** Matches a `ConnectorManifest.id` in `src/lib/connectors/registry.ts`. */
    connectorId: text("connector_id").notNull(),
    authKind: text("auth_kind")
      .$type<"oauth2" | "api_key" | "dav_password" | "api_token">()
      .notNull(),
    /** Account name or workspace, shown so a user can tell two connections apart. */
    label: text("label"),
    /** Remote account/workspace/portal id, when the provider has one. */
    accountRef: text("account_ref"),
    apiKeyEncrypted: text("api_key_encrypted"),
    accessTokenEncrypted: text("access_token_encrypted"),
    refreshTokenEncrypted: text("refresh_token_encrypted"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes"),
    /**
     * Enabled capability ids. Reads are written at connect time; a write capability lands
     * here only when the user turns it on, which is what keeps Orbit from putting rows in
     * someone else's system because a scope happened to be granted.
     */
    capabilities: jsonb("capabilities").$type<string[]>().default([]).notNull(),
    /**
     * Exactly two values, matching the Gmail/Outlook and event-provider rule: disconnecting
     * deletes the row, so a third value nothing writes would be dead code.
     */
    status: text("status").$type<"active" | "needs_reauth">().default("active").notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    ...syncStateColumns(),
    // The shared helper types this as `ProviderSyncCursor`, whose shape is Google/Outlook's.
    // A connector's cursor is its own business — a DAV ctag, a Graph delta link, an
    // updated-since mark — so the column keeps one name and one DDL line but its own type.
    syncCursor: jsonb("sync_cursor").$type<ConnectorSyncCursor>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("connector_connections_user_uidx").on(t.userId, t.connectorId),
    index("connector_connections_due_idx")
      .on(t.nextSyncAt)
      .where(sql`next_sync_at is not null`),
  ]
);

/**
 * One row per page view, written by `POST /api/track` from the client beacon in
 * `src/components/analytics/pageview-beacon.tsx`.
 *
 * NOT `events` — that name is taken, three tables up, by the conferences-you-attended
 * feature. The two meanings collided once already; this one is named for what it holds.
 *
 * COOKIELESS BY CONSTRUCTION. `visitor_hash` is sha256(daily rotating salt + ip + user
 * agent), so nothing here identifies a browser across midnight UTC and no cookie is set —
 * which is why the product needs no consent banner. The salt is derived from
 * `ANALYTICS_SALT` and never stored, so a dump of this table cannot be reversed without
 * both that secret and a candidate IP. The IP itself is hashed in the route handler and
 * discarded; it is never written anywhere.
 *
 * The cost of that choice, which every reader of these numbers has to know: over a range
 * longer than a day, distinct `visitor_hash` values are VISITOR-DAYS, not people. One
 * person visiting on three days is three hashes. `src/lib/admin-analytics.ts` labels this
 * honestly rather than passing the sum off as a headcount.
 *
 * `route` is a normalized PATTERN from `normalizeRoute()` ("/contacts/[id]"), never the
 * raw path. That bounds cardinality and, more importantly, keeps contact ids out of a
 * table whose whole purpose is aggregate reporting.
 *
 * Sessions are DERIVED, not stored: group by `session_id` and read the first and last
 * `created_at`. `session_id` lives in sessionStorage, so it is per-tab and dies with it.
 */
export const pageViews = pgTable(
  "page_views",
  {
    /**
     * Generated by the client, not the database. The dwell patch that fires on `pagehide`
     * has to name the row it is updating, and a `sendBeacon` cannot read a response — so
     * the id has to exist before the insert.
     */
    id: uuid("id").primaryKey(),
    /** sha256(daily salt + ip + user agent). See this table's note on visitor-days. */
    visitorHash: text("visitor_hash").notNull(),
    /** Per-tab, from sessionStorage. Not a cookie: it does not survive closing the tab. */
    sessionId: text("session_id").notNull(),
    /** Null for anonymous marketing traffic — the majority of rows, by design. */
    userId: text("user_id"),
    /** A pattern from `ROUTE_PATTERNS`, or "/unknown". Never a raw pathname. */
    route: text("route").notNull(),
    /**
     * External referrers only, and only on a document's first view — `/api/track` drops
     * Orbit's own host, and the beacon stops sending `document.referrer` after the landing
     * view because client-side navigation never changes it.
     */
    referrerHost: text("referrer_host"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    /** ISO-3166-1 alpha-2, from `x-vercel-ip-country`. Null off Vercel (local dev). */
    country: text("country"),
    region: text("region"),
    city: text("city"),
    device: text("device").$type<"desktop" | "mobile" | "tablet">().notNull(),
    /**
     * Kept rather than rejected at the door. How much traffic was filtered is itself a
     * number worth having; deleting it would make a crawler wave look like a quiet week.
     * Every aggregate in `admin-analytics.ts` filters these out.
     */
    isBot: boolean("is_bot").notNull().default(false),
    /**
     * Orbit's own traffic: an admin or the showcase account, or a browser an admin opted out
     * from `/admin/analytics`. Kept rather than dropped for the same reason as `isBot`, and
     * filtered out of every aggregate by `admin-analytics.ts`. The read side ALSO excludes
     * admin user ids at query time, so rows from before this column existed are covered
     * without a backfill that would have to know `ADMIN_USER_IDS` inside a migration.
     */
    isInternal: boolean("is_internal").notNull().default(false),
    /**
     * Milliseconds on the page, patched best-effort by the `pagehide` beacon. NULL means
     * the beacon never landed — a tab killed, a crashed browser, a blocked request. That
     * is not zero, and summing it as zero would understate every average on the page.
     */
    dwellMs: integer("dwell_ms"),
    /**
     * Milliseconds until the page's content was on screen: navigation start to the moment
     * no loading skeleton is left. Set once, best-effort, by the `load` beacon (see
     * `src/lib/nav-timing.ts`). NULL when it was never measured — the tab was hidden, the
     * page never settled within the cap, or the beacon was lost. Not zero.
     */
    loadMs: integer("load_ms"),
    /**
     * How `load_ms` was measured. `hard` = a full document load (from `timeOrigin`, so it
     * includes TTFB and any cold start); `soft` = a client-side navigation (from the
     * router's transition start). The two are different populations and are never mixed.
     */
    navType: text("nav_type").$type<"hard" | "soft">(),
    /**
     * Core Web Vitals for a document's FIRST view only (a client-side navigation has no LCP),
     * from `useReportWebVitals` via the `vitals` beacon. Each is the largest value reported
     * (they only grow over a page's life), NULL when never reported. CLS is stored ×1000 as
     * an integer (`cls_milli` 100 = CLS 0.1).
     */
    lcpMs: integer("lcp_ms"),
    inpMs: integer("inp_ms"),
    clsMilli: integer("cls_milli"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("page_views_created_idx").on(t.createdAt),
    index("page_views_route_created_idx").on(t.route, t.createdAt),
    index("page_views_session_idx").on(t.sessionId, t.createdAt),
    index("page_views_visitor_idx").on(t.visitorHash, t.createdAt),
    index("page_views_country_created_idx").on(t.country, t.createdAt),
    index("page_views_internal_created_idx").on(t.isInternal, t.createdAt),
  ]
);

export type Contact = typeof contacts.$inferSelect;
export type NewContact = typeof contacts.$inferInsert;
export type ExtensionUsage = typeof extensionUsage.$inferSelect;
export type Interaction = typeof interactions.$inferSelect;
export type Reminder = typeof reminders.$inferSelect;
export type ReminderList = typeof reminderLists.$inferSelect;
export type SuggestedReminder = typeof suggestedReminders.$inferSelect;
export type NoteBatch = typeof noteBatches.$inferSelect;
export type InteractionMention = typeof interactionMentions.$inferSelect;
export type ActionItem = typeof actionItems.$inferSelect;
export type ContactBrief = typeof contactBriefs.$inferSelect;
export type ContactOpportunity = typeof contactOpportunities.$inferSelect;
export type JobFeedSource = typeof jobFeedSources.$inferSelect;
export type JobPosting = typeof jobPostings.$inferSelect;
export type JobPostingMatch = typeof jobPostingMatches.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type AiSuggestion = typeof aiSuggestions.$inferSelect;
export type ImportRecord = typeof imports.$inferSelect;
export type CalendarSubscription = typeof calendarSubscriptions.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type UserGoal = typeof userGoals.$inferSelect;
export type OutreachCampaign = typeof outreachCampaigns.$inferSelect;
export type OutreachProspect = typeof outreachProspects.$inferSelect;
export type OutreachMessage = typeof outreachMessages.$inferSelect;
export type ChatThread = typeof chatThreads.$inferSelect;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type Recruiter = typeof recruiters.$inferSelect;
export type UserRecruiterLink = typeof userRecruiterLinks.$inferSelect;
export type RecruiterMessage = typeof recruiterMessages.$inferSelect;
export type RecruiterContactUnlock = typeof recruiterContactUnlocks.$inferSelect;
export type RecruiterScanState = typeof recruiterScanState.$inferSelect;
export type GmailConnection = typeof gmailConnections.$inferSelect;
export type UsageEvent = typeof usageEvents.$inferSelect;
export type NewUsageEvent = typeof usageEvents.$inferInsert;
export type AdminAuditEntry = typeof adminAuditLog.$inferSelect;
export type CronRun = typeof cronRuns.$inferSelect;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type ErrorEvent = typeof errorEvents.$inferSelect;
export type FeedbackEntry = typeof feedback.$inferSelect;
export type FeedbackScreenshot = typeof feedbackScreenshots.$inferSelect;
export type InterestListSignup = typeof interestListSignups.$inferSelect;
export type BillingEvent = typeof billingEvents.$inferSelect;
export type NewBillingEvent = typeof billingEvents.$inferInsert;
export type InfraCost = typeof infraCosts.$inferSelect;
export type GateEvent = typeof gateEvents.$inferSelect;
export type EventRecord = typeof events.$inferSelect;
export type NewEventRecord = typeof events.$inferInsert;
export type EventAttendeeRecord = typeof eventAttendees.$inferSelect;
export type NewEventAttendeeRecord = typeof eventAttendees.$inferInsert;
export type EventProviderConnection = typeof eventProviderConnections.$inferSelect;
export type ConnectorConnection = typeof connectorConnections.$inferSelect;

/**
 * What an Orbit row is called in someone else's system.
 *
 * Write-back needs this to be an update rather than a duplicate the second time: without a
 * recorded remote id, re-sending a follow-up creates a second task. Keyed by connection, so
 * disconnecting and reconnecting starts clean rather than pointing at rows the new grant may
 * not even be able to see.
 */
export const externalLinks = pgTable(
  "external_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    connectorId: text("connector_id").notNull(),
    /** `reminder` | `interaction` | `contact` — the Orbit side. */
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    /** The provider's id for the same thing. */
    remoteId: text("remote_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("external_links_entity_uidx").on(
      t.userId,
      t.connectorId,
      t.entityType,
      t.entityId
    ),
  ]
);

export type ExternalLink = typeof externalLinks.$inferSelect;

/**
 * Pending writes to other people's systems.
 *
 * Deliberately the same shape and the same retry rules as `outbound_webhook_deliveries`: an
 * at-least-once queue with a jittered ladder and a dead state. The unique index only keeps a
 * still-`pending` row from being queued twice — a retried server action against an action
 * already in flight is a no-op. It does NOT block re-queuing a `delivered` or `dead` row:
 * `enqueueOutbox` revives those in place with a fresh payload (see its own doc comment),
 * because a completed follow-up must be re-sendable and a provider outage must not
 * permanently poison the key. What stops two DRAINS from both sending the same claimed row
 * is the drain's own claim-with-lease (see `drainOutbox` in `src/lib/connectors/outbox.ts`),
 * not this index.
 *
 * Each column here does exactly one job, deliberately. Three rounds of double-delivery bugs
 * on this table all came from one column doing two: `next_attempt_at` was the retry schedule
 * AND the lease AND the lock, and `attempts` was the retry counter AND the mutual-exclusion
 * token — so `enqueueOutbox`'s perfectly reasonable `attempts: 0` reset on a revive handed a
 * long-gone drain a token that matched a live row (ABA). Now: `next_attempt_at` means only
 * "when to retry", `attempts` means only "how many tries so far", and ownership lives in
 * `claimed_by`/`claimed_until`, which nothing but the claim and its release ever writes.
 */
export const connectorOutbox = pgTable(
  "connector_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    connectorId: text("connector_id").notNull(),
    /** `writeTask` | `logActivity` | `writeContact`, matching the manifest's capabilities. */
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status")
      .$type<"pending" | "delivered" | "failed" | "dead">()
      .default("pending")
      .notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** ONLY "when to retry". Never a lease, never a lock — see the table comment. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    /**
     * The identity of the drain that currently holds this row, or NULL when nobody does.
     *
     * A fresh uuid per claim, never reused, so a write from a long-abandoned owner can never
     * match a live row no matter what any business rule resets in between. Every write that
     * follows a delivery carries `AND claimed_by = <the uuid I claimed with>`.
     */
    claimedBy: uuid("claimed_by"),
    /** When that claim lapses and another drain may take the row. Always set from `now()`. */
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    /** First 200 characters only, like every other error column here. */
    lastError: text("last_error"),
    lastAttemptedAt: timestamp("last_attempted_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("connector_outbox_action_uidx").on(
      t.userId,
      t.connectorId,
      t.action,
      t.entityType,
      t.entityId
    ),
    // The drain's only scan.
    index("connector_outbox_due_idx").on(t.status, t.nextAttemptAt),
  ]
);

export type ConnectorOutboxRow = typeof connectorOutbox.$inferSelect;

export type EmailProviderId = "gmail" | "outlook" | "demo";
export type EmailOrigin = "compose" | "follow_up" | "chat" | "agent" | "recruiter";
export type EmailSendStatus = "queued" | "sending" | "sent" | "failed" | "canceled";
export type EmailFailureKind = "auth" | "permanent" | "ambiguous" | "exhausted";
export type EmailAttachmentRef = { blobKey: string; filename: string; contentType: string; size: number };

/**
 * One person-to-person email, from enqueue to delivery. The single path every 1:1 send in
 * Orbit takes (spec: docs/superpowers/specs/2026-09-29-direct-email-design.md). Claim/lease
 * columns follow `connector_outbox`: `claimed_by` + `lease_until` are evaluated on the
 * DATABASE clock, and every post-send write is guarded on `claimed_by`.
 */
export const emailSends = pgTable(
  "email_sends",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    provider: text("provider").$type<EmailProviderId>().notNull(),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    to: jsonb("to_emails").$type<string[]>().notNull(),
    cc: jsonb("cc").$type<string[]>().default([]).notNull(),
    bcc: jsonb("bcc").$type<string[]>().default([]).notNull(),
    subject: text("subject").notNull(),
    bodyText: text("body_text").notNull(),
    bodyHtml: text("body_html"),
    contactIds: jsonb("contact_ids").$type<string[]>().default([]).notNull(),
    origin: text("origin").$type<EmailOrigin>().notNull(),
    originRef: text("origin_ref"),
    idempotencyKey: text("idempotency_key"),
    status: text("status").$type<EmailSendStatus>().default("queued").notNull(),
    sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    claimedBy: uuid("claimed_by"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    lastError: text("last_error"),
    failureKind: text("failure_kind").$type<EmailFailureKind>(),
    rfcMessageId: text("rfc_message_id").notNull(),
    providerMessageId: text("provider_message_id"),
    providerThreadId: text("provider_thread_id"),
    inReplyToSendId: uuid("in_reply_to_send_id"),
    inReplyToRfcId: text("in_reply_to_rfc_id"),
    attachments: jsonb("attachments").$type<EmailAttachmentRef[]>().default([]).notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    /**
     * As `wroteThis` says it: true; false when only a fingerprint it matches speaks against it, so
     * it gets none of its own when it goes; or NULL for not known to be theirs.
     */
    ownWords: boolean("own_words"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Partial in the DDL (active + ambiguous rows only): a canceled or definitely-failed
    // send frees its key so the same draft can be sent again.
    uniqueIndex("email_sends_idempotency_uidx").on(t.userId, t.idempotencyKey),
    // The drain's scan (partial on status = 'queued' in the DDL).
    index("email_sends_due_idx").on(t.sendAt),
    index("email_sends_user_created_idx").on(t.userId, t.createdAt),
    index("email_sends_user_status_idx").on(t.userId, t.status),
    index("email_sends_contact_ids_idx").using("gin", t.contactIds),
  ]
);

export type EmailSendRecord = typeof emailSends.$inferSelect;
export type EventAlias = typeof eventAliases.$inferSelect;
export type EventCompany = typeof eventCompanies.$inferSelect;
export type TargetCompany = typeof targetCompanies.$inferSelect;
export type ContactIdentity = typeof contactIdentities.$inferSelect;
export type NewContactIdentity = typeof contactIdentities.$inferInsert;
export type ContactMerge = typeof contactMerges.$inferSelect;
export type NewContactMerge = typeof contactMerges.$inferInsert;
export type DuplicateSuggestion = typeof duplicateSuggestions.$inferSelect;
export type NewDuplicateSuggestion = typeof duplicateSuggestions.$inferInsert;
export type PageView = typeof pageViews.$inferSelect;

/**
 * One number per (UTC day, metric, dimension), written by the daily rollup
 * (`src/lib/metrics-rollup.ts`) so trend charts read a few hundred rows instead of re-scanning
 * every event table. `dim` is '' for an undimensioned metric (never NULL, so it can sit in the
 * primary key). Recomputed and upserted for the last three days on every run, so it is
 * idempotent and late writes settle. KEPT FOREVER: a few dozen rows a day, no user ids, nothing
 * to purge.
 */
export const metricsDaily = pgTable(
  "metrics_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    metric: text("metric").notNull(),
    dim: text("dim").notNull().default(""),
    value: bigint("value", { mode: "number" }).notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.metric, t.dim] })]
);
export type NewPageView = typeof pageViews.$inferInsert;

/* ------------------------------------------------------------------------------------
 * Provider status and upgrade celebrations
 *
 * Two standalone tables, no foreign keys. `admin_provider_snapshots` caches the last
 * health check per provider so the admin surface reads a row instead of fanning out to
 * four APIs on every render. `plan_upgrade_events` is the durable, once-only record that
 * an account's plan moved upward — the celebration watcher's localStorage key cannot be
 * that, because it is per-device and per-browser-profile.
 * --------------------------------------------------------------------------------- */

/**
 * Durable, one-shot celebrations created only when the resolved plan moves upward.
 *
 * `event_key` makes provider retries idempotent. The partial pending index prevents two
 * concurrent webhook deliveries from queuing duplicate celebrations for the same plan,
 * while still allowing a later downgrade and re-upgrade after the first row is claimed.
 */
export const planUpgradeEvents = pgTable(
  "plan_upgrade_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    plan: text("plan").$type<"orbit" | "max" | "lifetime">().notNull(),
    source: text("source")
      .$type<"subscription" | "lifetime" | "comp">()
      .notNull(),
    eventKey: text("event_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
  },
  (t) => [
    index("plan_upgrade_events_claim_idx").on(t.userId, t.claimedAt, t.createdAt),
    uniqueIndex("plan_upgrade_events_pending_uidx")
      .on(t.userId, t.plan)
      .where(sql`${t.claimedAt} is null`),
  ]
);

/** Last safe summary from each external provider, used when a live check times out. */
export const adminProviderSnapshots = pgTable(
  "admin_provider_snapshots",
  {
    provider: text("provider").primaryKey(),
    status: text("status")
      .$type<"healthy" | "degraded" | "unavailable" | "unconfigured">()
      .notNull(),
    summary: jsonb("summary").$type<Record<string, string | number | boolean | null>>().default({}),
    errorKind: text("error_kind"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("admin_provider_snapshots_expires_idx").on(t.expiresAt)]
);

export type PlanUpgradeEventRow = typeof planUpgradeEvents.$inferSelect;
export type AdminProviderSnapshotRow = typeof adminProviderSnapshots.$inferSelect;

/**
 * Stripe event ids whose effects have been applied — the webhook's dedupe ledger.
 *
 * Separate from `webhook_deliveries` on purpose: that table deliberately has NO unique index
 * on (source, event_id), because the retry count is the most useful thing it records.
 * Only `handled` outcomes are written here, so an event that was ignored for a reason that
 * can change (an unattributed customer) is still re-evaluated when Stripe retries it. No user
 * column: nothing here identifies a person.
 */
export const stripeProcessedEvents = pgTable("stripe_processed_events", {
  eventId: text("event_id").primaryKey(),
  eventType: text("event_type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * One row per `purgeUserData` call: the ledger that makes a deletion resumable.
 *
 * `completed_steps` grows as each step lands, so the nightly job re-runs only what is left
 * (every step is an idempotent WHERE-user delete). After `PURGE_MAX_ATTEMPTS` the run is
 * marked `failed` and the ops sweep raises `purge.stuck`.
 *
 * `target_user_id`, not `user_id`: `scripts/smoke-purge.ts` sweeps every table with a
 * `userId` column and requires zero rows after a purge, and this record must outlive the
 * purge it describes — the same convention as `admin_audit_log.target_user_id`. A Clerk id
 * is inert once the account is gone; finished runs are pruned after 30 days.
 */
export const dataPurgeRuns = pgTable(
  "data_purge_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    targetUserId: text("target_user_id").notNull(),
    categories: jsonb("categories").$type<string[]>().default([]).notNull(),
    keepSettings: boolean("keep_settings").default(true).notNull(),
    fullPurge: boolean("full_purge").default(false).notNull(),
    completedSteps: jsonb("completed_steps").$type<string[]>().default([]).notNull(),
    status: text("status").$type<"running" | "done" | "failed">().default("running").notNull(),
    attempts: integer("attempts").default(1).notNull(),
    lastError: text("last_error"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("data_purge_runs_status_attempt_idx").on(t.status, t.lastAttemptAt),
    index("data_purge_runs_target_idx").on(t.targetUserId),
  ]
);

export type StripeProcessedEventRow = typeof stripeProcessedEvents.$inferSelect;
export type DataPurgeRunRow = typeof dataPurgeRuns.$inferSelect;

/** One row per Gmail thread the email-insights sweep has judged. Metadata only, never a body. */
export const emailThreads = pgTable(
  "email_threads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    provider: text("provider").$type<"gmail">().default("gmail").notNull(),
    threadId: text("thread_id").notNull(),
    lastMessageId: text("last_message_id").notNull(),
    subject: text("subject").default("").notNull(),
    participants: jsonb("participants").$type<string[]>().default([]).notNull(),
    lastDirection: text("last_direction").$type<"in" | "out">().default("in").notNull(),
    decision: text("decision").$type<ThreadDecision>().notNull(),
    triageScore: integer("triage_score").default(0).notNull(),
    status: text("status").$type<EmailThreadStatus>().notNull(),
    /** The P2 extractor's claim lifecycle (same shape as capture_jobs). Unused until then. */
    claimToken: uuid("claim_token"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    stallResumes: integer("stall_resumes").default(0).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("email_threads_thread_uidx").on(t.userId, t.provider, t.threadId),
    index("email_threads_pending_idx").on(t.userId, t.status).where(sql`status = 'pending_ai'`),
  ]
);

/** What an email meant: a hiring-stage change now, jobs/news/events once the extractor lands. */
export const emailEvents = pgTable(
  "email_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    threadRowId: uuid("thread_row_id")
      .notNull()
      .references(() => emailThreads.id, { onDelete: "cascade" }),
    source: text("source").$type<"rule" | "ai">().default("rule").notNull(),
    kind: text("kind").$type<EmailEventKind>().notNull(),
    company: text("company"),
    role: text("role"),
    stage: text("stage"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    summary: text("summary").notNull(),
    evidenceQuote: text("evidence_quote").default("").notNull(),
    confidence: real("confidence").default(0).notNull(),
    people: jsonb("people").$type<EmailEventPerson[]>().default([]).notNull(),
    asks: jsonb("asks").$type<string[]>().default([]).notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // One rule-derived event per kind per thread; AI events (P2) replace by source instead.
    uniqueIndex("email_events_rule_uidx").on(t.threadRowId, t.kind).where(sql`source = 'rule'`),
    index("email_events_user_idx").on(t.userId, t.occurredAt),
  ]
);

/**
 * The person's corrections to the Recruiting board, which is a view over `email_events`: one
 * row per company they have hidden ("Not a job") or whose stage they set by hand.
 *
 * Kept apart from the events on purpose. Events are rewritten by every sweep (a thread's rule
 * event is replaced as the thread moves), and a correction written onto one would be lost the
 * next time mail arrives on that thread — or, for a company's NEXT thread, never applied at
 * all. Keyed by `companyKey()` (`src/lib/recruiting-board.ts`), so it follows the company.
 */
export const recruitingOverrides = pgTable(
  "recruiting_overrides",
  {
    userId: text("user_id").notNull(),
    companyKey: text("company_key").notNull(),
    /** "Not a job". New mail never clears it; only "Put it back" does. */
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    /** A stage set by hand. It holds until mail dated after `stageAt` says otherwise. */
    stage: text("stage").$type<RecruiterStage>(),
    stageAt: timestamp("stage_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.companyKey] })]
);

/**
 * Orbit's own record of an invitation. Clerk is still the system that sends and redeems it,
 * but it keeps no wave, no link to the waitlist row, and an admin list capped at 25 — so
 * "how many of wave 2 signed up?" was an email match against audit-log text. One row per
 * invitation Orbit issued (or per existing account it granted access to).
 *
 * `email` is lowercased and is the fallback join; `interest_list_signup_id` and
 * `accepted_user_id` are the real keys. `wave_id` is an operator-chosen label (`w1`, `w2`).
 * No FK on any cross-row reference, like the interest-list tables.
 */
export const siteInvites = pgTable(
  "site_invites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    interestListSignupId: uuid("interest_list_signup_id"),
    waveId: text("wave_id"),
    clerkInvitationId: text("clerk_invitation_id"),
    source: text("source").$type<"waitlist" | "manual" | "existing_account">().notNull().default("manual"),
    invitedBy: text("invited_by"),
    emailed: boolean("emailed").notNull().default(false),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
    acceptedUserId: text("accepted_user_id"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("site_invites_clerk_invitation_uidx").on(t.clerkInvitationId),
    index("site_invites_email_idx").on(t.email),
    index("site_invites_wave_sent_idx").on(t.waveId, t.sentAt),
    index("site_invites_accepted_user_idx").on(t.acceptedUserId),
  ]
);

/**
 * Append-only product telemetry for the actions that leave no row of their own: an install,
 * a refused action, an MCP tool call, a click that never became data. Domain tables stay the
 * source of truth for anything they already record.
 *
 * `properties` holds ids, enums, counts, booleans and durations ONLY — validated against the
 * event's zod schema in `src/lib/product-events.ts` — never note content, names, prompts,
 * outputs, emails or URLs. `id` is the dedupe key: a retried write is the same event.
 * `actor = 'system'` marks events no person caused, so activity counts can leave them out.
 */
export const productEvents = pgTable(
  "product_events",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
    userId: text("user_id"),
    sessionId: text("session_id"),
    surface: text("surface").$type<"web" | "extension" | "mcp" | "api" | "cron" | "webhook">().notNull(),
    actor: text("actor").$type<"user" | "system">().notNull(),
    isInternal: boolean("is_internal").notNull().default(false),
    properties: jsonb("properties").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("product_events_name_occurred_idx").on(t.name, t.occurredAt),
    index("product_events_user_occurred_idx").on(t.userId, t.occurredAt),
    index("product_events_session_idx").on(t.sessionId),
    // ADMIN_V2_STATEMENTS (v187): the retention prune deletes by created_at.
    index("product_events_created_idx").on(t.createdAt),
  ]
);

export type SiteInvite = typeof siteInvites.$inferSelect;
export type NewSiteInvite = typeof siteInvites.$inferInsert;
export type ProductEvent = typeof productEvents.$inferSelect;
export type NewProductEvent = typeof productEvents.$inferInsert;
export type UserProject = typeof userProjects.$inferSelect;
export type NewUserProject = typeof userProjects.$inferInsert;
