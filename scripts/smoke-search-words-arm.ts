/**
 * The people search's word statement, against a local PGlite database: who it finds, how well
 * and where each word matched, how much each word weighs, and that nothing typed into the box
 * or belonging to another account can bend it.
 *
 * Run: npx tsx scripts/run-smoke.ts --only smoke-search-words-arm
 */
import "./smoke/_env";

import { mock } from "node:test";
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { contactExperiences, contactTags, contacts, tags } from "../src/db/schema";
import { normalizeCompanyKey } from "../src/lib/company-name";
import { contactChanges, forgetContactCount, rememberContactCount } from "../src/lib/contact-count-memo";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { goalMatcher, LOOKS_ALIKE, ONLY_LOOKS_ALIKE, type PersonText } from "../src/lib/search-fit";
import { parseSearchRequest, type RequestWord } from "../src/lib/search-request";
import { NEEDS, partOfOtherJobs, SOMEBODY_ELSES_JOB } from "../src/lib/search-vocabulary";
import { fitsCloserLook, wordsArm, type WordHit } from "../src/lib/search-words-arm";
import { run } from "./smoke/_env";
import { checker } from "./smoke/check";
import { fakeUserId } from "./smoke/factories";

const t = checker();

type Job = { at: string; current?: boolean; left?: number };
type Person = Partial<typeof contacts.$inferInsert> & { tags?: string[]; jobs?: Job[] };

async function add(userId: string, fullName: string, { tags: names = [], jobs = [], ...rest }: Person = {}): Promise<string> {
  const db = await getDb();
  const [person] = await db.insert(contacts).values({ userId, fullName, ...rest }).returning();
  for (const name of names) await tagWith(await newTag(userId, name), person.id);
  for (const job of jobs) await addJob(userId, person.id, job);
  return person.id;
}

async function newTag(userId: string, name: string): Promise<string> {
  const [tag] = await (await getDb()).insert(tags).values({ userId, name }).returning();
  return tag.id;
}

async function tagWith(tagId: string, contactId: string) {
  await (await getDb()).insert(contactTags).values({ contactId, tagId });
}

async function tagEveryone(tagId: string, userId: string) {
  await (await getDb()).execute(sql`
    insert into contact_tags (contact_id, tag_id) select id, ${tagId} from contacts where user_id = ${userId}`);
}

async function addJob(userId: string, contactId: string, { at, current = false, left }: Job) {
  await (await getDb()).insert(contactExperiences).values({
    userId, contactId, kind: "role", organization: at, organizationNormalized: normalizeCompanyKey(at),
    isCurrent: current, endYear: left ?? null, source: "extension",
  });
}

type Trait = "company" | "title" | "school" | "industry" | "location" | "notes";

/** By default 450 people at once: more than the statement looks at closely. */
async function addCrowd(userId: string, traits: Partial<Record<Trait, string>>, size = 450) {
  const { company = null, title = null, school = null, industry = null, location = null, notes = null } = traits;
  await (await getDb()).execute(sql`
    insert into contacts (user_id, full_name, company, title, school, industry, location, notes)
    select ${userId}, 'Crowd ' || g, ${company}::text, ${title}::text, ${school}::text, ${industry}::text, ${location}::text, ${notes}::text
    from generate_series(1, ${sql.raw(String(size))}) g`);
}

let lastIds = 0;
/** Sorts after every random id, so nobody given one is kept by the luck of the id. */
const lastId = () => `ffffffff-ffff-4fff-bfff-fffffffff${(++lastIds).toString(16).padStart(3, "0")}`;

type Options = Partial<Parameters<typeof wordsArm>[2]>;
const once = (userId: string, query: string, options: Options = {}) =>
  wordsArm(userId, parseSearchRequest(query), { filter: null, credited: [], expansionTerms: [], ...options });

/** How many searches were asked both ways, and those whose answers differed. */
const bothWays = { asked: 0, differing: [] as string[] };

/**
 * In two passes, and where few enough people are there also in one, which has to say the same.
 * Whoever was added since the last search counts, so nothing is remembered from it.
 */
async function search(userId: string, query: string, options: Options = {}) {
  forgetContactCount();
  const result = await once(userId, query, options);
  const [{ people }] = rowsOf<{ people: number }>(
    await (await getDb()).execute(sql`select count(*)::int as people from contacts where user_id = ${userId}`)
  );
  rememberContactCount(userId, people, contactChanges());
  if (fitsCloserLook(userId)) {
    bothWays.asked++;
    const inOne = await once(userId, query, { ...options, everyone: { names: null } });
    if (!same(inOne, result)) bothWays.differing.push(`"${query.slice(0, 40)}": ${show(inOne)} for ${show(result)}`);
  }
  return result;
}

const ids = (result: { hits: WordHit[] }) => result.hits.map((hit) => hit.id);
const hitOf = (result: { hits: WordHit[] }, id: string) => result.hits.find((hit) => hit.id === id);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const show = (value: unknown) => JSON.stringify(value)?.slice(0, 300) ?? "nothing";

function placed(label: string, result: { hits: WordHit[] }, id: string, places: number[]) {
  const hit = hitOf(result, id);
  t.check(label, same(hit?.places, places), `places ${show(hit?.places)}`);
}

async function whereItMatched() {
  const U = fakeUserId("places");
  const notes = await add(U, "Ann Notes", { notes: "Grew up in Sterling." });
  const location = await add(U, "Ben Place", { location: "Sterling" });
  const past = await add(U, "Cat Past", { jobs: [{ at: "Sterling Group", left: 2019 }] });
  const company = await add(U, "Dan Firm", { company: "Sterling" });
  const name = await add(U, "Eve Sterling");

  const sterling = await search(U, "sterling");
  t.check("name, then company, then location, then past job, then notes",
    same(ids(sterling), [name, company, location, past, notes]), show(sterling.hits.map((h) => h.places)));
  t.check("each of them has its own place", same(sterling.hits.map((h) => h.places[0]), [1, 0.97, 0.9, 0.85, 0.7]));
  t.check("a text match is not a history match", hitOf(sterling, name)?.viaText === true && hitOf(sterling, name)?.viaHistory === false);

  const tagged = await add(U, "Fay Tagged", { tags: ["investor"] });
  const title = await add(U, "Gus Title", { title: "Investor" });
  const vc = await add(U, "Hal Partner", { title: "Venture Capital Partner" });
  const vcTag = await add(U, "Ida Slash", { tags: ["VC/Angel"] });
  const longTag = await add(U, "Jon Long", { tags: ["Venture Capital"] });
  const investors = await search(U, "investors");
  placed("a tag-only match is found", investors, tagged, [0.97]);
  t.check("a tag counts as text", hitOf(investors, tagged)?.viaText === true && hitOf(investors, tagged)?.viaHistory === false);
  placed("\"investors\" finds an Investor", investors, title, [0.9]);
  const vcs = await search(U, "VCs");
  placed("\"VCs\" finds a Venture Capital Partner", vcs, vc, [0.85]);
  placed("a tag holds the word beside a slash", vcs, vcTag, [0.97]);
  placed("a tag matches a short form as one", vcs, longTag, [0.85]);

  const current = await add(U, "Kay Now", { jobs: [{ at: "Corvid Labs", current: true }] });
  const left = await add(U, "Lee Then", { jobs: [{ at: "Corvid Labs, Inc.", left: 2019 }] });
  const back = await add(U, "Mia Back", { jobs: [{ at: "Corvid", left: 2015 }, { at: "Corvid Labs", current: true }] });
  const corvid = await search(U, "corvid");
  placed("a current job", corvid, current, [0.97]);
  placed("a past job", corvid, left, [0.85]);
  placed("someone who came back counts as current", corvid, back, [0.97]);
  t.check("the history of all three is reported", same(
    [current, left, back].map((id) => hitOf(corvid, id)).map((h) => [h?.viaText, h?.viaHistory, h?.current, h?.leftIn]),
    [[false, true, true, null], [false, true, false, 2019], [false, true, true, null]]));

  await add(U, "Ned Ventures", { company: "Startup Ventures", tags: ["startup"] });
  await add(U, "Oli Artisan", { jobs: [{ at: "Artisan Labs", current: true }] });
  const art = await add(U, "Pam House", { jobs: [{ at: "Art House", current: true }] });
  const arts = await add(U, "Quy Arts", { jobs: [{ at: "Museum of Arts", current: true }] });
  const artHits = await search(U, "art");
  t.check("\"art\" finds Art House and Museum of Arts, not Startup Ventures or Artisan Labs",
    same(ids(artHits).sort(), [art, arts].sort()), show(artHits.hits));

  const both = await add(U, "Rae Both", { tags: ["robotics"], notes: "Talks about robotics." });
  const field = await add(U, "Sam Field", { industry: "Robotic surgery" });
  const mention = await add(U, "Tia Mention", { notes: "Built a robotic arm." });
  const robotics = await search(U, "robotics");
  placed("a word in both a tag and the notes takes the tag's place", robotics, both, [0.97]);
  placed("another form of the word, in the industry", robotics, field, [0.81]);
  placed("another form of the word, in the notes", robotics, mention, [0.6]);

  const att = await add(U, "Uma Phone", { jobs: [{ at: "AT&T", current: true }] });
  await add(U, "Vic Boat", { jobs: [{ at: "Boat T", current: true }] });
  await add(U, "Wes Acme", { jobs: [{ at: "Acme Inc", current: true }] });
  t.check("\"AT&T\" finds the company and nothing that ends like it", same(ids(await search(U, "AT&T")), [att]));
  t.check("\"Inc\" matches no company", (await search(U, "Widgets Inc")).hits.length === 0);

  // Companies are stored without the accented letters: "ber", "l or al", "m ller".
  const uber = await add(U, "Xan Ride", { jobs: [{ at: "Über", current: true }] });
  const loreal = await add(U, "Yve Beauty", { jobs: [{ at: "L'Oréal", current: true }] });
  const muller = await add(U, "Zed Dairy", { jobs: [{ at: "Müller Group", current: true }] });
  await add(U, "Abe Campus", { jobs: [{ at: "Berkeley", current: true }] });
  const accented = await search(U, "Über");
  t.check("\"Über\" finds Über and not Berkeley", same(ids(accented), [uber]), show(accented.hits));
  t.check("\"L'Oréal\" finds L'Oréal", same(ids(await search(U, "L'Oréal")), [loreal]));
  t.check("\"Müller\" finds Müller, though its ending is cut", same(ids(await search(U, "Müller")), [muller]));
  t.check("the one letter left of \"tó\" or \"été\" does not find AT&T",
    [...ids(await search(U, "tó")), ...ids(await search(U, "été"))].length === 0);
}

