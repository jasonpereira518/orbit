/**
 * What Orbit read about a person out of their mail stays out of an assistant's answers, also when
 * the assistant asks by it: a filter, a breakdown, "who do I know at", an event's reasons.
 *
 *  - `sharedPeople` and its database twin `sharedColumn` hold exactly what `sharedFields` holds.
 *  - A person whose match rests only on a held value isn't listed, and someone who also matches
 *    for another reason is, with the held fields blank.
 *  - A limited list is still filled to its limit.
 *  - Orbit's own chat answers from everything, as before.
 *
 * PGlite, no AI key. Run: npx tsx scripts/smoke-assistant-people.ts
 */
import "./smoke/_env";

import { eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { appSurfaceFlags, contactExperiences, contacts, eventAttendees, events, userSettings } from "../src/db/schema";
import { sharedColumn, sharedPeople } from "../src/lib/assistants/share-data";
import { sharedFields } from "../src/lib/assistants/share-rules";
import { FIELD_KEYS, FIELD_SOURCE_TIER, type FieldKey, type FieldSources } from "../src/lib/contact-fields";
import { recordMetAtEvent } from "../src/lib/events/store";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { LINKEDIN_DEEP_READ_SURFACE_KEY } from "../src/lib/surfaces";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { isToolError, runTool, type ToolSurface } from "../src/lib/tools/registry";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";

const USER = "smoke-assistant-people-user";
const OTHER = "smoke-assistant-people-other";
const t = checker();

/** Stamps for `fields`, all from one source. A source nobody has decided on is a string here. */
const stamped = (source: string, ...fields: FieldKey[]) =>
  Object.fromEntries(fields.map((f) => [f, { s: source, at: "2026-01-01T00:00:00.000Z" }])) as FieldSources;
const fromMail = (...fields: FieldKey[]) => stamped("signature", ...fields);

async function ask<T>(name: string, args: unknown, surface: ToolSurface = "mcp"): Promise<T> {
  const tool = ORBIT_TOOLS.find((o) => o.name === name)!;
  const out = await runTool(tool, USER, args, { surface, scopes: ["read"] });
  if (isToolError(out)) throw new Error(`${name}: ${out.error}`);
  return out as T;
}

async function add(values: Omit<typeof contacts.$inferInsert, "userId">, userId = USER) {
  const db = await getDb();
  const [row] = await db.insert(contacts).values({ source: "linkedin", ...values, userId }).returning();
  return row;
}

async function clear() {
  const db = await getDb();
  await db.delete(events).where(inArray(events.userId, [USER, OTHER]));
  await db.delete(contacts).where(inArray(contacts.userId, [USER, OTHER]));
  await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.hiddenBy, USER));
}

type People = { total: number; groups?: Array<{ key: string; count: number }>; rows: Array<{ id: string; name: string; company: string | null; title: string | null }> };
type Roster = { kind: string; name: string; total: number; people: Array<{ name: string; title: string | null }> };
type Path = {
  alreadyKnown: Array<{ name: string; company: string | null; title: string | null }>;
  introducers: Array<{ name: string; company: string | null; title: string | null; via: string }>;
};
const names = (rows: Array<{ name: string }>) => rows.map((r) => r.name).sort().join(",");

