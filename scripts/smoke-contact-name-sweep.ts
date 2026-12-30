/**
 * The handle-name sweep (`src/lib/contact-name-sweep.ts`) against a throwaway PGlite: renames,
 * what it stores, that it looks at a contact once, that a person's edit settles a guess, that
 * it stays inside one account, and that the model cap holds. Then the pronunciation pass: it
 * stamps every candidate, asks the model only about names a voice might get wrong (and the
 * user's own), and a rename, a merge or its undo drops a guess. The model is a stub throughout.
 */
import "./smoke/_env";

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contactMerges, contacts, userSettings } from "../src/db/schema";
import { isHandle } from "../src/lib/contact-name-guess";
import {
  NAME_SWEEP_AI_CAP,
  PRONOUNCE_AI_CAP,
  PRONOUNCE_BATCH,
  needsPronunciation,
  runNameSweep,
  usersWithNameCandidates,
  type NameSweepDeps,
} from "../src/lib/contact-name-sweep";
import { mergeContacts, unmergeContacts } from "../src/lib/contact-merge";
import { updateContactForUser } from "../src/lib/contact-writes";
import { checker } from "./smoke/check";

const t = checker();
const USER = `smoke-names-${randomUUID()}`;
const OTHER = `smoke-names-other-${randomUUID()}`;