/** A word like "at" or "near" changes what each place is worth for the one word it is said of. */
async function whatWasSaidOfAWord() {
  const U = fakeUserId("cues");
  const name = await add(U, "Ann Lincoln");
  const firm = await add(U, "Ben Firm", { company: "Lincoln" });
  const place = await add(U, "Cat Place", { location: "Lincoln" });
  const tag = await add(U, "Dan Tag", { tags: ["lincoln"] });
  const now = await add(U, "Eve Now", { jobs: [{ at: "Lincoln Labs", current: true }] });
  const past = await add(U, "Fay Past", { jobs: [{ at: "Lincoln Labs", left: 2019 }] });
  const notes = await add(U, "Gus Notes", { notes: "Talked about Lincoln." });
  const everyone = [name, firm, place, tag, now, past, notes];

  const rows: [query: string, places: number[]][] = [
    ["lincoln", [1, 0.97, 0.9, 0.97, 0.97, 0.85, 0.7]],
    ["anyone at Lincoln", [0.6, 1, 0.9, 0.97, 1, 0.85, 0.7]],
    ["anyone in Lincoln", [0.6, 0.97, 1, 0.97, 0.97, 0.85, 0.7]],
    ["anyone near Lincoln", [0.6, 0.7, 1, 0.97, 0.7, 0.7, 0.7]],
    ["used to work at Lincoln", [0.6, 0.7, 0.7, 0.9, 0.7, 1, 0.7]],
    ["Lincoln alumni", [0.6, 0.97, 0.7, 0.97, 0.97, 1, 0.7]],
    // After a name it may be anything but where someone is today, and is worth as much as with no small word.
    // A name there is a guess: worth more than a mention, and less than what was asked for.
    ["ex-Quill Lincoln", [0.825, 0.7, 0.9, 0.97, 0.7, 1, 0.7]],
    ["who works at Quill Lincoln", [0.825, 1, 0.9, 0.97, 1, 0.85, 0.7]],
    ["anyone based in Boston, Lincoln", [0.825, 0.97, 1, 0.97, 0.97, 0.85, 0.7]],
    // And where it can be no name, it counts as none.
    ["who was from Lincoln before?", [0.6, 0.7, 0.9, 0.97, 0.7, 1, 0.7]],
    // After "or" it is another they left, as the first is.
    ["who left Quill or Lincoln", [0.6, 0.7, 0.7, 0.9, 0.7, 1, 0.7]],
    // And either a town or an employer.
    ["who moved to Lincoln", [0.6, 0.97, 1, 0.97, 0.97, 0.85, 0.7]],
  ];
  for (const [query, places] of rows) {
    const result = await search(U, query);
    const at = parseSearchRequest(query).words.findIndex((word) => word.text === "lincoln");
    const got = everyone.map((id) => hitOf(result, id)?.places[at]);
    t.check(`"${query}" finds all seven, each worth what it should be`, same(got, places), show(got));
    t.check("  best first", result.hits.every((h, i) => i === 0 || h.places[at] <= result.hits[i - 1].places[at]), show(result.hits.map((h) => h.places[at])));
  }

  // Where someone lives says little about a name the place is only part of, and still finds them.
  const college = fakeUserId("cue_in_name");
  const studied = await add(college, "Kim Studied", { school: "Boston College" });
  const lives = await add(college, "Lou Lives", { school: "Quill College", location: "Boston" });
  const alumni = await search(college, "Boston College alumni");
  placed("a place in the name of a school is worth most as the school", alumni, studied, [0.97, 0.97, 0]);
  placed("  and less as where someone lives", alumni, lives, [0.7, 0.97, 0]);

  // "Alumni" is looked for as well, in any form of it, for the little a small word is worth.
  const school = fakeUserId("cue_alumni");
  const alum = await add(school, "Alum", { notes: "Michigan alum." });
  const resident = await add(school, "Resident", { location: "Troy, Michigan" });
  const nearby = await add(school, "Nearby", { location: "Detroit" });
  const michigan = await search(school, "Michigan alumni");
  placed("a note that says \"alum\" has both words of \"Michigan alumni\"", michigan, alum, [0.7, 0.6]);
  placed("  and who lives there the one, as a mention", michigan, resident, [0.7, 0]);
  t.check("  and nobody is an alum of a state for living in one of its towns", !hitOf(michigan, nearby), show(ids(michigan)));

  const sales = fakeUserId("cue_field");
  const title = await add(sales, "Hal Title", { title: "Sales Director" });
  const field = await add(sales, "Ida Field", { industry: "sales" });
  const inSales = await search(sales, "people in sales");
  placed("\"in\" costs a title nothing", inSales, title, [0.97]);
  placed("nor an industry", inSales, field, [1]);

  // Only the word it is said of.
  const both = fakeUserId("cue_one_word");
  const jordan = await add(both, "Jordan Quill", { company: "Harper" });
  placed("\"at\" leaves the other words alone", await search(both, "Jordan at Harper"), jordan, [1, 1]);

  // A company and a title have the same label, and only one of them is where they are today.
  const titled = fakeUserId("cue_titled");
  const lead = await add(titled, "Lead", { title: "Lincoln lead" });
  const inBoth = await add(titled, "Both", { title: "Lincoln lead", company: "Lincoln" });
  const formerQuill = await search(titled, "ex-Quill Lincoln");
  placed("after a name a title counts in full", formerQuill, lead, [0, 0, 0.97]);
  placed("and also for someone at a company of that name", formerQuill, inBoth, [0, 0, 0.97]);

  // "Joined" is about where they went.
  const moved = fakeUserId("cue_joined");
  const joined = await add(moved, "Moe Joined", { jobs: [{ at: "Harper", left: 2019 }, { at: "Quill", current: true }] });
  await add(moved, "Ned Left", { closeness: 90, jobs: [{ at: "Harper", left: 2019 }, { at: "Quill", left: 2021 }] });
  t.check("\"who left Harper and joined Quill\" finds who is there now first",
    ids(await search(moved, "who left Harper and joined Quill"))[0] === joined);

  // The first cut has to rank the same way, or a crowd keeps out whoever was asked for.
  const crowd = fakeUserId("cue_crowd");
  await addCrowd(crowd, { company: "Lincoln Insurance" });
  const local = await add(crowd, "Local", { id: lastId(), location: "Lincoln" });
  const former = await add(crowd, "Former", { id: lastId(), jobs: [{ at: "Lincoln Insurance", left: 2019 }] });
  t.check("the one in Lincoln leads 450 at Lincoln Insurance", ids(await search(crowd, "who is in Lincoln"))[0] === local);
  t.check("the same for \"near\"", ids(await search(crowd, "anyone near Lincoln"))[0] === local);
  t.check("the one who left leads 450 who are there", ids(await search(crowd, "who used to work at Lincoln"))[0] === former);
  t.check("the same for alumni", ids(await search(crowd, "Lincoln alumni"))[0] === former);
  t.check("and after another name", ids(await search(crowd, "ex-Quill Lincoln"))[0] === former);
  const settled = fakeUserId("cue_settled");
  await addCrowd(settled, { location: "Lincoln" });
  const gone = await add(settled, "Gone", { id: lastId(), notes: "Left Lincoln in 2019." });
  t.check("the one whose notes say it leads 450 who live there", ids(await search(settled, "who left Lincoln"))[0] === gone);
  const namesakes = fakeUserId("cue_namesakes");
  await (await getDb()).execute(sql`
    insert into contacts (user_id, full_name) select ${namesakes}, 'Lincoln ' || g from generate_series(1, 450) g`);
  const employee = await add(namesakes, "Employee", { id: lastId(), company: "Lincoln" });
  t.check("the one at Lincoln leads 450 people of that name", ids(await search(namesakes, "who works at Lincoln"))[0] === employee);
}

