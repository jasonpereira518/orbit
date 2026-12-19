/**
 * Sprint B onboarding copy: capture is the recommended way to add people, "later" is a real
 * button, highlights say "Uses AI credits", and Settings explains Free's allowance.
 *
 * Run: npx tsx scripts/smoke-onboarding-copy.ts
 */
import { readFileSync } from "node:fs";
import { FREE_AI_EXPLAINER, freeAiExplainer } from "../src/lib/ai-access-copy";
import { PLAN_CONFIG } from "../src/lib/plans/plan-config";
import { applyPlanOverrides, limitRuleRow, parsePlanRules } from "../src/lib/plans/plan-overrides";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

const people = readFileSync("src/components/onboarding/steps/people-step.tsx", "utf8");
check("capture is marked recommended", /id: "capture",[\s\S]{0,300}recommended: true/.test(people));
check("'later' is a Button, not a text link", /<Button[^>]*onClick=\{onLater\}/.test(people));
check("the step no longer calls itself the last step", !/eyebrow="Last step"/.test(people));
const highlights = readFileSync("src/components/onboarding/steps/highlights-step.tsx", "utf8");
check("the highlight tag says Uses AI credits", highlights.includes("Uses AI credits") && !highlights.includes("Needs AI key"));
check("the overview subtitle no longer says tags show what needs a key", !highlights.includes("needs a key") && highlights.includes("uses AI credits"));
// Onboarding capture runs on the durable capture job, like /capture, so a reload resumes the
// review instead of dropping it: the page hands the open job down, the step renders CaptureFlow.
// Goals in Settings speak to the people Orbit is for: a student's goal, not a founder's.
const goalsSettings = readFileSync("src/components/settings/goals-settings.tsx", "utf8");
check("the Settings goal placeholder is a student example",
  goalsSettings.includes('placeholder="e.g. Land a summer 2027 internship in product design"') && !goalsSettings.includes("Raise seed round"));
const onboardingPage = readFileSync("src/app/(clerk)/(app)/onboarding/page.tsx", "utf8");
const captureStep = readFileSync("src/components/onboarding/steps/capture-step.tsx", "utf8");
check("the onboarding page loads the open capture job", onboardingPage.includes("getActiveCaptureJob()"));
check("the onboarding capture step runs on CaptureFlow, not the job-less panel",
  /CaptureFlow/.test(captureStep) && /initialJob=/.test(captureStep) && !captureStep.includes("BulkNotesPanel"));
const captureFlow = readFileSync("src/components/capture/capture-flow.tsx", "utf8");
check("capture never opens on the meeting tab (recording lives on /meetings)",
  /const opened = initial === "meeting" \? "messy" : initial;/.test(captureFlow));
check("embedded capture hands off only a save it saw happen, never a stale saved job",
  /seenUnsavedRef\.current !== job\.id\) \{\s*clearCaptureJob\(\);\s*return;/.test(captureFlow));
const chapters = readFileSync("src/components/onboarding/highlights/chapters.ts", "utf8");
check("the ask chapter no longer says it runs on your key", !chapters.includes("Runs on the AI key you bring"));
check("the Settings explainer names both numbers",
  FREE_AI_EXPLAINER === "Free includes 50 AI credits a month and 25 to start. Add your own key to use AI with no limit", FREE_AI_EXPLAINER);
const raised = applyPlanOverrides(PLAN_CONFIG, parsePlanRules([limitRuleRow("free", "monthlyCredits", 80)]));
check("…and follows the effective plan table", freeAiExplainer(raised).startsWith("Free includes 80 AI credits a month"), freeAiExplainer(raised));
check("the highlights name the plan a locked line unlocks on", highlights.includes("unlockTagPlan("));