async function theRule() {
  console.log("\nThe database holds what the rule holds");
  const db = await getDb();
  // `undefined` is a stamp that names no source.
  const stamps = [...Object.keys(FIELD_SOURCE_TIER), "a_new_source", "", undefined, null];
  const sources = [null, "linkedin", "email_intel", "inbound_mail"];
  const values = Object.fromEntries(FIELD_KEYS.map((k) => [k, `a ${k}`])) as Record<FieldKey, string>;
  const rows = await db
    .insert(contacts)
    .values(
      stamps.flatMap((stamp) =>
        sources.map((source) => ({
          ...values,
          userId: USER,
          fullName: `${stamp} on ${source}`,
          source,
          fieldSources: stamp === null ? null : stamped(stamp as string, ...FIELD_KEYS),
        }))
      )
    )
    .returning();
  const read = await db
    .select({
      id: contacts.id,
      ...(Object.fromEntries(FIELD_KEYS.map((k) => [k, sharedColumn(k, sql`${contacts[k]}`)])) as Record<FieldKey, ReturnType<typeof sql<string | null>>>),
    })
    .from(contacts)
    .where(eq(contacts.userId, USER));
  const inSql = new Map(read.map((r) => [r.id, r]));
  const inJs = new Map((await sharedPeople(USER, rows.map((r) => ({ id: r.id, ...values })))).map((r) => [r.id, r]));
  const pick = (r: Partial<Record<FieldKey, unknown>> | undefined) => JSON.stringify(FIELD_KEYS.map((k) => r?.[k] ?? null));
  for (const row of rows) {
    const rule = pick(sharedFields(row));
    t.check(`${row.fullName}: one answer`, pick(inSql.get(row.id)) === rule && pick(inJs.get(row.id)) === rule, `${rule} ${pick(inSql.get(row.id))} ${pick(inJs.get(row.id))}`);
  }
  t.check("some are held and some are shown", new Set(rows.map((r) => pick(sharedFields(r)))).size > 2);
  await clear();
}

async function byId() {
  console.log("\nsharedPeople");
  const mine = await add({ fullName: "Ada", company: "Acme", title: "Engineer", fieldSources: fromMail("title") });
  const theirs = await add({ fullName: "Bea", company: "Acme", title: "Engineer" }, OTHER);
  const row = { id: mine.id, name: "Ada", company: "Acme", title: "Engineer", source: "capture" };
  const [shown] = await sharedPeople(USER, [row]);
  t.check("only the held field goes, and the row's own source stays", JSON.stringify(shown) === JSON.stringify({ ...row, title: null }), JSON.stringify(shown));
  t.check("the row it was given is untouched", row.title === "Engineer");
  const known = { company: "Acme", title: "Engineer", location: "Oslo", phone: "1", school: "MIT", linkedinUrl: "x", name: "Bea" };
  for (const [what, id] of [["another account's person", theirs.id], ["someone who is gone", "00000000-0000-4000-8000-000000000000"], ["nobody", null]] as const) {
    const [blank] = await sharedPeople(USER, [{ ...known, contactId: id }], (r) => r.contactId);
    t.check(`${what} is shown by name alone`, blank.name === "Bea" && Object.entries(blank).every(([k, v]) => k === "name" || k === "contactId" || v === null), JSON.stringify(blank));
  }
  t.check("no rows, no answer", (await sharedPeople(USER, [])).length === 0);
  await clear();
}