/** "Someone with a background in tax": "background" finds nobody, and settles who comes first. */
async function lightWords() {
  const U = fakeUserId("light");
  const both = await add(U, "Ann Both", { title: "Tax background checks", closeness: 1 });
  const tax = await add(U, "Ben Tax", { title: "Tax adviser", closeness: 90 });
  await add(U, "Cat Background", { title: "Background actor", tags: ["background"], jobs: [{ at: "Background Labs", current: true }] });
  await add(U, "Dan Taxi", { jobs: [{ at: "Taxi Background", current: true }] });
  const found = await search(U, "someone with a background in tax");
  t.check("a light word finds nobody by itself, in text, a tag or a job", same(ids(found), [both, tax]), show(found.hits));
  t.check("and weighs much less than another", found.weights[0] > 0 && found.weights[0] <= found.weights[1] / 4, show(found.weights));
  const alone = await search(U, "who has a background?");
  t.check("with nothing else to look for it counts in full", alone.hits.length === 3 && alone.weights[0] >= 0.5, show(alone));

  // However many there are, they come to less than one word that means something.
  const many = await search(U, "actually maybe just good people doing something with more background in tax");
  const light = many.weights.slice(0, -1);
  t.check("many light words together weigh less than one other", light.length > 4 && light.reduce((a, b) => a + b, 0) < many.weights.at(-1)!, show(many.weights));

  const crowd = fakeUserId("light_crowd");
  await addCrowd(crowd, { title: "Tax adviser" });
  const last = await add(crowd, "Last", { id: lastId(), title: "Tax background checks" });
  t.check("someone with both leads 450 with one", ids(await search(crowd, "someone with a background in tax"))[0] === last);

  // Wherever each of the two stands, and also where a filter has already answered the other.
  const everywhere: [where: string, person: Person][] = [
    ["text", { title: "Tax adviser" }], ["a tag", { tags: ["tax"] }], ["a job", { jobs: [{ at: "Tax Labs", left: 2019 }] }],
  ];
  const lightIn: Person[] = [{ notes: "Has a background." }, { tags: ["background"] }, { jobs: [{ at: "Background Labs", current: true }] }];
  for (const [n, [where, person]] of everywhere.entries()) {
    const U = fakeUserId(`light_apart_${n}`);
    await addCrowd(U, person.title ? { title: person.title } : {});
    if (person.tags) await tagEveryone(await newTag(U, "tax"), U);
    if (person.jobs) await (await getDb()).execute(sql`
      insert into contact_experiences (id, user_id, contact_id, kind, organization, organization_normalized, is_current, end_year, source)
      select gen_random_uuid(), ${U}, id, 'role', 'Tax Labs', 'tax labs', false, 2019, 'extension' from contacts where user_id = ${U}`);
    const both = [];
    for (const [i, light] of lightIn.entries()) both.push(await add(U, `Both ${i}`, {
      ...person, ...light, id: lastId(),
      tags: [...(person.tags ?? []), ...(light.tags ?? [])], jobs: [...(person.jobs ?? []), ...(light.jobs ?? [])],
    }));
    const query = "someone with a background in tax";
    const options: [how: string, options: Options][] = [["", {}], [", with a filter for it", { filter: sql`contacts.user_id = ${U}`, credited: [1] }]];
    for (const [how, option] of options) {
      const got = ids(await search(U, query, option)).slice(0, 3).sort();
      t.check(`"tax" in ${where}${how}: those with "background" in a note, a tag or a job lead 450 without`, same(got, [...both].sort()), show(got));
    }
  }
}

/**
 * More people than get a closer look, all found by another way of saying the word, and one who is
 * tagged with the word itself. The tag is worth more, whatever was said of the word.
 */
async function tagsInACrowd() {
  const nyu = { school: "New York University" };
  const rows: [cue: string, query: string, tag: string, crowd: Partial<Record<Trait, string>>][] = [
    ["near", "anyone in Texas", "texas", { location: "Austin" }],
    ["in", "people in HR", "hr", { industry: "human resources" }],
    ["org", "anyone at NYU", "nyu", nyu],
    ["alum", "NYU alumni", "nyu", nyu],
    ["past", "who used to be at NYU", "nyu", nyu],
    ["past", "who used to be at NYU", "nyu", { industry: "new york university" }],
    ["none", "nyu", "nyu", nyu],
  ];
  for (const [i, [cue, query, tag, fields]] of rows.entries()) {
    const U = fakeUserId(`tag_crowd_${i}`);
    await addCrowd(U, fields);
    const tagged = await add(U, "Tagged", { id: lastId(), tags: [tag] });
    const found = await search(U, query);
    t.check(`"${query}" (${cue}) finds the one tagged ${tag} before 450 found by ${Object.keys(fields)[0]}`,
      ids(found)[0] === tagged, `${ids(found).indexOf(tagged) + 1 || "not found"} of ${found.hits.length}`);
  }
  // The same for a title, where "in" makes the most of an industry.
  const titles = fakeUserId("title_crowd");
  await addCrowd(titles, { industry: "human resources" });
  const title = await add(titles, "Title", { id: lastId(), title: "HR lead" });
  t.check("\"people in HR\" finds the title HR before 450 in human resources", ids(await search(titles, "people in HR"))[0] === title);
}

/**
 * "Founders" finds who founded something, though what is left of the word would find a foundation.
 * Of a few words whatever starts alike is found too: a contract manager for "contractors".
 */
async function formsOfAWord() {
  const U = fakeUserId("endings");
  const rows: [query: string, name: string, person: Person][] = [
    ["founders", "Ann Title", { title: "Founding Partner" }],
    ["founders", "Ben Notes", { notes: "Founded Quill in 2019." }],
    ["who works in trading", "Cat Trader", { title: "Commodities Trader" }],
    ["counselors", "Dan School", { title: "Head of School Counseling" }],
    ["singers", "Eve Sings", { notes: "Loves singing." }],
    ["sales", "Fay Sells", { notes: "Leads twelve salespeople." }],
    ["authors", "Gus Wrote", { notes: "Authored two books." }],
    ["reporters", "Mia Crime", { title: "Crime Reporter" }],
    ["contractors", "Ned Roof", { title: "Roofing Contractor" }],
    ["directors", "Oda Film", { title: "Film Director" }],
    ["housing", "Pia Home", { notes: "Works on affordable housing." }],
    ["Job Corps", "Wyn Left", { jobs: [{ at: "Job Corps", left: 2019 }] }],
    ["foxes", "Xan Den", { jobs: [{ at: "Foxes Den", left: 2019 }] }],
  ];
  for (const [, name, person] of rows) await add(U, name, person);
  for (const [name, person] of [
    ["Hal Fund", { company: "Harbor Foundation" }], ["Ida Custom", { title: "Traditional dancer" }],
    ["Jon Singapore", { location: "Singapore" }], ["Kay Force", { company: "Salesforce" }], ["Lee Power", { company: "Port Authority" }],
    ["Quy Best", { title: "Best-selling Painter" }], ["Ray Shows", { title: "Trade Marketing Manager" }], ["Sol Deals", { title: "Contract Manager" }],
    ["Tia Counts", { title: "Financial Reporting Analyst", notes: "Reported to the owner." }], ["Una House", { title: "In-house Tax Adviser" }],
    ["Vic Self", { notes: "A self-directed learner with a sense of direction." }],
  ] as [string, Person][]) await add(U, name, person);
  const alike: Record<string, string[]> = {
    "who works in trading": ["Ida Custom", "Ray Shows"], sales: ["Kay Force"], authors: ["Lee Power"], reporters: ["Tia Counts"],
    contractors: ["Sol Deals"], directors: ["Vic Self"], housing: ["Una House"],
  };
  for (const query of new Set(rows.map(([query]) => query))) {
    const meant = [...rows.filter(([asked]) => asked === query).map(([, name]) => name), ...(alike[query] ?? [])];
    const found = (await search(U, query)).hits.map((h) => h.fullName);
    t.check(`"${query}" finds whoever does it${alike[query] ? " or something alike" : ""}, and nobody else`, same([...found].sort(), meant.sort()), show(found));
  }
}

/**
 * Salesforce only starts like "sales". Whoever has such a word is found for the least there is,
 * wherever it stands and whatever is said of the word, and it is no job they have or had. Beside
 * another word that they do have it is worth something, and still less than a mention.
 */
