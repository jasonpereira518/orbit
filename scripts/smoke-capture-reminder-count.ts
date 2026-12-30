/**
 * The capture summary's Save button counts every reminder the save writes — action items
 * and fallback follow-ups included — and the save writes exactly that many. Fixture: the
 * 2026-09-15 audit note, whose button said "1 reminder" before a save that wrote 4.
 * Run: npx tsx scripts/smoke-capture-reminder-count.ts
 */
import "./smoke/_env";
process.env.ORBIT_AI_RESULT_CACHE = "off";
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-capture-reminder-count";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-capture-reminder-count";

import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { captureJobs, contacts, ignoredPeople, noteBatches, reminders, userSettings } from "../src/db/schema";
import { createCaptureJob, getCaptureJobById, recordCaptureChoicesRow, recordCaptureDecisionRow } from "../src/lib/capture-jobs";
import { runCaptureJobById } from "../src/lib/capture-job-runner";
import { runCaptureParse } from "../src/lib/capture-parse";
import { defaultReminderKeys, plannedCaptureReminders, savedNames, saveButtonLabel } from "../src/lib/capture/review-reducer";
import type { CaptureParseResult } from "../src/lib/capture/types";
import { choicesFromSuggestions, suggestionsFromChoices } from "../src/components/capture/capture-summary";
import { encrypt } from "../src/lib/crypto";
import { NO_ENGINES } from "../src/lib/decisions/engine";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";
import type { PersonResearcher } from "../src/lib/web-research";
import { run } from "./smoke/_env";

const USER = "smoke-capture-reminder-count-user";
const NOTE =
  "Founders dinner in Durham last night. Sat next to Priya Raman, who runs growth at Loom and used to be at Stripe with Tom. She's hiring a PM and offered to intro me to their head of partnerships. Also met Sarah Chen again (OpenAI) - she wants the retrieval write-up by Friday and mentioned her colleague Devon is working on evals. Devon didn't give a last name. Follow up with Priya next week about the PM role.";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

type Parsed = CaptureParseResult["items"][number]["parsed"];
function person(name: string, over: Partial<Parsed> = {}): Parsed {
  return {
    name, company: null, role: null, presence: "participant", location: null, email: null, linkedin_url: null,
    met_at: "Founders dinner in Durham", topics: [], action_items: [], follow_up_recommendation: null, follow_up_days: null,
    relationship_score_suggestion: 3, relevance: null, tags: [], summary: null, key_facts: [], opportunities: [],
    shared_interests: [], suggested_next_message: null, confidence: 0.9, interaction_date: "2026-09-14", low_confidence_fields: [],
    implied_next_steps: [],
    ...over,
  };
}

function fakeParse(corpus: string): CaptureParseResult {
  const card = (key: string, parsed: Parsed) => ({ key, notes: NOTE, parsed, duplicates: [], suggestedMergeId: null, sharedNoteTexts: [], interactionDate: "2026-09-14", interactionType: "meeting_note", opportunities: [], impliedSteps: [], cadence: null });
  return {
    items: [
      card("0-Priya Raman", person("Priya Raman", { company: "Loom", role: "Head of Growth", action_items: ["Follow up with Priya next week about the PM role"], follow_up_recommendation: "Follow up about the PM role" })),
      card("1-Sarah Chen", person("Sarah Chen", { company: "OpenAI", action_items: ["Send Sarah the retrieval write-up"] })),
      card("2-Devon", person("Devon", { relationship_score_suggestion: 2 })),
    ],
    sharedNotes: [],
    interactionDate: "2026-09-14",
    interactionType: "meeting_note",
    anchorIso: "2026-09-15",
    anchorBasis: "note",
    hints: {},
    sourceText: corpus,
    sourceHash: hashSourceNote(corpus),
    suggestedReminders: [
      { key: "0-next week", title: "Follow up with Priya about the PM role", description: null, rawDatePhrase: "next week", dueDateIso: "2026-09-21", yearInferred: false, personName: "Priya Raman", actionKind: "follow_up", confidenceScore: 80, sourceExcerpt: "Follow up with Priya next week about the PM role.", dateBasis: "relative", anchorIso: "2026-09-15", origin: "explicit", rationale: null },
    ],
    suggestionsSkipped: { relative: 1, unverifiable: 0, past: 0, relativePhrases: ["by Friday"] },
    mentions: [{ text: "Tom", context: "used to be at Stripe with Tom", nearPerson: "Priya Raman", contactId: null, confidence: 0, matchedBy: null }],
    mentionedOnly: [],
  };
}