async function main() {
  const db = await getDb();
  const add = (userId: string, fullName: string, email: string | null) =>
    db
      .insert(contacts)
      .values({ userId, fullName, email })
      .returning()
      .then((r) => r[0]!.id);

  const ids = {
    doe: await add(USER, "john.doe", "john.doe@x.com"),
    book: await add(USER, "jsmith42", "jsmith42@acme.com"),
    ai: await add(USER, "jdoe_dev", "jdoe_dev@x.com"),
    none: await add(USER, "zq9", "zq9@x.com"),
    real: await add(USER, "Priya Raman", "priya@x.com"),
    other: await add(OTHER, "john.doe", "john.doe@x.com"),
  };

  let aiCalls = 0;
  // Every name said fine: this half is about handles.
  const silent: NameSweepDeps["pronounce"] = async (_u, names) => new Map(names.map((n) => [n.id, null]));
  const deps: Partial<NameSweepDeps> = {
    pronounce: silent,
    providerIndex: async () => new Map([["jsmith42@acme.com", { first: "Jane", last: "Smithers", full: "Jane Smithers" }]]),
    askAi: async (_u, c) => {
      aiCalls++;
      return c.fullName === "jdoe_dev" ? { first: "Jordan", last: "Doe", full: "Jordan Doe" } : null;
    },
  };

  const stats = await runNameSweep(USER, { deps });
  const row = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;

  const doe = await row(ids.doe);
  t.check("john.doe → John Doe, settled", doe.fullName === "John Doe" && doe.firstName === "John" && doe.lastName === "Doe" && doe.nameGuess?.weak === false && doe.nameGuess.from === "john.doe", JSON.stringify(doe.nameGuess));
  const book = await row(ids.book);
  t.check("address book name applied", book.fullName === "Jane Smithers" && book.nameGuess?.source === "address_book" && !book.nameGuess.weak);
  const ai = await row(ids.ai);
  t.check("model guess applied, weak", ai.fullName === "Jordan Doe" && ai.nameGuess?.source === "ai" && ai.nameGuess.weak === true);
  const none = await row(ids.none);
  t.check("no guess keeps the handle, weak, source none", none.fullName === "zq9" && none.nameGuess?.source === "none" && none.nameGuess.weak === true);
  const real = await row(ids.real);
  t.check("a real name is never touched", real.fullName === "Priya Raman" && real.nameGuess === null);
  const other = await row(ids.other);
  t.check("another account's contacts are untouched", other.fullName === "john.doe" && other.nameGuess === null);
  t.check("stats add up", stats.checked === 4 && stats.renamed === 3 && stats.weak === 1 && stats.none === 1, JSON.stringify(stats));
  t.check("the model was asked only for what nothing else read", aiCalls === 2, `asked ${aiCalls}`);

  const again = await runNameSweep(USER, { deps });
  t.check("a second pass is a no-op", again.checked === 0 && aiCalls === 2, JSON.stringify(again));

  // A person (or a better source) renaming the contact settles the guess.
  await updateContactForUser(USER, ids.ai, { fullName: "Jordan Doe-Ray" }, { skipRevalidate: true, skipSummary: true, skipCloseness: true, skipEmbedding: true });
  t.check("a name edit clears weak", (await row(ids.ai)).nameGuess?.weak === false);
  await updateContactForUser(USER, ids.none, { fullName: "zq9", title: "CTO" }, { skipRevalidate: true, skipSummary: true, skipCloseness: true, skipEmbedding: true });
  t.check("saving the same name leaves the guess open", (await row(ids.none)).nameGuess?.weak === true);

  // The SQL prefilter and `isHandle` agree.
  const probe = ["a.b", "x_y", "abc123", "", "me@x.com", "Ann Lee", "Cher", "Anne-Marie"];
  const probeUser = `smoke-names-probe-${randomUUID()}`;
  for (const n of probe) await add(probeUser, n, null);
  const probeStats = await runNameSweep(probeUser, { deps: { providerIndex: async () => new Map(), askAi: async () => null, pronounce: silent } });
  t.check("SQL candidates match isHandle", probeStats.checked === probe.filter((n) => isHandle(n)).length, JSON.stringify(probeStats));

  // The model cap: more unreadable handles than calls, and the rest wait for the next pass.
  const capUser = `smoke-names-cap-${randomUUID()}`;
  for (let i = 0; i < NAME_SWEEP_AI_CAP + 5; i++) await add(capUser, `zz${i}x`, null);
  let capCalls = 0;
  const capStats = await runNameSweep(capUser, { deps: { providerIndex: async () => new Map(), askAi: async () => (capCalls++, null), pronounce: silent } });
  t.check("model calls stop at the cap", capCalls === NAME_SWEEP_AI_CAP, `called ${capCalls}`);
  t.check("the rest are left for the next pass", capStats.checked === NAME_SWEEP_AI_CAP && capStats.more, JSON.stringify(capStats));

  // ---- How Cosmo says names ----
  t.check("a hard name needs a guess", needsPronunciation("Siobhan Nguyen"));
  t.check("common English given names don't", !needsPronunciation("Mike") && !needsPronunciation("Chris Thomas") && !needsPronunciation("J. Mike"));
  t.check("a common first name with a hard surname still does", needsPronunciation("Mike Nguyen"));
  t.check("a company isn't a person's name", !needsPronunciation("Acme Corp Inc"));

  const sayUser = `smoke-names-say-${randomUUID()}`;
  await db.insert(userSettings).values({ userId: sayUser, firstName: "Jason", lastName: "Pereira" });
  const say = {
    hard: await add(sayUser, "Siobhan Nguyen", null),
    mike: await add(sayUser, "Mike", null),
    org: await add(sayUser, "Acme Corp Inc", null),
    bad: await add(sayUser, "Xochitl Zyx", null),
  };
  t.check("the user is a candidate before any pass", (await usersWithNameCandidates(1000)).includes(sayUser));
  const asked: string[][] = [];
  const guesses: Record<string, string> = {
    "Siobhan Nguyen": "ʃɪˈvɔn ˈwɪn",
    "Jason Pereira": "ˈʤeɪsən pəˈrɛrə",
    // Far longer than the name: fails say-as's cap, so it is stored as "said fine".
    "Xochitl Zyx": `${"a".repeat(200)} b`,
  };
  const pronounce: NameSweepDeps["pronounce"] = async (_u, names) => {
    asked.push(names.map((n) => n.name));
    return new Map(names.map((n) => [n.id, guesses[n.name] ?? null]));
  };
  const sayDeps = { providerIndex: async () => new Map(), askAi: async () => null, pronounce };
  const sayStats = await runNameSweep(sayUser, { deps: sayDeps });
  const hard = await row(say.hard);
  t.check("a hard name gets its IPA, stamped with the name", hard.namePronunciation?.ipa === "ʃɪˈvɔn ˈwɪn" && hard.namePronunciation.name === "Siobhan Nguyen", JSON.stringify(hard.namePronunciation));
  t.check("a common name is stamped 'said fine'", (await row(say.mike)).namePronunciation?.ipa === null);
  t.check("so is a company name", (await row(say.org)).namePronunciation?.ipa === null);
  t.check("a guess over the cap is stored as 'said fine'", (await row(say.bad)).namePronunciation?.ipa === null);
  t.check("one model call, only for the user and the names a voice might miss",
    asked.length === 1 && asked[0][0] === "Jason Pereira" && asked[0].length === 3 && !asked[0].includes("Mike"), JSON.stringify(asked));
  const [mine] = await db.select({ career: userSettings.careerProfile }).from(userSettings).where(eq(userSettings.userId, sayUser));
  t.check("the user's own guess is kept on their profile", mine.career?.namePronunciation?.ipa === "ˈʤeɪsən pəˈrɛrə");
  t.check("every candidate stamped", sayStats.pronounced === 4, JSON.stringify(sayStats));
  t.check("the user has nothing left to look at", !(await usersWithNameCandidates(1000)).includes(sayUser));
  const sayAgain = await runNameSweep(sayUser, { deps: sayDeps });
  t.check("a second pass asks nothing", asked.length === 1 && sayAgain.pronounced === 0, JSON.stringify(sayAgain));

  const quiet = { skipRevalidate: true, skipSummary: true, skipCloseness: true, skipEmbedding: true };
  await updateContactForUser(sayUser, say.hard, { fullName: "Siobhan Nguyen", title: "CTO" }, quiet);
  t.check("saving the same name keeps the guess", (await row(say.hard)).namePronunciation?.ipa === "ʃɪˈvɔn ˈwɪn");
  await updateContactForUser(sayUser, say.hard, { fullName: "Siobhan Nguyen-Ray" }, quiet);
  t.check("a rename drops the guess", (await row(say.hard)).namePronunciation === null);
  await runNameSweep(sayUser, { deps: sayDeps });
  t.check("and the next pass guesses the new name", (await row(say.hard)).namePronunciation?.name === "Siobhan Nguyen-Ray" && asked.length === 2);

  // A merge that gives the survivor the other contact's name brings that name's guess along;
  // undo puts the survivor's own name back without a guess for it.
  const handle = await add(sayUser, "snguyen42", null);
  await db.update(contacts).set({ namePronunciation: { name: "snguyen42", ipa: null, at: new Date().toISOString() } }).where(eq(contacts.id, handle));
  await mergeContacts(sayUser, handle, say.hard, { reason: "smoke" });
  const merged = await row(handle);
  t.check("a merge carries the taken name's guess", merged.fullName === "Siobhan Nguyen-Ray" && merged.namePronunciation?.name === "Siobhan Nguyen-Ray", JSON.stringify(merged.namePronunciation));
  const [m] = await db.select({ id: contactMerges.id }).from(contactMerges).where(and(eq(contactMerges.userId, sayUser), eq(contactMerges.winnerContactId, handle)));
  await unmergeContacts(sayUser, m!.id);
  const undone = await row(handle);
  t.check("undo drops it with the name", undone.fullName === "snguyen42" && undone.namePronunciation === null, JSON.stringify(undone.namePronunciation));

  // The cap: four calls of 25 per pass, the rest wait.
  const capSay = `smoke-names-saycap-${randomUUID()}`;
  const tag = (i: number) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26));
  for (let i = 0; i < PRONOUNCE_AI_CAP * PRONOUNCE_BATCH + 5; i++) await add(capSay, `Xiomara Ng${tag(i)}`, null);
  let sayCalls = 0;
  const capSayStats = await runNameSweep(capSay, { deps: { ...sayDeps, pronounce: async (u, n) => (sayCalls++, silent(u, n)) } });
  t.check("pronunciation calls stop at the cap", sayCalls === PRONOUNCE_AI_CAP && capSayStats.more, `called ${sayCalls}`);
  // No AI at all: nothing is stamped "said fine" by mistake.
  const noAi = `smoke-names-sayoff-${randomUUID()}`;
  const off = await add(noAi, "Siobhan Nguyen", null);
  await runNameSweep(noAi, { deps: { ...sayDeps, pronounce: async () => null } });
  t.check("a failed call leaves the name for a later pass", (await row(off)).namePronunciation === null);

  await db.delete(userSettings).where(eq(userSettings.userId, sayUser));
  for (const u of [USER, OTHER, probeUser, capUser, sayUser, capSay, noAi]) await db.delete(contacts).where(eq(contacts.userId, u));
  t.done("contact name sweep smoke tests");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
