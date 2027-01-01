/**
 * The input boundary of the admin console's Server Actions (`src/actions/admin.ts`).
 *
 * Every one of those actions is behind `requireAdminUserId()`, which still runs first. But a
 * Server Action is a public POST endpoint whatever its gate, and the TypeScript types on its
 * parameters are enforced nowhere at runtime — so an operator's browser (or a stolen operator
 * session) could post any shape at all. These schemas are the SHAPE gate `parseInput(schema, …)`
 * runs right after the gate and before any read, write or provider call: the right keys
 * (`strictObject`, so a key the console never sends is refused rather than carried along — the
 * audit H-01 lesson), the right types, bounded strings and lists, ids that are uuids where the
 * column is one, and the closed sets (plans, account kinds, feedback statuses and sources, plan
 * features and limit fields) taken from their own constants.
 *
 * Value-level rules stay where they were and still run after this: a reason of at least four
 * characters (`requireReason`), a target account that exists, the surface and plan-rule checks
 * in `surface-visibility.ts` and `plan-rules.ts`, the broadcast length rules, the paste parser's
 * row limit, the invite wave pattern. Ceilings here sit above those, so the operator keeps the
 * specific message and only an absurd payload gets the generic one.
 *
 * Pure (zod, constants and types only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import type { AccountKind } from "@/lib/admin-account-kind";
import { BODY_MAX, SUBJECT_MAX } from "@/lib/broadcast-limits";
import {
  FEEDBACK_SOURCES,
  MAX_FEEDBACK_SUBJECT,
  MAX_FEEDBACK_TEXT,
  MAX_THANKS_CREDITS,
  MAX_THREAD_MESSAGE,
} from "@/lib/feedback-report";
import { isUuid } from "@/lib/input/ids";
import { ADMIN_EVENT_PASTE_MAX, SIGNUP_EVENT_LABEL_MAX } from "@/lib/interest-list";
import { MAIL_CASES, MAIL_IDS, type MailId, type MailMode } from "@/lib/orbit-mail/catalogue";
import { FEATURE_KEYS, PLANS, type FeatureKey, type Plan } from "@/lib/plans/plan-config";
import { LIMIT_FIELDS, type LimitField } from "@/lib/plans/plan-overrides";

/** Twice the stored cap: past the writer's own check, so only absurd payloads are refused. */
const ceiling = (cap: number) => cap * 2;

/** An account id (Clerk's `user_…`, or a script's fixed id). Never a uuid, so length only. */
const userId = z.string().max(200);
/** An operator's reason. `requireReason` still wants four characters; this only bounds it. */
const reason = z.string().max(2_000);
/** A row id in a `uuid` column. A malformed one used to reach Postgres as a 500. */
const rowId = z.string().refine(isUuid, { message: "Not an id" });
/** An address typed into a confirm box or a form; `normalize*` and the lookups still judge it. */
const emailText = z.string().max(320);
/** A surface key from `surfaces.ts`; `getSurface` still refuses one that is not real. */
const surfaceKey = z.string().max(100);

const plan = z.enum(PLANS as [Plan, ...Plan[]]);
/** The plans a page or feature may be limited to: every plan at most, with room for a repeat. */
const planList = z.array(plan).max(PLANS.length * 2);
const feature = z.enum(FEATURE_KEYS as unknown as [FeatureKey, ...FeatureKey[]]);
const limitField = z.enum(LIMIT_FIELDS as unknown as [LimitField, ...LimitField[]]);

/**
 * The account kinds (`admin-account-kind.ts` reads the database, so its `ACCOUNT_KINDS` is not
 * imported here). Both directions are checked by the compiler: every entry is an `AccountKind`
 * (`satisfies`), and every `AccountKind` is listed (`ACCOUNT_KIND_LIST_IS_COMPLETE`).
 */
export const ADMIN_ACCOUNT_KINDS = ["internal", "tester"] as const satisfies readonly AccountKind[];
const ACCOUNT_KIND_LIST_IS_COMPLETE: Exclude<AccountKind, (typeof ADMIN_ACCOUNT_KINDS)[number]> extends never
  ? true
  : never = true;