const deps = { parse: async (_userId: string, corpus: string) => fakeParse(corpus), enrich: false };

/**
 * The smoke runner shares one PGlite across every script, and several (admin analytics'
 * engagement counts) total saved captures across ALL users — so this leaves nothing behind.
 */
async function cleanup() {
  const db = await getDb();
  await db.delete(captureJobs).where(eq(captureJobs.userId, USER));
  await db.delete(ignoredPeople).where(eq(ignoredPeople.userId, USER));
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(noteBatches).where(eq(noteBatches.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
}

run(async () => {
  const db = await getDb();
  await cleanup();
  try {
    await ensureUserSettings(USER);

    const job = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: NOTE });
    await runCaptureJobById(job.id, deps);
    const decidedAt = new Date().toISOString();
    await recordCaptureDecisionRow(USER, job.id, "0-Priya Raman", { decision: "accept", index: 0, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt });
    await recordCaptureDecisionRow(USER, job.id, "1-Sarah Chen", { decision: "accept", index: 1, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt });
    await recordCaptureDecisionRow(USER, job.id, "2-Devon", { decision: "accept", index: 2, mergeContactId: null, relationshipScore: 2, tagNames: [], decidedAt });

    const row = (await getCaptureJobById(job.id))!;
    const ticked = new Set(defaultReminderKeys(row.result!.suggestedReminders));
    const planned = plannedCaptureReminders(
      row.result!,
      row.decisions,
      row.result!.suggestedReminders.filter((s) => ticked.has(s.key)).map((s) => ({ title: s.title, dueDateIso: s.dueDateIso, dateBasis: s.dateBasis, personName: s.personName }))
    );
    console.log("Planned…");
    check("two reminders planned: Priya's dated follow-up and Sarah's action item", planned.length === 2, JSON.stringify(planned.map((p) => [p.kind, p.title])));
    check("Priya's duplicate action item is not planned", !planned.some((p) => p.title === "Follow up with Priya next week about the PM role"));
    check("the button says so", saveButtonLabel({ meeting: false, contacts: 3, reminders: planned.length }) === "Save 3 contacts + 2 reminders");
    check("label: singular and meeting forms", saveButtonLabel({ meeting: true, contacts: 1, reminders: 1 }) === "Save meeting + 1 contact + 1 reminder");
    check("label: nothing to count", saveButtonLabel({ meeting: false, contacts: 0, reminders: 0 }) === "Save");
    check("label: opportunities count too", saveButtonLabel({ meeting: false, contacts: 1, reminders: 0, opportunities: 2 }) === "Save 1 contact + 2 opportunities");

    console.log("\nSaved…");
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, job.id));
    const saved = await runCaptureJobById(job.id, deps);
    check("the save lands", saved?.status === "saved", `${saved?.status} ${saved?.error}`);
    check("the save writes exactly what the button promised", saved?.result?.saved?.remindersCreated === planned.length, JSON.stringify(saved?.result?.saved));
    const rows = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check(
      "the rows are the planned titles",
      JSON.stringify(rows.map((r) => r.title).sort()) === JSON.stringify(planned.map((p) => p.title).sort()),
      JSON.stringify(rows.map((r) => r.title))
    );

    console.log("\nAn edited reminder title is what gets saved…");
    await cleanup(); // also drops the batch, so findBatchForCorpus can't short-circuit the second save of NOTE
    await ensureUserSettings(USER);
    const edited = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: NOTE });
    await runCaptureJobById(edited.id, deps);
    await recordCaptureDecisionRow(USER, edited.id, "0-Priya Raman", { decision: "accept", index: 0, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt });
    const editedRow = (await getCaptureJobById(edited.id))!;
    const onScreen = suggestionsFromChoices(editedRow.result!, editedRow.decisions?.reminders).map((s) =>
      s.key === "0-next week" ? { ...s, title: "  Send Priya the PM deck  " } : s
    );
    const choices = choicesFromSuggestions(onScreen, editedRow.result!.suggestedReminders);
    check("the stored choices carry the edit, trimmed", choices.overrides["0-next week"]?.title === "Send Priya the PM deck", JSON.stringify(choices));
    check("a reload shows the edit", suggestionsFromChoices(editedRow.result!, choices).find((s) => s.key === "0-next week")?.title === "Send Priya the PM deck");
    check(
      "an untouched title stores nothing",
      choicesFromSuggestions(suggestionsFromChoices(editedRow.result!, undefined), editedRow.result!.suggestedReminders).overrides["0-next week"] === undefined
    );
    await recordCaptureChoicesRow(USER, edited.id, { reminders: choices });
    await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, edited.id));
    const editedSaved = await runCaptureJobById(edited.id, deps);
    check("the edited capture saves", editedSaved?.status === "saved", `${editedSaved?.status} ${editedSaved?.error}`);
    const editedTitles = (await db.query.reminders.findMany({ where: eq(reminders.userId, USER) })).map((r) => r.title);
    check("the reminder carries the edited title", editedTitles.includes("Send Priya the PM deck"), JSON.stringify(editedTitles));
    check("  not the parsed one", !editedTitles.includes("Follow up with Priya about the PM role"), JSON.stringify(editedTitles));

    console.log("\nA reminder keeps its person when the notes and the card spell them differently…");
    {
      type Card = { name: string; savedAs?: string; skip?: boolean };
      /** One dated reminder about `named`: who the save gives it to, and whether the button counted right. */
      const whoGets = async (cards: Card[], named: string, picked?: string) => {
        await cleanup();
        await ensureUserSettings(USER);
        const base = fakeParse(NOTE);
        const result: CaptureParseResult = {
          ...base,
          items: cards.map((c, i) => ({ ...base.items[0]!, key: `${i}-${c.name}`, parsed: person(c.name) })),
          suggestedReminders: [{ ...base.suggestedReminders[0]!, key: "r", title: "Send the retrieval write-up", personName: named }],
          mentions: [],
        };
        const own = { parse: async () => result, enrich: false };
        const { id } = await createCaptureJob(USER, { sourceKind: "messy", status: "queued", inputText: NOTE });
        await runCaptureJobById(id, own);
        for (const [index, c] of cards.entries()) {
          await recordCaptureDecisionRow(USER, id, `${index}-${c.name}`, {
            decision: c.skip ? "skip" : "accept", index, mergeContactId: null, relationshipScore: 3, tagNames: [], decidedAt, ...(c.savedAs ? { edits: { name: c.savedAs } } : {}),
          });
        }
        if (picked) await recordCaptureChoicesRow(USER, id, { reminders: { checked: ["r"], overrides: { r: { personName: picked } } } });
        const before = (await getCaptureJobById(id))!;
        const nameOf = savedNames(before.result!.items, before.decisions);
        const counted = plannedCaptureReminders(before.result!, before.decisions, [
          { title: "Send the retrieval write-up", dueDateIso: "2026-09-21", dateBasis: "relative", personName: nameOf(named, picked) },
        ]).length;
        await db.update(captureJobs).set({ status: "saving", claimToken: null }).where(eq(captureJobs.id, id));
        await runCaptureJobById(id, own);
        const people = await db.query.contacts.findMany({ where: eq(contacts.userId, USER) });
        const made = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
        const dated = made.find((r) => r.title === "Send the retrieval write-up");
        const who = people.find((c) => c.id === dated?.contactId)?.fullName ?? "nobody";
        return `${who}, ${made.length} made, ${counted} counted`;
      };
      const is = async (label: string, want: string, cards: Card[], named: string, picked?: string) => {
        const got = await whoGets(cards, named, picked);
        check(label, got === want, `${got}, wanted ${want}`);
      };
      await is("a last name added on the card", "Devon Lee, 1 made, 1 counted", [{ name: "Devon", savedAs: "Devon Lee" }], "Devon");
      await is("a misheard name put right on the card", "Siobhan Byrne, 1 made, 1 counted", [{ name: "Shavon", savedAs: "Siobhan Byrne" }], "Shavon");
      await is("the notes say only the first name", "Priya Raman, 1 made, 1 counted", [{ name: "Priya Raman" }], "Priya");
      await is("the notes leave out an accent", "José Ruiz, 1 made, 1 counted", [{ name: "José Ruiz" }], "Jose");
      await is("a first name two people here share is nobody's", "nobody, 3 made, 3 counted", [{ name: "Alex Kim" }, { name: "Alex Wu" }], "Alex");
      await is("  nor the other one's once one is told apart", "nobody, 3 made, 3 counted", [{ name: "Alex", savedAs: "Alex Kim" }, { name: "Alex" }], "Alex");
      await is("  unless the user picked who", "Alex, 2 made, 2 counted", [{ name: "Alex", savedAs: "Alex Kim" }, { name: "Alex" }], "Alex", "Alex");
      await is("someone left out does not hand theirs to a namesake", "nobody, 2 made, 2 counted", [{ name: "Devon", skip: true }, { name: "Devon Lee" }], "Devon");
      await is("a person picked, then renamed", "Sam Wu, 2 made, 2 counted", [{ name: "Priya Raman" }, { name: "Sam", savedAs: "Sam Wu" }], "Priya Raman", "Sam");
    }

    console.log("\nThe two readings of one note agree on who is who…");
    {
      await cleanup();
      await db.insert(userSettings).values({ userId: USER, aiProvider: "gemini", aiModel: "gemini-3.8-flash", geminiApiKeyEncrypted: encrypt("fake-gemini") });
      const read = async (cardName: string, note: string, lookUp?: PersonResearcher) => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const raw = String(init?.body ?? (input instanceof Request ? await input.clone().text() : "{}"));
          const system = (JSON.parse(raw).systemInstruction?.parts ?? []).map((x: { text?: string }) => x.text ?? "").join("");
          const reply = /extract dated commitments/.test(system)
            ? {
                commitments: [{ title: "Send the retrieval write-up", detail: null, raw_date_phrase: "January 12", date: "2027-01-12", date_kind: "absolute", year_stated: false, person_name: "Priya", kind: "email", confidence: 0.9, source_excerpt: "Send Priya the retrieval write-up on January 12." }],
                cadences: [{ raw_phrase: "catch up monthly", person_name: "Priya", source_excerpt: "Priya wants to catch up monthly." }],
              }
            : { shared_notes: [], interaction_date: null, mentions: [], people: [{ name: cardName, presence: "participant", company: "Loom", role: "Head of Growth", relationship_score_suggestion: 3, confidence: 0.9, source_excerpt: "Coffee with Priya" }] };
          return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(reply) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } });
        }) as typeof fetch;
        try {
          const out = await runCaptureParse(USER, note, null, { now: new Date("2026-12-28T15:00:00Z"), timeZone: "UTC", goals: [], engines: NO_ENGINES, ...(lookUp ? { lookUpNewPeople: { researcher: lookUp } } : {}) });
          return `${out.items[0]?.parsed.name}: every ${out.items[0]?.cadence?.days ?? "?"} days, reminder for ${out.suggestedReminders[0]?.personName}`;
        } finally {
          globalThis.fetch = realFetch;
        }
      };
      const tail = "Head of Growth at Loom. Send Priya the retrieval write-up on January 12. Priya wants to catch up monthly.";
      const full = await read("Priya Raman", `Coffee with Priya Raman, ${tail}`);
      check("a first name in one and the full name in the other", full === "Priya Raman: every 30 days, reminder for Priya Raman", full);
      const looked = await read("Priya", `Coffee with Priya, ${tail}`, async () => ({
        sources: [{ url: "https://www.linkedin.com/in/priyaraman", title: "Priya Raman" }],
        json: JSON.stringify({ match: "confident", name: "Priya Raman", headline: "Head of Growth at Loom", current: { organization: "Loom", title: "Head of Growth" }, location: null, summary: "x", talkingPoints: [], experiences: [] }),
      }));
      check("and when the web filled in the rest of the name", looked === "Priya Raman: every 30 days, reminder for Priya Raman", looked);
    }
  } finally {
    await cleanup();
  }
});
