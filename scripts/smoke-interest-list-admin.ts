/**
 * Invokes the interest-list console page against seeded data.
 *
 * WHY THIS EXISTS. Same reason as `smoke-admin-render.ts`: the console is unreachable in a
 * browser without Clerk keys and an `ADMIN_USER_IDS` entry — `src/proxy.ts` 404s `/admin`
 * outright in demo mode — so there is no local way to click through it. Calling the page
 * function directly runs every loader and builds the whole element tree, which catches the
 * failures that actually happen here: a loader that throws, a column that was never
 * selected, a null dereference in the row mapping.
 *
 * The page asks for an admin itself, so it is called as one (`asAdmin`). Who counts as an admin
 * is `scripts/smoke-admin-gate.ts`, and that every page asks is `src/lib/admin-pages.test.ts`.
 *
 * Run: npx tsx scripts/smoke-interest-list-admin.ts
 */
import "./smoke/_env";
import { asAdmin } from "./smoke/session";

import { eq, inArray, like, or } from "drizzle-orm";
import { getDb } from "../src/db";
import { interestListSignups, userSettings, waitlistPollVotes } from "../src/db/schema";
import { generateUnsubscribeToken } from "../src/lib/interest-list-email";
import { parseEventSignupPaste } from "../src/lib/interest-list";

const PREFIX = "smoke-il-";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

/** Flattens a rendered element tree to its visible text, for assertions. */
function textOf(node: unknown, out: string[] = []): string[] {
  if (node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) textOf(child, out);
    return out;
  }
  // Plain data handed to a client component (the roster's `rows`) is not a React element
  // and has no `props` — walk its own values instead, or the table's contents are invisible
  // to this check even though they render.
  const el = node as { props?: Record<string, unknown> };
  if (!el.props) {
    if (node instanceof Date) {
      out.push(node.toISOString());
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      textOf(value, out);
    }
    return out;
  }
  if (el.props) {
    for (const [key, value] of Object.entries(el.props)) {
      // Client components render in the browser, so their props are all this walk sees —
      // which is the right server-side contract to assert on anyway.
      // `action` and `subtitle` are walked too: the panel's filter tabs and the header's
      // export link live in those slots, so a walk that only followed `children` would
      // report them missing when they render perfectly well.
      if (
        key === "children" ||
        key === "value" ||
        key === "label" ||
        key === "title" ||
        key === "action" ||
        key === "subtitle" ||
        // `AccessHeader` takes the tab's own header buttons as `actions`.
        key === "actions" ||
        key === "hint" ||
        // The table's column headings live in `head`, not in its children.
        key === "head" ||
        // The roster table is now a client component handed a `rows` array, so the walk
        // has to descend into it to see any row at all.
        key === "rows" ||
        key === "createdAtLabel" ||
        key === "source" ||
        key === "status" ||
        key === "planet" ||
        // The row-action controls are a client component, so its props are all this walk
        // can see — which is the right server-side contract to assert on anyway.
        key === "email" ||
        key === "displayName" ||
        key === "unsubscribed"
      ) {
        textOf(value, out);
      }
    }
  }
  return out;
}

type RowProp = { id: string; email: string; status: string };

/** Finds the `rows` array handed to the client table, wherever it sits in the tree. */
function findRows(node: unknown): RowProp[] {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(findRows);
  const el = node as { props?: Record<string, unknown> };
  if (el.props) {
    const candidate = el.props.rows;
    if (
      Array.isArray(candidate) &&
      candidate.every((r) => r && typeof r === "object" && "email" in r && "status" in r)
    ) {
      return candidate as RowProp[];
    }
    return Object.values(el.props).flatMap(findRows);
  }
  return [];
}

async function cleanup() {
  const db = await getDb();
  const prior = await db
    .select({ id: interestListSignups.id })
    .from(interestListSignups)
    .where(like(interestListSignups.email, `${PREFIX}%`));
  if (prior.length > 0) {
    const ids = prior.map((r) => r.id);
    const keys = ids.map((id) => `signup:${id}`);
    await db
      .delete(waitlistPollVotes)
      .where(or(inArray(waitlistPollVotes.signupId, ids), inArray(waitlistPollVotes.voterKey, keys)));
  }
  await db.delete(interestListSignups).where(like(interestListSignups.email, `${PREFIX}%`));
  await db.delete(userSettings).where(like(userSettings.email, `${PREFIX}%`));
}