void ACCOUNT_KIND_LIST_IS_COMPLETE;
/** The comp plans: Lifetime has its own audited Grant path (`grantLifetimeAction`). */
export const COMP_PLANS = ["orbit", "max"] as const satisfies readonly Plan[];
/** What `resetOnboardingAction` can walk back (`ops.resetOnboarding`). */
export const ONBOARDING_RESET_SCOPES = ["onboarding", "wizard", "both"] as const;
/** The mail integrations an operator can disconnect (`ops.disconnectIntegration`). */
export const DISCONNECTABLE_PROVIDERS = ["gmail", "outlook"] as const;
/** The statuses an operator moves a feedback entry between. */
export const FEEDBACK_STATUSES = ["new", "triaged", "resolved"] as const;
/** Most interest-list rows one bulk action may name; the data layer cuts to its own cap first. */
export const ADMIN_BULK_IDS_MAX = 1_000;
/** Most accounts one global upkeep pass may visit (`triggerAdminContactUpkeepJob` caps at 200). */
export const GLOBAL_UPKEEP_BATCH_MAX = 200;

/* ---------------------------------------------------------------- accounts and plans */

export const setCompInputSchema = z.strictObject({
  targetUserId: userId,
  plan: z.enum(COMP_PLANS).nullable(),
  reason,
});

export const setAccountKindInputSchema = z.strictObject({
  targetUserId: userId,
  kind: z.enum(ADMIN_ACCOUNT_KINDS).nullable(),
  reason,
});

export const grantLifetimeInputSchema = z.strictObject({ targetUserId: userId, reason });

export const revokeLifetimeInputSchema = z.strictObject({
  targetUserId: userId,
  reason,
  includePurchase: z.boolean().optional(),
});

export const mintSignInLinkInputSchema = z.strictObject({ targetUserId: userId, reason });

/** Retry or cancel one import of one account. */
export const importRepairInputSchema = z.strictObject({ targetUserId: userId, importId: rowId, reason });

export const resetOnboardingInputSchema = z.strictObject({
  targetUserId: userId,
  scope: z.enum(ONBOARDING_RESET_SCOPES),
  reason,
});

export const disconnectIntegrationInputSchema = z.strictObject({
  targetUserId: userId,
  provider: z.enum(DISCONNECTABLE_PROVIDERS),
  reason,
});

export const setCalendarFeedEnabledInputSchema = z.strictObject({
  targetUserId: userId,
  subscriptionId: rowId,
  enabled: z.boolean(),
  reason,
});

export const setAccountSuspendedInputSchema = z.strictObject({
  targetUserId: userId,
  suspended: z.boolean(),
  reason,
});

/** Soft and hard delete: the typed address must still match the account (`ops.deleteAccount`). */
export const deleteAccountInputSchema = z.strictObject({
  targetUserId: userId,
  confirmEmail: emailText,
  reason,
});

/* ------------------------------------------------------------- surfaces and plan rules */

export const setSurfaceHiddenInputSchema = z.strictObject({ surfaceKey, hidden: z.boolean() });
export const setSurfaceComingSoonInputSchema = z.strictObject({ surfaceKey, soon: z.boolean() });
export const setSurfaceTiersInputSchema = z.strictObject({ surfaceKey, plans: planList });

export const setFeaturePlansInputSchema = z.strictObject({
  feature,
  plans: planList,
  reason: reason.optional(),
});

/** A limit is a whole number or `null` (unlimited); `setPlanLimit` still judges the field. */
export const setPlanLimitInputSchema = z.strictObject({
  plan,
  field: limitField,
  value: z.number().nullable(),
});

export const resetPlanRuleInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("feature"), feature }),
  z.strictObject({ kind: z.literal("limit"), plan, field: limitField }),
]);

/** The whole sidebar, once each; `setNavOrder` still refuses a key that is not a nav page. */
export const setNavOrderInputSchema = z.strictObject({ order: z.array(surfaceKey).max(100) });

/** Thresholds are clamped by `setConstellationConfig`; only a non-number is refused here. */
export const setConstellationConfigInputSchema = z.strictObject({
  enabled: z.boolean().optional(),
  minInbound: z.number().optional(),
  minOutbound: z.number().optional(),
});

/** The operator's own toggles: view as a user, preview unreleased pages, YC console mode. */
export const onOffInputSchema = z.strictObject({ on: z.boolean() });

/* ------------------------------------------------------------------------ interest list */

export const interestListRowInputSchema = z.strictObject({ id: rowId, reason });

export const deleteInterestListInputSchema = z.strictObject({
  id: rowId,
  confirmEmail: emailText,
  reason,
});

export const bulkInterestListInputSchema = z.strictObject({
  ids: z.array(rowId).max(ADMIN_BULK_IDS_MAX),
  reason,
});

/**
 * A spreadsheet paste: at most `ADMIN_EVENT_PASTE_MAX` people, each a timestamp, a name and an
 * address on one line. Bounded generously per row so the parser's own "at most 100 people"
 * message is what a slightly-too-long paste gets.
 */
