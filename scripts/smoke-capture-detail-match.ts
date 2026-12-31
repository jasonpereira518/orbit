/**
 * The capture parse's per-person details are matched back to the people they describe by NAME.
 * A reply that reorders or drops someone must not put one person's fields on another, and a
 * person it skipped is asked about once more. Local PGlite, stubbed Gemini.
 * Run: npx tsx scripts/smoke-capture-detail-match.ts
 */
import "./smoke/_env";
process.env.ORBIT_AI_RESULT_CACHE = "off";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { userSettings } from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { matchDetailResults, parseMultiPersonNotesWithAI } from "../src/lib/ai";

const USER = "smoke-capture-detail-match-user";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok  ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/* ---- the matcher ---- */
const names = (...n: string[]) => n.map((name) => ({ name }));
check("exact names match whatever the order", JSON.stringify(matchDetailResults(["A B", "C D"], names("C D", "A B"))) === "[1,0]");
check("a missing person is null, and nobody takes their place", JSON.stringify(matchDetailResults(["A B", "C D", "E F"], names("E F", "A B"))) === "[1,null,0]");
check("a reply that dropped a middle name still matches", JSON.stringify(matchDetailResults(["Ana Maria Ruiz"], names("Ana Ruiz"))) === "[0]");
check("a one-word request matches the one reply starting with it", JSON.stringify(matchDetailResults(["Priya"], names("Priya Raman"))) === "[0]");
check("…but not when two replies could be them", JSON.stringify(matchDetailResults(["Priya"], names("Priya Raman", "Priya Shah"))) === "[null]");
check("one reply answers at most one request", JSON.stringify(matchDetailResults(["Sam Lee", "Sam Lee"], names("Sam Lee"))) === "[0,null]");
check("a different person with the same first name is not a match", JSON.stringify(matchDetailResults(["Sam Lee"], names("Sam Fox"))) === "[null]");

