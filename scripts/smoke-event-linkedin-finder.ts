/**
 * Finding a roster person's LinkedIn profile (`src/lib/events/linkedin-finder.ts`): which links
 * are profile links, and whose profile the user's own contacts and other rosters may lend. A
 * shared name is not enough: a namesake's profile makes two people one across events.
 *
 * PGlite, no AI key (so no web search). Run: npx tsx scripts/smoke-event-linkedin-finder.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, eventAttendees, events } from "../src/db/schema";
import { batchFindRosterLinkedIns, normalizeLinkedInUrl } from "../src/lib/events/linkedin-finder";
import { ensureUserSettings } from "../src/lib/user-settings";

console.log("\nnormalizing and validating LinkedIn profile URLs");

const validCases: Array<[string, string]> = [
  ["https://www.linkedin.com/in/satyanadella", "https://www.linkedin.com/in/satyanadella"],
  ["https://linkedin.com/in/satyanadella/", "https://www.linkedin.com/in/satyanadella"],
  ["http://www.linkedin.com/in/jason-pereira-123", "https://www.linkedin.com/in/jason-pereira-123"],
  ["linkedin.com/in/sam-altman", "https://www.linkedin.com/in/sam-altman"],
  ["www.linkedin.com/in/demishassabis", "https://www.linkedin.com/in/demishassabis"],
  ["https://ca.linkedin.com/in/geoffreyhinton", "https://www.linkedin.com/in/geoffreyhinton"],
  ["[Profile](https://www.linkedin.com/in/satyanadella)", "https://www.linkedin.com/in/satyanadella"],
  ["<https://www.linkedin.com/in/satyanadella>", "https://www.linkedin.com/in/satyanadella"],
  ["https://www.linkedin.com/in/satyanadella?utm_source=share", "https://www.linkedin.com/in/satyanadella"],
];

for (const [input, expected] of validCases) {
  const normalized = normalizeLinkedInUrl(input);
  assert.equal(normalized, expected, `Failed for input: ${input}`);
  console.log(`  ok    ${input} -> ${expected}`);
}

console.log("\nrejecting invalid or non-profile URLs");

const invalidCases = [
  "",
  "   ",
  "https://twitter.com/satyanadella",
  "https://linkedin.com/company/google",
  "https://linkedin.com/feed/",
  "https://linkedin.com/jobs/view/123",
  "https://phishing-linkedin.com/in/victim",
  "random text string",
];

for (const input of invalidCases) {
  const result = normalizeLinkedInUrl(input);
  assert.equal(result, null, `Should have rejected: ${input}`);
  console.log(`  ok    rejected invalid URL: "${input}"`);
}

const USER = "smoke-event-linkedin-finder";
const at = (slug: string) => `https://www.linkedin.com/in/${slug}`;

run(async () => {
  console.log("\nwhose profile a roster person is given");
  const db = await getDb();
  const clear = async () => {
    await db.delete(events).where(eq(events.userId, USER));
    await db.delete(contacts).where(eq(contacts.userId, USER));
  };
  await clear();
  await ensureUserSettings(USER);
  const event = async (title: string) => (await db.insert(events).values({ userId: USER, title, startsAt: new Date() }).returning())[0]!.id;
  const [before, tonight] = [await event("Fintech mixer"), await event("Design meetup")];
  let n = 0;
  const attendee = (eventId: string, p: Partial<typeof eventAttendees.$inferInsert>) =>
    db.insert(eventAttendees).values({ userId: USER, eventId, identityKey: `k${++n}`, ...p }).returning().then((r) => r[0]!.id);

  await attendee(before, { fullName: "Sam", company: "Ramp", linkedinUrl: at("sam-okafor-ramp") });
  await attendee(before, { fullName: "David Kim", company: "JPMorgan", linkedinUrl: at("davidkim-jpm") });
  await attendee(before, { fullName: "Lena Ortiz", company: "Figma, Inc.", linkedinUrl: at("lena-ortiz") });
  await attendee(before, { fullName: "L. Haddad", email: "leila@haddad.io", linkedinUrl: at("leila-haddad") });
  await attendee(before, { fullName: "Chris Park", company: "Stripe", linkedinUrl: at("chris-park-one") });
  await attendee(before, { fullName: "Chris Park", company: "Stripe", linkedinUrl: at("chris-park-two") });
  await db.insert(contacts).values([
    { userId: USER, fullName: "Alex Chen", company: "Google", linkedinUrl: at("alexchen-google") },
    { userId: USER, fullName: "Nora Blake", linkedinUrl: at("nora-somewhere") },
    { userId: USER, fullName: "Omar Said", company: "Notion Labs", linkedinUrl: at("omar-said") },
  ]);

  const cases: Array<[string, Partial<typeof eventAttendees.$inferInsert>, string | null]> = [
    ["another Sam at another company", { fullName: "Sam", company: "Figma" }, null],
    ["a David Kim who works somewhere else", { fullName: "David Kim", company: "Notion" }, null],
    ["a David Kim with no company given", { fullName: "David Kim" }, null],
    ["an Alex Chen with no company given", { fullName: "Alex Chen", title: "Student" }, null],
    ["a Nora Blake when the contact has no company", { fullName: "Nora Blake", company: "Webflow" }, null],
    ["a Chris Park when two of them work there", { fullName: "Chris Park", company: "Stripe" }, null],
    ["the same person, by name and company, from another roster", { fullName: "Lena Ortiz", company: "Figma" }, at("lena-ortiz")],
    ["the same person when this roster has an email the other lacks", { fullName: "Lena Ortiz", company: "Figma", email: "lena@figma.com" }, at("lena-ortiz")],
    ["the same person, by email", { fullName: "Leila Haddad", email: "Leila@haddad.io" }, at("leila-haddad")],
    ["a contact, by name and company", { fullName: "omar said", company: "Notion" }, at("omar-said")],
  ];
  const ids: string[] = [];
  for (const [, person] of cases) ids.push(await attendee(tonight, person));
  const { urls } = await batchFindRosterLinkedIns(USER, tonight);
  const wrong = cases.flatMap(([label, , want], i) => {
    const got = urls[ids[i]!] ?? null;
    console.log(`  ${got === want ? "ok   " : "FAIL "} ${label}: ${want ?? "nobody's"}${got === want ? "" : ` (got ${got})`}`);
    return got === want ? [] : [label];
  });
  await clear();
  assert.deepEqual(wrong, []);

  console.log("\nAll LinkedIn finder checks passed.");
});
