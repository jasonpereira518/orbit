/**
 * The ingest spine's contract, which every connector inherits.
 *
 * The properties pinned here are the ones whose absence is invisible until production:
 * re-syncing must not duplicate (the whole point of the external-id key), two attendees of
 * one meeting resolving to the same contact must not abort the batch, the plan's contact cap
 * must hold on a streamed source as well as a staged one, and an interaction window must
 * widen without ever narrowing.
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import {
  finalizeIngest,
  ingestEvents,
  openIngestContext,
  type NetworkEvent,
} from "../src/lib/ingest/events";
import { calendarExternalIdBase } from "../src/lib/ingest/external-id";
import { pendingMeetingCount } from "../src/lib/embedding-backfill";
import { occurrenceUid } from "../src/lib/recurrence";

const USER = "ingest-smoke-user";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function reset() {
  const db = await getDb();
  await db.execute(sql`DELETE FROM duplicate_suggestions WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM contact_merges WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM reminders WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM contact_embeddings WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM interactions WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM contacts WHERE user_id = ${USER}`);
  await db.execute(sql`DELETE FROM companies WHERE user_id = ${USER}`);
}

async function counts() {
  const db = await getDb();
  const row = rowsOf<{ contacts: number; interactions: number }>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM contacts WHERE user_id = ${USER}) AS contacts,
        (SELECT count(*)::int FROM interactions WHERE user_id = ${USER}) AS interactions
    `)
  )[0];
  return { contacts: Number(row.contacts), interactions: Number(row.interactions) };
}

function meeting(uid: string, at: Date, participants: NetworkEvent["participants"]): NetworkEvent {
  return {
    externalIdBase: calendarExternalIdBase(uid),
    type: "meeting",
    timestamp: at,
    participants,
    summary: `Meeting ${uid}`,
    notes: `Notes for ${uid}`,
  };
}

// Mirrors production: `src/lib/calendar-sync.ts` and `src/lib/sync-scheduler.ts` pass no
// `matchConfidence`, so it defaults to DUPLICATE_MERGE_CONFIDENCE (0.85). This fixture used
// to pass 0.6 — the bare-full-name tier — which is precisely the setting that let two
// different people who share a name become one contact on the next sync.
const CALENDAR_OPTS = {
  source: "google_calendar",
  createsContacts: true,
};

run(async () => {
  const db = await getDb();
  const day1 = new Date("2026-03-10T15:00:00Z");
  const day0 = new Date("2026-01-05T15:00:00Z");
  const day2 = new Date("2026-06-01T15:00:00Z");

  // --- Creating from an event, then re-ingesting it ---------------------------------------
  await reset();
  {
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    const first = await ingestEvents(ctx, [
      meeting("evt-1", day1, [{ name: "Ada Lovelace", email: "ada@example.com" }]),
    ]);
    check("an unmatched participant becomes a contact", first.contactsCreated === 1);
    check("the event is logged as an interaction", first.interactionsLogged === 1);
    await finalizeIngest(ctx);
  }
  const afterFirst = await counts();

  {
    // A second sync of the same calendar — the single most important case.
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    const again = await ingestEvents(ctx, [
      meeting("evt-1", day1, [{ name: "Ada Lovelace", email: "ada@example.com" }]),
    ]);
    check("re-ingesting matches instead of creating", again.contactsCreated === 0);
  }
  const afterSecond = await counts();
  check(
    "re-ingesting creates no second contact",
    afterSecond.contacts === afterFirst.contacts,
    `${afterFirst.contacts} -> ${afterSecond.contacts}`
  );
  check(
    "re-ingesting creates no second interaction",
    afterSecond.interactions === afterFirst.interactions,
    `${afterFirst.interactions} -> ${afterSecond.interactions}`
  );

  // --- Two attendees of one event that resolve to the SAME contact --------------------------
  // The case that raises "ON CONFLICT DO UPDATE command cannot affect row a second time" if
  // the intra-batch dedupe is missing: two entries with DIFFERENT identity keys that both
  // resolve to Ada through the duplicate index.
  //
  // Both entries carry an identifier. They used to be an email and a bare name, but a source
  // that creates contacts no longer folds on a name alone (see `canFold` in
  // src/lib/ingest/events.ts) — a name-only attendee would now become their own contact, and
  // the collision this guards would not happen at all. Ada's LinkedIn URL is the second
  // identifier, so the two entries still converge on one contact.
  {
    await db.execute(sql`
      UPDATE contacts SET linkedin_url = 'https://www.linkedin.com/in/adalovelace'
       WHERE user_id = ${USER} AND email = 'ada@example.com'
    `);
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    let threw: string | null = null;
    try {
      await ingestEvents(ctx, [
        meeting("evt-collide", day1, [
          { email: "ada@example.com" },
          { name: "Ada Lovelace", linkedinUrl: "https://linkedin.com/in/AdaLovelace" },
        ]),
      ]);
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err);
    }
    check("two attendees resolving to one contact does not abort the batch", threw === null, threw ?? "");
  }
  const afterCollide = await counts();
  check(
    "the colliding event logs exactly one interaction",
    afterCollide.interactions === afterFirst.interactions + 1,
    `${afterCollide.interactions}`
  );
  check(
    "and creates no second contact",
    afterCollide.contacts === afterFirst.contacts,
    `${afterFirst.contacts} -> ${afterCollide.contacts}`
  );

  // --- A name-only attendee is NOT folded into a same-named contact -------------------------
  // A bare full name scores 0.60, below the 0.85 the app needs to act on its own. Calendar
  // sync creates contacts, so folding here would silently merge two different people who
  // happen to share a name — the attendee becomes their own contact and the pair is queued
  // for review instead. Everything the matcher IS confident about (an email, a LinkedIn
  // profile, name + company, name + title) still folds without asking.
  {
    const before = await counts();
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    await ingestEvents(ctx, [meeting("evt-nameonly", day1, [{ name: "Ada Lovelace" }])]);
    const after = await counts();
    check(
      "a name-only attendee creates its own contact rather than folding",
      after.contacts === before.contacts + 1,
      `${before.contacts} -> ${after.contacts}`
    );
    const pending = rowsOf<{ v: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS v FROM duplicate_suggestions
         WHERE user_id = ${USER} AND status = 'pending'
      `)
    )[0]!.v;
    check("and the pair is queued for review", pending >= 1, `${pending}`);
  }

  // --- Interaction windows widen, never narrow ----------------------------------------------
  {
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    await ingestEvents(ctx, [
      meeting("evt-late", day2, [{ email: "ada@example.com" }]),
      meeting("evt-early", day0, [{ email: "ada@example.com" }]),
    ]);
  }
  const window = rowsOf<{ first_interaction_at: string | Date; last_interaction_at: string | Date }>(
    await db.execute(sql`
      SELECT first_interaction_at, last_interaction_at
      FROM contacts WHERE user_id = ${USER} AND email = 'ada@example.com'
    `)
  )[0];
  const firstAt = new Date(window.first_interaction_at as string).getTime();
  const lastAt = new Date(window.last_interaction_at as string).getTime();
  check(
    "an older event widens first_interaction_at backwards",
    firstAt <= day0.getTime(),
    new Date(firstAt).toISOString()
  );
  check(
    "a newer event widens last_interaction_at forwards",
    lastAt >= day2.getTime(),
    new Date(lastAt).toISOString()
  );

  // --- A newly created contact is dated by its events, not by "now" ---------------------------
  // `contacts.last_interaction_at` is read directly by the closeness cohort, so a person first
  // seen in an old meeting must not be scored as if they were met today.
  await reset();
  {
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    await ingestEvents(ctx, [
      meeting("evt-old-a", day0, [{ name: "Ada Lovelace", email: "ada@example.com" }]),
      meeting("evt-old-b", day1, [{ name: "Ada Lovelace", email: "ada@example.com" }]),
    ]);
  }
  const dated = rowsOf<{ first_interaction_at: string | Date; last_interaction_at: string | Date }>(
    await db.execute(sql`
      SELECT first_interaction_at, last_interaction_at
      FROM contacts WHERE user_id = ${USER} AND email = 'ada@example.com'
    `)
  )[0];
  const createdFirst = new Date(dated.first_interaction_at as string).getTime();
  const createdLast = new Date(dated.last_interaction_at as string).getTime();
  check(
    "a created contact's last_interaction_at is the newest event, not now",
    createdLast === day1.getTime(),
    new Date(createdLast).toISOString()
  );
  check(
    "a created contact's first_interaction_at is the oldest event",
    createdFirst === day0.getTime(),
    new Date(createdFirst).toISOString()
  );
  check("one person across two events is created once", (await counts()).contacts === 1);
  check("each event still logs its own interaction", (await counts()).interactions === 2);

  // --- An annotate-only source never creates -------------------------------------------------
  await reset();
  {
    const ctx = await openIngestContext(USER, {
      source: "calendar_ics",
      createsContacts: false,
      matchConfidence: 0.6,
    });
    const stats = await ingestEvents(ctx, [
      meeting("evt-anno", day1, [{ name: "Grace Hopper", email: "grace@example.com" }]),
    ]);
    check("createsContacts:false creates nobody", stats.contactsCreated === 0);
    check("the unmatched participant is counted, not silently dropped", stats.unmatched === 1);
    check("no interaction is logged for an unresolved person", stats.interactionsLogged === 0);
  }
  check("an annotate-only source leaves the network empty", (await counts()).contacts === 0);

  // --- The plan's contact cap holds on a streamed source --------------------------------------
  await reset();
  {
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    // Exhaust the allowance the way a nearly-full free account would be.
    ctx.headroom = 1;
    const stats = await ingestEvents(ctx, [
      meeting("evt-cap-a", day1, [{ name: "Alan Turing", email: "alan@example.com" }]),
      meeting("evt-cap-b", day1, [{ name: "Katherine Johnson", email: "kj@example.com" }]),
    ]);
    check("the cap stops creation at the headroom", stats.contactsCreated === 1, String(stats.contactsCreated));
    check("the blocked participant is reported", stats.blockedByPlan >= 1, String(stats.blockedByPlan));
  }
  check("only the allowed contact was written", (await counts()).contacts === 1);

  // --- A participant with no usable identity is skipped, not crashed on -------------------------
  await reset();
  {
    const ctx = await openIngestContext(USER, CALENDAR_OPTS);
    const stats = await ingestEvents(ctx, [meeting("evt-empty", day1, [{}, { name: "  " }])]);
    check("an identity-less participant is skipped", stats.contactsCreated === 0 && stats.interactionsLogged === 0);
  }

  // --- The two calendar paths converge on one interaction --------------------------------
  // Google Calendar's `iCalUID` is the same string as the UID in an .ics export of that
  // calendar, so a user with BOTH an ICS subscription and the Google connector must end up
  // with one interaction per (event, contact), not two. This asserts the property the shared
  // external-id gives us; whether Google really reuses the UID is a live-account question
  // flagged in the plan.
  await reset();
  {
    const uid = "shared-uid@google.com";
    const icsCtx = await openIngestContext(USER, { ...CALENDAR_OPTS, source: "calendar_sync" });
    await ingestEvents(icsCtx, [meeting(uid, day1, [{ name: "Ada Lovelace", email: "ada@example.com" }])]);
    const afterIcs = await counts();

    const googleCtx = await openIngestContext(USER, { ...CALENDAR_OPTS, source: "google_calendar" });
    await ingestEvents(googleCtx, [meeting(uid, day1, [{ name: "Ada Lovelace", email: "ada@example.com" }])]);
    const afterGoogle = await counts();

    check(
      "an ICS sync then a Google sync of the same event yields ONE interaction",
      afterGoogle.interactions === afterIcs.interactions && afterIcs.interactions === 1,
      `${afterIcs.interactions} -> ${afterGoogle.interactions}`
    );
    check("and one contact, not two", afterGoogle.contacts === 1, String(afterGoogle.contacts));
  }

  // --- Post-meeting reminders survive the move onto the shared path -------------------------
  await reset();
  {
    const recent = new Date(Date.now() - 3 * 86400000);
    const ctx = await openIngestContext(USER, {
      ...CALENDAR_OPTS,
      source: "calendar_sync",
      reminders: (event, contactId, userId) => [
        {
          userId,
          contactId,
          title: `Follow up after ${event.summary || "meeting"}`,
          description: `You met with them. Event ${event.externalIdBase.replace(/^cal:/, "")}`,
          dueDate: new Date(),
          status: "pending",
          reminderType: "post_meeting",
          actionKind: "follow_up",
          createdBy: "calendar_sync",
        },
      ],
    });
    const first = await ingestEvents(ctx, [
      meeting("evt-rem", recent, [{ name: "Grace Hopper", email: "grace@example.com" }]),
    ]);
    check("a post-meeting reminder is created", first.remindersCreated === 1, String(first.remindersCreated));

    // Re-syncing the same calendar must not pile up duplicates — the dedupe is on
    // (contactId, description), which is why the description embeds the event uid.
    const ctx2 = await openIngestContext(USER, {
      ...CALENDAR_OPTS,
      source: "calendar_sync",
      reminders: ctx.options.reminders,
    });
    const again = await ingestEvents(ctx2, [
      meeting("evt-rem", recent, [{ name: "Grace Hopper", email: "grace@example.com" }]),
    ]);
    check("re-syncing creates no duplicate reminder", again.remindersCreated === 0, String(again.remindersCreated));

    const total = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM reminders WHERE user_id = ${USER}`)
    )[0];
    check("exactly one reminder exists", Number(total.n) === 1, String(total.n));
  }

  // --- A series' meetings each count, and the one already stored under the bare id does not repeat ---
  await reset();
  {
    const week1 = new Date("2026-10-06T15:00:00.000Z");
    const week2 = new Date("2026-10-13T15:00:00.000Z");
    const ada = [{ name: "Ada Lovelace", email: "ada@example.com" }];
    const ctx = await openIngestContext(USER, { ...CALENDAR_OPTS, source: "calendar_sync" });
    await ingestEvents(ctx, [meeting("weekly", week1, ada)]);
    await ingestEvents(ctx, [
      meeting(occurrenceUid("weekly", week1), week1, ada),
      meeting(occurrenceUid("weekly", week2), week2, ada),
    ]);
    const dates = rowsOf<{ at: string }>(
      await db.execute(sql`SELECT interaction_date::text AS at FROM interactions WHERE user_id = ${USER} ORDER BY interaction_date`)
    );
    check("two weeks of a standing meeting are two interactions", dates.length === 2, JSON.stringify(dates));
  }

  // --- Sync-written meetings are claimable by the embedding backfill -------------------------
  // `applyNetworkingEvents` used to embed inline; it no longer exists, so if PENDING_MEETINGS
  // does not cover the sync sources their content is silently unsearchable.
  await reset();
  {
    const ctx = await openIngestContext(USER, { ...CALENDAR_OPTS, source: "calendar_sync" });
    await ingestEvents(ctx, [meeting("evt-embed", day1, [{ name: "Ada Lovelace", email: "ada@example.com" }])]);
    // Against the REAL predicate, not a restatement of it — a copy here would keep passing
    // if someone narrowed PENDING_MEETINGS back to calendar_import only.
    const pending = await pendingMeetingCount(USER);
    check(
      "a calendar_sync meeting is visible to the embedding backfill",
      pending === 1,
      String(pending)
    );
  }

  await reset();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll ingest-spine checks passed.");
});
