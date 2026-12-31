import { formatDay } from "@/lib/dates";
import { FEEDBACK_RECIPIENT } from "@/lib/feedback-report";
import { captureBellTitle } from "@/lib/capture/job-staleness";
import { unreadRepliesFor } from "@/lib/feedback-thread";
import { and, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { getDb, rowsOf } from "@/db";
import {
  aiSuggestions,
  captureJobs,
  cloudNoteFiles,
  contacts,
  reminders,
  suggestedReminders,
  type ReminderPriority,
  type ReminderCategory,
} from "@/db/schema";
import { entitlementsFromSettings, getEntitlements } from "@/lib/entitlements";
import {
  getAccountAlerts,
  hasErrorAlert,
  type AccountHealthContext,
} from "@/lib/account-health";
import type { AccountAlert } from "@/lib/account-alerts";
import { alertableContactSql, alertableReminderSql } from "@/lib/met-contact";
import { getDueCounts } from "@/lib/due-counts";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { dueDayOf, ymdInZone } from "@/lib/reminder-due-bucket";
import { storedWords } from "@/lib/errors";

/** A canonical (lower-case) uuid, the only text `id = x::uuid` matches as the JS compare would (as in reminders.ts). */
const CANONICAL_UUID_RE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

/**
 * The panel rows that may raise an OS notification now: due, not already notified, and past
 * their due TIME. A row's urgency "due" follows the whole-day rule (a reminder due at 5pm is
 * due all day in the bell), so the clock is checked here or it would notify, and spend its id,
 * at the start of the day. Shared by the app pulse and the desktop poll.
 */
export function desktopNotificationItems(
  items: ReadonlyArray<{
    id: string;
    urgency: string;
    dueAt: string | null;
    title: string;
    body: string | null;
    url: string;
    priority?: ReminderPriority;
    importanceReason?: string | null;
    timingRationale?: string | null;
  }>,
  now: Date,
  notified: ReadonlySet<string>,
  limit: number
) {
  return items
    .filter((i) => i.urgency === "due" && (!i.dueAt || new Date(i.dueAt) <= now) && !notified.has(i.id))
    .slice(0, limit)
    .map((i) => {
      let title = i.title;
      // Plain words, not emoji: the same label the bell's chip shows.
      if (i.priority === "critical") title = `Critical: ${i.title}`;
      else if (i.priority === "high") title = `High priority: ${i.title}`;
      const contextParts = [i.importanceReason || i.timingRationale, i.body].filter(Boolean);
      return { id: i.id, title, body: contextParts.join(" · ") || undefined, url: i.url };
    });
}

/** The line under a follow-up: what they do and where. */
export function followUpDetail(title: string | null | undefined, company: string | null | undefined): string | null {
  return [title, company].filter(Boolean).join(" · ") || null;
}

/** Upcoming follow-ups are shown this far ahead; further out is noise. */
const UPCOMING_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;

/**
 * Full inbox for the in-app notifications panel, as a plain function of `userId`.
 *
 * Lives here rather than in `src/actions/reminders.ts` so the query-budget smoke test can
 * call it without a Clerk session; the server action is a thin wrapper. `now` is a
 * parameter for the same reason.
 *
 * `withAlerts` exists so the desktop-notification watcher, which polls this every 90
 * seconds — faster than the panel itself — pays nothing for account alerts it discards.
 *
 * `settings` (and `entitlements`, resolved from it when omitted) is for a caller that already
 * holds the account's row — a Server Action that went through `requireAuthenticatedUser()`,
 * where `cache()` cannot stop `getEntitlements` and the alerts from reading it again.
 *
 * `radar` is true only when this viewer can use Radar (`isSurfaceLive(userId, "page.radar")`):
 * the row links to /radar, which is a teaser while Radar is coming soon. Off unless asked
 * for, so a caller that forgets shows no Radar row rather than a link to a page the viewer
 * cannot use, and the desktop poll, which never shows it, never pays for it.
 */
export async function loadNotificationPanel(
  userId: string,
  now: Date,
  opts: { withAlerts: boolean; radar?: boolean; cloudNotes?: boolean; tz?: string; dueCounts?: boolean } & Partial<AccountHealthContext> = { withAlerts: true }
) {
  const db = await getDb();
  const context: AccountHealthContext | undefined = opts.settings
    ? {
        settings: opts.settings,
        entitlements: opts.entitlements ?? entitlementsFromSettings(userId, opts.settings, await getEffectivePlanConfig()),
      }
    : undefined;

  const tzPromise = opts.tz ? Promise.resolve(opts.tz) : viewerTimeZone(userId);
  const [
    pendingReminders,
    contactRows,
    suggestions,
    datedSuggestions,
    entitlements,
    alerts,
    captureRows,
    radarRows,
    cloudNoteRows,
    feedbackReplies,
    tz,
    due,
  ] = await Promise.all([
    db.query.reminders.findMany({
      // Only what is allowed to alert: the user's own reminders, and generated ones about
      // people they have actually met or talked with (see `met-contact.ts`).
      where: and(
        eq(reminders.userId, userId),
        eq(reminders.status, "pending"),
        alertableReminderSql(userId)
      ),
      orderBy: (r, { asc: ascOrder }) => [ascOrder(r.dueDate)],
      limit: 80,
    }),
    // Due first, then the next two months, straight off `contacts_follow_up_idx`. This
    // used to take 300 arbitrary rows and filter in JS, which both scanned needlessly and
    // silently dropped due follow-ups for anyone with more than 300 contacts.
    db.query.contacts.findMany({
      where: and(
        eq(contacts.userId, userId),
        isNotNull(contacts.nextFollowUpAt),
        lte(contacts.nextFollowUpAt, new Date(now.getTime() + UPCOMING_WINDOW_MS)),
        alertableContactSql(sql`${contacts.id}`, userId)
      ),
      columns: {
        id: true,
        fullName: true,
        preferredName: true,
        nextFollowUpAt: true,
        company: true,
        title: true,
      },
      orderBy: (c, { asc: ascOrder }) => [ascOrder(c.nextFollowUpAt)],
      limit: 100,
    }),
    // A suggestion about a contact that no longer exists in this account is dropped, as the
    // dashboard (`loadDashboardSuggestions`) and the chat attention brief already do:
    // `related_contact_ids` is jsonb with no foreign key, so deleting the contact leaves the
    // suggestion behind, and the panel would keep naming them with a link that 404s. Filtered
    // in SQL so ghosts do not use up the 30 rows.
    db.query.aiSuggestions.findMany({
      where: and(
        eq(aiSuggestions.userId, userId),
        eq(aiSuggestions.status, "pending"),
        sql`(
          coalesce(${aiSuggestions.relatedContactIds} ->> 0, '') = ''
          or exists (
            select 1 from ${contacts} live
            where live.user_id = ${userId}
              and live.id = case when (${aiSuggestions.relatedContactIds} ->> 0) ~ ${CANONICAL_UUID_RE}
                                 then (${aiSuggestions.relatedContactIds} ->> 0)::uuid end
          )
        )`
      ),
      orderBy: (s, { desc: descOrder }) => [descOrder(s.confidenceScore)],
      limit: 30,
    }),
    db.query.suggestedReminders.findMany({
      where: and(
        eq(suggestedReminders.userId, userId),
        eq(suggestedReminders.status, "pending")
      ),
      orderBy: (s, { asc: ascOrder }) => [ascOrder(s.dueDate)],
      limit: 25,
    }),
    context?.entitlements ?? getEntitlements(userId),
    opts.withAlerts
      ? getAccountAlerts(userId, new Date(), context)
      : Promise.resolve<AccountAlert[]>([]),
    // A capture waiting on the person: extracted but not reviewed, or failed recently.
    // One indexed read, so the 90-second watcher can afford it.
    db.query.captureJobs.findMany({
      where: and(
        eq(captureJobs.userId, userId),
        inArray(captureJobs.status, ["ready", "reviewing", "failed"])
      ),
      columns: { id: true, status: true, result: true, error: true, updatedAt: true },
      orderBy: (j, { desc: descOrder }) => [descOrder(j.updatedAt)],
      limit: 3,
    }),
    // Radar's live list, as one summary line: how many and who's first. Never items, so never
    // a desktop notification (Radar's own alerts are push, `src/lib/radar/moments.ts`, with
    // their own daily cap). Today's moments — the ones that won't keep — count on the bell's
    // badge (Radar PR 9b); the rest of the week's plan never does. One indexed read; empty for
    // anyone Radar has never run for.
    opts.radar
      ? db.execute(sql`
          SELECT count(*)::int AS n,
                 count(*) FILTER (WHERE r.draft ->> 'inputsHash' = r.inputs_hash)::int AS drafts,
                 (array_agg(coalesce(nullif(btrim(c.preferred_name), ''), c.full_name) ORDER BY r.score DESC, r.id))[1:3] AS names,
                 count(*) FILTER (WHERE r.bucket = 'today')::int AS today,
                 (array_agg(coalesce(nullif(btrim(c.preferred_name), ''), c.full_name) ORDER BY r.score DESC, r.id)
                    FILTER (WHERE r.bucket = 'today'))[1:2] AS today_names
            FROM recommendations r
            JOIN contacts c ON c.id = r.contact_id AND c.user_id = r.user_id
           WHERE r.user_id = ${userId} AND r.status = 'pending' AND r.expires_at > ${now}
        `)
      : null,
    // Cloud notes: docs found and waiting, plus ones the scan extracted that nobody has been
    // told about yet. Same gating as Radar — off unless the viewer can use the feature.
    opts.cloudNotes
      ? db
          .select({
            id: cloudNoteFiles.id,
            fileId: cloudNoteFiles.fileId,
            name: cloudNoteFiles.name,
            provider: cloudNoteFiles.provider,
            status: cloudNoteFiles.status,
            notifiedAt: cloudNoteFiles.notifiedAt,
          })
          .from(cloudNoteFiles)
          .where(
            and(
              eq(cloudNoteFiles.userId, userId),
              sql`(${cloudNoteFiles.status} = 'found' OR (${cloudNoteFiles.status} = 'queued' AND ${cloudNoteFiles.notifiedAt} IS NULL AND ${cloudNoteFiles.detectedBy} <> 'picked'))`
            )
          )
          .orderBy(desc(cloudNoteFiles.modifiedAt))
          .limit(50)
      : [],
    // The operator answered their feedback and they haven't opened it yet.
    unreadRepliesFor(userId),
    // The one count of what is due (reminders + follow-ups); the lists above only draw rows.
    tzPromise,
    // Skipped by the desktop poll (`dueCounts: false`), which reads only `items`.
    opts.dueCounts === false
      ? Promise.resolve({ reminders: 0, followUps: 0, total: 0, important: 0 })
      : tzPromise.then((z) => getDueCounts(userId, z, now)),
  ]);
  const radarRow = radarRows
    ? rowsOf<{ n: number; drafts: number; names: string[] | null; today: number; today_names: string[] | null }>(radarRows)[0]
    : undefined;
  const radarCount = Number(radarRow?.n ?? 0);

  type PanelItem = {
    id: string;
    kind: "reminder" | "follow_up" | "suggestion" | "suggested_reminder" | "capture_review" | "cloud_notes" | "feedback_reply";
    title: string;
    body: string | null;
    url: string;
    dueAt: string | null;
    urgency: "due" | "upcoming" | "info";
    reminderId?: string;
    suggestionId?: string;
    suggestionType?: string;
    suggestedReminderId?: string;
    contactId?: string | null;
    /** Feedback replies only: the reply carried a thank-you that's still wrapped. */
    gift?: boolean;
    /** Follow-ups only: the contact's role and company, so the UI can tint the company. */
    contactTitle?: string | null;
    company?: string | null;
    priority?: ReminderPriority;
    category?: ReminderCategory;
    timingRationale?: string | null;
    importanceReason?: string | null;
  };

  const items: PanelItem[] = [];

  /**
   * Contacts that already appear below as a due follow-up.
   *
   * The dashboard drops two kinds of reminder beside such a contact (`loadDashboardReminders`
   * in lib/reminders.ts); the panel did not, so the same piece of work was listed twice and
   * the bell's badge was inflated for exactly the contacts the user was most behind on:
   *
   *   1. a *generated* reminder ("Send Sarah the retrieval write-up" beside "Follow up with
   *      Sarah Chen");
   *   2. the reminder a day preset books beside the contact's clock: the same instant, the
   *      scheduler's own wording. It IS the follow-up row below.
   *
   * A hand-written reminder that merely shares the instant is still its own thing and is
   * still listed.
   */
  const dueFollowUpContacts = new Map(
    contactRows
      .filter((c) => c.nextFollowUpAt && new Date(c.nextFollowUpAt) <= now)
      .map((c) => [c.id, c])
  );

  for (const r of pendingReminders) {
    const pair = r.contactId ? dueFollowUpContacts.get(r.contactId) : undefined;
    if (
      pair &&
      (r.reminderType === "generated" ||
        (r.dueDate !== null &&
          new Date(r.dueDate).getTime() === new Date(pair.nextFollowUpAt!).getTime() &&
          r.title === `Follow up with ${pair.preferredName || pair.fullName}`))
    ) {
      continue;
    }
    const dueAt = r.dueDate ? new Date(r.dueDate) : null;
    // An undated reminder is not overdue work. It used to count as "due now", so a note
    // captured without a date went straight into the bell's due count.
    // The whole-day rule (the same one `getDueCounts` and the Reminders page use): a reminder due
    // later today is due today. The OS-notification poll still waits for `dueAt <= now`.
    const isDue = dueAt !== null && (dueDayOf(dueAt, tz) ?? "") <= ymdInZone(now, tz);
    items.push({
      // Scoped by due date, exactly as the follow-up id below is.
      //
      // A bare `reminder:<uuid>` is permanent, and `desktopNotifiedIds` remembers every
      // id it has ever fired for (capped at 200). So a reminder could raise an OS
      // notification exactly once, ever: snooze it a week and the id was already spent,
      // so it came due again in silence. Follow-ups never had this because their id
      // carries the date; reminders now match.
      id: `reminder:${r.id}:${dueAt ? dueAt.toISOString().slice(0, 10) : "undated"}`,
      kind: "reminder",
      title: r.title,
      body: r.description,
      url: r.contactId ? `/contacts/${r.contactId}` : "/reminders",
      dueAt: dueAt?.toISOString() ?? null,
      urgency: isDue ? "due" : "upcoming",
      reminderId: r.id,
      contactId: r.contactId,
      priority: r.priority,
      category: r.category,
      timingRationale: r.timingRationale,
      importanceReason: r.importanceReason,
    });
  }

  for (const c of contactRows) {
    if (!c.nextFollowUpAt) continue;
    const dueAt = new Date(c.nextFollowUpAt);
    const isDue = dueAt <= now;
    const name = c.preferredName || c.fullName;
    items.push({
      id: `followup:${c.id}:${dueAt.toISOString().slice(0, 10)}`,
      kind: "follow_up",
      title: `Follow up with ${name}`,
      body: followUpDetail(c.title, c.company),
      url: `/contacts/${c.id}`,
      dueAt: dueAt.toISOString(),
      urgency: isDue ? "due" : "upcoming",
      contactId: c.id,
      contactTitle: c.title,
      company: c.company,
    });
  }

  for (const s of suggestions) {
    const related = Array.isArray(s.relatedContactIds)
      ? (s.relatedContactIds)
      : [];
    items.push({
      id: `suggestion:${s.id}`,
      kind: "suggestion",
      title: s.title,
      body: s.description,
      url: related[0] ? `/contacts/${related[0]}` : "/dashboard",
      dueAt: null,
      urgency: "info",
      suggestionId: s.id,
      suggestionType: s.suggestionType,
      contactId: related[0] ?? null,
    });
  }

  for (const s of datedSuggestions) {
    const due = new Date(s.dueDate);
    // Deliberately "info", never "due", even once the date arrives. `dueCount` drives
    // the bell badge and listDueNotificationItems fires OS desktop notifications off
    // urgency === "due" — an unconfirmed AI guess must never reach either. The date is
    // carried in the body text instead.
    items.push({
      id: `suggested_reminder:${s.id}`,
      kind: "suggested_reminder",
      title: s.title,
      body: `${formatDay(due)} · from your notes`,
      url: "/reminders",
      dueAt: due.toISOString(),
      urgency: "info",
      suggestedReminderId: s.id,
      contactId: s.contactId,
      priority: s.priority,
      category: s.category,
      timingRationale: s.timingRationale,
      importanceReason: s.importanceReason,
    });
  }

  for (const job of captureRows) {
    const isFailed = job.status === "failed";
    if (isFailed && now.getTime() - job.updatedAt.getTime() > 24 * 60 * 60 * 1000) continue;
    const n = job.result?.items.length ?? 0;
    items.push({
      id: `capture:${job.id}`,
      kind: "capture_review",
      title: isFailed
        ? "Couldn’t read your notes"
        : captureBellTitle(n),
      body: isFailed ? storedWords(job.error) : "From your last capture — pick up where you left off.",
      url: `/capture?job=${job.id}`,
      dueAt: null,
      urgency: "info",
    });
  }

  // One row for every doc waiting, never one per doc: a first look-back can find a dozen.
  const found = cloudNoteRows.filter((r) => r.status === "found");
  if (found.length > 0) {
    const providers = new Set(found.map((r) => r.provider));
    const where = providers.size > 1 ? "Drive and OneDrive" : providers.has("google") ? "Google Drive" : "OneDrive";
    items.push({
      id: "cloud-notes:found",
      kind: "cloud_notes",
      title: `${found.length} meeting ${found.length === 1 ? "note" : "notes"} found in ${where}`,
      body: found
        .slice(0, 2)
        .map((r) => r.name)
        .join(", ") + (found.length > 2 ? ` and ${found.length - 2} more` : ""),
      url: "/capture?mode=cloud&review=1",
      dueAt: null,
      urgency: "info",
    });
  }

  // "Due" so it counts on the badge and, for anyone with desktop notifications on, reaches the
  // OS once — the id carries the message time, so a LATER reply notifies again rather than
  // being deduped against the first by `desktop_notified_ids`.
  for (const reply of feedbackReplies) {
    const firstLine = reply.latest.split("\n")[0].slice(0, 120);
    items.push({
      id: `feedback-reply:${reply.feedbackId}:${reply.at.getTime()}`,
      kind: "feedback_reply",
      // A thank-you still waiting to be unwrapped is the headline; the reply comes with it.
      title: reply.giftWaiting
        ? `${FEEDBACK_RECIPIENT} sent you a thank-you`
        : `${FEEDBACK_RECIPIENT} replied to your feedback`,
      body: reply.giftWaiting ? `+${reply.thanksCredits} AI credits — open to unwrap` : firstLine,
      gift: reply.giftWaiting,
      url: `/feedback/${reply.feedbackId}`,
      dueAt: reply.at.toISOString(),
      urgency: "due",
    });
  }

  const urgencyRank = { due: 0, upcoming: 1, info: 2 } as const;
  const priorityRank = { critical: 0, high: 1, normal: 2, low: 3 } as const;
  items.sort((a, b) => {
    const ur = urgencyRank[a.urgency] - urgencyRank[b.urgency];
    if (ur !== 0) return ur;
    const prA = a.priority ? priorityRank[a.priority] : 2;
    const prB = b.priority ? priorityRank[b.priority] : 2;
    const pr = prA - prB;
    if (pr !== 0) return pr;
    const aTime = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY;
    const bTime = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY;
    return aTime - bTime;
  });

  // Reminders and follow-ups come from `getDueCounts` (the rows above are capped and drawn, not
  // counted); the only other "due" rows are feedback replies.
  const dueCount = due.total + items.filter((i) => i.urgency === "due" && i.kind === "feedback_reply").length;

  return {
    items,
    dueCount,
    // Of `dueCount`'s reminders and follow-ups, the ones that matter most (`IMPORTANT_TIER`):
    // all Cosmo's due nudge speaks of, so a pile of small things never opens a call.
    importantDueCount: due.important,
    dueBreakdown: { reminders: due.reminders, followUps: due.followUps },
    totalCount: items.length,
    // Drives the extension promo in the panel: paid plans get an install link,
    // everyone else gets the pitch and a route to the plans page.
    canUseExtension: entitlements.canUseExtension,
    /**
     * Radar's list in one line, beside `items` rather than in it for the same reason as
     * `alerts` below: a suggestion must never be "due". Absent (not null) when empty, so
     * the payload is byte-identical for everyone Radar has never run for.
     */
    radar:
      radarCount > 0
        ? {
            count: radarCount,
            drafts: Number(radarRow?.drafts ?? 0),
            names: radarRow?.names ?? [],
            today: Number(radarRow?.today ?? 0),
            todayNames: radarRow?.today_names ?? [],
          }
        : undefined,
    /**
     * Account health, as a SIBLING of `items` and never an entry in it. That placement is
     * the structural guarantee that alerts can never become OS desktop notifications:
     * `listDueNotificationItems` maps `panel.items` alone, so there is no discipline to
     * forget. `alertDot` never contributes to the bell's numeric badge — a persistent
     * condition like a missing API key would pin the count forever.
     */
    alerts,
    alertDot: hasErrorAlert(alerts),
    /**
     * Docs nobody has been toasted about yet — the watcher toasts once, then stamps them.
     * Absent when empty, like `radar`.
     */
    cloudNotes: cloudNoteRows.some((r) => !r.notifiedAt)
      ? {
          newFound: cloudNoteRows
            .filter((r) => r.status === "found" && !r.notifiedAt)
            .map((r) => ({ id: r.id, name: r.name, provider: r.provider, fileId: r.fileId })),
          newExtracted: cloudNoteRows.filter((r) => r.status === "queued").map((r) => ({ id: r.id, name: r.name })),
        }
      : undefined,
  };
}

