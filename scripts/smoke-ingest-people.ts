/**
 * The people stream: the contact analogue of `ingestEvents`.
 *
 * The three behaviours that matter are matching (a second pass over the same person updates
 * rather than duplicates), enrichment (a record with more fields fills blanks without
 * overwriting what the user typed), and the contact cap (the free plan's limit is enforced
 * here, not at the connector). A fourth is folded in below: two records for the SAME person
 * inside one batch must land on one contact, not two — the in-batch duplicate-index update
 * this module owns. A fifth checks that `notes` (needed for P1's iCloud CardDAV sync, which
 * carries a per-contact NOTE field) reaches the row on create, and documents what happens
 * to it on the merge path.
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { closenessCohorts, contactIdentities, contacts, contactTags, tags } from "../src/db/schema";
import { openIngestContext, finalizeIngest } from "../src/lib/ingest/events";
import { completenessScore, ingestPeople } from "../src/lib/ingest/people";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const USER = "smoke-ingest-people";

run(async () => {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, USER));

  const ctx = await openIngestContext(USER, { source: "smoke", createsContacts: true });

  console.log("first pass creates");
  const first = await ingestPeople(ctx, [
    { fullName: "Ada Lovelace", email: "ada@example.com", company: "Analytical" },
    { fullName: "Grace Hopper", email: "grace@example.com" },
  ]);
  check("two people created", first.created === 2, JSON.stringify(first));
  check("nothing matched on an empty workspace", first.matched === 0);

  console.log("\nsecond pass matches and enriches");
  const second = await ingestPeople(ctx, [
    { fullName: "Ada Lovelace", email: "ada@example.com", title: "Mathematician" },
  ]);
  check("the same person matched", second.matched === 1, JSON.stringify(second));
  check("no duplicate was created", second.created === 0);

  const [ada] = await db.select().from(contacts).where(and(eq(contacts.userId, USER), eq(contacts.email, "ada@example.com")));
  check("the blank field was filled", ada?.title === "Mathematician");
  check("the existing field was kept", ada?.company === "Analytical");

  const all = await db.select().from(contacts).where(eq(contacts.userId, USER));
  check("still two contacts in total", all.length === 2, String(all.length));

  console.log("\nthird pass: two records for the same NEW person in one batch");
  const third = await ingestPeople(ctx, [
    { fullName: "Alan Turing", email: "alan@example.com", company: "Bletchley" },
    { fullName: "Alan Turing", email: "alan@example.com", title: "Cryptanalyst" },
  ]);
  check(
    "only one contact created for the repeated person",
    third.created === 1,
    JSON.stringify(third)
  );
  check(
    "the repeat folded in-batch rather than matching an existing contact",
    third.matched === 0,
    JSON.stringify(third)
  );

  const alanRows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.userId, USER), eq(contacts.email, "alan@example.com")));
  check("exactly one Alan Turing contact exists", alanRows.length === 1, String(alanRows.length));
  check(
    "the two in-batch rows folded into one another (company from the first, title from the second)",
    alanRows[0]?.company === "Bletchley" && alanRows[0]?.title === "Cryptanalyst",
    JSON.stringify(alanRows[0])
  );

  console.log("\nfourth pass: the plan's contact cap is enforced here");
  const capped = await openIngestContext(USER, { source: "smoke", createsContacts: true });
  capped.headroom = 0;
  const fourth = await ingestPeople(capped, [
    { fullName: "Brand New Person", email: "brandnew@example.com" },
  ]);
  check("blocked by the plan cap rather than created", fourth.created === 0 && fourth.blockedByPlan === 1, JSON.stringify(fourth));
  const blockedRows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.userId, USER), eq(contacts.email, "brandnew@example.com")));
  check("the capped person was not written", blockedRows.length === 0);

  console.log("\nfifth pass: the cap can bite part-way through a single batch");
  const partial = await openIngestContext(USER, { source: "smoke", createsContacts: true });
  partial.headroom = 1;
  const fifth = await ingestPeople(partial, [
    { fullName: "Partial One", email: "partial1@example.com" },
    { fullName: "Partial Two", email: "partial2@example.com" },
  ]);
  check(
    "exactly one created, one blocked, when the cap bites mid-batch",
    fifth.created === 1 && fifth.blockedByPlan === 1,
    JSON.stringify(fifth)
  );

  console.log("\nsixth pass: notes are carried through on create");
  const sixth = await ingestPeople(ctx, [
    {
      fullName: "Marie Curie",
      email: "marie@example.com",
      notes: "Met at a conference in Paris.",
    },
  ]);
  check("the person with notes was created", sixth.created === 1, JSON.stringify(sixth));
  const [marie] = await db.select().from(contacts).where(and(eq(contacts.userId, USER), eq(contacts.email, "marie@example.com")));
  check(
    "the note was written to the new contact",
    marie?.notes === "Met at a conference in Paris.",
    JSON.stringify(marie?.notes)
  );

  console.log("\nseventh pass: a note on a MATCHED (merged) record — bulkMergeContactsForUser");
  console.log("does not include `notes` in its UPDATE column list, so this is a documented no-op,");
  console.log("not an overwrite and not a clear — the pre-existing note must survive unchanged.");
  const seventh = await ingestPeople(ctx, [
    {
      fullName: "Marie Curie",
      email: "marie@example.com",
      notes: "A different note that should NOT land.",
      title: "Physicist",
    },
  ]);
  check("the second record matched rather than created a duplicate", seventh.matched === 1);
  const [marieAgain] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.userId, USER), eq(contacts.email, "marie@example.com")));
  check(
    "an ordinary blank field (title) still fills on merge",
    marieAgain?.title === "Physicist",
    String(marieAgain?.title)
  );
  check(
    "the original note survived untouched — merge does not write notes at all",
    marieAgain?.notes === "Met at a conference in Paris.",
    JSON.stringify(marieAgain?.notes)
  );

  console.log("\neighth pass: `tagNames` tags people this run CREATES, and only those");
  console.log("A synced address book must land on the default sky the way a one-time import does:");
  console.log("the batch adapters tag their people, and a tag is an intent signal.");
  const tagged = await openIngestContext(USER, {
    source: "smoke",
    createsContacts: true,
    tagNames: ["google-contacts"],
  });
  const eighth = await ingestPeople(tagged, [
    { fullName: "Katherine Johnson", email: "katherine@example.com" },
    // Already exists (created untagged in the first pass) — a merge must not tag it.
    { fullName: "Grace Hopper", email: "grace@example.com", title: "Rear Admiral" },
  ]);
  check("one created, one matched", eighth.created === 1 && eighth.matched === 1, JSON.stringify(eighth));

  const tagNamesFor = async (email: string) => {
    const [contact] = await db.select().from(contacts).where(and(eq(contacts.userId, USER), eq(contacts.email, email)));
    if (!contact) return null;
    const rows = await db
      .select({ name: tags.name })
      .from(contactTags)
      .innerJoin(tags, eq(tags.id, contactTags.tagId))
      .where(eq(contactTags.contactId, contact.id));
    return rows.map((r) => r.name);
  };
  const katherineTags = await tagNamesFor("katherine@example.com");
  check(
    "the newly created person carries the source tag",
    JSON.stringify(katherineTags) === JSON.stringify(["google-contacts"]),
    JSON.stringify(katherineTags)
  );
  const graceTags = await tagNamesFor("grace@example.com");
  check(
    "the matched (pre-existing) person was not tagged",
    Array.isArray(graceTags) && graceTags.length === 0,
    JSON.stringify(graceTags)
  );

  console.log("\nninth pass: `recalibrate` scores the network now, the default leaves it dirty");
  console.log("Only the run that finishes a first full read asks for it; a delta run relies on the");
  console.log("debounce so a sync storm cannot become a recalibration storm.");
  const cohortRow = async () =>
    (await db.select().from(closenessCohorts).where(eq(closenessCohorts.userId, USER)))[0];
  await db.delete(closenessCohorts).where(eq(closenessCohorts.userId, USER));
  const debounced = await openIngestContext(USER, { source: "smoke", createsContacts: true });
  await ingestPeople(debounced, [{ fullName: "Dorothy Vaughan", email: "dorothy@example.com" }]);
  await finalizeIngest(debounced);
  const afterDefault = await cohortRow();
  check(
    "by default the cohort is only marked dirty",
    !!afterDefault?.dirtyAt && afterDefault.contactCount === 0,
    JSON.stringify({ dirtyAt: afterDefault?.dirtyAt, n: afterDefault?.contactCount })
  );

  const total = (await db.select().from(contacts).where(eq(contacts.userId, USER))).length;
  await finalizeIngest(debounced, { recalibrate: true });
  const afterRecalibrate = await cohortRow();
  check(
    "with `recalibrate` it is computed over the whole network and no longer dirty",
    afterRecalibrate?.dirtyAt === null && afterRecalibrate?.contactCount === total,
    JSON.stringify({ dirtyAt: afterRecalibrate?.dirtyAt, n: afterRecalibrate?.contactCount, total })
  );

  console.log("\ntenth pass: when the cap bites, the best-described people are the ones kept");
  const rankedCtx = await openIngestContext(USER, { source: "smoke", createsContacts: true });
  rankedCtx.headroom = 2;
  const tenth = await ingestPeople(rankedCtx, [
    // Listed FIRST, but a bare name is the weakest thing in an address book.
    { fullName: "Bare Name" },
    { fullName: "Some Email", email: "someemail@example.com" },
    { fullName: "Full Record", email: "full@example.com", phone: "+1 555 0100", company: "Acme", title: "CTO" },
    // The same person twice while capped: must count as ONE blocked person, not two.
    { fullName: "Bare Name" },
  ]);
  check("two created, one blocked (the repeat folded rather than counting twice)", tenth.created === 2 && tenth.blockedByPlan === 1, JSON.stringify(tenth));
  const keptNames = (
    await db.select().from(contacts).where(eq(contacts.userId, USER))
  ).map((c) => c.fullName);
  check("the full record was kept", keptNames.includes("Full Record"), JSON.stringify(keptNames));
  check("the email-only record was kept", keptNames.includes("Some Email"));
  check("the bare name, though listed first, was the one held back", !keptNames.includes("Bare Name"));
  check(
    "any contact detail outranks a bare name, and a way to reach someone outranks a workplace alone",
    completenessScore({ fullName: "A", email: "a@b.c" }) > completenessScore({ fullName: "A" }) &&
      completenessScore({ fullName: "A", linkedinUrl: "https://linkedin.com/in/a" }) >
        completenessScore({ fullName: "A", company: "X" })
  );

  console.log("\neleventh pass: two people with one name on the same page are two contacts");
  type People = Parameters<typeof ingestPeople>[1];
  const savedAs = async (label: string, people: People, want: string[], nextPage: People = []) => {
    await db.delete(contacts).where(eq(contacts.userId, USER));
    const page = await openIngestContext(USER, { source: "smoke", createsContacts: true });
    await ingestPeople(page, people);
    await ingestPeople(page, nextPage);
    const got = (await db.select().from(contacts).where(eq(contacts.userId, USER)))
      .map((c) => [c.email, c.phone, c.company, c.title].filter(Boolean).join(", "))
      .sort();
    check(label, JSON.stringify(got) === JSON.stringify([...want].sort()), JSON.stringify(got));
  };
  const mike = (rest: object) => ({ fullName: "Mike", ...rest });
  await savedAs("different numbers", [mike({ phone: "+1 415 555 0101" }), mike({ phone: "+1 212 555 0202" })], ["+1 415 555 0101", "+1 212 555 0202"]);
  await savedAs("  written without a country code too", [mike({ phone: "07911 123456" }), mike({ phone: "07911 654321" })], ["07911 123456", "07911 654321"]);
  await savedAs("different employers", [mike({ company: "Acme" }), mike({ company: "Globex" })], ["Acme", "Globex"]);
  await savedAs("  and a third entry joins the right one", [mike({ phone: "+1 415 555 0101" }), mike({ phone: "+1 212 555 0202" }), mike({ phone: "(212) 555-0202", title: "CTO" })], ["+1 415 555 0101", "+1 212 555 0202, CTO"]);
  await savedAs("the same number is one person", [mike({ phone: "+1 415 555 0101", company: "Acme" }), mike({ phone: "(415) 555-0101", title: "CTO" })], ["+1 415 555 0101, Acme, CTO"]);
  await savedAs("  and so is the same employer", [mike({ phone: "+1 415 555 0101", company: "Acme" }), mike({ phone: "+1 212 555 0202", company: "Acme, Inc." })], ["+1 415 555 0101, Acme"]);
  await savedAs("  and a second entry that says nothing against it", [mike({ phone: "+1 415 555 0101" }), mike({ company: "Acme" })], ["+1 415 555 0101, Acme"]);

  await savedAs("  and the same number again on the next page", [mike({ phone: "+1 415 555 0101" })], ["+1 415 555 0101, CTO"], [mike({ phone: "(415) 555-0101", title: "CTO" })]);

  const uk = [mike({ phone: "07911 123456" }), mike({ phone: "07911 654321" })];
  await savedAs("  a number with no country code is found again when the book is read again", uk, ["07911 123456", "07911 654321"], uk);
  await savedAs("  and is the same number written with one", [mike({ phone: "07911 123456" }), mike({ phone: "+44 7911 123456" })], ["07911 123456"]);

  console.log("\ntwelfth pass: one person listed twice, by different details");
  const maya = (rest: object) => ({ fullName: "Maya Chen", ...rest });
  const full = maya({ email: "maya@acme.com", phone: "+1 415 555 0132" });
  await savedAs("an address and a number, then the number alone", [full, maya({ phone: "(415) 555-0132", title: "CTO" })], ["maya@acme.com, +1 415 555 0132, CTO"]);
  await savedAs("  or the other way about", [maya({ phone: "(415) 555-0132", title: "CTO" }), full], ["maya@acme.com, (415) 555-0132, CTO"]);
  await savedAs("  or a number found on the second of two", [full, maya({ phone: "+1 212 555 0202", otherPhones: ["415-555-0132"] })], ["maya@acme.com, +1 415 555 0132"]);
  await savedAs("an address that is the other's second one", [maya({ email: "maya@acme.com", otherEmails: ["maya@home.com"] }), maya({ email: "maya@home.com", title: "CTO" })], ["maya@acme.com, CTO"]);
  await savedAs("one number at work and at home", [full, maya({ email: "maya@home.com", phone: "(415) 555-0132" })], ["maya@acme.com, +1 415 555 0132"]);
  const known = await db.select().from(contactIdentities).where(eq(contactIdentities.userId, USER));
  check("  and the second address is still known to be theirs", known.some((row) => row.value === "maya@home.com"), JSON.stringify(known.map((row) => row.value)));
  await savedAs("a second address shared by two names is two people", [maya({ email: "maya@acme.com", otherEmails: ["home@chen.com"] }), { fullName: "Lee Chen", email: "home@chen.com" }], ["maya@acme.com", "home@chen.com"]);
  await savedAs("  as is a number", [full, { fullName: "Lee Chen", phone: "+1 415 555 0132" }], ["maya@acme.com, +1 415 555 0132", "+1 415 555 0132"]);
  await savedAs("  and two area codes a digit apart", [maya({ phone: "415-555-0132" }), maya({ phone: "215-555-0132" })], ["215-555-0132", "415-555-0132"]);
  await savedAs("  but not one number with its country code and without", [maya({ phone: "06 12 34 56 78" }), maya({ phone: "+33 6 12 34 56 78" })], ["06 12 34 56 78"]);
  await savedAs("two cards of one person", [{ ...full, notes: "Met at PyCon." }, { ...full, notes: "Allergic to nuts." }, { ...full, notes: "Met at PyCon." }], ["maya@acme.com, +1 415 555 0132"]);
  const [{ notes }] = await db.select().from(contacts).where(eq(contacts.userId, USER));
  check("  keep what both say about them", notes === "Met at PyCon.\n\nAllergic to nuts.", JSON.stringify(notes));
  const park = { linkedinUrl: "https://www.linkedin.com/in/ann-park", fullName: "Ann Park" };
  await savedAs("  as is a shared inbox", [{ ...park, email: "info@acme.com" }, { fullName: "Bob Reed", email: "info@acme.com", phone: "+1 415 555 0101" }], ["info@acme.com", "info@acme.com, +1 415 555 0101"]);
  await savedAs("  or a couple's address", [{ ...park, email: "parks@home.com" }, { fullName: "Tom Reed", email: "parks@home.com" }], ["parks@home.com", "parks@home.com"]);
  await savedAs("one profile written two ways is one person", [{ ...park, email: "ann@acme.com" }, { ...park, linkedinUrl: "http://linkedin.com/in/ann-park/", email: "ann@acme.com" }], ["ann@acme.com"]);
  await savedAs("  and so are two namesakes with nothing in common", [full, maya({ email: "maya@home.com", phone: "+1 212 555 0202" })], ["maya@acme.com, +1 415 555 0132", "maya@home.com, +1 212 555 0202"]);

  await finalizeIngest(ctx);
  await db.delete(contacts).where(eq(contacts.userId, USER));

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll people ingest checks passed.");
});
