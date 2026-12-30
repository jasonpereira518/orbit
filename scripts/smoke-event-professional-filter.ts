import assert from "node:assert/strict";
import { isUnprofessionalParty } from "../src/lib/events/professional-filter";

console.log("\ndetecting unprofessional party and casual social events");

const unprofessionalCases = [
  { title: "Sarah's 30th Birthday Party" },
  { title: "Dave's Bday Bash & Beer Pong" },
  { title: "Mike & Jessica's Wedding Reception" },
  { title: "Bachelorette Party in Vegas" },
  { title: "Baby Shower for Emma" },
  { title: "Housewarming Party at our new apartment" },
  { title: "Austin Downtown Pub Crawl" },
  { title: "Sigma Chi Frat Party" },
  { title: "Super Bowl Tailgate Party" },
  { title: "Casual Hangout and Drinks", platform: "partiful" },
  { title: "Friday Night Rager", source: "partiful_ics" },
];

for (const c of unprofessionalCases) {
  const isParty = isUnprofessionalParty(c);
  assert.equal(isParty, true, `Should have flagged as unprofessional: ${c.title}`);
  console.log(`  ok    flagged unprofessional party: "${c.title}"`);
}

console.log("\npreserving strictly professional events (including professional mixers and launch parties)");

const professionalCases = [
  { title: "AI Engineering Summit 2026" },
  { title: "YC Demo Day Afterparty" },
  { title: "Tech Week Founder Launch Party" },
  { title: "San Francisco React Developers Meetup" },
  { title: "Autonomous Agents Hackathon" },
  { title: "B2B SaaS Founders Breakfast" },
  { title: "Venture Capital & Angel Investor Panel" },
  { title: "Cloud Architecture Fireside Chat" },
  { title: "Biotech & Healthcare Symposium" },
];

for (const c of professionalCases) {
  const isParty = isUnprofessionalParty(c);
  assert.equal(isParty, false, `Should NOT have flagged as unprofessional: ${c.title}`);
  console.log(`  ok    preserved professional event: "${c.title}"`);
}

console.log("\nAll professional filter checks passed.");