async function whatStartsAlike() {
  const U = fakeUserId("alike");
  const alike = await Promise.all([
    add(U, "Ann Title", { title: "Salesforce Administrator" }),
    add(U, "Ben Town", { location: "Salem, Oregon" }),
    add(U, "Omar Saleh"),
    add(U, "Cat Tag", { tags: ["salesforce"] }),
    add(U, "Dan Now", { jobs: [{ at: "Quill", left: 2019 }, { at: "Salesforce", current: true }] }),
    add(U, "Eve Gone", { jobs: [{ at: "Quill", left: 2019 }, { at: "Salesforce", left: 2021 }] }),
  ]);
  const real = await Promise.all([
    add(U, "Fay Notes", { notes: "Left sales to teach.", jobs: [{ at: "Quill", left: 2019 }] }),
    add(U, "Gus Form", { notes: "Leads twelve saleswomen.", jobs: [{ at: "Quill", left: 2019 }] }),
  ]);
  for (const query of ["sales", "people in sales", "former sales people", "who left sales", "sales alumni", "ex-Quill sales people"]) {
    const found = await search(U, query);
    const word = parseSearchRequest(query).words.findIndex(({ text }) => text === "sales");
    const worth = (id: string) => hitOf(found, id)?.places[word];
    // Two of them were at Quill, which nobody asks for in the other requests.
    const least = alike.map((_, i) => (query.includes("Quill") && i >= 4 ? LOOKS_ALIKE : ONLY_LOOKS_ALIKE));
    t.check(`"${query}": what only starts like the word is found, for the least there is`,
      same(alike.map(worth), least), show(alike.map(worth)));
    t.check(`"${query}": the word and a form of it in the notes are worth more`,
      real.every((id) => (worth(id) ?? 0) >= 0.6), show(real.map(worth)));
  }
  const sales = await search(U, "who left sales");
  const history = alike.slice(4).map((id) => hitOf(sales, id)).map((h) => [h?.viaText, h?.viaHistory, h?.current, h?.leftIn]);
  t.check("an employer that starts like the word is in their history, and no job they have or left",
    same(history, [[false, true, false, null], [false, true, false, null]]), show(history));
  t.check("and a title or a tag that does is in their text", alike.slice(0, 4).every((id) => hitOf(sales, id)?.viaText && !hitOf(sales, id)?.viaHistory));

  // A form of the word in an employer's name is a mention of it, whether they are there or not
  // and whatever is said of the word. The word itself names the employer.
  const there = await add(U, "Hal There", { jobs: [{ at: "Salesmen United", current: true }] });
  const gone = await add(U, "Ida Gone", { jobs: [{ at: "Salesmen United", left: 2020 }] });
  const itself = await add(U, "Jo Itself", { jobs: [{ at: "Sales Partners", left: 2020 }] });
  for (const [query, worth] of [["sales", 0.85], ["who left sales", 1], ["former sales people", 1]] as const) {
    const forms = await search(U, query);
    const word = parseSearchRequest(query).words.findIndex(({ text }) => text === "sales");
    const got = [there, gone, itself].map((id) => hitOf(forms, id)?.places[word]);
    t.check(`"${query}": a form of the word in an employer's name is a mention, and the word itself a job`, same(got, [0.6, 0.6, worth]), show(got));
    t.check("  found through their history, and no job they have or left", same(
      [there, gone, itself].map((id) => hitOf(forms, id)).map((h) => [h?.viaText, h?.viaHistory, h?.current, h?.leftIn]),
      [[false, true, false, null], [false, true, false, null], [false, true, false, 2020]]));
  }

  // Before the closer look as well, or a crowd of them would keep the others out of it.
  const crowds: [by: string, traits: Partial<Record<Trait, string>>, then?: (userId: string) => Promise<unknown>][] = [
    ["title", { title: "Salesforce Administrator" }],
    ["tag", { title: "Clerk" }, async (userId) => tagEveryone(await newTag(userId, "salesforce"), userId)],
    ["employer", { title: "Clerk" }, async (userId) => (await getDb()).execute(sql`
      insert into contact_experiences (user_id, contact_id, kind, organization, organization_normalized, is_current, source)
      select ${userId}, id, 'role', 'Salesforce', 'salesforce', true, 'extension' from contacts where user_id = ${userId}`)],
  ];
  for (const [by, traits, then] of crowds) {
    const C = fakeUserId(`alike_crowd_${by}`);
    await addCrowd(C, traits);
    await then?.(C);
    const notes = await add(C, "Notes", { id: lastId(), notes: "Left sales to teach." });
    for (const query of ["sales", "who left sales"]) {
      const found = await search(C, query);
      t.check(`"${query}" finds the one whose notes say it before 450 with ${by === "employer" ? "an" : "a"} ${by} that starts alike`,
        ids(found)[0] === notes && found.hits.length === 200, `${ids(found).indexOf(notes) + 1 || "not found"} of ${found.hits.length}`);
    }
  }
  const C = fakeUserId("alike_beside_crowd");
  await addCrowd(C, { title: "Art Teacher" });
  const directs = await add(C, "Art Direction", { id: lastId(), title: "VP, Art Direction" });
  t.check("and beside another word it is found before 450 who have only that word", ids(await search(C, "art directors"))[0] === directs);
}

/** "Lawyer" finds an attorney, and "Texas" someone in Austin. */
async function otherWaysOfSayingIt() {
  const U = fakeUserId("other_forms");
  const baker = await add(U, "Sam Baker", { title: "Welder" });
  const bakes = await add(U, "Ann Reed", { title: "Baker at the corner" });
  const pastry = await search(U, "a pastry chef");
  placed("another form counts in a title", pastry, bakes, [0.85, 0.85]);
  t.check("and never in a name", !hitOf(pastry, baker), show(ids(pastry)));
  t.check("the word itself still finds the name", ids(await search(U, "baker"))[0] === baker);

  const industry = await add(U, "Ben Reed", { industry: "legal" });
  const notes = await add(U, "Cat Reed", { notes: "Studied for the attorney exam." });
  const lawyers = await search(U, "lawyers");
  placed("in an industry it counts as in a title", lawyers, industry, [0.85]);
  placed("in the notes for the least", lawyers, notes, [0.6]);

  // What recruiters hire for is no job of theirs.
  const stack = await add(U, "Gus Reed", { title: "Full Stack Engineer" });
  const founder = await add(U, "Hal Reed", { title: "Founder", notes: "Looking to hire a backend engineer." });
  await add(U, "Ida Reed", { title: "Recruiter, Backend & Infra" });
  const engineers = await search(U, "software engineers");
  t.check("\"software engineers\" finds an engineer before whoever hires one, and no recruiter for backend",
    same(ids(engineers), [stack, founder]), show(engineers.hits.map((h) => [h.fullName, h.places])));

  const austin = await add(U, "Dan Reed", { location: "Austin" });
  const texas = await add(U, "Eve Reed", { location: "Texas" });
  const grill = await add(U, "Fay Reed", { company: "Texas Grill", location: "Oslo" });
  const inTexas = await search(U, "who is in Texas");
  t.check("the place itself, then a city in it, then a company named after it",
    same(ids(inTexas), [texas, austin, grill]), show(inTexas.hits.map((h) => [h.fullName, h.places])));
  placed("a city in it counts as another form in a title", inTexas, austin, [0.85]);
  t.check("a city does not find the whole state", same(ids(await search(U, "who is in Austin")), [austin]));

  // "MA" may be a degree and "PA" an assistant, so the state counts for less than any other word there is.
  const V = fakeUserId("short_states");
  const laura = await add(V, "Laura Kim", { title: "Therapist", location: "Leeds" });
  const resident = await add(V, "Laura Fox", { location: "Boston, Massachusetts" });
  const both = await add(V, "Laura Orr", { title: "MA", location: "Oslo" });
  const named = await search(V, "Laura Kim in MA");
  const worth = (id: string) => hitOf(named, id)!.places[2] * named.weights[2];
  t.check("a state that is a guess counts for less than any other word",
    worth(resident) > 0 && worth(resident) <= 0.5 * Math.min(named.weights[0], named.weights[1]), show([worth(resident), named.weights]));
  t.check("and the letters as typed for as much as ever", hitOf(named, both)!.places[2] > 0.9, show(hitOf(named, both)!.places));
  t.check("so whoever has the name comes first", ids(named)[0] === laura, show(named.hits.map((h) => [h.fullName, h.places])));
  placed("and where it is all that was typed the state counts in full", await search(V, "anyone in MA"), resident, [0.85]);

  // Kansas City is in one state by its name and in the other by where it is.
  const designer = await add(V, "Ann Orr", { title: "Designer", location: "Oslo" });
  const city = await add(V, "Bo Fox", { location: "Kansas City, Missouri" });
  const either = await search(V, "designers in KS or MO");
  const [designers, ks, mo] = either.weights;
  const [, inKansas, inMissouri] = hitOf(either, city)!.places;
  t.check("two of them together count for less than any other word",
    inKansas > 0 && inMissouri > 0 && inKansas * ks + inMissouri * mo <= 0.5 * designers + 1e-9, show([either.weights, hitOf(either, city)!.places]));
  t.check("so the designer comes first", ids(either)[0] === designer, show(either.hits.map((h) => [h.fullName, h.places])));
}

