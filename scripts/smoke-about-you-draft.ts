/**
 * The About-you step's local draft (ONBOARD-2): answers survive a reload or a return to
 * /onboarding, the step resumes on the screen the person left, and junk in storage never
 * comes back as an answer.
 *
 * Run: npx tsx scripts/smoke-about-you-draft.ts
 */
import {
  ABOUT_DRAFT_TTL_MS,
  aboutDraftKey,
  clearAboutDraft,
  readAboutDraft,
  writeAboutDraft,
  type AboutDraft,
} from "../src/lib/about-you-draft";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) return console.log(`  ok  ${label}`);
  failures += 1;
  console.log(`  FAIL ${label}${detail ? `: ${detail}` : ""}`);
}

function memory() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const draft: Omit<AboutDraft, "savedAt"> = {
  screen: "taps",
  url: "",
  lookedUp: false,
  aim: "internship",
  field: "software",
  timeline: "this_year",
  orgs: [
    { name: "Google", domain: "google.com", kind: "company" },
    { name: "University of Michigan", domain: null, kind: "school" },
  ],
  edits: { goal: "Land a software internship." },
};

console.log("round trip");
{
  const s = memory();
  const key = aboutDraftKey("user_a");
  check("the key is scoped by account", key !== aboutDraftKey("user_b") && key.includes("user_a"));
  writeAboutDraft(s, key, draft, 1_000);
  const back = readAboutDraft(s, key, 2_000);
  check("resumes on the screen the person left", back?.screen === "taps", JSON.stringify(back));
  check("keeps every tap", back?.aim === "internship" && back.field === "software" && back.timeline === "this_year");
  check("keeps the picked orgs with their kind", back?.orgs.map((o) => `${o.name}:${o.kind}`).join() === "Google:company,University of Michigan:school");
  check("keeps typed edits", back?.edits.goal === "Land a software internship.");
  clearAboutDraft(s, key);
  check("clear removes it", readAboutDraft(s, key) === null && s.m.size === 0);
}

console.log("\nnothing worth keeping is not a draft");
{
  const s = memory();
  const key = aboutDraftKey("u");
  writeAboutDraft(s, key, { screen: "link", url: "", lookedUp: false, aim: null, field: null, timeline: null, orgs: [], edits: {} });
  check("an untouched first screen writes nothing", s.m.size === 0);
  writeAboutDraft(s, key, { ...draft, screen: "link", aim: null, field: null, timeline: null, orgs: [], edits: {}, url: "linkedin.com/in/ada" });
  check("a typed URL alone is kept", readAboutDraft(s, key)?.url === "linkedin.com/in/ada");
}

console.log("\nexpired or junk drafts are dropped");
{
  const s = memory();
  const key = aboutDraftKey("u");
  writeAboutDraft(s, key, draft, 0);
  check("an old draft is dropped and removed", readAboutDraft(s, key, ABOUT_DRAFT_TTL_MS + 1) === null && s.m.size === 0);
  s.setItem(key, "{not json");
  check("unparseable is dropped", readAboutDraft(s, key) === null && s.m.size === 0);
  s.setItem(key, JSON.stringify({ ...draft, savedAt: Date.now(), aim: "astronaut", field: 7, screen: "elsewhere" }));
  const odd = readAboutDraft(s, key);
  check("unknown taps and screens fall back to empty and the first screen",
    odd?.aim === null && odd.field === null && odd.screen === "link", JSON.stringify(odd));
  s.setItem(key, JSON.stringify({
    ...draft,
    savedAt: Date.now(),
    orgs: [{ name: "Ok", domain: null, kind: "company" }, { name: 5 }, null, { name: "x".repeat(500), domain: null }],
    edits: { goal: "fine", evil: "x", intro: 3 },
  }));
  const cleaned = readAboutDraft(s, key);
  check("bad orgs are dropped", cleaned?.orgs.map((o) => o.name).join() === "Ok", JSON.stringify(cleaned?.orgs));
  check("only known string edits survive", JSON.stringify(cleaned?.edits) === JSON.stringify({ goal: "fine" }), JSON.stringify(cleaned?.edits));
  const broken = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("full"); },
    removeItem: () => { throw new Error("denied"); },
  };
  check("storage that throws reads as no draft", readAboutDraft(broken, key) === null);
  writeAboutDraft(broken, key, draft);
  clearAboutDraft(broken, key);
  check("and writing or clearing it does not throw", true);
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed\n`);
  process.exit(1);
}
console.log("\nAll About-you draft checks passed\n");
process.exit(0);