async function countsAndLists() {
  console.log("\nquery_contacts");
  const held = fromMail("company", "title", "school", "location", "industry");
  const where = { company: "Heldco", title: "Heldtitle", school: "Held College", location: "Heldville", industry: "Heldustry" };
  const secret = await add({ fullName: "Secret Sam", ...where, fieldSources: held, closenessTier: "inner" });
  await add({ fullName: "Open Olga", ...where, closenessTier: "outer" });
  // Matches the company for another reason: a role in their work history.
  const past = await add({ fullName: "Past Pat", company: "Heldco", title: "Heldtitle", fieldSources: fromMail("company", "title"), closenessTier: "mid" });
  const db = await getDb();
  await db.insert(contactExperiences).values({ userId: USER, contactId: past.id, kind: "role", organization: "Heldco", organizationNormalized: "heldco", source: "extension" });

  for (const [filter, listed] of [
    [{ companies: ["Heldco"] }, "Open Olga,Past Pat"],
    [{ schools: ["Held College"] }, "Open Olga"],
    [{ locations: ["Heldville"] }, "Open Olga"],
    [{ industries: ["Heldustry"] }, "Open Olga"],
  ] as const) {
    const what = Object.keys(filter)[0];
    const chat = await ask<People>("query_contacts", filter, "chat");
    const mcp = await ask<People>("query_contacts", filter);
    t.check(`${what}: nobody is listed for a held value`, names(mcp.rows) === listed, names(mcp.rows));
    t.check(`  nor counted, which would confirm a guess`, mcp.total === mcp.rows.length, `${mcp.total}`);
    t.check(`  Orbit's chat still lists and counts them`, chat.rows.some((r) => r.name === "Secret Sam") && chat.total === chat.rows.length, `${chat.total} ${names(chat.rows)}`);
    const [split, first] = [await ask<People>("query_contacts", { ...filter, group_by: "tier" }), await ask<People>("query_contacts", { ...filter, limit: 1 })];
    t.check(`  a breakdown says nothing more about them`, !JSON.stringify(split.groups).includes("inner"), JSON.stringify(split.groups));
    t.check(`  and a list of one has one, and the whole count`, first.rows.length === 1 && first.total === mcp.total, JSON.stringify(first));
  }
  const only = await ask<People>("query_contacts", { companies: ["Heldco"], tiers: ["inner"] });
  t.check("a filter only a held value fits finds and counts nobody", only.total === 0 && only.rows.length === 0, JSON.stringify(only));
  const pat = (await ask<People>("query_contacts", { companies: ["Heldco"] })).rows.find((r) => r.name === "Past Pat");
  t.check("someone listed for their work history has the held fields blank", pat?.company === null && pat.title === null, JSON.stringify(pat));

  for (const [group, value] of [["company", "Heldco"], ["school", "Held College"], ["location", "Heldville"], ["industry", "Heldustry"]] as const) {
    const mcp = await ask<People>("query_contacts", { group_by: group });
    const count = (key: string) => mcp.groups?.find((g) => g.key === key)?.count ?? 0;
    t.check(`by ${group}: a held value is not counted under its name`, count(value) === 1 && count("(not recorded)") === 2, JSON.stringify(mcp.groups));
  }
  for (const sort of ["closeness", "last_touch", "name", "added"]) {
    const [mcp, chat] = [await ask<People>("query_contacts", { sort }), await ask<People>("query_contacts", { sort }, "chat")];
    t.check(`sorted by ${sort}: everyone, in the order chat gives`, mcp.rows.map((r) => r.id).join() === chat.rows.map((r) => r.id).join() && mcp.rows.length === 3);
    t.check("  with the held fields blank", mcp.rows.find((r) => r.id === secret.id)?.company === null);
  }
  const stored = { company: "Heldco", title: "Heldtitle", phone: "+47 555 0100", linkedinUrl: "https://www.linkedin.com/in/held-hal", email: "hal@held.co" };
  await add({ fullName: "Held Hal", ...stored, fieldSources: fromMail("company", "title", "phone", "linkedinUrl") });
  await add({ fullName: "Full Fay", ...stored, linkedinUrl: "https://www.linkedin.com/in/full-fay", email: "fay@held.co" });
  for (const [field, told] of [["company", "Held Hal,Past Pat,Secret Sam"], ["title", "Held Hal,Past Pat,Secret Sam"], ["phone", "Held Hal,Open Olga,Past Pat,Secret Sam"], ["linkedin", "Held Hal,Open Olga,Past Pat,Secret Sam"], ["email", "Open Olga,Past Pat,Secret Sam"]] as const) {
    const [mcp, chat] = [await ask<People>("query_contacts", { missing: [field] }), await ask<People>("query_contacts", { missing: [field] }, "chat")];
    t.check(`missing ${field}: a held one reads as none, as it does in the row`, names(mcp.rows) === told && mcp.total === mcp.rows.length, names(mcp.rows));
    t.check("  Orbit's chat goes by what is stored", names(chat.rows) === (field === "company" || field === "title" ? "" : "Open Olga,Past Pat,Secret Sam"), names(chat.rows));
  }
  await clear();
}