/** However long the town's name is, whoever has the job elsewhere comes before those only living there. */
async function placesOfSeveralWords() {
  const U = fakeUserId("several_words");
  const towns = ["San Francisco", "Salt Lake City", "New York"];
  const jobs = ["Welder", "Florist", "Landscape Gardener"];
  for (const [i, town] of towns.entries()) {
    const job = jobs[i];
    const both = await add(U, `Ann Both${i}`, { title: job, location: town });
    const elsewhere = await add(U, `Ben Job${i}`, { title: job, location: "Oslo" });
    const locals = await Promise.all([1, 2, 3].map((n) => add(U, `Cat Local${i}${n}`, { title: "Clerk", location: town })));
    const found = await search(U, `a ${job} in ${town}`);
    t.check(`a ${job} elsewhere comes before a clerk in ${town}`,
      same(ids(found).slice(0, 2), [both, elsewhere]) && locals.every((id) => ids(found).includes(id)),
      show(found.hits.map((h) => [h.fullName, h.places])));
  }
  // Two words we know nothing of are two reasons to be found.
  const quill = await add(U, "Dan Reed", { company: "Harper Quill" });
  await add(U, "Eve Reed", { title: "Baker" });
  await add(U, "Fay Reed", { company: "Harper" });
  t.check("a company we do not know still counts for each of its words",
    ids(await search(U, "bakers at Harper Quill"))[0] === quill);
}

async function weights() {
  const U = fakeUserId("weights");
  const one = await add(U, "Ann One", { title: "Designer" });
  const two = await add(U, "Ben Two", { title: "Designer" });
  const other = await add(U, "Cat Other", { location: "Lisbon" });
  const whole = await add(U, "Dan Whole", { title: "Designer", location: "Lisbon" });
  await add(U, "Eve Nobody");

  const pair = await search(U, "designer lisbon");
  t.check("everyone matching either word is found", same([...ids(pair)].sort(), [one, two, other, whole].sort()));
  t.check("the one matching both is first", ids(pair)[0] === whole);
  placed("a word someone lacks has place 0", pair, one, [0.97, 0]);
  t.check("the rarer word weighs more", pair.weights[1] > pair.weights[0], show(pair.weights));

  const missing = await search(U, "designer zebra lisbon");
  t.check("a word nobody matches has a weight, in its own position",
    missing.weights.length === 3 && missing.weights[1] > missing.weights[2], show(missing.weights));
  const none = await search(U, "zebra quokka");
  t.check("weights come back when nobody matches at all",
    none.hits.length === 0 && none.weights.length === 2 && none.weights.every((w) => w >= 0.5), show(none));
  t.check("one word has one weight", (await search(U, "designer")).weights.length === 1);
  const stranger = await search(fakeUserId("empty"), "designer lisbon");
  t.check("an account with nobody in it still gets weights", stranger.hits.length === 0 && stranger.weights.length === 2);
}

/** How rare a word is goes by whoever has it, and not by whoever only sees to it. */
async function weightsOfNeeds() {
  /** Thirty people: designers, whoever has the word "insurance", whoever sees to it, and clerks. */
  const weightsWith = async (having: number, seeing: number) => {
    const U = fakeUserId("weights_need");
    const crowds: [string, number][] = [["Designer", 5], ["Insurance agent", having], ["Actuary", seeing], ["Clerk", 25 - having - seeing]];
    for (const [title, size] of crowds) await addCrowd(U, { title }, size);
    return (await search(U, "designer insurance")).weights;
  };
  const one = await weightsWith(1, 0);
  const more = await weightsWith(1, 8);
  t.check("a word one person has weighs the same beside eight who only see to it", same(one, more), show([one, more]));
  const none = await weightsWith(0, 8);
  t.check("one that nobody has and somebody sees to weighs no more", none.every(Number.isFinite) && none[1] > 0 && none[1] <= one[1], show([one, none]));
  t.check("and one that nobody has or sees to weighs more, as any other", (await weightsWith(0, 0))[1] > one[1]);

  // A small word that is raised for a need says less than what stands beside it, wherever that is said.
  const jobs = fakeUserId("weights_raised");
  const mention = await add(jobs, "Ann Notes", { notes: "Asked about pottery." });
  const job = await add(jobs, "Bo Job", { title: "Job evaluator", closeness: 95 });
  await addCrowd(jobs, { title: "Clerk" }, 18);
  const raised = await search(jobs, "find a job in pottery");
  t.check("a mention of pottery comes before a job in a title", same(ids(raised), [mention, job]), show(raised));
}

/** For each word that whoever sees to a need shares with somebody else's job, titles of those who do see to it. */
const THEIR_TITLES: Record<string, string[]> = {
  admissions: ["Director of Admissions", "Admissions Counselor", "Head of Admissions"],
  chief: ["Chief Operating Officer", "Chief Technology Officer", "Finance Chief"],
  cleaner: ["Cleaner", "House Cleaner", "Domestic Cleaner"],
  cleaning: ["House Cleaning", "Owner of a Cleaning Service", "Home Cleaning Lead"],
  communications: ["Communications Director", "Head of Communications", "Corporate Communications"],
  compensation: ["Compensation Analyst", "Head of Compensation", "Compensation and Benefits"],
  compliance: ["Head of Compliance", "Compliance Analyst", "Compliance Manager"],
  customs: ["Customs Broker", "Customs Officer", "Customs Specialist"],
  director: ["Director of Engineering", "Sales Director", "Regional Director"],
  growth: ["Head of Growth", "Growth Manager", "VP Growth"],
  investor: ["Investor", "Early-Stage Investor", "Private Investor"],
  nutrition: ["Nutrition Counselor", "Sports Nutrition", "Nutrition Consultant"],
  runner: ["Trail Runner", "Ultra Runner", "Keen runner"],
  teacher: ["English Teacher", "Maths Teacher", "High School Teacher"],
  therapist: ["Therapist", "Child Therapist", "CBT Therapist"],
  underwriter: ["Underwriter", "Senior Underwriter", "Property Underwriter"],
};

/** An investor may put money into something, and an investor relations manager does not. */
async function jobsOfSomebodyElse() {
  const U = fakeUserId("elses_job");
  const everyone = new Map<string, { title?: string; tags?: string[] }>();
  const titles = [...SOMEBODY_ELSES_JOB.map((job) => `Senior ${job}`), ...Object.values(THEIR_TITLES).flat(), "Clerk"];
  for (const title of titles) everyone.set(await add(U, "Ann Moe", { title }), { title });
  for (const [title, name] of [["Clerk", "investor"], ["Investor relations", "investor"], ["Clerk", "investor relations"]]) {
    everyone.set(await add(U, "Ann Moe", { title, tags: [name] }), { title, tags: [name] });
  }
  for (const industry of ["Growth", "Growth equity"]) everyone.set(await add(U, "Ann Moe", { industry }), { industry } as object);

  const wrong: string[] = [];
  const differ: string[] = [];
  const sought = new Set<string>();
  for (const [asked, sees] of NEEDS) {
    if (!sees.some((one) => THEIR_TITLES[one] || partOfOtherJobs(one).length)) continue;
    const query = asked.at(-1)!;
    const request = parseSearchRequest(query);
    const who = [...new Set(request.words.flatMap((word) => word.who ?? []))];
    const found = new Set(ids(await search(U, query)));
    const matcherOf = (words: RequestWord[]) => goalMatcher([{ words, looksLikeName: false }], { words: [], looksLikeName: false }).match;
    const [match, itself] = [matcherOf(request.words), matcherOf(request.words.map((word) => ({ ...word, who: undefined })))];
    const word = (title: string, one: string) => ` ${title.toLowerCase().replace(/[^a-z]+/g, " ")} `.includes(` ${one} `);
    for (const [id, { title = "", ...rest }] of everyone) {
      if (found.has(id) !== match({ title, ...rest } as PersonText) > 0) differ.push(`${query}: ${title} ${JSON.stringify(rest)}`);
      // What is asked for finds whoever has the word itself, whatever their job is.
      if (Object.keys(rest).length || itself({ title } as PersonText) > 0) continue;
      const theirs = who.filter((one) => word(title, one));
      const isElses = SOMEBODY_ELSES_JOB.some((job) => title === `Senior ${job}`) && !theirs.some((one) => title === `Senior ${one}`);
      if (found.has(id) !== (theirs.length > 0 && !isElses)) wrong.push(`${query}: ${title}`);
      if (found.has(id)) theirs.forEach((one) => sought.add(one));
    }
  }
  t.check("a job of somebody else's finds nobody by a word of it, and the word by itself finds them", wrong.length === 0, show(wrong));
  t.check("each such word finds its own", same(Object.keys(THEIR_TITLES).filter((word) => !sought.has(word)), []), show([...sought]));
  t.check("as goals are matched with, in fields and tags alike", differ.length === 0, show(differ));
}

