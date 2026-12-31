/**
 * Every email Orbit sends, and Radar's two that later steps replace. Names, times and subjects
 * are the ones in `docs/superpowers/specs/2026-12-31-orbit-emails-design.md`; group 4 has
 * today's. The admin's Emails page reads this list in the browser, so it must import nothing
 * that reaches the database.
 */

/** 1 brings people back, 2 needs them, 3 is account and money, 4 is from the owner. */
export type MailGroup = 1 | 2 | 3 | 4;
export type MailMode = "off" | "operators" | "everyone";
/** live: goes through the engine. later: not built. old-sender: still sent the old way. clerk: Clerk sends it. */
export type MailState = "live" | "later" | "old-sender" | "clerk";
/** The person's own setting that turns an email off. */
export type MailSwitch = "creditEmailEnabled" | "radarDigestEnabled" | "radarMomentEmailEnabled";

export type MailSpec = {
  name: string;
  group: MailGroup;
  sent: string;
  subject: string;
  header: "tall" | "short";
  state: MailState;
  /** Who it is on for until an operator says otherwise. */
  mode: MailMode;
  offSwitch: MailSwitch | null;
};

export type MailId =
  | "welcome"
  | "first_person"
  | "your_week"
  | "morning"
  | "hello"
  | "radar_monday"
  | "radar_same_day"
  | "payment_failed"
  | "reconnect"
  | "message_failed"
  | "import_done"
  | "receipt"
  | "plan_ending"
  | "credits"
  | "account_deleted"
  | "sign_in_code"
  | "interest_welcome"
  | "referral_reward"
  | "invite"
  | "letter"
  | "feedback_reply";

/** An email nobody has built yet: operators see it first. */
const later = { state: "later", mode: "operators", offSwitch: null } as const;
/** Group 4 goes out today, to whoever it is meant for, without the engine. */
const oldSender = { group: 4, state: "old-sender", mode: "everyone", offSwitch: null } as const;