async function main() {
  // Spreadsheet paste from an event form — order and Eastern wall times matter for join order.
  {
    const sample = [
      "9/9/2026 17:40:43\tLuke Allen\tapl1@unc.edu",
      "9/9/2026 17:32:18\tSai Nagamalla\tshreyas.nagamalla@gmail.com",
      "9/9/2026 17:45:22\tCaitlin Estrada\tCaitlin.Estrada@unc.edu",
    ].join("\n");
    const { rows, errors } = parseEventSignupPaste(sample);
    check("parses event spreadsheet paste", rows.length === 3 && errors.length === 0);
    check(
      "keeps paste order when timestamps present",
      rows[0]?.email === "apl1@unc.edu" && rows[1]?.email === "shreyas.nagamalla@gmail.com"
    );
    const byEventTime = [...rows].sort(
      (a, b) => a.signedAt!.getTime() - b.signedAt!.getTime() || a.line - b.line
    );
    check(
      "event-time order puts earliest signup first",
      byEventTime[0]?.email === "shreyas.nagamalla@gmail.com" &&
        byEventTime[1]?.email === "apl1@unc.edu"
    );
    check(
      "reads Eastern wall time as UTC",
      rows[1]?.signedAt?.toISOString() === "2026-09-09T21:32:18.000Z"
    );
    check(
      "lowercases emails from paste",
      rows[2]?.email === "caitlin.estrada@unc.edu"
    );
  }

  await cleanup();
  const db = await getDb();

  const mk = (email: string, extra: Record<string, unknown> = {}) => ({
    email,
    unsubscribeToken: generateUnsubscribeToken(),
    welcomePlanet: "jupiter",
    ...extra,
  });

  await db.insert(interestListSignups).values([
    mk(`${PREFIX}active@example.test`, {
      firstName: "Ada",
      lastName: "Lovelace",
      utmSource: "reddit",
      utmMedium: "social",
      createdAt: new Date("2026-08-10T09:00:00Z"),
    }),
    mk(`${PREFIX}unsubbed@example.test`, {
      unsubscribedAt: new Date("2026-08-12T09:00:00Z"),
      createdAt: new Date("2026-08-11T09:00:00Z"),
    }),
    mk(`${PREFIX}converted@example.test`, {
      followUpSentAt: new Date("2026-08-14T09:00:00Z"),
      createdAt: new Date("2026-08-13T09:00:00Z"),
    }),
  ]);
  await db.insert(userSettings).values({
    userId: `${PREFIX}user`,
    email: `${PREFIX}converted@example.test`,
  });

  const { default: Page } = await import(
    "../src/app/(clerk)/(admin)/admin/access/page"
  );

  // --- unfiltered
  const all = textOf(await asAdmin(() => Page({ searchParams: Promise.resolve({}) }))).join(" ");
  check("renders every seeded signup", ["active", "unsubbed", "converted"].every((n) => all.includes(`${PREFIX}${n}@example.test`)));
  check("shows the signup's full name above the email", all.includes("Ada Lovelace"));
  check("shows an absolute signup date", all.includes("10 Aug 2026"), all.slice(0, 400));
  check("labels the converted row", all.includes("Converted"));
  check("labels the rows that left", all.includes("Left"));
  check("counts early access", all.includes("Early access"));
  check("surfaces the source from utm", all.includes("reddit · social"));
  check("renders the signup trend panel", all.includes("Signups by week"));
  check("renders the source rollup panel", all.includes("Where they come from"));
  check("offers a search box", all.includes("Search"));
  // Broadcasts is a sibling Access tab now, not a header link.
  check("offers the CSV export", all.includes("Export CSV"));
  check("links to the email preview", all.includes("Preview emails"));
  check("shows the stored planet", all.toLowerCase().includes("jupiter"));
  check("offers the filter tabs", ["All", "Waiting", "Priority beta", "Early access", "Founding", "Converted", "Left"].every((f) => all.includes(f)));
  check("offers every order", all.includes("In line") && all.includes("Newest") && all.includes("Oldest"));
  check("never mentions the retired day-3 follow-up", !/day-3|follow-up/i.test(all));

  const allRows = findRows(await asAdmin(() => Page({ searchParams: Promise.resolve({}) })));
  check(
    "rows carry pass check counts",
    allRows.length > 0 && allRows.every((r) => typeof (r as { passCheckCount?: unknown }).passCheckCount === "number"),
    JSON.stringify(allRows[0])
  );

  // --- filtered
  const active = textOf(
    await asAdmin(() => Page({ searchParams: Promise.resolve({ filter: "active" }) }))
  ).join(" ");
  check("active filter keeps the active row", active.includes(`${PREFIX}active@example.test`));
  check(
    "active filter drops unsubscribed and converted",
    !active.includes(`${PREFIX}unsubbed@example.test`) &&
      !active.includes(`${PREFIX}converted@example.test`)
  );

  const converted = textOf(
    await asAdmin(() => Page({ searchParams: Promise.resolve({ filter: "converted" }) }))
  ).join(" ");
  check(
    "converted filter isolates the account holder",
    converted.includes(`${PREFIX}converted@example.test`) &&
      !converted.includes(`${PREFIX}active@example.test`)
  );

  // --- the row contract the removal controls depend on
  //
  // The table and its buttons are a client component now, so the column header and the
  // dialogs render in the browser and are deliberately NOT asserted here — this walk can
  // only see the props crossing the boundary. Those props ARE the thing worth checking:
  // every row must carry its own id, its own address and the right status, because a row
  // wired to its neighbour's values is what deletes the wrong person.
  const tree = await asAdmin(() => Page({ searchParams: Promise.resolve({}) }));
  const rows = findRows(tree);
  check("the table is handed one row per signup", rows.length === 3, `got ${rows.length}`);
  check(
    "every row carries a distinct id and its own address",
    new Set(rows.map((r) => r.id)).size === 3 &&
      new Set(rows.map((r) => r.email)).size === 3
  );
  const statusByEmail = Object.fromEntries(rows.map((r) => [r.email, r.status]));
  check(
    "each row's status matches its data",
    statusByEmail[`${PREFIX}unsubbed@example.test`] === "unsubscribed" &&
      statusByEmail[`${PREFIX}converted@example.test`] === "converted" &&
      statusByEmail[`${PREFIX}active@example.test`] === "active",
    JSON.stringify(statusByEmail)
  );

  // --- correlated-subquery regression
  //
  // With one account among several signups, a broken correlation in the `converted` EXISTS
  // marks EVERY row converted (it collapses to `lower(u.email) = u.email`). That empties the
  // broadcast audience and makes the console lie about the whole list, while still passing
  // any check that only looks at the one genuinely-converted row — so it is asserted by
  // counting, not by spot-checking.
  const summary = await (await import("../src/lib/admin-interest-list")).getInterestListSummary();
  check(
    "exactly one seeded row is converted, not all of them",
    summary.converted === 1,
    `converted=${summary.converted}`
  );
  // --- the at-a-glance stats on Overview and Growth
  const { getWaitlistStats } = await import("../src/lib/admin-interest-list");
  const activeRow = (
    await db.select().from(interestListSignups).where(like(interestListSignups.email, `${PREFIX}active%`))
  )[0]!;
  await db.insert(interestListSignups).values(
    mk(`${PREFIX}friend@example.test`, { referredById: activeRow.id })
  );
  const stats = await getWaitlistStats();
  check("stats carry the summary tiles", stats.converted === summary.converted && stats.total >= 4);
  check("stats count joins through an invite link", stats.referred >= 1, String(stats.referred));
  check("stats count joins this week", stats.joined7d >= 1 && stats.joined24h <= stats.joined7d);
  const leader = stats.topReferrers.find((r) => r.email === activeRow.email);
  check(
    "the referrer leads the top-referrers list with their place in line",
    leader?.referrals === 1 && typeof leader.position === "number",
    JSON.stringify(stats.topReferrers)
  );
  await db.delete(interestListSignups).where(like(interestListSignups.email, `${PREFIX}friend@%`));

  const audience = await (await import("../src/lib/broadcasts")).audienceFor();
  const audienceEmails = audience.filter((a) => a.email.startsWith(PREFIX)).map((a) => a.email);
  check(
    "the broadcast audience is the mailable subscribers, not zero and not everyone",
    audienceEmails.length === 1 && audienceEmails[0] === `${PREFIX}active@example.test`,
    JSON.stringify(audienceEmails)
  );

  // --- the integration that matters: an admin removal must actually stop the mail.
  // --- the integration that matters: an admin removal takes them out of the line AND the mail.
  const { unsubscribeInterestListRow, resubscribeInterestListRow } = await import(
    "../src/lib/admin-interest-list"
  );
  const { readStandings } = await import("../src/lib/interest-list-ticket");
  const target = (
    await db
      .select()
      .from(interestListSignups)
      .where(like(interestListSignups.email, `${PREFIX}active%`))
  )[0];
  const placeBefore = (await readStandings()).get(target.id)?.position;
  check("a waiting signup has a place in line", typeof placeBefore === "number");
  const rowsInLine = findRows(await asAdmin(() => Page({ searchParams: Promise.resolve({ filter: "active" }) }))) as Array<
    RowProp & { position?: number | null }
  >;
  const mine = rowsInLine.find((r) => r.email === target.email) as
    | (RowProp & { joinRank?: number | null; position?: number | null })
    | undefined;
  check(
    "the table is handed each row's join rank beside its place",
    typeof mine?.joinRank === "number" && mine.joinRank === mine.position,
    JSON.stringify(mine)
  );
  check(
    "the table is handed each row's place",
    rowsInLine.some((r) => r.email === target.email && r.position === placeBefore),
    JSON.stringify(rowsInLine)
  );
  await unsubscribeInterestListRow(target.id);
  check("removing them takes them out of the line", !(await readStandings()).has(target.id));
  const afterAudience = await (await import("../src/lib/broadcasts")).audienceFor();
  check(
    "removing them takes them out of the mail",
    !afterAudience.some((a) => a.email === target.email)
  );
  await resubscribeInterestListRow(target.id);
  check(
    "restoring them puts them back in their old place",
    (await readStandings()).get(target.id)?.position === placeBefore
  );
  await unsubscribeInterestListRow(target.id);

  // --- hard delete: erase the row and clear referral / poll leftovers
  const { deleteInterestListRow } = await import("../src/lib/admin-interest-list");
  const [doomed] = await db
    .insert(interestListSignups)
    .values(
      mk(`${PREFIX}doomed@example.test`, {
        shareToken: `smoke-doomed-${generateUnsubscribeToken().slice(0, 8)}`,
        createdAt: new Date("2026-08-09T09:00:00Z"),
      })
    )
    .returning();
  const [friendOfDoomed] = await db
    .insert(interestListSignups)
    .values(
      mk(`${PREFIX}doomed-friend@example.test`, {
        referredById: doomed.id,
        createdAt: new Date("2026-08-09T10:00:00Z"),
      })
    )
    .returning();
  await db.insert(waitlistPollVotes).values({
    optionId: "reminders",
    voterKey: `signup:${doomed.id}`,
    signupId: doomed.id,
  });
  const erased = await deleteInterestListRow(doomed.id);
  check("hard delete returns the address", erased?.email === `${PREFIX}doomed@example.test`);
  check(
    "hard delete erases the row",
    (await db.select().from(interestListSignups).where(eq(interestListSignups.id, doomed.id))).length === 0
  );
  const [friendAfter] = await db
    .select()
    .from(interestListSignups)
    .where(eq(interestListSignups.id, friendOfDoomed.id));
  check("hard delete clears referred_by on friends", friendAfter?.referredById == null);
  check(
    "hard delete clears the signup's poll vote",
    (
      await db
        .select()
        .from(waitlistPollVotes)
        .where(eq(waitlistPollVotes.voterKey, `signup:${doomed.id}`))
    ).length === 0
  );
  // --- bulk delete: same cleanup, many rows at once, addresses returned for the audit entry
  const { bulkDeleteInterestListRows } = await import("../src/lib/admin-interest-list");
  const bulkRows = await db
    .insert(interestListSignups)
    .values([
      mk(`${PREFIX}bulk-a@example.test`, { shareToken: `smoke-bulk-a-${generateUnsubscribeToken().slice(0, 8)}` }),
      mk(`${PREFIX}bulk-b@example.test`, { shareToken: `smoke-bulk-b-${generateUnsubscribeToken().slice(0, 8)}` }),
    ])
    .returning();
  const [bulkFriend] = await db
    .insert(interestListSignups)
    .values(mk(`${PREFIX}bulk-friend@example.test`, { referredById: bulkRows[0]!.id }))
    .returning();
  await db.insert(waitlistPollVotes).values({
    optionId: "reminders",
    voterKey: `signup:${bulkRows[1]!.id}`,
    signupId: bulkRows[1]!.id,
  });
  const bulkErased = await bulkDeleteInterestListRows(bulkRows.map((r) => r.id));
  check(
    "bulk delete returns every address it removed",
    bulkErased.length === 2 &&
      bulkErased.includes(`${PREFIX}bulk-a@example.test`) &&
      bulkErased.includes(`${PREFIX}bulk-b@example.test`)
  );
  check(
    "bulk delete erases the rows",
    (await db.select().from(interestListSignups).where(inArray(interestListSignups.id, bulkRows.map((r) => r.id)))).length === 0
  );
  const [bulkFriendAfter] = await db
    .select()
    .from(interestListSignups)
    .where(eq(interestListSignups.id, bulkFriend!.id));
  check("bulk delete clears referred_by on friends", bulkFriendAfter?.referredById == null);
  check(
    "bulk delete clears the signups' poll votes",
    (await db.select().from(waitlistPollVotes).where(eq(waitlistPollVotes.voterKey, `signup:${bulkRows[1]!.id}`))).length === 0
  );
  check("bulk delete of nothing is a no-op", (await bulkDeleteInterestListRows([])).length === 0);

  // Friend row is cleaned by the final cleanup(); leave it so the rest of the script still
  // sees a stable set of seeded addresses for search / sort checks.

  // Join-time orders never look at referrals: oldest and newest are exact mirrors.
  type Dated = RowProp & { createdAtIso: string };
  const oldest = findRows(await asAdmin(() => Page({ searchParams: Promise.resolve({ sort: "oldest" }) }))) as Dated[];
  const newest = findRows(await asAdmin(() => Page({ searchParams: Promise.resolve({ sort: "newest" }) }))) as Dated[];
  check(
    "oldest is join order, oldest first",
    oldest.length > 1 && oldest.every((r, i) => i === 0 || oldest[i - 1]!.createdAtIso <= r.createdAtIso),
    oldest.map((r) => r.createdAtIso).join(",")
  );
  check(
    "newest is join order, newest first",
    newest.length > 1 && newest.every((r, i) => i === 0 || newest[i - 1]!.createdAtIso >= r.createdAtIso)
  );

  const searched = textOf(
    await asAdmin(() => Page({ searchParams: Promise.resolve({ q: "unsubbed" }) }))
  ).join(" ");
  check(
    "search narrows the table to the match",
    searched.includes(`${PREFIX}unsubbed@example.test`) &&
      !searched.includes(`${PREFIX}active@example.test`)
  );
  const noMatch = textOf(
    await asAdmin(() => Page({ searchParams: Promise.resolve({ q: "zzz-no-such-address" }) }))
  ).join(" ");
  check("a search with no matches says so", noMatch.includes("No signups match"));

  // A page far past the end must clamp, not render an empty table that looks like data loss.
  const far = textOf(
    await asAdmin(() => Page({ searchParams: Promise.resolve({ page: "999" }) }))
  ).join(" ");
  check("an out-of-range page still renders rows", far.includes(`${PREFIX}`));

  // A junk page parameter must not throw.
  const junk = textOf(
    await asAdmin(() => Page({ searchParams: Promise.resolve({ page: "not-a-number", filter: "nonsense" }) }))
  ).join(" ");
  check("junk query parameters fall back rather than throwing", junk.includes(`${PREFIX}`));

  await cleanup();
  console.log("\nwaitlist console: all checks passed");
  process.exit(0);
}

main().catch(async (err) => {
  console.error(err);
  await cleanup().catch(() => null);
  process.exit(1);
});
