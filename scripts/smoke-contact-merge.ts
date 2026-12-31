/**
 * Merge and unmerge, end to end.
 *
 * The properties here are the ones whose absence is silent and permanent:
 *
 *  - After a merge, NOTHING anywhere still points at the loser. The loser's `contacts` row
 *    is deleted rather than flagged precisely so that ~100 unfiltered read sites cannot
 *    leak it; a child row left behind is a foreign key to a uuid that no longer exists.
 *  - The fold fills the winner's blanks and never clobbers a value it already had.
 *  - Collision-prone children (a tag both contacts carry, a mention of both on one
 *    interaction) resolve without raising a unique violation and without losing the row.
 *  - Unmerge restores the contact byte-for-byte, including columns not declared in
 *    schema.ts and the GENERATED ALWAYS columns Postgres recomputes.
 *  - A chain A -> B -> C stays walkable, and unmerging out of order is refused rather
 *    than corrupting both merges.
 *
 * Writes to local PGlite. Stop this worktree's dev server first — two writers corrupt it.
 * Run: npx tsx scripts/smoke-contact-merge.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { sql } from "drizzle-orm";
import { getDb, rowsOf, closeDb } from "../src/db";
import { descriptionsHeldBack } from "../src/lib/assistants/share-data";
import { generateAndStoreContactBrief } from "../src/lib/contact-brief";
import { deleteContactForUser } from "../src/lib/contact-delete";
import {
  mergeContacts,
  unmergeContacts,
  resolveContactId,
  recordDuplicateSuggestion,
} from "../src/lib/contact-merge";
import { createContactForUser, updateContactForUser } from "../src/lib/contact-writes";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { runTool } from "../src/lib/tools/registry";

const USER = "contact-merge-smoke-user";
const OTHER = "contact-merge-smoke-other";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function reset() {
  const db = await getDb();
  for (const user of [USER, OTHER]) {
    await db.execute(sql`DELETE FROM contact_merges WHERE user_id = ${user}`);
    await db.execute(sql`DELETE FROM duplicate_suggestions WHERE user_id = ${user}`);
    await db.execute(sql`DELETE FROM interactions WHERE user_id = ${user}`);
    await db.execute(sql`DELETE FROM contacts WHERE user_id = ${user}`);
    await db.execute(sql`DELETE FROM tags WHERE user_id = ${user}`);
    await db.execute(sql`DELETE FROM companies WHERE user_id = ${user}`);
  }
}

async function newContact(fields: Record<string, unknown>, user = USER): Promise<string> {
  const db = await getDb();
  const cols = Object.keys(fields);
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      INSERT INTO contacts (user_id, ${sql.join(cols.map((c) => sql.raw(`"${c}"`)), sql`, `)})
      VALUES (${user}, ${sql.join(cols.map((c) => sql`${fields[c] as never}`), sql`, `)})
      RETURNING id
    `)
  );
  return rows[0]!.id;
}

async function scalar<T>(query: ReturnType<typeof sql>): Promise<T> {
  const db = await getDb();
  return rowsOf<{ v: T }>(await db.execute(query))[0]!.v;
}

async function scalarRow<T>(query: ReturnType<typeof sql>): Promise<T> {
  const db = await getDb();
  return rowsOf<T>(await db.execute(query))[0]!;
}

/** Every table that carries a contact id, asked directly: does anything still name this id? */
async function danglingReferences(contactId: string): Promise<string[]> {
  const db = await getDb();
  const tables: [string, string][] = [
    ["interactions", "contact_id"],
    ["reminders", "contact_id"],
    ["suggested_reminders", "contact_id"],
    ["action_items", "contact_id"],
    ["contact_experiences", "contact_id"],
    ["contact_career_moves", "contact_id"],
    ["outreach_prospects", "contact_id"],
    ["user_recruiter_links", "contact_id"],
    ["event_attendees", "contact_id"],
    ["contact_identities", "contact_id"],
    ["note_batches", "seed_contact_id"],
    ["import_job_rows", "contact_id"],
    ["contact_tags", "contact_id"],
    ["interaction_mentions", "contact_id"],
    ["contact_profiles", "contact_id"],
    ["contact_embeddings", "contact_id"],
    ["contact_briefs", "contact_id"],
    ["recommendations", "contact_id"],
    ["recommendation_feedback", "contact_id"],
    ["contact_signals", "contact_id"],
  ];
  const found: string[] = [];
  for (const [table, column] of tables) {
    const n = rowsOf<{ n: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE ${sql.raw(column)} = ${contactId}::uuid`
      )
    )[0]!.n;
    if (n > 0) found.push(`${table}.${column}=${n}`);
  }
  return found;
}

async function main() {
  await reset();
  const db = await getDb();

  // ---------------------------------------------------------------------------------
  console.log("\nA merge moves every child row and leaves nothing behind...");
  {
    const winner = await newContact({
      full_name: "Ada Lovelace",
      email: "ada@analytical.io",
      company: "Analytical Engines",
      // Deliberately blank so the fold has somewhere to put the loser's value.
      title: null,
      notes: "Met at the symposium.",
      last_interaction_at: new Date("2026-01-01").toISOString(),
    });
    const loser = await newContact({
      full_name: "Ada Lovelace",
      email: "ada@other.io",
      title: "Mathematician",
      phone: "+14155550100",
      notes: "Follow up about the engine.",
      first_interaction_at: new Date("2020-01-01").toISOString(),
      last_interaction_at: new Date("2026-06-01").toISOString(),
    });

    // One interaction on each side, plus a tag both carry and a tag only the loser has.
    await db.execute(
      sql`INSERT INTO interactions (user_id, contact_id, interaction_type, raw_notes)
          VALUES (${USER}, ${winner}::uuid, 'note', 'winner note'),
                 (${USER}, ${loser}::uuid, 'note', 'loser note')`
    );
    const shared = rowsOf<{ id: string }>(
      await db.execute(
        sql`INSERT INTO tags (user_id, name) VALUES (${USER}, 'shared') RETURNING id`
      )
    )[0]!.id;
    const loserOnly = rowsOf<{ id: string }>(
      await db.execute(
        sql`INSERT INTO tags (user_id, name) VALUES (${USER}, 'loser-only') RETURNING id`
      )
    )[0]!.id;
    await db.execute(
      sql`INSERT INTO contact_tags (contact_id, tag_id)
          VALUES (${winner}::uuid, ${shared}::uuid),
                 (${loser}::uuid, ${shared}::uuid),
                 (${loser}::uuid, ${loserOnly}::uuid)`
    );

    const { mergeId } = await mergeContacts(USER, winner, loser, {
      reason: "Same email",
      confidence: 0.95,
    });

    check(
      "the loser's contact row is gone",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contacts WHERE id = ${loser}::uuid`
      )) === 0
    );
    const dangling = await danglingReferences(loser);
    check("nothing anywhere still points at the loser", dangling.length === 0, dangling.join(", "));
    check(
      "both interactions belong to the winner",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM interactions WHERE contact_id = ${winner}::uuid`
      )) === 2
    );
    check(
      "the shared tag did not raise a unique violation and was not duplicated",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contact_tags
             WHERE contact_id = ${winner}::uuid AND tag_id = ${shared}::uuid`
      )) === 1
    );
    check(
      "the loser-only tag moved across",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contact_tags
             WHERE contact_id = ${winner}::uuid AND tag_id = ${loserOnly}::uuid`
      )) === 1
    );

    const merged = rowsOf<{
      title: string | null;
      email: string;
      phone: string | null;
      notes: string;
      first_interaction_at: string | null;
      last_interaction_at: string | null;
    }>(
      await db.execute(
        sql`SELECT title, email, phone, notes, first_interaction_at, last_interaction_at
              FROM contacts WHERE id = ${winner}::uuid`
      )
    )[0]!;
    check("a blank on the winner is filled from the loser", merged.title === "Mathematician");
    check("a value the winner already had is NOT clobbered", merged.email === "ada@analytical.io");
    check("a column only the loser had comes across", merged.phone === "+14155550100");
    check(
      "notes are appended, never replaced",
      merged.notes.includes("Met at the symposium.") &&
        merged.notes.includes("Follow up about the engine.")
    );
    check(
      "the interaction window widens on the early side",
      merged.first_interaction_at !== null &&
        new Date(merged.first_interaction_at).getUTCFullYear() === 2020
    );
    check(
      "the interaction window widens on the late side",
      merged.last_interaction_at !== null &&
        new Date(merged.last_interaction_at).getUTCMonth() === 5
    );

    // -------------------------------------------------------------------------------
    console.log("\n...and unmerging puts it all back.");
    const before = rowsOf<{ row: Record<string, unknown> }>(
      await db.execute(
        sql`SELECT loser_snapshot AS row FROM contact_merges WHERE id = ${mergeId}::uuid`
      )
    )[0]!.row;

    await unmergeContacts(USER, mergeId);

    const after = rowsOf<{ row: Record<string, unknown> }>(
      await db.execute(sql`SELECT to_jsonb(c) AS row FROM contacts c WHERE c.id = ${loser}::uuid`)
    );
    check("the contact is back, with its original id", after.length === 1);
    if (after.length === 1) {
      // Three columns are legitimately not restored verbatim. `merge_undone` is what the undo
      // writes on them. `updated_at` moves because the
      // row was just written, and `embedding_stale_at` is deliberately set by the rebuild
      // the unmerge schedules — a restored contact's stored vector describes the merged
      // state and has to be recomputed. Everything else, including columns not declared in
      // schema.ts, must come back exactly.
      const ignore = new Set(["merge_undone", "updated_at", "embedding_stale_at"]);
      const diffs = Object.keys(before).filter(
        (k) => !ignore.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[0]!.row[k])
      );
      check("every column is restored byte-for-byte", diffs.length === 0, diffs.join(", "));
      check(
        "the generated sort key was recomputed, not inserted",
        typeof after[0]!.row.sort_key === "string" && after[0]!.row.sort_key !== ""
      );
    }
    check(
      "the loser's interaction went back with it",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM interactions
             WHERE contact_id = ${loser}::uuid AND raw_notes = 'loser note'`
      )) === 1
    );
    check(
      "the winner keeps its own interaction",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM interactions
             WHERE contact_id = ${winner}::uuid AND raw_notes = 'winner note'`
      )) === 1
    );
    check(
      "the tag that had to be deleted rather than moved is restored",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contact_tags WHERE contact_id = ${loser}::uuid`
      )) === 2
    );
    check(
      "the archive row is gone once undone",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contact_merges WHERE id = ${mergeId}::uuid`
      )) === 0
    );
  }

  // ---------------------------------------------------------------------------------
  console.log("\nInteraction mentions collide on (interaction_id, contact_id)...");
  await reset();
  {
    const winner = await newContact({ full_name: "Grace Hopper" });
    const loser = await newContact({ full_name: "Grace Hopper" });
    const interactionId = rowsOf<{ id: string }>(
      await db.execute(
        sql`INSERT INTO interactions (user_id, contact_id, interaction_type, raw_notes)
            VALUES (${USER}, ${winner}::uuid, 'note', 'both mentioned') RETURNING id`
      )
    )[0]!.id;
    // Both contacts mentioned on the SAME interaction: repointing the loser's row would
    // collide with the winner's.
    await db.execute(
      sql`INSERT INTO interaction_mentions
            (user_id, interaction_id, contact_id, mention_text, confidence, matched_by)
          VALUES (${USER}, ${interactionId}::uuid, ${winner}::uuid, 'Grace', 0.9, 'name'),
                 (${USER}, ${interactionId}::uuid, ${loser}::uuid, 'Grace', 0.9, 'name')`
    );

    const { mergeId } = await mergeContacts(USER, winner, loser);
    check(
      "the colliding mention was dropped, not duplicated",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM interaction_mentions
             WHERE interaction_id = ${interactionId}::uuid`
      )) === 1
    );
    check("no mention still names the loser", (await danglingReferences(loser)).length === 0);

    await unmergeContacts(USER, mergeId);
    check(
      "the dropped mention comes back on unmerge",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM interaction_mentions
             WHERE interaction_id = ${interactionId}::uuid`
      )) === 2
    );
  }

  // ---------------------------------------------------------------------------------
  console.log("\nMerges chain, and the alias stays walkable...");
  await reset();
  {
    const a = await newContact({ full_name: "Alan Turing", email: "a@x.io" });
    const b = await newContact({ full_name: "Alan Turing", email: "b@x.io" });
    const c = await newContact({ full_name: "Alan Turing", email: "c@x.io" });

    // a merges into b, then b merges into c.
    const first = await mergeContacts(USER, b, a);
    const second = await mergeContacts(USER, c, b);

    check("the oldest id resolves all the way to the survivor", (await resolveContactId(USER, a)) === c);
    check("the middle id resolves to the survivor", (await resolveContactId(USER, b)) === c);
    check("a live id resolves to itself", (await resolveContactId(USER, c)) === c);
    check(
      "path compression rewrote the first archive row",
      (await scalar<string>(
        sql`SELECT winner_contact_id::text AS v FROM contact_merges WHERE id = ${first.mergeId}::uuid`
      )) === c
    );

    // Undone newest-first: the ordinary case.
    await unmergeContacts(USER, second.mergeId);
    check(
      "undoing the later merge brings the middle contact back",
      (await scalar<number>(sql`SELECT count(*)::int AS v FROM contacts WHERE id = ${b}::uuid`)) === 1
    );
    check(
      "path compression is undone, so the first archive points at the middle again",
      (await scalar<string>(
        sql`SELECT winner_contact_id::text AS v FROM contact_merges WHERE id = ${first.mergeId}::uuid`
      )) === b
    );
    check("the oldest id now resolves to the middle contact", (await resolveContactId(USER, a)) === b);

    await unmergeContacts(USER, first.mergeId);
    check(
      "undoing the rest restores all three contacts",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contacts WHERE user_id = ${USER}`
      )) === 3
    );
    check("and no archive rows remain", (await scalar<number>(
      sql`SELECT count(*)::int AS v FROM contact_merges WHERE user_id = ${USER}`
    )) === 0);
  }

  // ---------------------------------------------------------------------------------
  console.log("\nA chain may also be undone out of order...");
  await reset();
  {
    const a = await newContact({ full_name: "Out Of Order A", email: "ooa@x.io" });
    const b = await newContact({ full_name: "Out Of Order B", email: "oob@x.io" });
    const c = await newContact({ full_name: "Out Of Order C", email: "ooc@x.io" });
    await db.execute(
      sql`INSERT INTO interactions (user_id, contact_id, interaction_type, raw_notes)
          VALUES (${USER}, ${a}::uuid, 'note', 'belongs to a')`
    );

    const first = await mergeContacts(USER, b, a);
    await mergeContacts(USER, c, b);

    // Path compression means `first` now names c, the contact that actually holds a's rows,
    // so undoing it works without touching the later merge.
    await unmergeContacts(USER, first.mergeId);
    check(
      "the earlier merge can be undone first",
      (await scalar<number>(sql`SELECT count(*)::int AS v FROM contacts WHERE id = ${a}::uuid`)) === 1
    );
    check(
      "and its interaction comes back out of the eventual survivor",
      (await scalar<string>(
        sql`SELECT contact_id::text AS v FROM interactions WHERE raw_notes = 'belongs to a'`
      )) === a
    );
    check("the middle contact is still merged away", (await resolveContactId(USER, b)) === c);
  }

  // ---------------------------------------------------------------------------------
  console.log("\nUndoing a merge takes the other person's details back off the one who was kept...");
  await reset();
  {
    const read = async (id: string) =>
      rowsOf<Record<string, string | null>>(await db.execute(sql`SELECT * FROM contacts WHERE id = ${id}::uuid`))[0]!;
    const theirs = {
      full_name: "Sam Lee", company: "Globex", title: "VP Sales", email: "sam@globex.io", phone: "+14155550199",
      linkedin_url: "https://www.linkedin.com/in/sam-lee-globex", location: "Austin", how_met: "A trade show",
      notes: "Owes me the Q3 contract.", source: "linkedin_messages", first_interaction_at: "2020-01-01T00:00:00Z", last_interaction_at: "2026-06-01T00:00:00Z",
    };
    const mine = {
      full_name: "Sam Lee", company: "Acme", notes: "Climbing friend.",
      first_interaction_at: "2024-01-01T00:00:00Z", last_interaction_at: "2026-01-01T00:00:00Z",
    };
    const fields = ["company", "title", "email", "phone", "linkedin_url", "location", "how_met", "notes", "source"];
    const show = (row: Record<string, string | null>) => JSON.stringify(Object.fromEntries(fields.map((field) => [field, row[field]])));

    const [kept, other] = [await newContact(mine), await newContact(theirs)];
    const before = await read(kept);
    await unmergeContacts(USER, (await mergeContacts(USER, kept, other)).mergeId);
    const after = await read(kept);
    check("the kept contact reads as it did before", show(after) === show(before), show(after));
    check("  its first and last touch too",
      ["first_interaction_at", "last_interaction_at"].every((at) => new Date(after[at]!).getTime() === new Date(before[at]!).getTime()),
      `${after.first_interaction_at} – ${after.last_interaction_at}`);

    // What was written on it while they were one contact is the user's, whoever they meant.
    const [edited, second] = [await newContact({ ...mine, full_name: "Ann Lee" }), await newContact({ ...theirs, full_name: "Ann Lee", email: "ann@globex.io" })];
    const { mergeId } = await mergeContacts(USER, edited, second);
    await db.execute(sql`UPDATE contacts SET title = 'Chief of Staff', notes = notes || E'\\n\\nMoved to Denver.' WHERE id = ${edited}::uuid`);
    await unmergeContacts(USER, mergeId);
    const now = await read(edited);
    check("what the user has changed since stays", now.title === "Chief of Staff" && now.email === null, show(now));
    check("  and so do notes added since", now.notes === "Climbing friend.\n\nMoved to Denver.", JSON.stringify(now.notes));

    const [blank, noted] = [await newContact({ full_name: "Kim Lee" }), await newContact({ full_name: "Kim Lee", notes: "Likes jazz." })];
    const merged = await mergeContacts(USER, blank, noted);
    await db.execute(sql`UPDATE contacts SET notes = notes || E'\\n\\nMet in Oslo.' WHERE id = ${blank}::uuid`);
    await unmergeContacts(USER, merged.mergeId);
    check("  also where all the notes were the other's", (await read(blank)).notes === "Met in Oslo.", JSON.stringify((await read(blank)).notes));

    // "Investor" opens a longer note of the kept contact's own.
    const [investor, short] = [await newContact({ ...mine, full_name: "Lou Lee", notes: "Climbing friend.\n\nInvestor at Sequoia." }), await newContact({ full_name: "Lou Lee", notes: "Investor" })];
    await unmergeContacts(USER, (await mergeContacts(USER, investor, short)).mergeId);
    check("  and the kept contact's own notes are never cut", (await read(investor)).notes === "Climbing friend.\n\nInvestor at Sequoia.", JSON.stringify((await read(investor)).notes));

    // Two merged in, one taken out: what the other also knew shows, until that one goes too.
    const [empty, acme, globex] = [
      await newContact({ full_name: "Max Lee" }),
      await newContact({ full_name: "Max Lee", company: "Acme", phone: "+14155550101", last_interaction_at: "2025-01-01T00:00:00Z" }),
      await newContact({ full_name: "Max Lee", company: "Acme", phone: "+14155550199", title: "CTO", last_interaction_at: "2024-08-01T00:00:00Z" }),
    ];
    const one = await mergeContacts(USER, empty, acme);
    const other2 = await mergeContacts(USER, empty, globex);
    await unmergeContacts(USER, one.mergeId);
    const left = await read(empty);
    check("a second person merged in keeps their details on the contact", left.company === "Acme" && left.phone === "+14155550199" && left.title === "CTO", show(left));
    check("  and their last touch", new Date(left.last_interaction_at!).toISOString().startsWith("2024-08-01"), String(left.last_interaction_at));
    await unmergeContacts(USER, other2.mergeId);
    const bare = await read(empty);
    check("  until they are taken out as well", bare.company === null && bare.phone === null && bare.title === null && bare.last_interaction_at === null, `${show(bare)} ${bare.last_interaction_at}`);

    // A into B into C, and A taken out first: C's own company happens to be A's as well.
    const [a, b, c] = [
      await newContact({ full_name: "Pat Lee", company: "Acme", phone: "+14155550111" }),
      await newContact({ full_name: "Pat Lee" }),
      await newContact({ full_name: "Pat Lee", company: "Acme" }),
    ];
    const first = await mergeContacts(USER, b, a);
    await mergeContacts(USER, c, b);
    await unmergeContacts(USER, first.mergeId);
    check("a detail of its own is never taken for the other's", (await read(c)).company === "Acme", show(await read(c)));
  }

  // ---------------------------------------------------------------------------------
  console.log("\nEach detail keeps the record of where it came from...");
  await reset();
  {
    type Stamps = Record<string, { s: string; at: string }> | null;
    const read = async (id: string) =>
      rowsOf<{ title: string | null; company: string | null; phone: string | null; email: string | null; field_sources: Stamps }>(
        await db.execute(sql`SELECT * FROM contacts WHERE id = ${id}::uuid`))[0]!;
    const from = (stamps: Stamps) => JSON.stringify(Object.fromEntries(Object.entries(stamps ?? {}).map(([k, v]) => [k, v.s]).sort()));
    const stamps = (fields: Record<string, string>) =>
      JSON.stringify(Object.fromEntries(Object.entries(fields).map(([k, s]) => [k, { s, at: "2026-01-01T00:00:00.000Z" }])));

    const kept = await newContact({ full_name: "Ivy Lee", company: "Acme", field_sources: stamps({ company: "user" }) });
    const signed = await newContact({ full_name: "Ivy Lee", company: "Globex", title: "VP Sales", phone: "+14155550100", field_sources: stamps({ company: "import", title: "signature" }) });
    const before = await read(kept);
    const { mergeId } = await mergeContacts(USER, kept, signed);
    let now = await read(kept);
    check("a filled detail brings its source, one already there keeps its own, an unknown one stays unknown",
      now.title === "VP Sales" && now.phone !== null && from(now.field_sources) === JSON.stringify({ company: "user", title: "signature" }), JSON.stringify(now.field_sources));
    await unmergeContacts(USER, mergeId);
    check("  undo puts the sources back too", JSON.stringify((await read(kept)).field_sources) === JSON.stringify(before.field_sources), JSON.stringify((await read(kept)).field_sources));
    check("  on both", from((await read(signed)).field_sources) === JSON.stringify({ company: "import", title: "signature" }));

    // Someone out of the mailbox whose title was written before sources were kept.
    for (const source of ["email_intel", "inbound_mail"]) {
      const plain = await newContact({ full_name: "Noa Lee", source: "manual" });
      const mailed = await newContact({ full_name: "Noa Lee", source, title: "Recruiter", industry: "Staffing", email: `${source}@noa.example` });
      const merged = await mergeContacts(USER, plain, mailed);
      now = await read(plain);
      check(`an unmarked title and industry from ${source} are marked as read from mail, the address is not`,
        now.title === "Recruiter" && now.email !== null && from(now.field_sources) === JSON.stringify({ industry: "signature", title: "signature" }), JSON.stringify(now.field_sources));
      await unmergeContacts(USER, merged.mergeId);
      now = await read(plain);
      check("  undo leaves no mark on the blank", now.title === null && now.field_sources === null, JSON.stringify(now.field_sources));
    }

    // A title the person cleared: the blank is theirs, the value that fills it is not.
    const cleared = await newContact({ full_name: "Zoe Lee", field_sources: stamps({ title: "user" }) });
    const titled = await newContact({ full_name: "Zoe Lee", title: "Analyst", field_sources: stamps({ title: "signature" }) });
    const third = await newContact({ full_name: "Zoe Lee", title: "Analyst", phone: "+14155550123", field_sources: stamps({ title: "import" }) });
    const one = await mergeContacts(USER, cleared, titled);
    now = await read(cleared);
    check("the person's mark on a blank does not vouch for what fills it", from(now.field_sources) === JSON.stringify({ title: "signature" }), JSON.stringify(now.field_sources));
    const two = await mergeContacts(USER, cleared, third);
    await unmergeContacts(USER, one.mergeId);
    now = await read(cleared);
    check("  a title a second person also had takes that person's source", now.title === "Analyst" && from(now.field_sources) === JSON.stringify({ title: "import" }), JSON.stringify([now.title, now.field_sources]));
    await unmergeContacts(USER, two.mergeId);
    now = await read(cleared);
    check("  and with both out the blank is the person's again", now.title === null && from(now.field_sources) === JSON.stringify({ title: "user" }), JSON.stringify([now.title, now.field_sources]));

    // A stamp that names no source says as little as none.
    const bare = await newContact({ full_name: "Kit Lee" });
    const unnamed = await newContact({ full_name: "Kit Lee", source: "email_intel", title: "Recruiter", field_sources: JSON.stringify({ title: { at: "2026-01-01T00:00:00.000Z" } }) });
    await mergeContacts(USER, bare, unnamed);
    now = await read(bare);
    check("a title whose mark names no source is marked as read from mail", from(now.field_sources) === JSON.stringify({ title: "signature" }), JSON.stringify(now.field_sources));

    // Merges made before stamps were carried left no record of them, and left the kept contact's alone.
    const older = async (mergeId: string, keptId: string, sources: Stamps) => {
      await db.execute(sql`UPDATE contact_merges SET repointed = repointed - 'contacts.filled_stamps' WHERE id = ${mergeId}::uuid`);
      await db.execute(sql`UPDATE contacts SET field_sources = ${sources ? JSON.stringify(sources) : null}::jsonb WHERE id = ${keptId}::uuid`);
    };
    for (const [first, second] of [["new", "new"], ["old", "new"], ["new", "old"], ["old", "old"]])
      for (const mark of [null, "user"]) {
        const what = `${first} then ${second}, the blank ${mark ? "cleared by the person" : "never filled"}`;
        const keep = await newContact({ full_name: "Max Lee", field_sources: mark && stamps({ title: mark }) });
        const a = await newContact({ full_name: "Max Lee", title: "Analyst", field_sources: stamps({ title: "import" }) });
        const b = await newContact({ full_name: "Max Lee", title: "Recruiter", source: "email_intel" });
        const start = (await read(keep)).field_sources;
        const one = await mergeContacts(USER, keep, a);
        if (first === "old") await older(one.mergeId, keep, start);
        const held = (await read(keep)).field_sources;
        const two = await mergeContacts(USER, keep, b);
        if (second === "old") await older(two.mergeId, keep, held);
        await unmergeContacts(USER, one.mergeId);
        now = await read(keep);
        check(`${what}: with the first undone, the second's title is marked as read from mail`, now.title === "Recruiter" && from(now.field_sources) === JSON.stringify({ title: "signature" }), JSON.stringify([now.title, now.field_sources]));
        await unmergeContacts(USER, two.mergeId);
        now = await read(keep);
        check("  with both undone, the blank is as it was", now.title === null && JSON.stringify(now.field_sources) === JSON.stringify(start), JSON.stringify([now.title, now.field_sources]));
      }

    // Written since the merge, so it is nobody's to take back.
    const edited = await newContact({ full_name: "Uma Lee" });
    const other = await newContact({ full_name: "Uma Lee", title: "Analyst", field_sources: stamps({ title: "signature" }) });
    const last = await mergeContacts(USER, edited, other);
    await db.execute(sql`UPDATE contacts SET title = 'Partner', field_sources = ${stamps({ title: "user" })}::jsonb WHERE id = ${edited}::uuid`);
    await unmergeContacts(USER, last.mergeId);
    now = await read(edited);
    check("a detail changed since keeps its new source", now.title === "Partner" && from(now.field_sources) === JSON.stringify({ title: "user" }), JSON.stringify([now.title, now.field_sources]));
  }

  // ---------------------------------------------------------------------------------
  console.log("\nWhat the user wrote about the one merged away is kept...");
  await reset();
  {
    const read = async (id: string) =>
      rowsOf<Record<string, unknown>>(await db.execute(sql`SELECT * FROM contacts WHERE id = ${id}::uuid`))[0]!;
    const known = {
      key_facts: JSON.stringify(["Has twin daughters", "Allergic to nuts"]), shared_interests: JSON.stringify(["climbing"]),
      opportunities: JSON.stringify(["Hiring a PM"]), industry: "Biotech", ai_summary: "Runs BD at a biotech.",
      bluesky_handle: "sam.bsky.social", mastodon_acct: "sam@mastodon.social", constellation_pin: "in",
      next_follow_up_at: "2027-01-15T12:00:00Z", follow_up_status: "pending", stated_closeness: 5, relationship_score: 5, priority_level: 2,
      cadence_days: 30, cadence_phrase: "check in monthly", cadence_source: "note", cadence_set_at: "2026-12-01T12:00:00Z",
    };
    const show = (row: Record<string, unknown>) =>
      JSON.stringify(Object.keys(known).map((k) => [k, row[k] !== null && /_at$/.test(k) ? new Date(row[k] as string).toISOString() : row[k]]));

    // The survivor is the older row, so a bare import can swallow the contact the user filled in.
    const [bare, rich] = [await newContact({ full_name: "Sam Lee", relationship_score: 3 }), await newContact({ full_name: "Sam Lee", ...known })];
    const [before, theirs] = [await read(bare), await read(rich)];
    const { mergeId } = await mergeContacts(USER, bare, rich);
    check("every detail fills the blank one", show(await read(bare)) === show(theirs), show(await read(bare)));
    await unmergeContacts(USER, mergeId);
    check("  and undo takes them back off", show(await read(bare)) === show(before), show(await read(bare)));
    check("  and gives them all back", show(await read(rich)) === show(theirs), show(await read(rich)));

    const own = {
      full_name: "Ann Lee", key_facts: JSON.stringify(["allergic to  nuts", "Plays cello"]), industry: "Robotics",
      next_follow_up_at: "2027-03-01T12:00:00Z", follow_up_status: "pending", stated_closeness: 2, relationship_score: 2, priority_level: 1,
      cadence_days: 90, cadence_source: "user",
    };
    const [kept, second] = [await newContact(own), await newContact({ ...known, full_name: "Ann Lee" })];
    const both = await mergeContacts(USER, kept, second);
    const merged = await read(kept);
    check("the kept contact's own answers win",
      merged.industry === "Robotics" && new Date(merged.next_follow_up_at as string).getUTCMonth() === 2 && merged.stated_closeness === 2 &&
        merged.relationship_score === 2 && merged.priority_level === 1 && merged.cadence_days === 90, show(merged));
    check("  a rhythm is never put together from two", merged.cadence_phrase === null && merged.cadence_source === "user", `${merged.cadence_phrase} ${merged.cadence_source}`);
    check("  and lists are joined, each fact once",
      JSON.stringify(merged.key_facts) === JSON.stringify(["allergic to  nuts", "Plays cello", "Has twin daughters"]), JSON.stringify(merged.key_facts));
    await db.execute(sql`UPDATE contacts SET key_facts = key_facts || '["Moved to Denver"]'::jsonb, priority_level = 3 WHERE id = ${kept}::uuid`);
    await unmergeContacts(USER, both.mergeId);
    const after = await read(kept);
    check("  undo takes out only the other's facts",
      JSON.stringify(after.key_facts) === JSON.stringify(["allergic to  nuts", "Plays cello", "Moved to Denver"]), JSON.stringify(after.key_facts));
    check("  and leaves what the user changed since", after.priority_level === 3 && after.cadence_days === 90 && after.stated_closeness === 2, show(after));

    // Two merged in, one taken out.
    const [empty, first, other] = [
      await newContact({ full_name: "Max Lee" }),
      await newContact({ full_name: "Max Lee", key_facts: JSON.stringify(["Runs marathons", "Speaks Dutch"]), stated_closeness: 4, relationship_score: 4, priority_level: 1 }),
      await newContact({ full_name: "Max Lee", key_facts: JSON.stringify(["Runs marathons"]), stated_closeness: 3, relationship_score: 3 }),
    ];
    const one = await mergeContacts(USER, empty, first);
    const two = await mergeContacts(USER, empty, other);
    await unmergeContacts(USER, one.mergeId);
    const left = await read(empty);
    check("a second person merged in keeps what they knew too",
      JSON.stringify(left.key_facts) === '["Runs marathons"]' && left.stated_closeness === 3 && left.relationship_score === 3 && left.priority_level === 0, show(left));
    await unmergeContacts(USER, two.mergeId);
    const none = await read(empty);
    check("  until they are taken out as well",
      JSON.stringify(none.key_facts) === "[]" && none.stated_closeness === null && none.relationship_score === 2, show(none));

    // The same fact in two spellings is one fact that both knew.
    const facts = async (id: string) => JSON.stringify((await read(id)).key_facts);
    const [blank, a, b] = [
      await newContact({ full_name: "Kim Lee" }),
      await newContact({ full_name: "Kim Lee", key_facts: JSON.stringify(["Allergic to nuts"]), constellation_pin: "out" }),
      await newContact({ full_name: "Kim Lee", key_facts: JSON.stringify(["allergic to  nuts"]) }),
    ];
    const [mergeA, mergeB] = [await mergeContacts(USER, blank, a), await mergeContacts(USER, blank, b)];
    check("a duplicate kept off the map doesn't take the contact off it", (await read(blank)).constellation_pin === null, String((await read(blank)).constellation_pin));
    await unmergeContacts(USER, mergeA.mergeId);
    check("a fact the other one knew too stays, however it was spelled", (await facts(blank)) === '["Allergic to nuts"]', await facts(blank));
    await unmergeContacts(USER, mergeB.mergeId);
    check("  until that one is taken out", (await facts(blank)) === "[]", await facts(blank));

    // An edit may hold more facts than a merge adds up to: they are the user's, and none goes.
    const many = Array.from({ length: 30 }, (_, i) => `Fact ${i}`);
    const [long, plain] = [
      await newContact({ full_name: "Pat Lee", key_facts: JSON.stringify(many) }),
      await newContact({ full_name: "Pat Lee", key_facts: JSON.stringify(["Fact 3", "Plays chess"]) }),
    ];
    const longMerge = await mergeContacts(USER, long, plain);
    check("a long list keeps every fact", (await facts(long)) === JSON.stringify(many), await facts(long));
    await unmergeContacts(USER, longMerge.mergeId);
    check("  through undo as well", (await facts(long)) === JSON.stringify(many), await facts(long));

    // A list that is full takes no more, so undo has nothing of the other's to take out.
    const [full, late] = [
      await newContact({ full_name: "Lou Lee", key_facts: JSON.stringify(Array.from({ length: 24 }, (_, i) => `Fact ${i}`)) }),
      await newContact({ full_name: "Lou Lee", key_facts: JSON.stringify(["Plays chess"]) }),
    ];
    const capped = await mergeContacts(USER, full, late);
    await db.execute(sql`UPDATE contacts SET key_facts = '["Plays chess"]'::jsonb WHERE id = ${full}::uuid`);
    await unmergeContacts(USER, capped.mergeId);
    check("a fact there was no room for, typed since, is the user's own", (await facts(full)) === '["Plays chess"]', await facts(full));
  }

  // ---------------------------------------------------------------------------------
  console.log("\nThe mark on a description written without mail, through a merge and its undo...");
  {
    /** Someone with a description of their own, written by the writer itself (no AI key: its plain one). */
    const described = async (name: string, how_met: string) => {
      const id = await newContact({ full_name: name, how_met });
      await generateAndStoreContactBrief(USER, id, { force: true, meter: false });
      await db.execute(sql`UPDATE contact_briefs SET input_hash = 'asked' WHERE contact_id = ${id}::uuid`);
      return id;
    };
    /** Someone whose description, from before there were marks, was written from an email. */
    const mailed = async (name: string, summary = "MAIL TEXT") => {
      const id = await newContact({ full_name: name, ai_summary: summary });
      await db.execute(sql`INSERT INTO interactions (user_id, contact_id, interaction_type, source, ai_summary) VALUES (${USER}, ${id}::uuid, 'email', 'gmail_activity', 'MAIL TEXT')`);
      await db.execute(sql`INSERT INTO contact_briefs (contact_id, user_id, standing, recent_discussions) VALUES (${id}::uuid, ${USER}, 'MAIL TEXT', '[]'::jsonb)`);
      return id;
    };
    const blankSummary = (id: string) => db.execute(sql`UPDATE contacts SET ai_summary = NULL WHERE id = ${id}::uuid`);
    const state = async (id: string) => {
      const [row] = rowsOf<{ summary: string | null; mark: number | null; hash: string | null; brief: string | null }>(await db.execute(sql`
        SELECT c.ai_summary AS summary, b.mail_free AS mark, b.input_hash AS hash, b.standing AS brief
          FROM contacts c LEFT JOIN contact_briefs b ON b.contact_id = c.id WHERE c.id = ${id}::uuid`));
      return row;
    };
    const held = async (id: string) => (await descriptionsHeldBack(USER, [id])).has(id);
    const undone = (id: string) => scalar<number | null>(sql`SELECT merge_undone AS v FROM contacts WHERE id = ${id}::uuid`);

    await reset();
    {
      const [kept, other] = [await described("Ivy Lee", "At a fair"), await mailed("Ivy Lee")];
      check("a description written now is marked", (await state(kept)).mark === 1 && !(await held(kept)), JSON.stringify(await state(kept)));
      await blankSummary(kept);
      const { mergeId } = await mergeContacts(USER, kept, other);
      const merged = await state(kept);
      check("one filled from someone else's mail comes without a mark", merged.summary === "MAIL TEXT" && merged.brief === null && (await held(kept)), JSON.stringify(merged));
      await unmergeContacts(USER, mergeId);
      const [back, theirs] = [await state(kept), await state(other)];
      check("  undone, the kept contact's own is marked as it was", back.summary === null && back.mark === 1 && back.hash === "asked" && !(await held(kept)), JSON.stringify(back));
      check("  and the other's still isn't", theirs.brief === "MAIL TEXT" && theirs.mark === null && (await held(other)), JSON.stringify(theirs));
    }

    // Each order in which a third contact's description can be standing on the kept one.
    for (const [what, firstSummary] of [["filled by the second merge", null], ["taking over from the first", "Theirs"]] as const) {
      await reset();
      const kept = await described("Ivy Lee", "At a fair");
      await blankSummary(kept);
      const [first, second] = [await newContact({ full_name: "Ivy Lee", ai_summary: firstSummary }), await mailed("Ivy Lee")];
      const one = await mergeContacts(USER, kept, first);
      const two = await mergeContacts(USER, kept, second);
      await unmergeContacts(USER, one.mergeId);
      const mixed = await state(kept);
      check(`someone else's description, ${what}, takes the mark and the hash off the one brought back`,
        mixed.summary === "MAIL TEXT" && mixed.brief !== null && mixed.mark === null && mixed.hash === null && (await held(kept)), JSON.stringify(mixed));
      await unmergeContacts(USER, two.mergeId);
      const alone = await state(kept);
      check("  and undoing that one too leaves it no less held", alone.summary === null && alone.mark === null && alone.hash === null && (await held(kept)), JSON.stringify(alone));
    }

    await reset();
    {
      const [kept, other] = [await described("Ivy Lee", "At a fair"), await mailed("Ivy Lee")];
      const own = (await state(kept)).summary;
      await unmergeContacts(USER, (await mergeContacts(USER, kept, other)).mergeId);
      const back = await state(kept);
      check("a description that was never replaced keeps its mark", back.summary === own && back.mark === 1 && back.hash === "asked", JSON.stringify(back));

      await blankSummary(kept);
      const again = await mergeContacts(USER, kept, other);
      await generateAndStoreContactBrief(USER, kept, { force: true, meter: false });
      const written = await state(kept);
      await unmergeContacts(USER, again.mergeId);
      check("  and so does one written while they were merged", JSON.stringify(await state(kept)) === JSON.stringify(written) && written.mark === 1, JSON.stringify(await state(kept)));
    }

    // Merges made before the columns were there: the archived contact and description have no such keys.
    await reset();
    {
      const [kept, other] = [await described("Ivy Lee", "At a fair"), await mailed("Ivy Lee")];
      const { mergeId } = await mergeContacts(USER, kept, other);
      await db.execute(sql`UPDATE contact_merges SET loser_snapshot = loser_snapshot - 'merge_undone', deleted = jsonb_set(deleted, '{contact_briefs}',
        (SELECT jsonb_agg(b - 'mail_free') FROM jsonb_array_elements(deleted -> 'contact_briefs') b)) WHERE id = ${mergeId}::uuid`);
      await unmergeContacts(USER, mergeId);
      const [back, theirs] = [await state(kept), await state(other)];
      check("an older merge can still be undone, and both come back unmarked", back.brief !== null && back.mark === null && theirs.brief === "MAIL TEXT" && theirs.mark === null, JSON.stringify([back, theirs]));
      check("  and both contacts say that a merge of theirs was undone", (await undone(kept)) === 1 && (await undone(other)) === 1);
    }

    await reset();
    {
      const [a, b, c] = [await mailed("Ivy Lee"), await newContact({ full_name: "Ivy Lee" }), await newContact({ full_name: "Ivy Lee" })];
      check("nobody says so from the start", (await undone(a)) === null && (await undone(b)) === null);
      await unmergeContacts(USER, (await mergeContacts(USER, b, a)).mergeId);
      const { mergeId } = await mergeContacts(USER, c, a);
      const kept = await scalar<string | null>(sql`SELECT loser_snapshot ->> 'merge_undone' AS v FROM contact_merges WHERE id = ${mergeId}::uuid`);
      check("the next merge keeps that with the one merged away, and doesn't give it to the one kept", kept === "1" && (await undone(c)) === null, `${kept} ${await undone(c)}`);
      await unmergeContacts(USER, mergeId);
      check("  until it is undone too", (await undone(a)) === 1 && (await undone(c)) === 1);
    }
  }

  // ---------------------------------------------------------------------------------
  console.log("\nA description from before there were marks, through a merge, as an assistant is told it...");
  {
    const QUIETLY = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;
    const NOWHERE = "00000000-0000-4000-8000-000000000000";
    const person = async (input: Partial<Parameters<typeof createContactForUser>[1]>, options: Parameters<typeof createContactForUser>[2] = {}) =>
      (await createContactForUser(USER, { fullName: "Dana Reyes", source: "linkedin", ...input }, { ...QUIETLY, ...options })).id;
    /** Writes one the way Orbit did before the marks. */
    const describe = async (id: string, text: string, basis: string | null = null) => {
      await db.execute(sql`UPDATE contacts SET ai_summary = ${text} WHERE id = ${id}::uuid`);
      await db.execute(sql`INSERT INTO contact_briefs (contact_id, user_id, standing, recent_discussions, basis_interaction_id) VALUES (${id}::uuid, ${USER}, ${text}, '[]'::jsonb, ${basis}::uuid)
        ON CONFLICT (contact_id) DO UPDATE SET standing = excluded.standing, input_hash = NULL, mail_free = NULL`);
    };
    const email = (id: string) =>
      db.execute(sql`INSERT INTO interactions (user_id, contact_id, interaction_type, source, ai_summary) VALUES (${USER}, ${id}::uuid, 'email', 'gmail_activity', 'x')`);
    /** The tools whose answer about this person has these words in it. */
    const toldBy = async (id: string, words: string, surface: "mcp" | "chat" = "mcp") => {
      const by: string[] = [];
      for (const [name, args] of [["search_contacts", { query: "Dana Reyes", limit: 25 }], ["get_contact", { contactId: id }], ["get_dossier", { contactId: id }]] as const) {
        const answer = await runTool(ORBIT_TOOLS.find((t) => t.name === name)!, USER, args, { surface, scopes: ["read"] });
        const about = Array.isArray(answer) ? answer.filter((row: { id?: string }) => row.id === id) : answer;
        if (!JSON.stringify(about).includes(id)) by.push(`${name} did not find them`);
        if (JSON.stringify(about).includes(words)) by.push(name);
      }
      return by.join();
    };
    const EVERY = "search_contacts,get_contact,get_dossier";
    const checkHeld = async (label: string, id: string, words: string) => {
      const [mcp, chat] = [await toldBy(id, words), await toldBy(id, words, "chat")];
      check(label, mcp === "", mcp);
      check("  Orbit's chat still reads it", chat === EVERY, chat);
    };

    await reset();
    {
      const plain = await person({});
      await describe(plain, "Dana paints.");
      check("one never merged and with no mail is told", (await toldBy(plain, "Dana paints.")) === EVERY, await toldBy(plain, "Dana paints."));
    }

    // Each leaves the sign that held it behind.
    const linkedIn = () => person({ title: "Engineer", company: "Acme" }, { by: "linkedin_export" });
    const CASES: Record<string, () => Promise<[kept: string, other: string]>> = {
      "someone added from the inbox": async () => {
        const other = await person({ email: "dana@a.example", title: "VP SECRET", source: "email_intel" }, { sourceOf: { title: "signature" } });
        await describe(other, "Dana is VP SECRET.");
        return [await linkedIn(), other];
      },
      "a title read in a signature": async () => {
        const other = await person({ email: "dana@a.example" }, { by: "linkedin_export" });
        await updateContactForUser(USER, other, { title: "Head of SECRET" }, { ...QUIETLY, by: "signature" });
        await describe(other, "Dana is Head of SECRET.");
        return [await linkedIn(), other];
      },
      "a conversation that is gone, with a plain duplicate merged in": async () => {
        const kept = await linkedIn();
        await describe(kept, "Dana wrote about SECRET.", NOWHERE);
        return [kept, await person({})];
      },
    };
    for (const [what, make] of Object.entries(CASES)) {
      await reset();
      const [kept, other] = await make();
      const { mergeId } = await mergeContacts(USER, kept, other);
      await checkHeld(`${what}: held on the one kept`, kept, "SECRET");
      await describe(kept, "Dana wrote about SECRET.");
      check("  so is one written since, before the marks", (await toldBy(kept, "SECRET")) === "", await toldBy(kept, "SECRET"));
      await db.execute(sql`UPDATE contact_merges SET status = 'in_progress' WHERE id = ${mergeId}::uuid`);
      check("  and while the merge isn't finished", (await toldBy(kept, "SECRET")) === "", await toldBy(kept, "SECRET"));
      await generateAndStoreContactBrief(USER, kept, { force: true, meter: false });
      const { summary } = await scalarRow<{ summary: string }>(sql`SELECT ai_summary AS summary FROM contacts WHERE id = ${kept}::uuid`);
      check("  written again, it is told, without those words", !summary.includes("SECRET") && (await toldBy(kept, summary)) === EVERY, `${summary} ${await toldBy(kept, summary)}`);
    }

    await reset();
    {
      const [a, b, never] = [await person({}), await person({}), await person({})];
      const heldOf = async (...ids: string[]) => {
        const back = await descriptionsHeldBack(USER, ids);
        return ids.map((id) => (back.has(id) ? "held" : "told")).join();
      };
      check("nobody is held to begin with", (await heldOf(a, b, never)) === "told,told,told", await heldOf(a, b, never));
      const { mergeId } = await mergeContacts(USER, a, b);
      await describe(a, "Dana paints.");
      await db.execute(sql`UPDATE contact_merges SET user_id = ${OTHER} WHERE id = ${mergeId}::uuid`);
      check("another account's merge holds nobody", (await heldOf(a)) === "told");
      await db.execute(sql`UPDATE contact_merges SET user_id = ${USER} WHERE id = ${mergeId}::uuid`);
      check("  and one's own does", (await heldOf(a)) === "held");
      await unmergeContacts(USER, mergeId);
      for (const id of [a, b]) await describe(id, "Dana paints.");
      check("both sides of an undone merge are held, and nobody else", (await heldOf(a, b, never)) === "held,held,told", await heldOf(a, b, never));
      await db.execute(sql`UPDATE duplicate_suggestions SET reason = 'Dismissed by hand' WHERE user_id = ${USER}`);
      check("  by what the contacts say alone", (await heldOf(a, b, never)) === "held,held,told", await heldOf(a, b, never));
      // Undone before an undo wrote that on them.
      await db.execute(sql`UPDATE contacts SET merge_undone = NULL WHERE user_id = ${USER}`);
      check("  a pair dismissed by hand was never merged", (await heldOf(a, b)) === "told,told", await heldOf(a, b));
      await db.execute(sql`UPDATE duplicate_suggestions SET reason = 'Merge undone' WHERE user_id = ${USER}`);
      check("  one from an undo was", (await heldOf(a, b, never)) === "held,held,told", await heldOf(a, b, never));
      await db.execute(sql`UPDATE duplicate_suggestions SET user_id = ${OTHER} WHERE user_id = ${USER}`);
      check("  and another account's pair says nothing", (await heldOf(a, b)) === "told,told", await heldOf(a, b));
    }

    // Every order of undoing two merges, whoever of the three the mail was with. After each step
    // nobody left on file may be told of, whichever of them the text is standing on by then.
    for (const shape of ["one after the other", "both into one"] as const)
      for (const from of [0, 1, 2])
        for (const first of [0, 1]) {
          await reset();
          const three = [await person({}), await person({}), await person({})];
          await email(three[from]);
          await describe(three[from], "Dana wrote about SECRET.");
          const [a, b, c] = three;
          const merges = [
            await mergeContacts(USER, shape === "both into one" ? c : b, a),
            await mergeContacts(USER, c, b),
          ].map((m) => m.mergeId);
          const told: string[] = [];
          const look = async (when: string) => {
            for (const row of rowsOf<{ id: string }>(await db.execute(sql`SELECT id FROM contacts WHERE user_id = ${USER}`))) {
              const by = await toldBy(row.id, "SECRET");
              if (by) told.push(`${when}: ${"ABC"[three.indexOf(row.id)]} by ${by}`);
              // All three were merged, so each says so itself or is the one kept in a merge that stands.
              const says = await scalar<boolean>(sql`SELECT merge_undone = 1 OR EXISTS (SELECT 1 FROM contact_merges m WHERE m.winner_contact_id = c.id) AS v FROM contacts c WHERE id = ${row.id}::uuid`);
              if (!says) told.push(`${when}: nothing says ${"ABC"[three.indexOf(row.id)]} was merged`);
            }
          };
          await look("merged");
          const order = first ? [...merges].reverse() : merges;
          let wait = false;
          await unmergeContacts(USER, order[0]).catch((err: Error) => {
            // An older fault: B's own archived description can't be put back while B is merged away.
            if (!String((err as { cause?: Error }).cause?.message ?? err.message).includes("contact_briefs_contact_id_fkey")) throw err;
            wait = true;
          });
          await look("after the first undo");
          await unmergeContacts(USER, order[1]);
          await look("after the second");
          if (wait) await unmergeContacts(USER, order[0]);
          await look("after all");
          const left = await scalar<number>(sql`SELECT count(*)::int AS v FROM contact_merges WHERE user_id = ${USER}`);
          check(`three people, merged ${shape}, mail with ${"ABC"[from]}, ${first ? "second" : "first"} undone first: never told`, told.length === 0 && left === 0, `${told.join("; ")} ${left} left`);
        }

    await reset();
    {
      const [a, b, c] = [await person({}), await person({}), await person({})];
      await email(a);
      await describe(a, "Dana wrote about SECRET.");
      const [one, two] = [await mergeContacts(USER, b, a), await mergeContacts(USER, c, b)];
      await unmergeContacts(USER, one.mergeId);
      await unmergeContacts(USER, two.mergeId);
      for (const id of [a, c]) await deleteContactForUser(USER, id);
      await checkHeld("text brought back on someone it was never about is held even when the others are deleted", b, "SECRET");
    }

    // The one merged away comes back without its change log, which was all that held its description.
    const typedOver = async () => {
      const id = await person({}, { by: "linkedin_export" });
      await updateContactForUser(USER, id, { title: "Head of SECRET" }, { ...QUIETLY, by: "signature" });
      await updateContactForUser(USER, id, { title: "Potter" }, { ...QUIETLY, by: "user" });
      await describe(id, "Dana is Head of SECRET.");
      return id;
    };
    for (const [what, then] of [
      ["the kept one is merged into a third", async (kept: string) => mergeContacts(USER, await person({}), kept)],
      ["the kept one is deleted", (kept: string) => deleteContactForUser(USER, kept)],
    ] as const) {
      await reset();
      const [other, kept] = [await typedOver(), await linkedIn()];
      await checkHeld("a title read in a signature and typed over since", other, "SECRET");
      await unmergeContacts(USER, (await mergeContacts(USER, kept, other)).mergeId);
      await checkHeld("  merged away and brought back", other, "SECRET");
      await then(kept);
      await checkHeld(`  and when ${what}`, other, "SECRET");
    }

    await reset();
    {
      const [a, b, c] = [await person({}), await person({ title: "Potter" }), await person({})];
      await email(a);
      const one = await mergeContacts(USER, b, a);
      await describe(b, "Dana wrote about SECRET.");
      const two = await mergeContacts(USER, c, b);
      await unmergeContacts(USER, one.mergeId);
      await unmergeContacts(USER, two.mergeId);
      await deleteContactForUser(USER, c);
      await checkHeld("one written on the middle one of three, both merges undone and the last one deleted", b, "SECRET");
      await generateAndStoreContactBrief(USER, b, { force: true, meter: false });
      const { summary } = await scalarRow<{ summary: string }>(sql`SELECT ai_summary AS summary FROM contacts WHERE id = ${b}::uuid`);
      check("  written again, it is told, without those words", !summary.includes("SECRET") && (await toldBy(b, summary)) === EVERY, `${summary} ${await toldBy(b, summary)}`);
    }

    await reset();
    {
      const [kept, other] = [await person({ title: "Potter" }), await person({})];
      await email(other);
      const { mergeId } = await mergeContacts(USER, kept, other);
      await describe(kept, "Dana wrote about SECRET.");
      await checkHeld("one written while they were merged, before the marks", kept, "SECRET");
      await unmergeContacts(USER, mergeId);
      await checkHeld("  held after the undo too, when the email has gone back", kept, "SECRET");
      await deleteContactForUser(USER, other);
      await checkHeld("  and when the other one is deleted, which takes the record of the merge along", kept, "SECRET");
      await generateAndStoreContactBrief(USER, kept, { force: true, meter: false });
      check("  and written again, it is marked", (await scalar<number>(sql`SELECT mail_free AS v FROM contact_briefs WHERE contact_id = ${kept}::uuid`)) === 1 && !(await descriptionsHeldBack(USER, [kept])).size);
    }
  }

  // ---------------------------------------------------------------------------------
  console.log("\nRadar: a ban follows the merge, a colliding card is archived, unmerge restores both...");
  {
    await reset();
    const winner = await newContact({ full_name: "Grace Hopper", email: "grace@navy.mil" });
    const loser = await newContact({ full_name: "Grace Hopper", email: "grace@cobol.org" });
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    // Both sides hold a LIVE reconnect card: moving the loser's would break the live unique index.
    await db.execute(
      sql`INSERT INTO recommendations (user_id, contact_id, kind, score, bucket, expires_at, inputs_hash)
          VALUES (${USER}, ${winner}::uuid, 'reconnect', 40, 'soon', ${expires}, 'w'),
                 (${USER}, ${loser}::uuid, 'reconnect', 35, 'soon', ${expires}, 'l')`
    );
    await db.execute(
      sql`INSERT INTO recommendation_feedback (user_id, contact_id, kind, action)
          VALUES (${USER}, ${loser}::uuid, NULL, 'never')`
    );
    const { mergeId } = await mergeContacts(USER, winner, loser, { reason: "Same person", confidence: 0.95 });
    const dangling = await danglingReferences(loser);
    check("nothing Radar keeps still points at the loser", dangling.length === 0, dangling.join(", "));
    check(
      "'not for this person' now applies to the merged contact",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM recommendation_feedback WHERE contact_id = ${winner}::uuid AND action = 'never'`
      )) === 1
    );
    check(
      "the winner keeps its own card",
      (await scalar<number>(sql`SELECT count(*)::int AS v FROM recommendations WHERE contact_id = ${winner}::uuid`)) === 1
    );
    await unmergeContacts(USER, mergeId);
    check(
      "unmerge restores the loser's card",
      (await scalar<number>(sql`SELECT count(*)::int AS v FROM recommendations WHERE contact_id = ${loser}::uuid`)) === 1
    );
    check(
      "and moves the ban back",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM recommendation_feedback WHERE contact_id = ${loser}::uuid AND action = 'never'`
      )) === 1
    );
    await reset();
  }

  console.log("\nGuards...");
  await reset();
  {
    const mine = await newContact({ full_name: "Mine" });
    const theirs = await newContact({ full_name: "Theirs" }, OTHER);

    let sameContact = false;
    try {
      await mergeContacts(USER, mine, mine);
    } catch {
      sameContact = true;
    }
    check("merging a contact into itself is refused", sameContact);

    let crossTenant = false;
    try {
      await mergeContacts(USER, mine, theirs);
    } catch {
      crossTenant = true;
    }
    check("merging another user's contact is refused", crossTenant);
    check(
      "and that contact is untouched",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM contacts WHERE id = ${theirs}::uuid`
      )) === 1
    );
  }

  // ---------------------------------------------------------------------------------
  console.log("\nName-tier suggestions...");
  await reset();
  {
    const a = await newContact({ full_name: "Jean Bartik", company: "ENIAC" });
    const b = await newContact({ full_name: "Jean Bartik", company: "ENIAC" });

    await recordDuplicateSuggestion(USER, a, b, "Same name + company", 0.9);
    // Same pair, opposite order — must not create a second row.
    await recordDuplicateSuggestion(USER, b, a, "Same name + company", 0.9);
    check(
      "a pair is one row regardless of the order it is offered in",
      (await scalar<number>(
        sql`SELECT count(*)::int AS v FROM duplicate_suggestions WHERE user_id = ${USER}`
      )) === 1
    );

    await db.execute(
      sql`UPDATE duplicate_suggestions SET status = 'dismissed' WHERE user_id = ${USER}`
    );
    await recordDuplicateSuggestion(USER, a, b, "Same name + company", 0.9);
    check(
      "a dismissed pair is not re-proposed",
      (await scalar<string>(
        sql`SELECT status AS v FROM duplicate_suggestions WHERE user_id = ${USER}`
      )) === "dismissed"
    );
  }

  await reset();
  await closeDb();

  console.log(
    failures === 0
      ? "\nAll contact-merge checks passed."
      : `\n${failures} contact-merge check(s) FAILED.`
  );
  if (failures) process.exit(1);
}

run(main);
