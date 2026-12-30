/**
 * Searching "Priya" ranks people named Priya first; someone whose notes merely mention her
 * is dropped from a name lookup but still found by a word that only their notes contain.
 * Fixture from the 2026-09-15 audit (Hassan Ali appeared beside exact-name hits).
 *
 * The start of any word of a name finds the person, from two characters: "Don" finds every
 * Donovan and "smi" finds Smith (2026-11-27 audit, CONTACTS-4), while a fragment from the
 * middle of a word finds nobody.
 * Run: npx tsx scripts/smoke-contact-search-rank.ts
 */
import "./smoke/_env";

import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts } from "../src/db/schema";
import { hybridSearchContacts } from "../src/lib/hybrid-search";
import { contactSearchCondition, nameMatchTier, nameMatchTierSql } from "../src/lib/contact-search-rank";
import { run } from "./smoke/_env";

const U = "smoke-contact-search-rank-user";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

run(async () => {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, U));
  await db.insert(contacts).values([
    { userId: U, fullName: "Priya Raman", company: "Loom", title: "Head of Growth" },
    { userId: U, fullName: "Priyanka Das", company: "Figma" },
    { userId: U, fullName: "Hassan Ali", company: "Acme", notes: "Met through Priya at the Durham founders dinner." },
  ]);

  console.log("Tiers…");
  const tierRows = await db
    .select({ fullName: contacts.fullName, preferredName: contacts.preferredName, tier: nameMatchTierSql("Priya") })
    .from(contacts)
    .where(eq(contacts.userId, U));
  const tiers = Object.fromEntries(tierRows.map((r) => [r.fullName, Number(r.tier)]));
  check("SQL tiers: whole word 0, name prefix 1, elsewhere 3", tiers["Priya Raman"] === 0 && tiers["Priyanka Das"] === 1 && tiers["Hassan Ali"] === 3, JSON.stringify(tiers));
  check("JS tiers agree with SQL", tierRows.every((r) => nameMatchTier(r.fullName, r.preferredName, "Priya") === Number(r.tier)));
  check("a full name is a whole-word match", nameMatchTier("Priya Raman", null, "  priya   raman ") === 0);
  check("LIKE metacharacters match literally", nameMatchTier("A_B Corp", null, "a%b") === 3);

  console.log("\nPicker order (name tier, then the alphabetical sort)…");
  const picked = await db
    .select({ fullName: contacts.fullName })
    .from(contacts)
    .where(and(eq(contacts.userId, U), contactSearchCondition("Priya")))
    .orderBy(asc(nameMatchTierSql("Priya")), asc(contacts.sortKey), asc(contacts.fullName), asc(contacts.id));
  check(
    "name hits first, the mention last",
    JSON.stringify(picked.map((r) => r.fullName)) === JSON.stringify(["Priya Raman", "Priyanka Das", "Hassan Ali"]),
    JSON.stringify(picked.map((r) => r.fullName))
  );

  console.log("\nHybrid search…");
  let hits = await hybridSearchContacts(U, { query: "Priya" });
  check(
    "only the two name matches, whole word first",
    JSON.stringify(hits.map((h) => h.fullName)) === JSON.stringify(["Priya Raman", "Priyanka Das"]),
    JSON.stringify(hits.map((h) => [h.fullName, h.matchedArms]))
  );
  hits = await hybridSearchContacts(U, { query: "Durham" });
  check("a word only the notes contain still finds the person", hits.some((h) => h.fullName === "Hassan Ali"), JSON.stringify(hits.map((h) => h.fullName)));
  hits = await hybridSearchContacts(U, { query: "Loom" });
  check("a company match is kept", hits[0]?.fullName === "Priya Raman", JSON.stringify(hits.map((h) => h.fullName)));

  console.log("\nThe start of any word of a name…");
  await db.insert(contacts).values([
    { userId: U, fullName: "Maya Donovan" },
    { userId: U, fullName: "Liam Donovan" },
    { userId: U, fullName: "Nora Donovan" },
    { userId: U, fullName: "Theo Donovan" },
    { userId: U, fullName: "Don Juarez" },
    { userId: U, fullName: "Donna Reyes" },
    { userId: U, fullName: "Kai Achebe" },
    { userId: U, fullName: "Jordan Smith" },
    { userId: U, fullName: "Mary-Jane Okafor" },
    { userId: U, fullName: "Briana (Simmons) Medley" },
    { userId: U, fullName: "Dara O\u2019Malley" },
    { userId: U, fullName: "Chlo\u00e9 N\u00fa\u00f1ez" },
  ]);
  /** The list's query (one indexed arm per branch) and the single-OR form must agree. */
  const find = async (q: string) => {
    const [scoped, plain] = await Promise.all(
      [contactSearchCondition(q, U), contactSearchCondition(q)].map((condition) =>
        db
          .select({ fullName: contacts.fullName })
          .from(contacts)
          .where(and(eq(contacts.userId, U), condition))
          .orderBy(asc(nameMatchTierSql(q)), asc(contacts.fullName))
      )
    );
    const names = scoped.map((r) => r.fullName);
    check(`"${q}": both forms of the condition agree`, JSON.stringify(names) === JSON.stringify(plain.map((r) => r.fullName)), JSON.stringify([names, plain]));
    return names;
  };
  const donovans = (names: string[]) => names.filter((n) => n.endsWith(" Donovan")).length;

  let found = await find("Don");
  console.log(`      "Don" finds ${donovans(found)} of 4 Donovans (${found.length} people)`);
  check('"Don" finds all four Donovans', donovans(found) === 4, JSON.stringify(found));
  check(
    "whole word, then a full-name prefix, then a surname prefix",
    JSON.stringify(found) === JSON.stringify(["Don Juarez", "Donna Reyes", "Liam Donovan", "Maya Donovan", "Nora Donovan", "Theo Donovan"]),
    JSON.stringify(found)
  );
  found = await find("do");
  check("two characters are enough", donovans(found) === 4, JSON.stringify(found));
  found = await find("Ach");
  console.log(`      "Ach" finds ${found.length}`);
  check('"Ach" finds Kai Achebe', JSON.stringify(found) === JSON.stringify(["Kai Achebe"]), JSON.stringify(found));
  found = await find("smi");
  console.log(`      "smi" finds ${found.length}`);
  check('"smi" finds Jordan Smith', JSON.stringify(found) === JSON.stringify(["Jordan Smith"]), JSON.stringify(found));

  for (const fragment of ["ono", "che", "mit", "ez"]) {
    found = await find(fragment);
    check(`the middle of a word ("${fragment}") finds nobody`, found.length === 0, JSON.stringify(found));
  }

  found = await find("jan");
  check("a hyphenated name is found by its second part", JSON.stringify(found) === JSON.stringify(["Mary-Jane Okafor"]), JSON.stringify(found));
  found = await find("mary j");
  check("a space in the query stands for the hyphen", JSON.stringify(found) === JSON.stringify(["Mary-Jane Okafor"]), JSON.stringify(found));
  found = await find("sim");
  check("a name in parentheses is found", JSON.stringify(found) === JSON.stringify(["Briana (Simmons) Medley"]), JSON.stringify(found));
  found = await find("simmons med");
  check("and so is the name that follows it", JSON.stringify(found) === JSON.stringify(["Briana (Simmons) Medley"]), JSON.stringify(found));
  found = await find("mal");
  check("the part after an apostrophe is found", JSON.stringify(found) === JSON.stringify(["Dara O\u2019Malley"]), JSON.stringify(found));
  found = await find("o'mal");
  check("a straight apostrophe finds a curly one", JSON.stringify(found) === JSON.stringify(["Dara O\u2019Malley"]), JSON.stringify(found));
  found = await find("n\u00fa");
  check("an accented surname is found by its start", JSON.stringify(found) === JSON.stringify(["Chlo\u00e9 N\u00fa\u00f1ez"]), JSON.stringify(found));

  // Most people type names without their accents, and some address books store them that way.
  await db.insert(contacts).values([
    { userId: U, fullName: "S\u00f8ren \u0141ukasik" },
    { userId: U, fullName: "Andre Lefevre", company: "Nestl\u00e9" },
  ]);
  for (const [q, name] of [["nunez", "Chlo\u00e9 N\u00fa\u00f1ez"], ["Chloe", "Chlo\u00e9 N\u00fa\u00f1ez"], ["chloe nun", "Chlo\u00e9 N\u00fa\u00f1ez"], ["Chloe Nunes", "Chlo\u00e9 N\u00fa\u00f1ez"], ["Soren", "S\u00f8ren \u0141ukasik"], ["lukas", "S\u00f8ren \u0141ukasik"], ["Andr\u00e9 Lef\u00e8vre", "Andre Lefevre"], ["nestle", "Andre Lefevre"]]) {
    found = await find(q);
    check(`"${q}" finds ${name}`, JSON.stringify(found) === JSON.stringify([name]), JSON.stringify(found));
    const [best] = await hybridSearchContacts(U, { query: q });
    check(`and so does a full search`, best?.fullName === name, best?.fullName);
  }

  for (const wild of ["%on", "d_n", "do%", "(", "-", ".*", "don|ach", "[a-z]+", "\\"]) {
    found = await find(wild);
    check(`pattern characters are literal ("${wild}")`, found.length === 0, JSON.stringify(found));
  }

  const everyone = await db.select({ fullName: contacts.fullName, preferredName: contacts.preferredName }).from(contacts).where(eq(contacts.userId, U));
  for (const q of ["Don", "do", "jan", "jane", "sim", "simmons", "mal", "o'mal", "mary j", "n\u00fa", "nu", "nunez", "chloe", "soren", "ukasik", "ez", "%on", "(", "d"]) {
    const sqlTiers = await db
      .select({ fullName: contacts.fullName, tier: nameMatchTierSql(q) })
      .from(contacts)
      .where(eq(contacts.userId, U));
    const byName = new Map(sqlTiers.map((r) => [r.fullName, Number(r.tier)]));
    const off = everyone.filter((r) => nameMatchTier(r.fullName, r.preferredName, q) !== byName.get(r.fullName));
    check(`JS and SQL tiers agree for "${q}"`, off.length === 0, JSON.stringify(off.map((r) => [r.fullName, nameMatchTier(r.fullName, r.preferredName, q), byName.get(r.fullName)])));
  }
  check("a hyphenated part is a whole word", nameMatchTier("Mary-Jane Okafor", null, "jane") === 0);
  check("a name in parentheses is a whole word", nameMatchTier("Briana (Simmons) Medley", null, "Simmons") === 0);
  check("a surname prefix is a name match", nameMatchTier("Kai Achebe", null, "ach") === 2);
  check("the middle of a word is not", nameMatchTier("Kai Achebe", null, "che") === 3);

  await db.delete(contacts).where(eq(contacts.userId, U));
});