export const MAILS: Record<MailId, MailSpec> = {
  welcome: {
    ...later,
    name: "Welcome",
    group: 1,
    sent: "Within minutes of sign-up, once ever",
    subject: "You’re in, Maya",
    header: "tall",
  },
  first_person: {
    ...later,
    name: "Add your first person",
    group: 1,
    sent: "9:00 on day 3, if they have added nobody; once ever",
    subject: "Who did you meet last?",
    header: "tall",
  },
  your_week: {
    ...later,
    name: "Your week",
    group: 1,
    sent: "Monday, 7:00–10:00",
    subject: "Priya, Marcus and 2 others",
    header: "tall",
  },
  morning: {
    ...later,
    name: "Morning message",
    group: 1,
    sent: "8:00–11:00, something important due, no working push",
    subject: "Priya, and 2 more today",
    header: "short",
  },
  hello: {
    ...later,
    name: "Someone worth a hello",
    group: 1,
    sent: "9:00 on a weekday after 21 quiet days, once more after 60",
    subject: "It’s been a while since Elena",
    header: "tall",
  },
  // Becomes Your week.
  radar_monday: {
    name: "Radar on Monday",
    group: 1,
    sent: "Monday, 6:00–9:00, with Radar on",
    subject: "2 drafts ready · 7 people worth a message this week",
    header: "tall",
    state: "live",
    mode: "everyone",
    offSwitch: "radarDigestEnabled",
  },
  // Lasts until the reminders design retires it.
  radar_same_day: {
    name: "Radar, same day",
    group: 1,
    sent: "8:00–20:00, when something on Radar won’t keep",
    subject: "2 things on Radar won’t keep",
    header: "short",
    state: "live",
    mode: "everyone",
    offSwitch: "radarMomentEmailEnabled",
  },
  payment_failed: {
    ...later,
    name: "Payment didn’t go through",
    group: 2,
    sent: "At the first failure; again 2 days before the plan ends, if still unpaid",
    subject: "Your last payment didn’t go through",
    header: "short",
  },
  reconnect: {
    ...later,
    name: "Reconnect your account",
    group: 2,
    sent: "Once per break, after Gmail, Outlook or a calendar has been disconnected for 2 days",
    subject: "Orbit can’t reach your Gmail",
    header: "short",
  },
  message_failed: {
    ...later,
    name: "Your message didn’t send",
    group: 2,
    sent: "Within the hour, for a message that failed while they were not in Orbit",
    subject: "Your email to Priya didn’t send",
    header: "short",
  },
  import_done: {
    ...later,
    name: "Import finished or stuck",
    group: 2,
    sent: "When an import that ran over 10 minutes ends, or is still stuck a day later, and they are not in Orbit",
    subject: "Your import is ready",
    header: "short",
  },
  receipt: {
    ...later,
    name: "Receipt",
    group: 3,
    sent: "Every charge above $0; a refund uses the same email",
    subject: "Your Orbit receipt, $8.99",
    header: "short",
  },
  plan_ending: {
    ...later,
    name: "Plan ending",
    group: 3,
    sent: "When they cancel",
    subject: "Your Pro plan ends Jan 31",
    header: "short",
  },
  credits: {
    name: "Credits low or out",
    group: 3,
    sent: "80% and 100% of the month’s credits, Pro and Max, as now",
    subject: "You’ve used 80% of this month’s AI credits",
    header: "short",
    state: "live",
    mode: "everyone",
    offSwitch: "creditEmailEnabled",
  },
  account_deleted: {
    ...later,
    name: "Account deleted",
    group: 3,
    sent: "Once, after deletion finishes",
    subject: "Your Orbit account is deleted",
    header: "short",
  },
  sign_in_code: {
    name: "Sign-in code",
    group: 3,
    sent: "On request",
    subject: "Clerk’s",
    header: "short",
    state: "clerk",
    mode: "everyone",
    offSwitch: null,
  },
  interest_welcome: {
    ...oldSender,
    name: "Interest-list welcome",
    sent: "Today, when someone joins the interest list",
    subject: "You’re on the list | Orbit — Personal Networking Intelligence",
    header: "tall",
  },
  referral_reward: {
    ...oldSender,
    name: "Referral reward",
    sent: "Today, when enough friends have joined from someone’s pass to reach the next reward",
    subject: "You moved up, Priority beta access, You’ve unlocked early access or You’re a founding member",
    header: "tall",
  },
  invite: {
    ...oldSender,
    name: "Invite",
    sent: "Today, when an operator invites someone",
    subject: "Now boarding: your Orbit pass",
    header: "tall",
  },
  letter: {
    ...oldSender,
    name: "Letters to the interest list",
    sent: "Today, when an operator sends or schedules one",
    subject: "Written each time",
    header: "short",
  },
  feedback_reply: {
    ...oldSender,
    name: "Feedback replies",
    sent: "Today, when an operator replies to feedback and chooses to email it",
    subject: "“Re:” and the report’s own subject, or “Jason replied to your feedback”",
    header: "short",
  },
};

export const MAIL_IDS: readonly MailId[] = Object.keys(MAILS) as MailId[];

/**
 * The ways each live email can be previewed, as the picker names them. What they say is in
 * `samples.ts`. The names are here because the check on what the browser sends reads them too,
 * and that must not load the database.
 */
export const MAIL_CASES: Partial<Record<MailId, readonly { id: string; label: string }[]>> = {
  credits: [
    { id: "80", label: "80% used" },
    { id: "100", label: "All used" },
    { id: "pack", label: "On pack credits" },
  ],
  radar_monday: [
    { id: "five", label: "Five people and two finds" },
    { id: "one", label: "One row" },
    { id: "long_name", label: "A very long name" },
    { id: "events", label: "Only events" },
  ],
  radar_same_day: [
    { id: "one", label: "One" },
    { id: "two", label: "Two" },
  ],
};