async function rosters() {
  console.log("\nwho_do_i_know_at and find_path_to");
  await add({ fullName: "Secret Sam", company: "Heldco", school: "Held College", fieldSources: fromMail("company", "school") });
  t.check("a company known only from mail is not found", (await ask<Roster[]>("who_do_i_know_at", { company: "Heldco" })).length === 0);
  t.check("  nor a school", (await ask<Roster[]>("who_do_i_know_at", { company: "Held College" })).length === 0);
  t.check("  nor a path through it", (await ask<Path>("find_path_to", { target: "Heldco" })).introducers.length === 0);
  t.check("  and Orbit's chat still finds it", (await ask<Roster[]>("who_do_i_know_at", { company: "Heldco" }, "chat"))[0]?.people[0]?.name === "Secret Sam");

  await add({ fullName: "Open Olga", company: "Heldco", title: "Heldtitle", fieldSources: fromMail("title") });
  const [mixed] = await ask<Roster[]>("who_do_i_know_at", { company: "Heldco" });
  t.check("a company one person shares lists that person", names(mixed.people) === "Open Olga" && mixed.people[0].title === null, JSON.stringify(mixed));
  t.check("  and counts that person alone", mixed.total === 1, String(mixed.total));
  t.check("  where Orbit's chat counts both", (await ask<Roster[]>("who_do_i_know_at", { company: "Heldco" }, "chat"))[0]?.total === 2);
  const path = await ask<Path>("find_path_to", { target: "Heldco" });
  t.check("find_path_to goes through them alone, their title blank", names(path.introducers) === "Open Olga" && path.introducers[0].company === "Heldco" && path.introducers[0].title === null, JSON.stringify(path));
  const known = await ask<Path>("find_path_to", { target: "Secret Sam" });
  t.check("someone already known is named without the held company", known.alreadyKnown[0]?.name === "Secret Sam" && known.alreadyKnown[0].company === null, JSON.stringify(known));

  // Two spellings of one school, the longer known only from mail: naming it would give it away.
  await add({ fullName: "Mia", school: "MIT" });
  await add({ fullName: "Max", school: "Massachusetts Institute of Technology", fieldSources: fromMail("school") });
  const [mit] = await ask<Roster[]>("who_do_i_know_at", { company: "MIT" });
  t.check("a school goes by a name that may be shared, and counts those who share it", mit.name === "MIT" && mit.total === 1 && names(mit.people) === "Mia", JSON.stringify(mit));
  t.check("  the held spelling finds nothing", (await ask<Roster[]>("who_do_i_know_at", { company: "Massachusetts Institute of Technology" })).length === 0);
  const [own] = await ask<Roster[]>("who_do_i_know_at", { company: "MIT" }, "chat");
  t.check("  Orbit's chat keeps the full name and both people", own.name === "Massachusetts Institute of Technology" && own.total === 2 && names(own.people) === "Max,Mia", JSON.stringify(own));

  // The listing stops at 50 people, closest first: 50 held ones must not use the places up.
  const db = await getDb();
  await db.insert(contacts).values([
    ...Array.from({ length: 50 }, (_, i) => ({ userId: USER, fullName: `Held ${i}`, company: "Bigco", closeness: 90, fieldSources: fromMail("company") })),
    ...Array.from({ length: 55 }, (_, i) => ({ userId: USER, fullName: `Open ${i}`, company: "Bigco", closeness: 10 })),
  ]);
  const [big] = await ask<Roster[]>("who_do_i_know_at", { company: "Bigco", limit: 10 });
  t.check("a list of ten has ten, however many are held", big.people.length === 10 && big.people.every((p) => p.name.startsWith("Open")), JSON.stringify(big).slice(0, 300));
  t.check("  and the count goes past the 50 that are read", big.total === 55, String(big.total));
  t.check("  and so does a list of paths", (await ask<Path>("find_path_to", { target: "Bigco", limit: 10 })).introducers.length === 10);
  await clear();
}