/** More people match than are looked at closely, and the best of them hold the last ids. */
async function crowds() {
  const work = fakeUserId("crowd_work");
  await addCrowd(work, { notes: "Asked about stripe." });
  const staff: string[] = [];
  for (let i = 1; i <= 5; i++) staff.push(await add(work, `Staff ${i}`, { id: lastId(), company: "Stripe" }));
  const stripe = await search(work, "stripe");
  t.check("5 people who work at Stripe lead 450 whose notes mention it", same(ids(stripe).slice(0, 5).sort(), staff.sort()));
  t.check("at most 200 come back", stripe.hits.length === 200, String(stripe.hits.length));

  const place = fakeUserId("crowd_place");
  await addCrowd(place, { notes: "Flew via Toronto." });
  const local = await add(place, "Local", { id: lastId(), location: "Toronto" });
  t.check("someone in Toronto leads 450 whose notes mention it", ids(await search(place, "toronto"))[0] === local);

  const equal = fakeUserId("crowd_equal");
  await addCrowd(equal, { title: "Welder" });
  const friend = await add(equal, "Friend", { id: lastId(), title: "Welder", closeness: 90 });
  t.check("the closest of 451 equal matches is first", ids(await search(equal, "welder"))[0] === friend);
  const namesake = await add(equal, "Ann Welder", { id: lastId() });
  t.check("someone named Welder comes before 451 who are one", ids(await search(equal, "welder"))[0] === namesake);

  const club = fakeUserId("crowd_tag");
  await addCrowd(club, { location: "Porto" });
  const nearest = await add(club, "Nearest", { id: lastId(), closeness: 90 });
  await tagEveryone(await newTag(club, "Sommelier"), club);
  t.check("the closest of 451 people who share only a tag is first", ids(await search(club, "sommelier"))[0] === nearest);

  const halves = fakeUserId("crowd_halves");
  await addCrowd(halves, { title: "Glazier" });
  await addCrowd(halves, { company: "Tiler" });
  const split = await search(halves, "glazier tiler");
  t.check("two crowds that weigh the same do not shut each other out", split.hits.length === 200, String(split.hits.length));
}

/** More people see to a need than are looked at closely, and those who have what was asked for with it come first. */
async function crowdsWhoSeeToIt() {
  const U = fakeUserId("crowd_need");
  await addCrowd(U, { title: "Veterinarian" });
  await addCrowd(U, { notes: "Asked about shoes." }, 300);
  await addCrowd(U, { company: "Stripe" }, 40);
  const both = await add(U, "Both", { id: lastId(), title: "Veterinarian", company: "Stripe" });
  const found = await search(U, "someone at Stripe for my dog");
  const [stripe, dog] = [0, 1].map((i) => found.hits.map((hit) => hit.places[i]));
  t.check("450 vets shut out nobody at the company", stripe.filter((place) => place > 0).length === 41, show(stripe));
  t.check("and come after all of them", ids(found)[0] === both && stripe.slice(0, 41).every((place) => place > 0) && dog[41] > 0, show(stripe));
}

/** The same with several words: a good match on one must not hide a poor match on another. */
async function crowdsOnSeveralWords() {
  const leads = (result: { hits: WordHit[] }, best: string[]) =>
    same(ids(result).slice(0, best.length).sort(), [...best].sort());

  const two = fakeUserId("crowd_two");
  await addCrowd(two, { title: "Engineer", notes: "Asked about stripe." });
  const engineers: string[] = [];
  for (let i = 1; i <= 5; i++) {
    engineers.push(await add(two, `Staff ${i}`, { id: lastId(), title: "Engineer", company: "Stripe" }));
  }
  t.check("5 engineers at Stripe lead 450 engineers whose notes mention it",
    leads(await search(two, "stripe engineer"), engineers));

  const inside = fakeUserId("crowd_credited");
  await addCrowd(inside, { company: "Toronto Metro", location: "Toronto", notes: "Asked about stripe." });
  await tagEveryone(await newTag(inside, "Toronto"), inside);
  const locals: string[] = [];
  for (let i = 1; i <= 3; i++) {
    locals.push(await add(inside, `Staff ${i}`, { id: lastId(), company: "Stripe", location: "Toronto" }));
  }
  t.check("a good match on a word the filter guarantees hides nothing either",
    leads(await search(inside, "stripe toronto", { filter: sql`contacts.location = 'Toronto'`, credited: [1] }), locals));

  const three = fakeUserId("crowd_three");
  await addCrowd(three, { title: "Engineer", notes: "Asked about stripe in Berlin." });
  await addCrowd(three, { title: "Engineer", location: "Berlin" }, 60);
  await addCrowd(three, { title: "Engineer" }, 60);
  // Enough others that the three words weigh something different.
  await addCrowd(three, { title: "Baker" }, 1500);
  const rare = await add(three, "Rare", { id: lastId(), company: "Stripe", notes: "Was an engineer in Berlin." });
  t.check("someone at Stripe, the rarest of three words, leads 450 who have the commonest as their title",
    leads(await search(three, "engineer berlin stripe"), [rare]));

  const loose = fakeUserId("crowd_extra");
  await addCrowd(loose, { title: "Quilling teacher" });
  const helped = await add(loose, "Helped", { id: lastId(), title: "Quill maker", notes: "Payments." });
  t.check("an extra term keeps someone in reach who lacks a word",
    leads(await search(loose, "quill zebra", { expansionTerms: ["payments"] }), [helped]));

  const typed = fakeUserId("crowd_typed");
  await addCrowd(typed, { title: "Payments lead" });
  const mention = await add(typed, "Mention", { id: lastId(), notes: "Works on fintech." });
  t.check("someone whose notes hold the typed word leads 450 with only an extra term",
    leads(await search(typed, "fintech", { expansionTerms: ["payments"] }), [mention]));

  const synonym = fakeUserId("crowd_synonym");
  await addCrowd(synonym, { industry: "Fintech" }, 250);
  const backers: string[] = [];
  for (let i = 1; i <= 5; i++) {
    backers.push(await add(synonym, `Backer ${i}`, { id: lastId(), title: "Angel backer", notes: "Knows fintech." }));
  }
  t.check("5 people an extra term finds for the missing word lead 250 who lack it",
    leads(await search(synonym, "fintech investors", { expansionTerms: ["angel backer"] }), backers));

  const instead = fakeUserId("crowd_instead");
  await addCrowd(instead, { notes: "Asked about stripe." });
  // Enough engineers that the word weighs far less than "stripe".
  await addCrowd(instead, { notes: "Once an engineer." }, 1500);
  await addCrowd(instead, { title: "Baker" }, 550);
  const paid: string[] = [];
  for (let i = 1; i <= 3; i++) paid.push(await add(instead, `Paid ${i}`, { id: lastId(), title: "Payments engineer" }));
  t.check("3 with the lighter word, and an extra term for the heavier one, lead 450 whose notes hold the heavier",
    leads(await search(instead, "stripe engineer", { expansionTerms: ["payments"] }), paid));

  const only = fakeUserId("crowd_only_extra");
  await addCrowd(only, { notes: "Interested in payments." });
  const paying = [
    await add(only, "Role", { id: lastId(), title: "Payments lead" }),
    await add(only, "Past", { id: lastId(), jobs: [{ at: "Payments Co", left: 2019 }] }),
  ];
  t.check("an extra term in a role or a past job leads 450 who have it in their notes",
    leads(await search(only, "zebra", { expansionTerms: ["payments"] }), paying));

  // An extra term may raise a word someone has only in passing, so having it never costs them.
  const passing = fakeUserId("crowd_passing");
  await addCrowd(passing, { title: "Welder", location: "Toronto" }, 250);
  const holder = await add(passing, "Holder", {
    id: lastId(), title: "Welder", location: "Toronto", notes: "Asked about zeppelins.", closeness: 90,
  });
  t.check("with an extra term, having the other word in notes does not put them behind 250 who lack it",
    ids(await search(passing, "toronto zeppelins", { expansionTerms: ["welder"] }))[0] === holder);
}

