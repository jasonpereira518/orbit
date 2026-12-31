import type { LargeNetworkFixture, SearchFixtureContact } from "./eval-ai-fixtures";

/**
 * `count` look-alikes from the fixture's pools, the same every run (a fixed-seed PRNG), with
 * one interaction note per third of them so the note search has more than the targets to sift.
 * Throws when a pool value would match a base-network filter: a generated "Stanford" alum
 * would turn chat-02's answer into a guess.
 */
export function generateDistractors(large: LargeNetworkFixture, base: SearchFixtureContact[]) {
  const p = large.pools;
  // Per field, as the filters match: a company filter never reads a location.
  for (const [field, pool] of [["company", p.companies], ["school", p.schools], ["location", p.locations], ["industry", p.industries]] as const) {
    for (const value of pool) {
      const v = value.toLowerCase();
      const hit = base.map((c) => c[field].toLowerCase()).find((b) => v.includes(b) || b.includes(v));
      if (hit) throw new Error(`large-network ${field} "${value}" collides with base-network "${hit}"`);
    }
  }
  let seed = 42;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs: string[]) => xs[Math.floor(rand() * xs.length)];
  const names = p.firstNames.flatMap((f) => p.lastNames.map((l) => `${f} ${l}`));
  if (large.distractors > names.length) throw new Error("not enough name combinations for the distractors");
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  const contacts: SearchFixtureContact[] = [];
  const notes: LargeNetworkFixture["notes"] = [];
  for (let i = 0; i < large.distractors; i++) {
    const email = `d${String(i).padStart(3, "0")}@distractor.example`;
    contacts.push({
      email, fullName: names[i], company: pick(p.companies), title: pick(p.titles), school: pick(p.schools),
      industry: pick(p.industries), location: pick(p.locations), notes: pick(p.notes), tags: [],
    });
    if (i % 3 === 0) {
      notes.push({ id: `distractor-${i}`, email, date: `2026-0${1 + (i % 9)}-15`, type: "note", text: pick(p.interactionNotes) });
    }
  }
  return { contacts, notes };
}
