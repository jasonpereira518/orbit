/**
 * The people-pass zod schemas must accept model output that omits the new fields (older
 * prompts, terse models) and default them, so the capture path never throws on shape.
 * Run: npx tsx scripts/smoke-note-parse-schema.ts
 */
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-note-parse-schema";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-note-parse-schema";

import { multiPersonNoteParseSchema } from "../src/lib/ai";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

const minimalPerson = { name: "Sarah Chen", source_excerpt: "Coffee with Sarah." };
{
  const parsed = multiPersonNoteParseSchema.parse({ people: [minimalPerson] });
  check("presence defaults to participant", parsed.people[0].presence === "participant");
  check("mentions default to []", Array.isArray(parsed.mentions) && parsed.mentions.length === 0);
}
{
  const parsed = multiPersonNoteParseSchema.parse({
    people: [{ ...minimalPerson, presence: "mentioned" }],
    mentions: [{ name: "Raj", context: "her cofounder" }, { name: "Mira", context: null, near_person: "Sarah Chen" }],
  });
  check("presence mentioned round-trips", parsed.people[0].presence === "mentioned");
  check("mentions parsed", parsed.mentions.length === 2 && parsed.mentions[0].near_person === null && parsed.mentions[1].near_person === "Sarah Chen");
}
{
  const parsed = multiPersonNoteParseSchema.parse({ people: [{ ...minimalPerson, presence: "bogus" }] });
  check("unknown presence falls back to participant", parsed.people[0].presence === "participant");
}
{
  const parsed = multiPersonNoteParseSchema.parse({
    people: [minimalPerson],
    mentions: [{ name: "" }, { name: "   " }, { name: null, context: "x" }, { name: "Raj" }],
  });
  check("blank or missing mention names are dropped, not thrown", parsed.mentions.length === 1 && parsed.mentions[0].name === "Raj");
}
{
  const parsed = multiPersonNoteParseSchema.parse({ people: [minimalPerson] });
  check("relevance defaults to null when the model omits it", parsed.people[0].relevance === null);
  const scored = multiPersonNoteParseSchema.parse({ people: [{ ...minimalPerson, relevance: 4 }] });
  check("relevance round-trips", scored.people[0].relevance === 4);
  const odd = multiPersonNoteParseSchema.parse({
    people: [{ ...minimalPerson, relevance: 9, relationship_score_suggestion: 0, confidence: 92 }, minimalPerson],
  });
  check(
    "a score out of range is no score, and costs nobody else in the note",
    odd.people.length === 2 && odd.people[0].relevance === null && odd.people[0].relationship_score_suggestion === null && odd.people[0].confidence === null
  );
}
console.log("\nsmoke-note-parse-schema: all checks passed");
