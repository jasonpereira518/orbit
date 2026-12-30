/**
 * The constellation's version moves when, and only when, something the chart draws changes.
 *
 * Pins `CONSTELLATION_VERSION_DDL` (src/db/index.ts) and `src/lib/constellation-version.ts`:
 *   - every kind of write the chart reads moves it: a contact added, edited, rescored, deleted;
 *     a tag linked, unlinked, renamed; an interaction logged; a goal; social links;
 *   - writes the chart does not read leave it alone: an untouched column, a same-value update,
 *     one inline image swapped for another, notes edited without emptying them, other settings;
 *   - one transaction moves it once, however many rows it writes (a 40-row update);
 *   - another user's counter never moves;
 *   - the token is stable for equal inputs and differs when any part differs;
 *   - asking whether it changed costs at most 2 statements (the unchanged refetch);
 *   - every `contacts` column the graph reads is watched (a column the graph starts reading
 *     without being added to `CONSTELLATION_CONTACT_COLUMNS` would go stale silently).
 *
 * Runs against a throwaway PGlite. Run: npx tsx scripts/smoke-constellation-version.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { readFileSync } from "node:fs";
import { eq, getTableColumns, sql } from "drizzle-orm";
import { CONSTELLATION_CONTACT_COLUMNS, getDb } from "../src/db";
import { contacts, contactTags, tags, userGoals, userSettings } from "../src/db/schema";
import { ensureUserSettings } from "../src/lib/user-settings";
import { getConstellationConfig } from "../src/lib/constellation-config";
import {
  CONSTELLATION_VERSION_BUCKET_MS,
  constellationVersionToken,
  readConstellationSeq,
} from "../src/lib/constellation-version";
import { graphVersionInputSchema } from "../src/lib/graph/refresh-input";
import { loadGraphData } from "../src/lib/graph-data";
import { startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, insertInteraction, purgeUsers } from "./smoke/factories";

const t = checker();
const USER = fakeUserId("constellation-version");
const OTHER = fakeUserId("constellation-version-other");

run(async () => {
  const db = await getDb();
  await ensureUserSettings(USER);
  await ensureUserSettings(OTHER);
  const seq = () => readConstellationSeq(USER);

  /** Runs `write` and reports how far it moved the counter. */
  async function moved(write: () => Promise<unknown>): Promise<number> {
    const before = await seq();
    await write();
    return (await seq()) - before;
  }
  const bumps = async (label: string, write: () => Promise<unknown>) => {
    const d = await moved(write);
    t.check(label, d === 1, `moved ${d}`);
  };
  const still = async (label: string, write: () => Promise<unknown>) => {
    const d = await moved(write);
    t.check(label, d === 0, `moved ${d}`);
  };

  console.log("Contacts");
  t.check("a user with no writes reads 0", (await seq()) === 0);
  let contact = "";
  await bumps("adding a contact moves it", async () => {
    contact = (await insertContact(db, USER, 1)).id;
  });
  const setContact = (values: Partial<typeof contacts.$inferInsert>) =>
    db.update(contacts).set(values).where(eq(contacts.id, contact));
  await bumps("a company change moves it", () => setContact({ company: "Version Labs" }));
  await still("the same company again does not", () => setContact({ company: "Version Labs" }));
  await still("a column the chart does not read does not", () => setContact({ phone: "+1 555 0100" }));
  await bumps("a follow-up date moves it", () => setContact({ nextFollowUpAt: new Date(Date.now() + 86_400_000) }));
  await bumps("a pin moves it", () => setContact({ constellationPin: "in" }));
  // `closeness_breakdown` is deliberately not declared in schema.ts, so it is written as SQL.
  const breakdown = { raw: 0.4, closeness: 0.4, orbitScore: 3, tier: "mid" };
  await bumps("a rescore moves it", () =>
    db.execute(sql`update contacts set closeness_breakdown = ${JSON.stringify(breakdown)}::jsonb where id = ${contact}`)
  );
  await still("a rescore to the same breakdown does not", () =>
    db.execute(sql`update contacts set closeness_breakdown = ${JSON.stringify(breakdown)}::jsonb where id = ${contact}`)
  );

  console.log("Avatar and notes, compared as the chart sees them");
  await bumps("a first inline image moves it", () => setContact({ profileImageUrl: "data:image/png;base64,AAAA" }));
  await still("swapping one inline image for another does not", () =>
    setContact({ profileImageUrl: "data:image/png;base64,BBBBBBBB" })
  );
  await bumps("an inline image replaced by a URL moves it", () =>
    setContact({ profileImageUrl: "https://example.com/a.png" })
  );
  await bumps("notes going from empty to written move it", () => setContact({ notes: "met at the dinner" }));
  await still("editing notes that stay written does not", () => setContact({ notes: "met at the founders dinner" }));
  await bumps("clearing them moves it", () => setContact({ notes: "  " }));

  console.log("Once per transaction");
  const batch: string[] = [];
  for (let i = 0; i < 40; i++) batch.push((await insertContact(db, USER, 100 + i)).id);
  await bumps("a 40-row update moves it once", () =>
    db.execute(sql`update contacts set title = 'Batch ' || id::text where user_id = ${USER} and id::text in (${sql.join(batch.map((id) => sql`${id}`), sql`, `)})`)
  );
  await bumps("a transaction of several writes moves it once", () =>
    db.transaction(async (tx) => {
      await tx.update(contacts).set({ school: "UNC" }).where(eq(contacts.id, contact));
      await tx.update(contacts).set({ industry: "Venture" }).where(eq(contacts.id, contact));
    })
  );

  console.log("Tags, interactions, goals, settings");
  let tagId = "";
  await still("creating a tag nobody wears does not", async () => {
    tagId = (await db.insert(tags).values({ userId: USER, name: "investor" }).returning())[0].id;
  });
  await bumps("linking it to a contact moves it", () => db.insert(contactTags).values({ contactId: contact, tagId }));
  await bumps("renaming it moves it", () => db.update(tags).set({ name: "angel" }).where(eq(tags.id, tagId)));
  await bumps("unlinking it moves it", () => db.delete(contactTags).where(eq(contactTags.tagId, tagId)));
  await bumps("logging an interaction moves it", () =>
    insertInteraction(db, USER, contact, { interactionType: "meeting" })
  );
  await bumps("adding a goal moves it", () => db.insert(userGoals).values({ userId: USER, text: "Raise a seed round" }));
  await bumps("social links move it", () =>
    db.update(userSettings).set({ socialLinks: { linkedin: "https://linkedin.com/in/me" } as never }).where(eq(userSettings.userId, USER))
  );
  await still("another setting does not", () =>
    db.update(userSettings).set({ desktopNotificationsEnabled: true }).where(eq(userSettings.userId, USER))
  );
  await bumps("deleting a contact moves it", () => db.delete(contacts).where(eq(contacts.id, batch[0])));
  t.check("another user's counter never moved", (await readConstellationSeq(OTHER)) === 0);

  console.log("Token");
  const config = await getConstellationConfig();
  const now = Date.now();
  const token = constellationVersionToken(5, config, now);
  t.check("equal inputs, equal token", token === constellationVersionToken(5, config, now));
  t.check("a write changes it", token !== constellationVersionToken(6, config, now));
  t.check(
    "the operator's thresholds change it",
    token !== constellationVersionToken(5, { ...config, thresholds: { ...config.thresholds, minInbound: config.thresholds.minInbound + 1 } }, now)
  );
  t.check("the clock changes it, a bucket later", token !== constellationVersionToken(5, config, now + CONSTELLATION_VERSION_BUCKET_MS));
  t.check("the input gate takes a token", graphVersionInputSchema.safeParse(token).success);
  t.check("and null", graphVersionInputSchema.safeParse(null).success);
  t.check("but not text", !graphVersionInputSchema.safeParse("5.1'; drop").success);

  console.log("Cost of asking");
  await getConstellationConfig();
  startQueryCount();
  constellationVersionToken(await readConstellationSeq(USER), await getConstellationConfig());
  const asked = stopQueryCount();
  t.check("an unchanged refetch is at most 2 statements", asked <= 2, `got ${asked}`);
  const stamped = await loadGraphData(USER, { profile: null, version: token });
  const plain = await loadGraphData(USER, { profile: null });
  t.check("the payload carries the token it was read under", stamped.summary.version === token);
  t.check("and has no version when none was given", !("version" in plain.summary));

  console.log("Coverage");
  const columnName = new Map(Object.entries(getTableColumns(contacts)).map(([k, c]) => [k, c.name]));
  const read = new Set<string>();
  const sources = [
    "src/lib/graph-data.ts",
    "src/lib/constellation-sql.ts",
    // Only the expressions the graph uses: the file goes on to the contacts list's projection.
    readFileSync("src/lib/contact-avatar-sql.ts", "utf8").split("export const contactsListSelection")[0],
  ];
  for (const source of sources) {
    const text = source.startsWith("src/") ? readFileSync(source, "utf8") : source;
    for (const m of text.matchAll(/\bcontacts\.([a-z][a-z_]*)\b/g)) read.add(m[1]);
    for (const m of text.matchAll(/\$\{contacts\.([a-zA-Z]+)\}/g)) read.add(columnName.get(m[1]) ?? m[1]);
  }
  // Never changes, is the key, or is the heap order (which follows any update and only orders
  // the payload). `linkedin_slug` is generated from `linkedin_url`, which is watched.
  const exempt = new Set(["id", "user_id", "ctid", "linkedin_slug"]);
  const watched = new Set<string>(CONSTELLATION_CONTACT_COLUMNS);
  const missing = [...read].filter((c) => !exempt.has(c) && !watched.has(c) && columnName.size > 0);
  const known = new Set(columnName.values());
  t.check("the scan found the graph's columns", read.has("full_name") && read.has("closeness_breakdown"));
  t.check(
    "every contacts column the graph reads is watched",
    missing.filter((c) => known.has(c)).length === 0,
    missing.join(", ")
  );

  await purgeUsers(db, [USER, OTHER]);
  await db.execute(sql`delete from constellation_versions where user_id in (${USER}, ${OTHER})`);
  t.done("constellation version smoke tests");
});