// The About you step: skippable on every screen, never waits on the self-lookup, and only a
// confident lookup prefills or is sent to the save.
const about = readFileSync("src/components/onboarding/steps/about-step.tsx", "utf8");
const flow = readFileSync("src/components/onboarding/onboarding-flow.tsx", "utf8");
check("the stage renders the About you step", /step === "about" && \([\s\S]{0,200}<AboutStep/.test(flow));
// ONBOARD-4: the first screen's only ways on are Continue and "I don't use LinkedIn"; the skip
// on the later screens says how far it reaches.
check("'Skip About you' is a Button that skips without saving", /<Button[^>]*onClick=\{skip\}[^>]*>\s*Skip About you/.test(about));
check("no screen says the ambiguous 'Skip for now'", !about.includes("Skip for now"));
check("the LinkedIn screen has no footer skip", /key="link"[\s\S]{0,600}footer=\{null\}/.test(about));
// ONBOARD-2: answers live in a per-account local draft until Save, and a skip or a save clears it.
check("the step restores and writes a per-account draft",
  about.includes("readAboutDraft(window.localStorage") && about.includes("writeAboutDraft(window.localStorage") && about.includes("aboutDraftKey(userId)"));
check("save and skip both clear the draft",
  /function forgetDraft\(\) \{[\s\S]{0,120}clearAboutDraft\(window\.localStorage/.test(about) &&
  /forgetDraft\(\);\s*onNext\(\)/.test(about) && /function skip\(\) \{[\s\S]{0,80}forgetDraft\(\);\s*onSkip\(\)/.test(about));
check("the flow hands the step the account id", /<AboutStep[\s\S]{0,200}userId=\{userId\}/.test(flow));
// ONBOARD-5: no "understood" without a lookup, placeholders that read as examples, and a plain
// Save when there is nothing to confirm.
check("without a lookup the review is 'Check your details'",
  about.includes("Check your details") && /prefill \? "Here’s what Orbit understood" : "Check your details"/.test(about));
check("every review placeholder starts with 'e.g.'",
  [...about.matchAll(/placeholder="([^"]*)"/g)].filter((m) => !m[1].startsWith("linkedin.com")).every((m) => m[1].startsWith("e.g. ")));
check("the review button says Save when every field is empty", /\? "Save" : "Looks right"/.test(about));
check("a school picked on 2 of 3 fills School", about.includes("dreamSchools.join(\", \")"));
// ONBOARD-6: Enter picks the highlighted suggestion; schools get their own goal clause.
const combo = readFileSync("src/components/onboarding/org-combobox.tsx", "utf8");
check("the first suggestion is highlighted as you type", /<Autocomplete\.Root[\s\S]{0,200}autoHighlight/.test(combo));
check("Enter before suggestions land waits for them", combo.includes("enterPending"));
check("picked orgs carry their kind", /kind: row\.add \? null : row\.kind/.test(combo));
check("the goal sentence keeps schools apart", /composeGoalSentence\([\s\S]{0,120}dreamSchools\)/.test(about));
// ONBOARD-13: the Quick setup goal preview is labelled as an example and uses the tour's cast.
const previews = readFileSync("src/components/onboarding/highlights/previews.tsx", "utf8");
const goalsPreview = previews.slice(previews.indexOf("export function GoalsPreview"), previews.indexOf("export function CapturePreview"));
check("the goals preview says it is an example", goalsPreview.includes("A goal like") && goalsPreview.includes("Example") && !goalsPreview.includes("Your goal"));
check("the goals preview draws its people from the tour cast", goalsPreview.includes("examplePerson(") && !/Maya Chen|Daniel Ruiz|Ama Owusu/.test(goalsPreview));
check("there is a no-LinkedIn way through", about.includes("I don’t use LinkedIn"));
check("an unconfirmed lookup says so", about.includes("We couldn’t confirm this is you"));
check("the lookup is a fetch to the route, never awaited",
  about.includes('fetch("/api/onboarding/self-lookup"') && /void lookUpSelf\(parsed\.url\)/.test(about) &&
  !/await (fetch\("\/api\/onboarding\/self-lookup"|lookUpSelf\()/.test(about));
check("the step imports no lookup server action",
  !/import[^;]*lookUp[^;]*from "@\/actions\//.test(about) && !readFileSync("src/actions/about-you.ts", "utf8").includes("lookUpSelfForUser"));
check("Field chips wait for an aim (a field with no aim is not saved)",
  /label="Field"[\s\S]{0,200}disabled=\{!aim\}/.test(about) && /if \(!next\) setField\(null\)/.test(about));
check("only a confident lookup becomes the prefill", /status === "confident" \? lookup\.prefill : null/.test(about));
const kit = readFileSync("src/components/onboarding/onboarding-ui.tsx", "utf8");
check("chips are toggle buttons", /<button[\s\S]{0,120}aria-pressed=/.test(kit) && /<ToggleGroup\s+label="Your aim"/.test(about));
check("the confirm row is majors for students, the headline for people already working",
  /majorsRow \? \([\s\S]{0,120}Your major\(s\)[\s\S]{0,600}What you do now/.test(about) && about.includes("asksForMajors(aim)"));
check("'When' is a segmented switch", /label="When"\s+look="segment"/.test(about));
check("dream orgs take companies, schools and organizations, with suggestions",
  about.includes("Dream companies &amp; schools") && about.includes("Companies, schools or organizations · up to ${MAX_COMPANIES}") && /<OrgCombobox\s+id="about-company"/.test(about));
check("the URL field has a visible label", /<Field[^>]*label="Your LinkedIn profile"/.test(about));

// The visual revision: path cards say how long each path takes, the mark replaces the app
// logo inside onboarding only, and it moves by CSS (stopped by the reduced-motion clamp).
const welcome = readFileSync("src/components/onboarding/steps/welcome-step.tsx", "utf8");
check("the tour card says About 5 minutes", /title="Guided tour"[\s\S]{0,200}time="About 5 minutes\."/.test(welcome));
check("quick setup says About 2 minutes", /title="Quick setup"[\s\S]{0,200}time="About 2 minutes\."/.test(welcome));
check("the old 'about a minute' line is gone", !/About a minute/i.test(welcome));
const launch = readFileSync("src/components/onboarding/steps/launch-step.tsx", "utf8");
check("onboarding uses OnboardingMark, not OrbitLogo",
  [flow, welcome, launch].every((src) => src.includes("<OnboardingMark") && !src.includes("OrbitLogo")));
const mark = readFileSync("src/components/onboarding/onboarding-mark.tsx", "utf8");
const sprite = readFileSync("src/components/brand/planet-mark-sprite.tsx", "utf8");
check("the mark's moon laps by CSS (under the planet, then over it), not SMIL",
  !/<animate/.test(mark) && /<PlanetMarkSprite[\s\S]{0,120}lapSeconds=\{5\}/.test(mark) &&
    /planet-mark-far"[\s\S]+planet-mark-body"[\s\S]+planet-mark-near"/.test(sprite));
check("the mark is decorative", /aria-hidden/.test(sprite));
check("the goals chapter comes first", /HIGHLIGHT_CHAPTERS: HighlightChapter\[\] = \[[\s\S]{0,300}id: "goals"/.test(chapters));
const dashboard = readFileSync("src/components/dashboard/dashboard-sections.tsx", "utf8");
check("the setup checklist asks for a goal when none is set", /id: "about",\s*label: "Tell Orbit what you’re going for"/.test(dashboard));

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nonboarding-copy: ok");
process.exit(0);
