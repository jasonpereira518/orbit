import { type Plan } from "@/lib/plans/plan-config";

export type OutreachChannel = "email" | "linkedin" | "sms";

/** The send paths a person can pick for an outreach email (the mail-merge provider switch). */
export const OUTREACH_SEND_PROVIDERS = ["gmail", "outlook", "resend"] as const;
export type OutreachSendProvider = (typeof OUTREACH_SEND_PROVIDERS)[number];

export type FiveHourQuota = {
  plan: Plan;
  limit: number;
  used: number;
  remaining: number;
  resetsAt: Date;
  canSend: boolean;
};

/**
 * Replaces {{variable}} tokens in templates with recipient data
 */
export function interpolateMailMerge(
  template: string,
  variables: {
    first_name?: string | null;
    full_name?: string | null;
    company?: string | null;
    title?: string | null;
    recent_signal?: string | null;
    sender_name?: string | null;
    [key: string]: string | null | undefined;
  }
): string {
  let result = template;
  for (const [key, val] of Object.entries(variables)) {
    const regex = new RegExp(`{{\\s*${key}\\s*}}`, "gi");
    result = result.replace(regex, val || "");
  }
  return result;
}

export type OutreachMessageStatus =
  | "draft"
  | "generated"
  | "copied"
  | "opened"
  | "sent"
  | "failed"
  | "skipped"
  | "scheduled";

export type OutreachMessageOutcome =
  | "positive_reply"
  | "negative_reply"
  | "neutral_reply"
  | "bounced"
  | "unsubscribed";

export type SequenceStep = {
  delayDays: number;
  intent?: string;
};

export type AudienceFilters = {
  titles?: string[];
  locations?: string[];
  industries?: string[];
  keywords?: string;
  seniorities?: string[];
  /** Employer names extracted from the audience query, e.g. ["Capital One"] */
  organizationNames?: string[];
  /** Employer domains, e.g. ["capitalone.com"] */
  organizationDomains?: string[];
};

export type OutreachSearchSource = "demo" | "apollo" | "brightdata" | "brightdata_deep_search";

export type NormalizedProspect = {
  externalId: string;
  fullName: string;
  title: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  location: string | null;
  enrichment: Record<string, unknown>;
};

export type CampaignMetrics = {
  prospectCount: number;
  selectedCount: number;
  sentCount: number;
  bouncedCount: number;
  replyCount: number;
  positiveReplyCount: number;
  negativeReplyCount: number;
  awaitingReplyCount: number;
  pendingFollowUpCount: number;
  /** positive replies / (sent − bounced); null when no eligible sends */
  successfulReplyRate: number | null;
};

export type PipelineFilter =
  | "all"
  | "needs_draft"
  | "ready"
  | "sent"
  | "awaiting_reply"
  | "replied"
  | "closed"
  | "follow_up_due";

export const OUTREACH_CHANNELS: OutreachChannel[] = ["email", "linkedin", "sms"];

export const OUTREACH_TONES = [
  "professional",
  "friendly",
  "casual",
  "direct",
] as const;

export const OUTREACH_REPLY_CTAS = [
  "book_intro",
  "ask_referral",
  "get_feedback",
  "explore_partnership",
  "other",
] as const;

export type OutreachReplyCta = (typeof OUTREACH_REPLY_CTAS)[number];

export const REPLY_CTA_LABELS: Record<OutreachReplyCta, string> = {
  book_intro: "Book a 15-min coffee chat / intro",
  ask_referral: "Ask for an internship or job referral",
  get_feedback: "Get resume / portfolio feedback",
  explore_partnership: "Explore a project or partnership",
  other: "Custom request (from message intent)",
};

export const OUTCOME_LABELS: Record<OutreachMessageOutcome, string> = {
  positive_reply: "Positive reply",
  negative_reply: "Negative reply",
  neutral_reply: "Neutral / other reply",
  bounced: "Bounced",
  unsubscribed: "Unsubscribed",
};

export const BULK_SEND_LIMIT = 25;
export const DAILY_SEND_LIMIT = 50;

/** Contacts refreshed per server action call (sequential people/match + photo fetch). */
export const LINKEDIN_REFRESH_BATCH_SIZE = 3;

export const DEFAULT_SEQUENCE_STEPS: SequenceStep[] = [
  { delayDays: 3, intent: "Polite follow-up referencing the first note" },
  { delayDays: 7, intent: "Final short bump with a clear opt-out" },
];

/**
 * Addresses that must never be mailed, whatever the caller believes.
 *
 * `example.com` / `.example` / `.invalid` / `.test` / `.localhost` are reserved by RFC
 * 2606 and RFC 6761 precisely so they cannot resolve — every message to one is a
 * guaranteed hard bounce, and enough of those cost a shared sending domain its
 * reputation. Orbit's own demo prospects use them.
 */
export function isUnmailableAddress(email: string) {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  if (!domain) return true;
  return /(^|\.)(example\.(com|net|org)|example|invalid|test|localhost)$/.test(domain);
}

/** The timeline id of a campaign message Orbit sent, so the mailbox pass knows it is logged. */
export const outreachInteractionExternalId = (messageId: string) => `outreach-message:${messageId}`;
