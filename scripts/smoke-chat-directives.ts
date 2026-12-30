/**
 * The answer's block directives (src/lib/chat-directives.ts): `::people[ids]` and `::list[rN]`
 * split out of the streamed prose, held back while half-written, stripped to what the server
 * offered, and a list expanded to the table a reload shows.
 *
 * Pure. Run: npx tsx scripts/smoke-chat-directives.ts
 */
import {
  directivesAsText,
  expandLists,
  listToMarkdown,
  MAX_PEOPLE_PER_BLOCK,
  peopleIdsIn,
  settledText,
  splitDirectives,
  stripInvalidDirectives,
  type ChatBlockList,
} from "../src/lib/chat-directives";
import { photosById, recsForIds, rolesById } from "../src/lib/chat-card-data";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

const answer = "Two people can help.\n\n::people[a1,b2]\n\nEveryone from Duke:\n::list[r1]\nThat's all.";

console.log("split");
const segs = splitDirectives(answer);
check(
  "prose, people, prose, list, prose — in order",
  segs.map((s) => s.kind).join() === "text,people,text,list,text",
  segs
);
check("people ids parsed", segs[1]?.kind === "people" && segs[1].ids.join() === "a1,b2");
check("list key parsed", segs[3]?.kind === "list" && segs[3].key === "r1");
check("a directive inside a code fence stays text", splitDirectives("```\n::people[a1]\n```").every((s) => s.kind === "text"));
check("a directive mid-sentence stays text", splitDirectives("see ::people[a1] here").every((s) => s.kind === "text"));
check("duplicate ids collapse", (splitDirectives("::people[a1, a1 ,b2]")[0] as { ids: string[] }).ids.join() === "a1,b2");

console.log("\nstreaming hold-back");
check("a half-written directive line is held back", settledText("Hello\n::peo") === "Hello\n");
check("a lone colon line is held back too", settledText("Hello\n:") === "Hello\n");
check("a citation cut mid-marker is held back", settledText("as she said [e1") === "as she said ");
check("an opening bracket alone is held back", settledText("as she said [") === "as she said ");
check("a finished citation is not", settledText("as she said [e1]") === "as she said [e1]");
check("ordinary text passes through", settledText("Ada: an engineer") === "Ada: an engineer");
check(
  "streaming split never shows the partial directive",
  splitDirectives("Hi\n::people[a1", { streaming: true }).map((s) => (s.kind === "text" ? s.text : s.kind)).join() === "Hi\n"
);

console.log("\nstrip to what the server offered");
const known = { people: new Set(["a1", "b2"]), lists: new Set(["r1"]) };
const stripped = stripInvalidDirectives("x\n::people[a1,zz]\n::people[zz]\n::list[r9]\n::list[r1]", known);
check("unknown ids dropped, empty directives removed", stripped.text === "x\n::people[a1]\n::list[r1]", stripped.text);
check("and counted", stripped.removed === 3, stripped.removed);
const many = Array.from({ length: 10 }, (_, i) => `p${i}`);
const capped = stripInvalidDirectives(`::people[${many.join(",")}]`, { people: new Set(many), lists: new Set() });
check(`a people block is capped at ${MAX_PEOPLE_PER_BLOCK}`, peopleIdsIn(capped.text).length === MAX_PEOPLE_PER_BLOCK);
check("peopleIdsIn reads every block in order", peopleIdsIn("::people[b2]\ntext\n::people[a1,b2]").join() === "b2,a1");

console.log("\nlists as tables");
const list: ChatBlockList = {
  label: "Contacts matching schools: Duke",
  total: 3,
  truncated: true,
  people: [
    { id: "a1", name: "Ada [Lovelace]", title: "Engineer | Stripe" },
    { id: "b2", name: "Leo Chen", title: null },
  ],
};
const md = listToMarkdown(list);
check("a count line first", md.startsWith("**3 people** · Contacts matching schools: Duke"), md);
check("rows link to the contact page", md.includes("](/contacts/a1)"), md);
check("brackets in a name cannot break the link", md.includes("[Ada \\[Lovelace\\]](/contacts/a1)"), md);
check("a pipe in a cell cannot break the table", md.includes("Engineer \\| Stripe"), md);
check("a truncated list says so", md.includes("_Showing 2 of 3._"), md);
const stored = expandLists(answer, { r1: list });
check("the stored answer has the table in place of the list", stored.includes("| [Leo Chen](/contacts/b2) |") && !stored.includes("::list"), stored);
check("and keeps people blocks as directives", stored.includes("::people[a1,b2]"));
check("an unknown list is dropped when stored", !expandLists("::list[r7]", {}).includes("::list"));

