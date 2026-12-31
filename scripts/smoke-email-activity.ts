/**
 * Email activity sync: what gets recorded, and — mostly — what does not.
 *
 * Orbit knew who you knew and not when you last spoke to them, unless you logged it by hand.
 * So `last_interaction_at` drifted, the dormancy and cadence queues nagged about people you
 * emailed last week, and "waiting on a reply" could only see follow-ups sent from inside the
 * app. A connected mailbox answers all three.
 *
 * It is also the feature with the most ways to be quietly wrong, so most of this file is
 * about restraint:
 *
 *   - It never creates contacts. A mailbox holds every newsletter, receipt and recruiter
 *     blast the user has ever received; a sync that created people would fill the network
 *     with strangers and, on a metered plan, bill for them.
 *   - It stores metadata only — participants, subject, date. Never a body, and deliberately
 *     never the snippet either, which is the first line of the message and the part most
 *     likely to be private. The check below reads the source to make sure no snippet can
 *     reach an interaction, because that is a leak nobody would notice from the UI.
 *   - A fourteen-person email is an announcement, not a conversation, and recording it as a
 *     touch with each recipient would reset the dormancy clock on a room full of people.
 *
 * The provider is injected, so everything except the live OAuth call is exercised here
 * against a fake Gmail.
 *
 * Run: npx tsx scripts/smoke-email-activity.ts
 */
import "./smoke/_env";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contactIdentities, contacts, emailSends, gmailConnections, interactions, outreachCampaigns, outreachMessages, outreachProspects, userSettings } from "../src/db/schema";
import { outreachInteractionExternalId } from "../src/lib/outreach-types";
import {
  MAX_EMAIL_PARTICIPANTS,
  emailEventsFrom,
  isAutomatedAddress,
  normalizeEmail,
  parseAddressList,
} from "../src/lib/email-activity";
import {
  EMAIL_ACTIVITY_FIRST_SYNC_DAYS,
  buildActivityQuery,
  emailActivitySince,
  markEmailActivitySynced,
  runMailboxPass,
  syncEmailActivity,
} from "../src/lib/email-activity-server";
import { ensureUserSettings } from "../src/lib/user-settings";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}
function section(name: string) {
  console.log(`\n${name}`);
}

const USER = "smoke-email-activity-user";
const ME = "me@orbit.test";
const SARAH = "sarah@stripe.com";
const STRANGER = "newsletter@somewhere.com";

const header = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "m1",
  threadId: "t1",
  from: `Me <${ME}>`,
  to: `Sarah Chen <${SARAH}>`,
  cc: "",
  subject: "The write-up you asked for",
  snippet: "Hi Sarah, attaching the one-pager and my bank details…",
  internalDate: Date.now() - 3 * 86_400_000,
  ...over,
});