/** The first pass cannot tell the word as typed from another form of it, or from a short form. */
async function crowdsInAnotherForm() {
  const mark = fakeUserId("crowd_mark");
  await addCrowd(mark, { title: "Marketing Manager" });
  const foods = await add(mark, "Foods", { id: lastId(), company: "Mark Foods" });
  t.check("\"mark\" finds the one at Mark Foods before 450 marketing managers", ids(await search(mark, "mark"))[0] === foods);

  const vc = fakeUserId("crowd_vc");
  await addCrowd(vc, { title: "Venture Capital" });
  const short: string[] = [];
  for (let i = 1; i <= 5; i++) short.push(await add(vc, `Short ${i}`, { id: lastId(), title: "VC" }));
  for (const query of ["VC", "VCs"]) {
    t.check(`"${query}" finds 5 titled VC before 450 titled Venture Capital`,
      same(ids(await search(vc, query)).slice(0, 5).sort(), [...short].sort()));
  }

  const art = fakeUserId("crowd_art");
  await addCrowd(art, { school: "College of Arts and Sciences" });
  const directors: string[] = [];
  for (let i = 1; i <= 5; i++) directors.push(await add(art, `Director ${i}`, { id: lastId(), title: "Art Director" }));
  t.check("\"art\" finds 5 art directors before 450 from a College of Arts",
    same(ids(await search(art, "art")).slice(0, 5).sort(), directors.sort()));

  const two = fakeUserId("crowd_forms");
  await addCrowd(two, { title: "Marketing baker" });
  // Enough others that "baker" weighs less than "mark", and both more than the least a word can.
  await addCrowd(two, { title: "Baker" }, 100);
  await addCrowd(two, { title: "Cook" });
  const owner = await add(two, "Owner", { id: lastId(), company: "Mark Bakery" });
  t.check("having the heavier word as typed counts for more than having the lighter one",
    ids(await search(two, "mark baker"))[0] === owner);

  // A tag and a current job are worth what the word itself is in a role.
  const firm = fakeUserId("crowd_firm");
  await addCrowd(firm, { company: "Sterling" });
  const tagged = await add(firm, "Tagged", { id: lastId(), tags: ["Sterling"], closeness: 90 });
  const employed = await add(firm, "Employed", { id: lastId(), jobs: [{ at: "Sterling", current: true }], closeness: 80 });
  t.check("the closest two, by a tag and by a current job, lead 450 with the word as their company",
    same(ids(await search(firm, "sterling")).slice(0, 2), [tagged, employed]));
}

/** As many words as a request can have, and extra terms besides: the masks at their fullest. */
async function eightWords() {
  const U = fakeUserId("eight");
  const query = "otter welder lisbon vc robotics kayak paintings zebra";
  // Found only by the extra term, whose bit sits next to the words' own.
  await addCrowd(U, { location: "Porto" });
  await tagEveryone(await newTag(U, "bees"), U);
  const all = await add(U, "Ann Otter", {
    title: "Welder, Venture Capital", location: "Lisbon", industry: "Robotic surgery",
    notes: "Took up kayak, painted a boat, keeps bees.",
  });
  const last = await add(U, "Zebra Vance", { jobs: [{ at: "Bees United", current: true }] });
  const now = await add(U, "Cat Now", { jobs: [{ at: "Zebra Labs", current: true }] });
  const then = await add(U, "Dan Then", { jobs: [{ at: "Zebra Labs", left: 2019 }] });
  const extra = await add(U, "Eve Extra", { closeness: 90, jobs: [{ at: "Bees United", current: true }] });

  const eight = await search(U, query, { expansionTerms: ["bees"] });
  placed("each of 8 words has its own place", eight, all, [1, 0.97, 0.9, 0.85, 0.81, 0.7, 0.6, 0]);
  placed("a match on the last word stays on it", eight, last, [0, 0, 0, 0, 0, 0, 0, 1]);
  placed("so does a current job", eight, now, [0, 0, 0, 0, 0, 0, 0, 0.97]);
  placed("so does a past job", eight, then, [0, 0, 0, 0, 0, 0, 0, 0.85]);
  placed("an extra term lands on none of the words", eight, extra, [0, 0, 0, 0, 0, 0, 0, 0]);
  t.check("extra terms beside 8 words", same([all, last, now, extra].map((id) => hitOf(eight, id)?.extra), [0.6, 0.85, 0, 0.85]));
  t.check("everyone with only an extra term comes after them",
    same(ids(eight).slice(0, 5).sort(), [all, last, now, then, extra].sort()) && ids(eight)[4] === extra);
}

async function filters() {
  const U = fakeUserId("filter");
  const toronto = sql`(lower(coalesce(contacts.location, '')) like ${"%toronto%"})`;
  const only = await add(U, "Ann Only", { location: "Toronto" });
  const fits = await add(U, "Ben Fits", { location: "Toronto", title: "Fintech lead" });
  const tagged = await add(U, "Cat Tagged", { location: "Toronto", tags: ["fintech"] });
  const worked = await add(U, "Dan Worked", { location: "Toronto", jobs: [{ at: "Fintech Union", current: true }] });
  const outside = [
    await add(U, "Eve Outside", { location: "Boston", title: "Fintech lead, was in Toronto" }),
    await add(U, "Fay Outside", { location: "Boston", tags: ["fintech"] }),
    await add(U, "Gus Outside", { location: "Boston", jobs: [{ at: "Fintech Union", current: true }] }),
  ];

  const credited = await search(U, "fintech toronto", { filter: toronto, credited: [1] });
  t.check("everyone in Toronto is found and nobody outside it",
    same([...ids(credited)].sort(), [only, fits, tagged, worked].sort()), show(credited.hits));
  placed("someone with nothing but the filter's word has that word in full", credited, only, [0, 1]);
  t.check("the credited word has place 1 for everyone", credited.hits.every((hit) => hit.places[1] === 1));
  t.check("a word the filter guarantees weighs the least", credited.weights[1] === 0.5, show(credited.weights));

  const plain = await search(U, "fintech", { filter: toronto });
  t.check("a filter alone brings in nobody who matches no word", same([...ids(plain)].sort(), [fits, tagged, worked].sort()));

  const province = await search(U, "ontario", { filter: toronto, credited: [0] });
  t.check("when every word is credited, everyone passing the filter is a hit",
    same([...ids(province)].sort(), [only, fits, tagged, worked].sort()));
  t.check("a credited word is neither a text nor a history match", province.hits.every((hit) => !hit.viaText && !hit.viaHistory));

  const stray = await search(U, "fintech", { filter: toronto, credited: [1, 31, 32, -1, 0.5] });
  t.check("a credited index outside the words is ignored", same(stray, plain), show(stray));
  const open = await search(U, "fintech toronto");
  t.check("without the filter the people outside are found too", outside.every((id) => ids(open).includes(id)));
  t.check("nothing is credited without a filter", same(await search(U, "fintech toronto", { credited: [1] }), open));
}

async function extras() {
  const U = fakeUserId("extra");
  const role = await add(U, "Ann Role", { title: "Payments lead" });
  const talk = await add(U, "Ben Talk", { title: "Designer", notes: "Interested in payments." });
  const job = await add(U, "Cat Job", { jobs: [{ at: "Payments Co", current: true }] });
  const plain = await add(U, "Dan Plain", { title: "Designer" });
  await add(U, "Eve C. Else", { title: "Teacher" });
  await add(U, "Fay Fund", { title: "Venture Capital" });

  const without = await search(U, "designer lisbon");
  const withExtra = await search(U, "designer lisbon", { expansionTerms: ["Payments"] });
  t.check("an extra term finds people the words do not", same([...ids(withExtra)].sort(), [role, talk, job, plain].sort()));
  t.check("extra says how well it matched, never above a short form",
    same([role, talk, job, plain].map((id) => hitOf(withExtra, id)?.extra), [0.85, 0.6, 0.85, 0]), show(withExtra.hits));
  t.check("an extra term leaves the weights alone", same(withExtra.weights, without.weights));
  t.check("an extra term leaves the places alone",
    [talk, plain].every((id) => same(hitOf(withExtra, id)?.places, hitOf(without, id)?.places)) &&
      same(hitOf(withExtra, role)?.places, [0, 0]));
  t.check("only the first four extra terms are used",
    same(await search(U, "designer lisbon", { expansionTerms: ["aa", "bb", "cc", "dd", "payments"] }), without));
  t.check("an extra term of one letter does not match an initial",
    same(await search(U, "designer lisbon", { expansionTerms: ["C++"] }), without));
  t.check("an extra term that is only a legal suffix matches no company",
    same(await search(U, "designer lisbon", { expansionTerms: ["Co"] }), without));
  t.check("an extra term that repeats a word, its stem or its plural is dropped, and does not use up one of the four",
    same(await search(U, "designer lisbon", { expansionTerms: ["Designer", "design", "designs", "Lisbon!", "Payments"] }), withExtra));
  const team = fakeUserId("extra_team");
  const coder = await add(team, "Gil Coder", { title: "Software engineer" });
  t.check("so is one made up only of words of the request", same(
    await search(team, "software engineers at Acme", { expansionTerms: ["Software Engineer"] }),
    await search(team, "software engineers at Acme")));
  t.check("one with a word of its own is kept",
    hitOf(await search(team, "software at Acme", { expansionTerms: ["Software Engineer"] }), coder)?.extra === 0.85);
  t.check("an extra term given twice counts once towards the four",
    same(await search(U, "designer lisbon", { expansionTerms: ["aa", "AA", "aa!", "bb", "Payments"] }), withExtra));
  t.check("an extra term that repeats a short form is dropped",
    same(await search(U, "vc lisbon", { expansionTerms: ["Venture Capital"] }), await search(U, "vc lisbon")));
}