async function atEvents() {
  console.log("\nAn event's people");
  const db = await getDb();
  const [met] = await db.insert(events).values({ userId: USER, title: "Mixer", startsAt: new Date(Date.now() - 86_400_000) }).returning();
  const [next] = await db.insert(events).values({ userId: USER, title: "Summit", startsAt: new Date(Date.now() + 5 * 86_400_000) }).returning();
  await db.update(userSettings).set({ schools: ["Held College"] }).where(eq(userSettings.userId, USER));
  type Rows = { people: Array<{ name: string; company: string | null; title: string | null; why?: string[] }> };
  const roster = async (surface: ToolSurface = "mcp") => (await ask<Rows>("get_event_roster", { eventId: met.id }, surface)).people;

  const sam = await add({ fullName: "Secret Sam", company: "Heldco", title: "Founder", school: "Held College", fieldSources: fromMail("company", "title", "school") });
  const olga = await add({ fullName: "Open Olga", company: "Openco", title: "Analyst" });
  await recordMetAtEvent(USER, met.id, [sam.id, olga.id]);
  await db.insert(eventAttendees).values({ eventId: met.id, userId: USER, fullName: "Guest", company: "Guestco", title: "Host", identityKey: "guest" });
  const by = (rows: Rows["people"], name: string) => rows.find((r) => r.name === name);
  let shown = await roster();
  t.check("details copied from a contact stay held on the roster", by(shown, "Secret Sam")?.company === null && by(shown, "Secret Sam")?.title === null, JSON.stringify(shown));
  t.check("  and the shared ones are there", by(shown, "Open Olga")?.company === "Openco" && by(shown, "Guest")?.company === "Guestco", JSON.stringify(shown));
  t.check("  Orbit's chat reads the roster as it is", by(await roster("chat"), "Secret Sam")?.company === "Heldco");

  // The person corrected the title. The copy made before still says what the mail said.
  await db.update(contacts).set({ title: "Advisor", fieldSources: { ...fromMail("company"), ...stamped("user", "title") } }).where(eq(contacts.id, sam.id));
  shown = await roster();
  t.check("a copy made before a correction does not give the old value", by(shown, "Secret Sam")?.title === "Advisor", JSON.stringify(by(shown, "Secret Sam")));
  await db.update(eventAttendees).set({ contactId: null }).where(eq(eventAttendees.fullName, "Secret Sam"));
  shown = await roster();
  t.check("a copy whose contact is gone gives nothing", by(shown, "Secret Sam")?.title === null && by(shown, "Secret Sam")?.company === null, JSON.stringify(by(shown, "Secret Sam")));

  // Matched to the contact by address, as a guest list is, so the ranking reads the contact.
  const mail = await add({ fullName: "Mail Mo", email: "mo@people.example", title: "Founder", school: "Held College", fieldSources: fromMail("title", "school") });
  await db.execute(sql`INSERT INTO contact_identities (user_id, contact_id, kind, value) VALUES (${USER}, ${mail.id}::uuid, 'email', 'mo@people.example')`);
  await db.insert(eventAttendees).values({ eventId: next.id, userId: USER, fullName: "Mail Mo", identityKey: "mo", personKeyKind: "email", personKeyValue: "mo@people.example" });
  const why = async (surface: ToolSurface) => by((await ask<Rows>("who_to_talk_to", { eventId: next.id }, surface)).people, "Mail Mo");
  const [own, theirs] = [await why("chat"), await why("mcp")];
  t.check("Orbit's chat says why, from the title and school", own?.title === "Founder" && Boolean(own.why?.includes("Runs their company")) && Boolean(own.why?.includes("You went to the same school")), JSON.stringify(own));
  const reasons = async (surface: ToolSurface, name: string) => by((await ask<Rows>("who_to_talk_to", { eventId: next.id }, surface)).people, name)?.why ?? [];
  await db.insert(eventAttendees).values(["Heldco", "Openco"].map((company) => ({ eventId: next.id, userId: USER, fullName: `Host at ${company}`, company, attendeeRole: "host" as const, identityKey: company })));
  await db.update(contacts).set({ company: "Heldco", fieldSources: fromMail("company") }).where(eq(contacts.id, sam.id));
  t.check("a held company is not counted among who they know there", !/You know/.test((await reasons("mcp", "Host at Heldco")).join()), JSON.stringify(await reasons("mcp", "Host at Heldco")));
  t.check("  a shared one is, and Orbit's chat counts both", /You know 1/.test((await reasons("mcp", "Host at Openco")).join()) && /You know 1/.test((await reasons("chat", "Host at Heldco")).join()));
  t.check("an assistant gets neither the title nor a reason that rests on it", theirs?.title === null && theirs.why?.length === 1 && !JSON.stringify(theirs).includes("school"), JSON.stringify(theirs));
  await clear();
}

