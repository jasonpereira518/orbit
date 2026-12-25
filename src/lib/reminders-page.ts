/**
 * Types and constants for the reminders page, kept out of `actions/reminders.ts` because a
 * "use server" file may only export async functions — a plain const there is a build error
 * (same split as `contacts-page.ts`). Safe for client components: no database imports.
 */
import type {
  ReminderActionKind,
  ReminderOrigin,
  ReminderPriority,
  ReminderCategory,
} from "@/db/schema";

export const REMINDERS_PAGE_SIZE = 50;

/**
 * The rail's smart views. Overdue is part of Today (its own section there) rather than a view
 * of its own, so no reminder is counted under two of today/upcoming/anytime/done. "all" is
 * every pending reminder (overdue and undated included): it overlaps those by design, and its
 * count is a total, not a share.
 */
export const REMINDER_VIEWS = ["all", "today", "upcoming", "anytime", "done"] as const;
export type ReminderView = (typeof REMINDER_VIEWS)[number];

export function isReminderView(v: unknown): v is ReminderView {
  return typeof v === "string" && (REMINDER_VIEWS as readonly string[]).includes(v);
}

/** The view the page opens on, which is also what an address that names no view means. */
export const DEFAULT_REMINDER_VIEW: ReminderView = "all";

export const reminderViewOf = (param: unknown): ReminderView =>
  isReminderView(param) ? param : DEFAULT_REMINDER_VIEW;

export const remindersViewHref = (view: ReminderView) =>
  view === DEFAULT_REMINDER_VIEW ? "/reminders" : `/reminders?view=${view}`;

/**
 * The views that list what is due today and what is late. A new reminder made in one starts due
 * today, so it lands in sight, and a big pile of late ones gets the offer to snooze it.
 */
export const listsDue = (view: ReminderView | "suggested") => view === "all" || view === "today";

/**
 * Where a reminder came from, as a filter. Maps onto `reminder_type` (plus `note_batch_id`
 * for notes) in `reminders-page-query.ts`.
 */
export const REMINDER_SOURCES = ["manual", "notes", "ai", "auto"] as const;
export type ReminderSource = (typeof REMINDER_SOURCES)[number];

export const REMINDER_SOURCE_LABELS: Record<ReminderSource, string> = {
  manual: "Added by you",
  notes: "From notes",
  ai: "AI suggested",
  auto: "Auto-generated",
};

export function isReminderSource(v: unknown): v is ReminderSource {
  return typeof v === "string" && (REMINDER_SOURCES as readonly string[]).includes(v);
}

export type RemindersPageFilters = {
  /** A smart view, or null when a list is selected. */
  view: ReminderView | null;
  /** A list id. Wins over `view`. */
  listId: string | null;
  q?: string;
  kinds?: ReminderActionKind[];
  sources?: ReminderSource[];
  priority?: ReminderPriority;
  contactId?: string | null;
  cursor?: string;
  limit?: number;
  /** The viewer's IANA zone; decides what "today" means. */
  tz: string;
};

export type ReminderRow = {
  id: string;
  title: string;
  description: string | null;
  /** ISO string — crosses the server boundary without Date revival. */
  dueDate: string | null;
  /** The viewer's calendar day for `dueDate` (see `reminder-due-bucket.ts`). */
  dueDay: string | null;
  /** "3:00 PM" in the viewer's zone, for a meeting (`meet`) set at a time; null otherwise. */
  dueTime?: string | null;
  status: string;
  reminderType: string;
  actionKind: ReminderActionKind;
  origin: ReminderOrigin;
  confidenceScore: number | null;
  priority: ReminderPriority;
  category: ReminderCategory;
  timingRationale: string | null;
  importanceReason: string | null;
  listId: string | null;
  contactId: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactLastTouch: string | null;
  /** "9 days ago". Worded on the server, so the first paint and the browser cannot disagree. */
  contactLastTouchAgo: string | null;
  /** A photo address the browser can use (`clientAvatarUrlSql`), never picture data. */
  contactPhoto: string | null;
  noteBatchId: string | null;
  sourceExcerpt: string | null;
  rawDatePhrase: string | null;
  createdAt: string;
};

export type ReminderRailCounts = {
  all: number;
  today: number;
  overdue: number;
  upcoming: number;
  anytime: number;
  done: number;
  suggested: number;
  /** Pending, overdue, from notes, not critical/high: what the backlog banner would snooze. */
  overdueFromNotes: number;
};

export type ReminderListSummary = {
  id: string;
  name: string;
  isInbox: boolean;
  /** Keys into `reminder-list-style.ts`; null = default. */
  icon: string | null;
  color: string | null;
  /** Pending reminders filed in this list. */
  pendingCount: number;
};

export type RemindersPage = {
  items: ReminderRow[];
  nextCursor: string | null;
  /** Total matching the filters. First page only; null when continuing. */
  total: number | null;
  /** The viewer's today, YYYY-MM-DD — the server's answer, so rows bucket the same way. */
  today: string;
  /** The contact filter's display name, so the chip can label a filter loaded from a URL. */
  contactFilter?: { id: string; name: string } | null;
};