console.log("\ncopy text");
const copy = directivesAsText(answer, (id) => ({ a1: "Ada", b2: "Leo" })[id], { r1: list });
check("people blocks copy as names, never the directive", copy.includes("- Ada\n- Leo") && !copy.includes("::people"), copy);
check("segments join with one blank line", !copy.includes("\n\n\n"), copy);

console.log("\ncard data");
const roleBlocks = {
  people: {
    a1: { name: "Ada", subtitle: "Head of Partnerships · Ramp", company: "Ramp" },
    b2: { name: "Leo", subtitle: "Engineer", company: "Plaid" },
    c3: { name: "Kim", subtitle: "Ramp", company: "Ramp" },
    d4: { name: "Sam", subtitle: "Designer" },
  },
  lists: {},
};
const roles = rolesById(undefined, roleBlocks);
check("the company comes off the streamed role line", roles.get("a1")?.role === "Head of Partnerships" && roles.get("a1")?.company === "Ramp", roles.get("a1"));
check("a roster title stays whole beside its company", roles.get("b2")?.role === "Engineer" && roles.get("b2")?.company === "Plaid", roles.get("b2"));
check("a line that is only the company is not said twice", roles.get("c3")?.role === null, roles.get("c3"));
check("an older stream with no company keeps its line", roles.get("d4")?.role === "Designer" && roles.get("d4")?.company === null, roles.get("d4"));
const landed = rolesById([{ id: "a1", title: "Partnerships", company: "Ramp Inc" }], roleBlocks);
check("retrieval's own row wins once the answer lands", landed.get("a1")?.role === "Partnerships" && landed.get("a1")?.company === "Ramp Inc", landed.get("a1"));
// A reopened chat has neither retrieval's rows nor the stream's blocks: the contact itself fills in.
const saved = { a1: { name: "Ada", title: "Partnerships", company: "Ramp", photoUrl: "/api/avatars/a1" } };
const reopened = rolesById(undefined, undefined, saved);
check("a reopened chat's people keep their role and company", reopened.get("a1")?.role === "Partnerships" && reopened.get("a1")?.company === "Ramp", reopened.get("a1"));
check("and their photo", photosById(undefined, saved).get("a1") === "/api/avatars/a1");
check("a live answer's own rows still win", rolesById([{ id: "a1", title: "CEO", company: "Plaid" }], undefined, saved).get("a1")?.company === "Plaid");
const recs = recsForIds(["a1", "zz"], [{ contact_id: "a1", recruiter_id: null, name: "Ada", reason: "", suggested_action: "", draft_message: "hi" }], roleBlocks);
check("a saved card with no reason borrows the role line; an unknown id draws nothing", recs.length === 1 && recs[0].reason === "Head of Partnerships · Ramp" && recs[0].draft_message === "hi", recs);

// Meeting, reminder and company cards (PR 3): checked against what the prompt showed, a
// company stored by its name so a reload needs no roster.
const things = splitDirectives("a\n::meeting[m1]\n::reminder[n1,n2]\n::company[r1]");
check(
  "meeting, reminder and company directives parse",
  things[1]?.kind === "meeting" && things[1].ids.join() === "m1" &&
    things[2]?.kind === "reminder" && things[2].ids.join() === "n1,n2" &&
    things[3]?.kind === "company" && things[3].key === "r1",
  things
);
const thingKnown = {
  people: new Set<string>(),
  lists: new Set(["r1", "r2"]),
  meetings: new Set(["m1"]),
  reminders: new Set(["n1", "n2", "n3", "n4"]),
  companies: new Map([["r1", "Stripe"]]),
};
const thingStripped = stripInvalidDirectives("::meeting[m1,mX]\n::meeting[mX]\n::reminder[n1,n2,n3,n4]\n::company[r1]\n::company[r2]", thingKnown);
check(
  "an unknown meeting is dropped, reminders capped, a company stored by name, a school roster refused",
  thingStripped.text === "::meeting[m1]\n::reminder[n1,n2,n3]\n::company[Stripe]",
  thingStripped.text
);
check("and counted", thingStripped.removed === 4, thingStripped.removed);
check(
  "a company already stored by name survives a second pass",
  stripInvalidDirectives("::company[Stripe]", thingKnown).text === "::company[Stripe]"
);
check(
  "a company directive with no roster at all is dropped",
  stripInvalidDirectives("::company[Stripe]", { people: new Set(), lists: new Set() }).text === ""
);
check("the stored answer keeps them as directives", expandLists("::meeting[m1]\n::company[Stripe]", {}) === "::meeting[m1]\n\n::company[Stripe]");
const thingCopy = directivesAsText("Your 3pm:\n::meeting[m1]\n::company[r1]", () => undefined, { r1: { ...list, kind: "company", label: "Stripe" } });
check("copying leaves meeting cards out and names the company", thingCopy === "Your 3pm:\n\nStripe", thingCopy);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll chat directive checks passed.");
process.exit(0);