async function overlaps() {
  console.log("\nWhere you overlapped");
  const db = await getDb();
  const sam = await add({ fullName: "Secret Sam", company: "Heldco", school: "Held College", fieldSources: fromMail("company", "school") });
  const olga = await add({ fullName: "Open Olga", company: "Heldco" });
  await db.update(userSettings).set({ schools: ["Held College"], careerProfile: { positions: [{ title: "Engineer", company: "Heldco" }] } }).where(eq(userSettings.userId, USER));
  await db.insert(appSurfaceFlags).values({ surfaceKey: `live:${LINKEDIN_DEEP_READ_SURFACE_KEY}`, hiddenBy: USER }).onConflictDoNothing();
  invalidateHiddenSurfaceKeys();
  for (const tool of ["get_contact", "get_dossier"]) {
    const about = (contactId: string, surface: ToolSurface) => ask<{ relationship?: string }>(tool, { contactId }, surface);
    t.check(`${tool}: a held company or school makes no overlap`, (await about(sam.id, "mcp")).relationship === undefined, JSON.stringify(await about(sam.id, "mcp")).slice(0, 300));
    t.check("  a shared one still does", Boolean((await about(olga.id, "mcp")).relationship?.includes("Heldco")));
    t.check("  Orbit's chat still says both", Boolean((await about(sam.id, "chat")).relationship?.includes("Held College")));
  }
  await clear();
  invalidateHiddenSurfaceKeys();
}

async function onePerson() {
  console.log("\nOne person, everything read out of mail");
  const all = { company: "Heldco", title: "Heldtitle", school: "Heldschool", location: "Heldville", linkedinUrl: "https://www.linkedin.com/in/heldlink", phone: "+14155550123" };
  const sam = await add({ fullName: "Secret Sam", email: "sam@people.example", ...all, fieldSources: fromMail("company", "title", "school", "location", "linkedinUrl", "phone") });
  for (const [tool, args] of [["get_contact", { contactId: sam.id }], ["search_contacts", { query: "Secret Sam" }], ["search_contacts", { query: "Heldco" }], ["get_dossier", { contactId: sam.id }], ["query_contacts", {}]] as const) {
    const mcp = JSON.stringify(await ask(tool, args));
    t.check(`${tool} ${JSON.stringify(args).slice(0, 30)} gives the name and nothing held`, mcp.includes("Secret Sam") && !/held/i.test(mcp), mcp.slice(0, 400));
    t.check("  Orbit's chat gives it all", JSON.stringify(await ask(tool, args, "chat")).includes("Heldco"));
  }
  t.check("their address is still shown", (await ask<{ email: string }>("get_contact", { contactId: sam.id })).email === "sam@people.example");
  await clear();
}

async function main() {
  await clear();
  await ensureUserSettings(USER);
  await theRule();
  await byId();
  await countsAndLists();
  await rosters();
  await atEvents();
  await overlaps();
  await onePerson();
  t.done("assistant people");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