/* ---- the parse, against a stub that gets it wrong ---- */
const PEOPLE = ["Alice Ng", "Bob Ray", "Cara Lee", "Dan Fox", "Eve Poe"];
const COMPANY: Record<string, string> = { "Alice Ng": "A-Co", "Bob Ray": "B-Co", "Cara Lee": "C-Co", "Dan Fox": "D-Co", "Eve Poe": "E-Co" };
const detailCalls: string[][] = [];
/** What the provider answers when somebody is asked about once more, on their own. */
let secondAsk: { status: number; message: string } | null = null;
/** How the stub misbehaves: which detail replies come back cut off mid-JSON. */
let cutOff: "never" | "first-reply" | "first-batch" | "always" = "never";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/generativelanguage/.test(url)) return realFetch(input, init);
  const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
  const body = (typeof raw === "string" ? JSON.parse(raw) : {}) as {
    systemInstruction?: { parts?: Array<{ text?: string }> };
    contents?: Array<{ parts?: Array<{ text?: string }> }>;
  };
  const system = (body.systemInstruction?.parts ?? []).map((p) => p.text ?? "").join("");
  const user = (body.contents ?? []).flatMap((c) => (c.parts ?? []).map((p) => p.text ?? "")).join("");
  let reply: unknown = {};
  let broken = false;
  if (/identify every distinct person/.test(system)) {
    reply = { shared_notes: [], interaction_date: null, people: PEOPLE.map((name) => ({ name, presence: "participant" })), mentions: [] };
  } else if (/structured contact fields for a batch/.test(system)) {
    const asked = PEOPLE.filter((n) => new RegExp(`\\d\\. ${n}`).test(user.split("EXTRACT FULL DETAILS")[1] ?? ""));
    detailCalls.push(asked);
    if (secondAsk && asked.length === 1 && asked[0] === "Cara Lee") return Response.json({ error: { message: secondAsk.message } }, { status: secondAsk.status });
    broken =
      cutOff === "always" || (cutOff === "first-batch" && asked.length === 4) || (cutOff === "first-reply" && detailCalls.length === 1);
    const entry = (name: string) => ({ name, company: COMPANY[name], source_excerpt: `${name} said hello` });
    if (asked.length === 4 && cutOff === "never") {
      // The wrong answer: reversed, and Cara left out.
      reply = { people: asked.filter((n) => n !== "Cara Lee").reverse().map(entry) };
    } else {
      reply = { people: asked.map(entry) };
    }
  } else if (/structured contact data from networking notes/.test(system)) {
    reply = {
      shared_notes: [],
      interaction_date: null,
      mentions: [],
      people: [
        { name: "Alice Ng", company: "A-Co", relationship_score_suggestion: 85, relevance: "high", confidence: 92 },
        { name: "Bob Ray", company: "B-Co", relationship_score_suggestion: 4, relevance: 3, confidence: 0.9 },
      ],
    };
  }
  return Response.json({
    candidates: [{ content: { role: "model", parts: [{ text: broken ? '{"people": [{"name": "Al' : JSON.stringify(reply) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
  });
}) as typeof fetch;

async function main() {
  const db = await getDb();
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await db.insert(userSettings).values({ userId: USER, aiProvider: "gemini", aiModel: "gemini-3.8-flash", geminiApiKeyEncrypted: encrypt("fake-gemini") });

  const notes = PEOPLE.map((n) => `${n} came to the dinner and we talked about their company at length. `.repeat(8)).join("\n") + "x".repeat(2600);
  const out = await parseMultiPersonNotesWithAI(USER, notes);
  const companyOf = (name: string) => out.people.find((p) => p.name === name)?.company ?? null;

  console.log("\nA reply that reverses the people and skips one");
  check("everyone is in the result, in the order they were found", JSON.stringify(out.people.map((p) => p.name)) === JSON.stringify(PEOPLE), JSON.stringify(out.people.map((p) => p.name)));
  check("each person has their OWN company, not their neighbour's", PEOPLE.every((n) => companyOf(n) === COMPANY[n]), JSON.stringify(PEOPLE.map(companyOf)));
  check("the skipped person was asked about once more, on their own", detailCalls.some((c) => c.length === 1 && c[0] === "Cara Lee"), JSON.stringify(detailCalls));

  const withSecondAsk = async (answer: typeof secondAsk) => {
    secondAsk = answer;
    const realWarn = console.warn;
    let warned = "";
    console.warn = (line: unknown) => void (warned += `${String(line)}\n`);
    const { people } = await parseMultiPersonNotesWithAI(USER, notes).finally(() => { console.warn = realWarn; secondAsk = null; });
    return { thin: people.some((p) => p.name === "Cara Lee" && !p.company), reported: warned.includes("[orbit:capture.parse.missing-details]"), seen: warned || JSON.stringify(people.map((p) => [p.name, p.company])) };
  };
  // The limit first: a place is reported once a minute, so after the other it would say nothing either way.
  const limited = await withSecondAsk({ status: 429, message: "Rate limit reached" });
  check("when that second ask meets the provider's limit they keep their name, and nothing is reported", limited.thin && !limited.reported, limited.seen);
  const broken = await withSecondAsk({ status: 500, message: "Internal error" });
  check("when it breaks they keep their name, and the failure is reported", broken.thin && broken.reported, broken.seen);

  console.log("\nA reply that cannot be read costs as little as it can");
  const parseWith = async (mode: typeof cutOff) => {
    cutOff = mode;
    detailCalls.length = 0;
    return parseMultiPersonNotesWithAI(USER, notes).catch((err: unknown) => err as Error);
  };
  const companies = (r: Awaited<ReturnType<typeof parseWith>>) =>
    r instanceof Error ? r.message : r.people.map((p) => `${p.name}=${p.company ?? "-"}`).join();
  const everyone = PEOPLE.map((n) => `${n}=${COMPANY[n]}`).join();
  const once = await parseWith("first-reply");
  check("cut off once: asked again, and nobody loses anything", companies(once) === everyone, companies(once));
  const batchLost = await parseWith("first-batch");
  check(
    "one batch never readable: its people keep their names, the other batch its details",
    companies(batchLost) === "Alice Ng=-,Bob Ray=-,Cara Lee=-,Dan Fox=-,Eve Poe=E-Co",
    companies(batchLost)
  );
  check("nothing readable at all is still a failed parse, not a page of bare names", (await parseWith("always")) instanceof Error);

  cutOff = "never";
  const scored = await parseMultiPersonNotesWithAI(USER, "Met Alice Ng and Bob Ray.").catch((err: unknown) => err as Error);
  check(
    "a score out of range is no score, not a lost note",
    !(scored instanceof Error) && scored.people.length === 2 && scored.people[0].relationship_score_suggestion === null &&
      scored.people[0].company === "A-Co" && scored.people[1].relationship_score_suggestion === 4,
    scored instanceof Error ? scored.message.slice(0, 160) : JSON.stringify(scored.people.map((p) => [p.name, p.relationship_score_suggestion]))
  );

  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll capture detail-matching checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