export const interestListPasteInputSchema = z.strictObject({
  paste: z.string().max(ceiling(ADMIN_EVENT_PASTE_MAX) * 1_000),
  eventLabel: z.string().max(ceiling(SIGNUP_EVENT_LABEL_MAX)),
  reason,
});

/* --------------------------------------------------------------------------- broadcasts */

const broadcastSubject = z.string().max(ceiling(SUBJECT_MAX));
const broadcastBody = z.string().max(ceiling(BODY_MAX));

export const createBroadcastInputSchema = z.strictObject({ subject: broadcastSubject, body: broadcastBody });

export const sendBroadcastTestInputSchema = z.strictObject({
  subject: broadcastSubject,
  body: broadcastBody,
  to: emailText,
});

export const sendBroadcastInputSchema = z.strictObject({
  id: rowId,
  confirmSubject: broadcastSubject,
  reason,
});

export const deleteBroadcastInputSchema = z.strictObject({ id: rowId, reason });

/* ----------------------------------------------------------------------------- feedback */

export const setFeedbackStatusInputSchema = z.strictObject({
  id: rowId,
  status: z.enum(FEEDBACK_STATUSES),
  reason,
  resolutionNote: z.string().max(ceiling(MAX_THREAD_MESSAGE)).optional(),
});

/**
 * Feedback given outside the app. `logDirectFeedback` still says "Keep it under …" for a long
 * text; an area that is not one of `FEEDBACK_AREAS` is still dropped to null by the action.
 */
export const logFeedbackInputSchema = z.strictObject({
  email: emailText,
  text: z.string().max(ceiling(MAX_FEEDBACK_TEXT)),
  subject: z.string().max(ceiling(MAX_FEEDBACK_SUBJECT)).nullish(),
  source: z.enum(FEEDBACK_SOURCES),
  area: z.string().max(100).nullable(),
});

/** A reply; the action still says "Keep it under …" and "Thank with 1 to … credits" itself. */
export const replyToFeedbackInputSchema = z.strictObject({
  id: rowId,
  body: z.string().max(ceiling(MAX_THREAD_MESSAGE)),
  resolve: z.boolean(),
  thankCredits: z.number().max(ceiling(MAX_THANKS_CREDITS)).nullable(),
  email: z.boolean(),
  includeRelated: z.boolean().optional(),
});

export const deleteFeedbackScreenshotInputSchema = z.strictObject({ id: rowId, reason });

/* -------------------------------------------------------------------------- site access */

export const setSiteStealthInputSchema = z.strictObject({ enabled: z.boolean(), reason });
export const setWaitlistDemoInputSchema = z.strictObject({ enabled: z.boolean() });

/** One invite. `normalizeInviteEmail` and `normalizeWave` still give their own messages. */
export const inviteToSiteInputSchema = z.strictObject({
  email: emailText,
  notify: z.boolean(),
  firstName: z.string().max(200).nullish(),
  wave: z.string().max(20).nullish(),
});

/**
 * A Clerk invitation id (`inv_…`). It is handed to Clerk's API as a path segment, so it is
 * held to the characters such an id is made of rather than only to a length.
 */
export const revokeSiteInviteInputSchema = z.strictObject({
  invitationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  reason,
});

/** Included AI and hosted web search: the reason is optional for a pause from the Money page. */
export const pauseSwitchInputSchema = z.strictObject({ paused: z.boolean(), reason });

/* ------------------------------------------------------------------------ orbit's emails */

const mailId = z.enum(MAIL_IDS as [MailId, ...MailId[]]);

/** `setMailMode` still says which emails have a switch. */
export const setMailModeInputSchema = z.strictObject({
  id: mailId,
  mode: z.enum(["off", "operators", "everyone"] as const satisfies readonly MailMode[]),
});

/** No address on purpose: a sample goes to the operator's own (`sendSampleToSelf`). */
export const sendMailSampleInputSchema = z
  .strictObject({ id: mailId, caseId: z.string().max(40) })
  .refine(({ id, caseId }) => MAIL_CASES[id]?.some((c) => c.id === caseId), { path: ["caseId"], message: "Not a case of this email" });

/* ---------------------------------------------------------------- shared photos, upkeep */

/** A LinkedIn profile slug; `cleanSlug` still normalizes and refuses an empty one. */
export const sharedAvatarInputSchema = z.strictObject({ slug: z.string().max(200), reason });

/**
 * One global upkeep pass. The options object is also what the audit row records as its detail,
 * so a strict shape here is what keeps arbitrary posted JSON out of `admin_audit_log`.
 */
export const globalUpkeepOptionsSchema = z
  .strictObject({ batchSize: z.number().int().min(1).max(GLOBAL_UPKEEP_BATCH_MAX).optional() })
  .optional();