function pureChecks() {
  section("Reading the headers");

  check(
    "an angled address parses to name and email",
    JSON.stringify(parseAddressList("Ada Lovelace <Ada@X.com>")) ===
      JSON.stringify([{ name: "Ada Lovelace", email: "ada@x.com" }])
  );
  check("a bare address parses", parseAddressList("ada@x.com")[0]?.email === "ada@x.com");
  check("a list splits", parseAddressList("a@x.com, B <b@x.com>").length === 2);
  check("quotes are stripped from the name", parseAddressList('"Ada" <a@x.com>')[0]?.name === "Ada");
  check("junk yields nothing", parseAddressList("not an address").length === 0);
  check("an empty header yields nothing", parseAddressList(null).length === 0);
  check("addresses normalize to lower case", normalizeEmail("  Ada@X.COM ") === "ada@x.com");
  check("a non-address is not an address", normalizeEmail("ada") === null);

  section("Machines are not correspondents");

  for (const local of ["noreply", "no-reply", "notifications", "mailer-daemon", "bounces"]) {
    check(`${local}@ is automated`, isAutomatedAddress(`${local}@x.com`));
  }
  check(
    "a plus tag does not disguise one",
    isAutomatedAddress("noreply+123@x.com"),
    "a tagged no-reply is still a no-reply"
  );
  check(
    "a real person whose name contains one is not",
    !isAutomatedAddress("arnoreply@x.com"),
    "substring matching would swallow real people; this matches the whole local-part"
  );
  check("an ordinary address is not", !isAutomatedAddress(SARAH));

  section("Which messages become activity");

  const selfEmails = new Set([ME]);
  const knownEmails = new Set([SARAH]);
  const run = (h: Record<string, unknown>) =>
    emailEventsFrom({ headers: [h as never], selfEmails, knownEmails });

  const sent = run(header());
  check("a message to a known contact is recorded", sent.length === 1);
  check("as outbound, because the user sent it", sent[0]?.direction === "out");
  check(
    "which is what feeds the waiting-on-a-reply queue",
    sent[0]?.direction === "out",
    "an unknown direction there means 'no evidence', so a synced mailbox would be invisible to it"
  );
  check("dated from the message", sent[0]?.timestamp instanceof Date);
  check(
    "carrying the subject and nothing else",
    sent[0]?.summary === "Sent: The write-up you asked for" && sent[0]?.notes === null,
    `got summary ${JSON.stringify(sent[0]?.summary)}, notes ${JSON.stringify(sent[0]?.notes)}`
  );
  check(
    "the snippet never reaches the event",
    !JSON.stringify(sent[0]).includes("bank details"),
    "the snippet is the first line of the message and is the part most likely to be private"
  );
  check(
    "the external id namespaces the message, not the contact",
    sent[0]?.externalIdBase === "gmail:m1",
    "ingest appends the contact id; doing it here collides two recipients of one message"
  );

  const received = run(header({ from: `Sarah <${SARAH}>`, to: `Me <${ME}>` }));
  check("a message from a contact is inbound", received[0]?.direction === "in");

  section("What is left alone");

  check(
    "a stranger produces nothing",
    run(header({ from: `X <${STRANGER}>`, to: `Me <${ME}>` })).length === 0,
    "this is what stops a mailbox filling the network with newsletters"
  );
  check(
    "a no-reply sender produces nothing",
    run(header({ from: "noreply@stripe.com", to: `Me <${ME}>` })).length === 0
  );
  check(
    "a mass email produces nothing",
    run(
      header({
        to: [
          ...Array.from({ length: MAX_EMAIL_PARTICIPANTS }, (_, i) => `p${i}@x.com`),
          SARAH,
        ].join(", "),
      })
    ).length === 0,
    "an announcement to a room is not a conversation with each person in it"
  );
  check(
    "a message with no date produces nothing",
    run(header({ internalDate: null })).length === 0,
    "an interaction with no timestamp would sort to the epoch and sit at the bottom of every timeline"
  );
  check(
    "mail to yourself produces nothing",
    emailEventsFrom({
      headers: [header({ to: `Me <${ME}>` }) as never],
      selfEmails,
      knownEmails,
    }).length === 0
  );

  section("Cc counts, and counts once");

  const ccd = run(header({ to: "someone@else.com", cc: `Sarah <${SARAH}>` }));
  check("a contact on Cc is a participant", ccd.length === 1);
  const both = run(header({ to: `Sarah <${SARAH}>`, cc: `Sarah <${SARAH}>` }));
  check(
    "on both To and Cc they appear once",
    both[0]?.participants.length === 1,
    `got ${both[0]?.participants.length} — two rows for one message breaks the external-id dedupe`
  );

  section("The provider query");

  const q = buildActivityQuery(new Date("2026-06-01T00:00:00Z"));
  check("anchored on a date", q.includes("after:1780272000"));
  check("chats are not mail", q.includes("-in:chats"));
  check("the bulk categories are dropped", q.includes("-category:promotions"));

  section("No body is ever requested");

  // Read the client rather than trust the comment: `format=metadata` with a named header
  // list is what makes this a metadata-only integration, and a later edit could widen it
  // without anything failing.
  const gmailSrc = readFileSync(join(__dirname, "..", "src/lib/gmail.ts"), "utf8");
  check(
    "headers are fetched with format=metadata",
    gmailSrc.includes("format=metadata"),
    "format=full returns the body"
  );
  check(
    "and only the four headers this needs",
    ["From", "To", "Cc", "Subject"].every((h) => gmailSrc.includes(`metadataHeaders=${h}`))
  );
  const activitySrc = readFileSync(
    join(__dirname, "..", "src/lib/email-activity.ts"),
    "utf8"
  );
  check(
    "the pure module cannot even see a snippet",
    !/snippet/i.test(
      activitySrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    ),
    "outside its comments, nothing in the mapping references a snippet"
  );
}

