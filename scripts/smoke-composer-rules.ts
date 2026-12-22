/**
 * The composer's rules: which tabs are offered, which one opens, and how the drafter hears
 * the "What's this about?" line. Run: npx tsx scripts/smoke-composer-rules.ts
 */
import { aboutPayload, CHANNEL_LIMIT, channelsFor, missingDetail, openingChannel } from "../src/lib/compose-channels";
import { LINKEDIN_DM_MAX, SMS_MAX } from "../src/lib/message-format";

function check(label: string, ok: boolean) {
  if (!ok) throw new Error(`${label} failed`);
  console.log(`  ok  ${label}`);
}

console.log("opening tab");
const all = { email: true, linkedin: true, sms: true };
const base = { words: [], lastUsed: null, has: all };
check("the opener's tab wins", openingChannel({ ...base, asked: "sms", unsent: "email", words: ["email her"] }) === "sms");
check("then the tab unsent text was left on", openingChannel({ ...base, unsent: "linkedin", words: ["email her"] }) === "linkedin");
check("then the words", openingChannel({ ...base, words: ["DM him on LinkedIn"], lastUsed: "email" }) === "linkedin");
check("then the last one used", openingChannel({ ...base, lastUsed: "linkedin" }) === "linkedin");
check("then the first with details", openingChannel({ ...base, has: { email: false, linkedin: false, sms: true } }) === "sms");
check("nobody saved: email", openingChannel({ ...base, has: null }) === "email");
check("no details at all: email", openingChannel({ ...base, has: { email: false, linkedin: false, sms: false } }) === "email");

console.log("tabs offered");
const person = { personId: "c1", personEmails: ["ada@x.io", "ada@home.io"] };
const to = (...list: string[]) => ({ to: list, cc: [], bcc: [] });
check("one saved person: all three", channelsFor({ ...person, people: to("ada@home.io") }).length === 3);
check("typed with capitals and spaces is still theirs", channelsFor({ ...person, people: to(" Ada@X.io ") }).length === 3);
check("a saved person with no address: all three", channelsFor({ personId: "c1", personEmails: [], people: to() }).length === 3);
check("two people: email only", channelsFor({ ...person, people: to("ada@x.io", "bo@y.io") }).join() === "email");
check("someone in Cc: email only", channelsFor({ ...person, people: { ...to("ada@x.io"), cc: ["bo@y.io"] } }).join() === "email");
check("someone in Bcc: email only", channelsFor({ ...person, people: { ...to(), bcc: ["bo@y.io"] } }).join() === "email");
check("a typed address: email only", channelsFor({ ...person, people: to("new@z.io") }).join() === "email");
check("nobody: email only", channelsFor({ personId: null, personEmails: [], people: to() }).join() === "email");

console.log("limits and missing details");
check(
  "limits",
  CHANNEL_LIMIT.email === null && CHANNEL_LIMIT.linkedin === LINKEDIN_DM_MAX && CHANNEL_LIMIT.sms === SMS_MAX
);
const none = { email: false, linkedin: false, sms: false };
check("nothing missing", missingDetail("sms", all) === null);
check("no email", missingDetail("email", none) === "No email address saved");
check("no LinkedIn", missingDetail("linkedin", none) === "No LinkedIn profile saved");
check("no phone", missingDetail("sms", none) === "No phone number saved");

console.log("about");
check("an opener's reason is a hint", JSON.stringify(aboutPayload({ text: "Ask for an intro", by: "opener" })) === '{"about":"Ask for an intro"}');
check("your words are the purpose", JSON.stringify(aboutPayload({ text: " Ask for a referral ", by: "you" })) === '{"purpose":"Ask for a referral"}');
check("Orbit's own pick is not sent back, so it can pick again", JSON.stringify(aboutPayload({ text: "Say hi", by: "orbit" })) === "{}");
check("cleared: nothing", JSON.stringify(aboutPayload({ text: "  ", by: "you" })) === "{}");