/** Whatever is typed, or a model makes up, is words to look for and never part of the query. */
async function hostileText() {
  const U = fakeUserId("hostile");
  const person = await add(U, "Ann Investor", {
    title: "Investor", tags: ["investor"], jobs: [{ at: "Investor Union", current: true }],
  });
  await add(U, "李伟", { title: "Engineer" });

  for (const query of ["C++ | 'x' & !y", "50%", "a_b", "%", "\\", "'", "李伟", "AT&T", "L'Oréal", "² ½", "🚀 rocket", "who ".repeat(20000)]) {
    const result = await search(U, query).catch((error: unknown) => String(error).slice(0, 200));
    t.check(`${show(query.slice(0, 20))} is answered without an error`, typeof result !== "string", typeof result === "string" ? result : "");
  }
  t.check("a name in another script is found", (await search(U, "李伟")).hits[0]?.places[0] === 1);

  const raw = (text: string, over: Partial<RequestWord> = {}): RequestWord =>
    ({ text, stem: text, prefix: false, alts: [text], orgStem: text, ...over });
  const quietly = async (words: RequestWord[], expansionTerms: string[]): Promise<string> => {
    const options = { filter: null, credited: [], expansionTerms };
    const result = await wordsArm(U, { words, looksLikeName: false }, options).catch((error: unknown) => String(error));
    const quiet = typeof result !== "string" && result.hits.length === 0 && result.weights.length === 1;
    return quiet ? "" : show(result);
  };
  const nasty = ["", " ", "'", "''", "\\", "\\'", "%", "_", "%%", "x' | 'investor", "zz':* | 'investor':*", "!zebra", "zebra <-> !x",
    "(", ":*", "&", "zebra\u0000", "\ud800", "\ufe0f", "z".repeat(3000), `${"z".repeat(3000)} investor`, "who ".repeat(20000)];
  for (const text of nasty) {
    for (const prefix of [false, true]) {
      const result = await quietly([raw(text, { prefix })], []);
      t.check(`a word of ${show(text.slice(0, 24))}${prefix ? " as a prefix" : ""} finds nobody`, result === "", result);
    }
    // Beside a word that has nothing to do with it, or it would be dropped as a repeat.
    const result = await quietly([raw("quokka")], [text]);
    t.check(`an extra term of ${show(text.slice(0, 24))} finds nobody`, result === "", result);
  }
  const mixed = await search(U, "investor", { expansionTerms: ["'", "!!!", "%"] });
  t.check("extra terms with nothing left are dropped", same(ids(mixed), [person]) && mixed.hits[0].extra === 0);
}

async function otherAccounts() {
  const mine = fakeUserId("mine");
  const theirs = fakeUserId("theirs");
  const tag = await newTag(mine, "Marmot fan");
  await tagWith(tag, await add(mine, "Ann Mine", { title: "Marmot keeper", location: "Lisbon" }));
  await add(mine, "Ben Mine", { jobs: [{ at: "Marmot Labs", current: true }] });
  await add(mine, "Cat Mine", { location: "Lisbon" });
  // Enough others that both words are rare, or every weight would sit at its minimum.
  await addCrowd(mine, { title: "Baker" });

  // Without brackets of its own, so that the "or" would reach past the account check.
  const lisbon = sql`contacts.location = 'Porto' or contacts.location = 'Lisbon'`;
  const look = async () => [
    await search(mine, "marmot lisbon", { expansionTerms: ["fan"] }),
    await search(mine, "marmot lisbon", { filter: lisbon, credited: [1], expansionTerms: ["fan"] }),
    await search(mine, "marmot"),
  ];
  const before = await look();
  const strangers: string[] = [];
  for (let i = 0; i < 6; i++) {
    strangers.push(await add(theirs, `Stranger ${i}`, {
      title: "Marmot fan", location: "Lisbon", tags: ["marmot", "fan"], jobs: [{ at: "Marmot Labs", current: true }], closeness: 100,
    }));
  }
  const after = await look();
  t.check("another account changes neither hits nor weights", same(before, after), `${show(before)} became ${show(after)}`);

  // Rows that cross accounts should never be written. If one is, it may move a weight, but it
  // still shows nobody.
  for (const stranger of strangers) {
    await tagWith(tag, stranger);
    await addJob(mine, stranger, { at: "Marmot Labs", current: true });
  }
  const crossed = await look();
  const found = (results: { hits: WordHit[] }[]) => results.map((result) => ids(result).sort());
  t.check("a stray link to another account shows nobody from it", same(found(crossed), found(before)), show(found(crossed)));
  t.check("under a filter it changes nothing at all", same(crossed[1], before[1]), show(crossed[1]));
  t.check("the other account finds its own six", (await search(theirs, "marmot")).hits.length === 6);
}

async function statements() {
  const U = fakeUserId("statements");
  await add(U, "Ann Welder", { title: "Welder" });
  startQueryCount();
  await once(U, "welder lisbon", { filter: sql`contacts.title is not null`, credited: [0], expansionTerms: ["metal"] });
  t.check("a search is one statement", stopQueryCount() === 1);
  startQueryCount();
  const nothing = await once(U, "???", { filter: sql`contacts.title is not null`, credited: [0], expansionTerms: ["metal"] });
  const sent = stopQueryCount();
  t.check("no words, no statement", sent === 0 && same(nothing, { hits: [], weights: [], named: [] }), `${sent} sent`);
}

/** The count of an account's people is kept for a minute, and never says whom to look at. */
async function countedOnce() {
  const [U, other] = [fakeUserId("counted"), fakeUserId("counted_other")];
  await add(U, "Ann Welder", { title: "Welder" });
  await add(other, "Bo Welder", { title: "Welder" });
  const counts = async (userId: string, query = "welder lisbon", options: Options = {}) => {
    startQueryCount();
    const result = await once(userId, query, options);
    stopQueryCount();
    return { ...result, counted: capturedQueries().some((text) => text.includes("network as materialized")) };
  };
  const now = Date.now();
  mock.timers.enable({ apis: ["Date"], now });
  try {
    t.check("the first search counts the people", (await counts(U)).counted);
    mock.timers.tick(59_000);
    t.check("the next within a minute does not", !(await counts(U)).counted);
    t.check("another account's are counted for itself", (await counts(other)).counted);
    mock.timers.tick(2_000);
    t.check("after a minute they are counted again", (await counts(U)).counted);
    mock.timers.tick(61_000);
    t.check("a filtered search neither counts them nor passes for a count",
      !(await counts(U, "welder lisbon", { filter: sql`contacts.title is not null` })).counted && (await counts(U)).counted);
    mock.timers.tick(61_000);
    t.check("one word counts them too, for the searches after it", (await counts(U, "welder")).counted && !(await counts(U)).counted);
    mock.timers.tick(3_600_000);
    t.check("so few people are searched in one pass however long ago they were counted", fitsCloserLook(U) && fitsCloserLook(other));
  } finally {
    mock.timers.reset();
  }

  const newcomer = await add(U, "Cy Newcomer", { title: "Welder", location: "Lisbon" });
  t.check("somebody added since is found all the same", ids(await once(U, "welder lisbon"))[0] === newcomer);
  t.check("and in one pass", ids(await once(U, "welder lisbon", { everyone: { names: null } }))[0] === newcomer);
  await addCrowd(U, { title: "Welder", location: "Lisbon" });
  const last = await add(U, "Di Last", { title: "Welder", company: "Lisbon Welder", closeness: 90 });
  rememberContactCount(U, 3, contactChanges());
  t.check("one pass over more people than were counted still looks at all of them",
    fitsCloserLook(U) && ids(await once(U, "welder lisbon", { everyone: { names: null } })).length === 200 &&
    ids(await once(U, "lisbon welder", { everyone: { names: null } }))[0] === last);
  t.check("and has counted them, so that the next takes two", !fitsCloserLook(U));
  rememberContactCount(U, 3, contactChanges());
  await once(U, "welder lisbon", { filter: sql`contacts.title is not null`, everyone: { names: null } });
  t.check("as it does after a filter that as many pass", !fitsCloserLook(U));
}

async function main() {
  await whereItMatched();
  await whatWasSaidOfAWord();
  await lightWords();
  await formsOfAWord();
  await whatStartsAlike();
  await tagsInACrowd();
  await otherWaysOfSayingIt();
  await placesOfSeveralWords();
  await weights();
  await weightsOfNeeds();
  await jobsOfSomebodyElse();
  await crowds();
  await crowdsWhoSeeToIt();
  await crowdsOnSeveralWords();
  await crowdsInAnotherForm();
  await eightWords();
  await filters();
  await extras();
  await hostileText();
  await otherAccounts();
  await statements();
  await countedOnce();
  t.check(`${bothWays.asked} searches answer the same in one pass as in two`, bothWays.asked > 100 && !bothWays.differing.length,
    `${bothWays.differing.length} differ, ${bothWays.differing.slice(0, 3).join("; ")}`);
  t.done("smoke-search-words-arm");
}

run(main);