async function dbChecks() {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await ensureUserSettings(USER);

  const [sarah] = await db
    .insert(contacts)
    .values({ userId: USER, fullName: "Sarah Chen", email: SARAH })
    .returning();
  await db
    .insert(contactIdentities)
    .values({ userId: USER, contactId: sarah.id, kind: "email", value: SARAH })
    .onConflictDoNothing();

  const messages = [
    header({ id: "a1" }),
    header({ id: "a2", from: `Sarah <${SARAH}>`, to: `Me <${ME}>`, subject: "Re: the write-up" }),
    header({ id: "a3", from: `X <${STRANGER}>`, to: `Me <${ME}>`, subject: "Weekly digest" }),
  ];

  const deps = {
    getAccessToken: async () => "fake-token",
    listPage: async () => ({
      messages: messages.map((m) => ({ id: m.id as string, threadId: "t" })),
      nextPageToken: null,
    }),
    fetchHeaders: async () => messages as never,
  };

  section("A pass over a fake mailbox");

  const first = await syncEmailActivity(
    USER,
    { selfEmail: ME, since: new Date(Date.now() - 30 * 86_400_000) },
    deps as never
  );
  check("three messages fetched", first.fetched === 3);
  check("two matched a contact", first.matched === 2, `got ${first.matched}`);
  check("two interactions logged", first.interactionsLogged === 2, `got ${first.interactionsLogged}`);
  check(
    "and no contact was created for the stranger",
    first.contactsCreated === 0,
    "createsContacts is false; a mailbox must never grow the network"
  );

  const rows = await db.query.interactions.findMany({
    where: eq(interactions.userId, USER),
  });
  check("both rows belong to the known contact", rows.every((r) => r.contactId === sarah.id));
  check(
    "direction is recorded on both",
    rows.filter((r) => r.direction === "out").length === 1 &&
      rows.filter((r) => r.direction === "in").length === 1,
    `got ${rows.map((r) => r.direction).join(",")}`
  );
  check(
    "no snippet was stored",
    rows.every((r) => !(r.rawNotes ?? "").includes("bank details")),
    "the fake messages carry a snippet with private-looking content precisely so this can fail"
  );
  check(
    "the subject is kept",
    rows.some((r) => (r.aiSummary ?? "").includes("The write-up you asked for"))
  );

  section("Running it again changes nothing");

  const second = await syncEmailActivity(
    USER,
    { selfEmail: ME, since: new Date(Date.now() - 30 * 86_400_000) },
    deps as never
  );
  const after = await db.query.interactions.findMany({
    where: eq(interactions.userId, USER),
  });
  check(
    "no duplicate interactions",
    after.length === rows.length,
    `${rows.length} before, ${after.length} after — the external id is what stops a re-sync doubling every conversation`
  );
  check("and the pass still reports what it saw", second.fetched === 3);

  section("An email Orbit sent is already on the timeline");

  // The outbox logs its own sends under a different external id, so the mailbox pass has to
  // recognise the message by Gmail's id. Someone only Cc'd was never logged by the outbox.
  const [raj] = await db.insert(contacts).values({ userId: USER, fullName: "Raj Patel", email: "raj@stripe.com" }).returning();
  await db.insert(contactIdentities).values({ userId: USER, contactId: raj.id, kind: "email", value: "raj@stripe.com" }).onConflictDoNothing();
  const [sent] = await db.insert(emailSends).values({
    userId: USER,
    provider: "gmail",
    fromEmail: ME,
    to: [SARAH],
    cc: ["raj@stripe.com"],
    subject: "From Orbit",
    bodyText: "Hi",
    contactIds: [sarah.id],
    origin: "compose",
    status: "sent",
    sendAt: new Date(),
    rfcMessageId: "<orbit-send@orbit.test>",
    providerMessageId: "o1",
  }).returning();
  await db.insert(interactions).values({
    userId: USER,
    contactId: sarah.id,
    interactionType: "email",
    source: "email_send",
    externalId: `email-send:${sent.id}:${sarah.id}`,
    aiSummary: "Emailed: From Orbit",
  });
  // A campaign email never goes through the outbox: it is on its own message row.
  const [campaign] = await db.insert(outreachCampaigns).values({ userId: USER, name: "Spring" }).returning();
  const [prospect] = await db.insert(outreachProspects).values({ campaignId: campaign.id, externalId: "p1", fullName: "Sarah", contactId: sarah.id }).returning();
  const [pitch] = await db.insert(outreachMessages).values({ prospectId: prospect.id, channel: "email", subject: "Campaign note", status: "sent", deliveryId: "o3" }).returning();
  await db.insert(interactions).values({
    userId: USER,
    contactId: sarah.id,
    interactionType: "outreach",
    source: "outreach:email",
    externalId: outreachInteractionExternalId(pitch.id),
    aiSummary: "Outreach sent via email: Campaign note",
  });
  const sentByOrbit = [
    header({ id: "o1", subject: "From Orbit", cc: "Raj <raj@stripe.com>" }),
    header({ id: "o2", subject: "Typed in Gmail" }),
    header({ id: "o3", subject: "Campaign note" }),
  ];
  const sentDeps = {
    ...deps,
    listPage: async () => ({ messages: sentByOrbit.map((m) => ({ id: m.id as string, threadId: "t" })), nextPageToken: null }),
    fetchHeaders: async () => sentByOrbit as never,
  };
  await syncEmailActivity(USER, { selfEmail: ME, since: new Date(Date.now() - 30 * 86_400_000) }, sentDeps as never);
  const synced = await db.query.interactions.findMany({ where: eq(interactions.userId, USER) });
  const touches = (contactId: string, subject: string) =>
    synced.filter((r) => r.contactId === contactId && (r.aiSummary ?? "").includes(subject)).length;
  check("the recipient the outbox logged is not logged again", touches(sarah.id, "From Orbit") === 1, `${touches(sarah.id, "From Orbit")}`);
  check("someone who was only copied still is", touches(raj.id, "From Orbit") === 1, `${touches(raj.id, "From Orbit")}`);
  check("a campaign email already logged is not logged again", touches(sarah.id, "Campaign note") === 1, `${touches(sarah.id, "Campaign note")}`);
  check("an email typed in Gmail is logged as before", touches(sarah.id, "Typed in Gmail") === 1, `${touches(sarah.id, "Typed in Gmail")}`);
  await db.delete(emailSends).where(eq(emailSends.userId, USER));
  await db.delete(outreachCampaigns).where(eq(outreachCampaigns.userId, USER));

  section("An empty network short-circuits");

  await db.delete(contacts).where(eq(contacts.userId, USER));
  let called = false;
  const empty = await syncEmailActivity(
    USER,
    { selfEmail: ME, since: new Date() },
    {
      getAccessToken: async () => {
        called = true;
        return "fake";
      },
      listPage: deps.listPage,
      fetchHeaders: deps.fetchHeaders,
    } as never
  );
  check("nothing is logged", empty.interactionsLogged === 0);
  check(
    "and the provider is never called",
    !called,
    "no address in the network can match, so the request would be answered and thrown away"
  );

  section("Where the mailbox pass resumes from");
  // The calendar/contacts lane stamps `last_synced_at` BEFORE the mailbox pass runs, so a pass
  // that resumed from it searched for mail newer than "now" and logged nothing, ever.
  await db.insert(gmailConnections).values({
    userId: USER,
    emailAddress: ME,
    accessTokenEncrypted: "x",
    lastSyncedAt: new Date(),
  });
  const day = 24 * 60 * 60 * 1000;
  const neverPassed = await emailActivitySince(USER);
  check(
    "a connection that has never had a mailbox pass reaches back the full first window",
    Math.abs(Date.now() - neverPassed.getTime() - EMAIL_ACTIVITY_FIRST_SYNC_DAYS * day) < 60_000,
    `got ${neverPassed.toISOString()}`
  );
  const passStart = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await markEmailActivitySynced(USER, passStart);
  const next = await emailActivitySince(USER);
  check("after a pass, the next one resumes from when that pass started", next.getTime() === passStart.getTime(), `got ${next.toISOString()}`);
  await markEmailActivitySynced(USER, new Date(Date.now() - 400 * day));
  const stale = await emailActivitySince(USER);
  const stale0 = (await db.query.gmailConnections.findFirst({ where: eq(gmailConnections.userId, USER) }))?.syncCursor?.mailboxSyncedAt;
  check("an idle connection never replays more than the first window", Date.now() - stale.getTime() <= (EMAIL_ACTIVITY_FIRST_SYNC_DAYS * day) + 60_000);

  section("A mailbox with more pages than one pass reads");
  // Gmail lists newest first, so a watermark moved after five pages skipped the oldest mail for good.
  const cursorNow = async () =>
    (await db.query.gmailConnections.findFirst({ where: eq(gmailConnections.userId, USER) }))?.syncCursor ?? {};
  const asked: Array<string | null> = [];
  const paged = (pages: number, broken?: string) => ({
    getAccessToken: async () => "fake",
    listPage: async (_t: string, o: { pageToken?: string | null }) => {
      asked.push(o.pageToken ?? null);
      if (broken && o.pageToken === broken) throw new Error("Gmail 400: invalid page token");
      const n = Number((o.pageToken ?? "p1").slice(1));
      return { messages: [], nextPageToken: n < pages ? `p${n + 1}` : null };
    },
    fetchHeaders: async () => [],
  });
  const idle = await runMailboxPass(USER, ME, paged(1) as never);
  check("with nobody to match, the watermark stays where it was", !idle.searched && (await cursorNow()).mailboxSyncedAt === stale0, `${stale0}`);

  const [again] = await db.insert(contacts).values({ userId: USER, fullName: "Sarah Chen", email: SARAH }).returning();
  await db.insert(contactIdentities).values({ userId: USER, contactId: again.id, kind: "email", value: SARAH }).onConflictDoNothing();
  await runMailboxPass(USER, ME, paged(7) as never);
  const half = await cursorNow();
  check("five of seven pages read: the watermark has not moved", half.mailboxSyncedAt === stale0 && asked.length === 5, `${asked.join(",")} ${half.mailboxSyncedAt}`);
  check("and the place is kept", half.mailboxPage?.pageToken === "p6", JSON.stringify(half.mailboxPage));
  asked.length = 0;
  await runMailboxPass(USER, ME, paged(7) as never);
  const whole = await cursorNow();
  check("the next pass reads the last two pages", asked.join(",") === "p6,p7", asked.join(","));
  check("then the watermark moves to when the FIRST pass started", whole.mailboxSyncedAt === half.mailboxPage?.startedAt && !whole.mailboxPage, JSON.stringify(whole));

  await runMailboxPass(USER, ME, paged(7) as never);
  const failed = await runMailboxPass(USER, ME, paged(7, "p6") as never).then(() => false, () => true);
  check("a saved place Gmail no longer accepts is dropped, not retried forever", failed && !(await cursorNow()).mailboxPage);
  await db.delete(gmailConnections).where(eq(gmailConnections.userId, USER));

  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
}

async function main() {
  pureChecks();
  await dbChecks();

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll email-activity checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
