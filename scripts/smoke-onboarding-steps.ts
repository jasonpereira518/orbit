/**
 * The first-run flow's step ids: what the server accepts, where a stored step resumes on
 * each path, which progress node each step lights, and which setup steps the facts skip.
 *
 * The old tour's allowlist silently rejected one of its own steps, so a refresh there
 * resumed two steps back. Every step here must round-trip, and a retired tour or wizard id
 * stored for an account mid-flow when the flows merged must restart cleanly.
 *
 * Run: npx tsx scripts/smoke-onboarding-steps.ts
 */
import { readFileSync } from "node:fs";
import {
  ONBOARDING_PATHS,
  ONBOARDING_STEPS,
  PATH_STAGES,
  RETIRED_STEPS,
  STAGE_LABELS,
  firstStep,
  isOnboardingPath,
  isOnboardingStep,
  mainLine,
  nextStep,
  pathSummary,
  prevStep,
  resumeStep,
  stageOf,
  stepAllowedOnPath,
} from "../src/lib/onboarding-steps";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

const ALL = { connectConfigured: true };
const BARE = { connectConfigured: false };

function main() {
  console.log("Onboarding steps…");

  console.log("\nevery step round-trips on a path that allows it");
  for (const step of ONBOARDING_STEPS) {
    check(`"${step}" is accepted`, isOnboardingStep(step));
    if (RETIRED_STEPS.includes(step)) continue;
    const path = ONBOARDING_PATHS.find((p) => stepAllowedOnPath(step, p));
    check(`"${step}" is allowed on some path`, path != null);
    if (step !== "welcome" && path) {
      check(`"${step}" resumes as itself on ${path}`, resumeStep(step, path) === step);
    }
  }

  console.log("\nanything else restarts at welcome");
  for (const legacy of ["dashboard", "contacts", "recruiters", "reminders", "intro", "review", "add-people", "highlights", "done", "", "toString", "__proto__"]) {
    check(`"${legacy}" is rejected`, !isOnboardingStep(legacy));
    check(`"${legacy}" resumes at welcome`, resumeStep(legacy, "tour") === "welcome");
  }
  check("null resumes at welcome", resumeStep(null, "quick") === "welcome");
  check("a step with no path resumes at welcome", resumeStep("connect", null) === "welcome");
  check("an off-path step resumes at welcome", resumeStep("overview", "tour") === "welcome");
  check("launch is off the quick path", resumeStep("launch", "quick") === "welcome");
  check("bogus paths are rejected", !isOnboardingPath("wizard") && !isOnboardingPath("__proto__"));

  console.log("\nprogress stages");
  for (const path of ONBOARDING_PATHS) {
    for (const stage of PATH_STAGES[path]) {
      check(`${path}: "${stage}" has a label`, typeof STAGE_LABELS[stage] === "string" && STAGE_LABELS[stage].length > 0);
      check(`${path}: "${stage}" lights itself`, stageOf(stage, path) === stage);
    }
  }
  for (const step of ["capture", "manual", "triage"] as const) {
    check(`"${step}" lights the people node`, stageOf(step, "quick") === "people");
  }
  check("import lights people", stageOf("import", "quick") === "people");
  check("quick goes people first", mainLine("quick", ALL).join(">") === "welcome>about>people>connect>overview");
  check("the tour is welcome, connect, launch", mainLine("tour", ALL).join(">") === "welcome>about>connect>launch");
  check("no configured provider skips connect", !mainLine("tour", BARE).includes("connect") && !mainLine("quick", BARE).includes("connect"));
  for (const path of ONBOARDING_PATHS) {
    for (const facts of [ALL, BARE]) check(`${path}: first step is about (${facts.connectConfigured})`, firstStep(path, facts) === "about");
    check(`${path}: about is allowed, lights itself, resumes as itself, goes back to welcome`, stepAllowedOnPath("about", path) && stageOf("about", path) === "about" && resumeStep("about", path) === "about" && prevStep("about", path, ALL) === "welcome");
  }
  check("about leads to people on quick and connect on the tour", nextStep("about", "quick", ALL) === "people" && nextStep("about", "tour", ALL) === "connect");
  check("STAGE_LABELS.about", STAGE_LABELS.about === "About you");
  check("quick: people → connect → overview", nextStep("people", "quick", ALL) === "connect" && nextStep("connect", "quick", ALL) === "overview");
  check("quick, bare: people goes straight to the overview", nextStep("people", "quick", BARE) === "overview");
  check("tour: after connect comes the launch", nextStep("connect", "tour", ALL) === "launch");
  check("the last step has no next", nextStep("launch", "tour", ALL) === null && nextStep("overview", "quick", ALL) === null);
  check("welcome has no previous", prevStep("welcome", "tour", ALL) === null);
  check("a branch step's neighbours are its node's", nextStep("capture", "quick", ALL) === "connect" && prevStep("triage", "quick", ALL) === "about");
  check("quick branch steps all lead to connect", (["triage", "capture", "manual", "import"] as const).every((b) => nextStep(b, "quick", ALL) === "connect"));
  check("quick branch steps skip to overview when bare", nextStep("triage", "quick", BARE) === "overview");
  const flow = readFileSync("src/components/onboarding/onboarding-flow.tsx", "utf8");
  check("the flow never jumps straight to overview", !/goTo\(\s*["']overview["']\s*\)/.test(flow));
  for (const retired of RETIRED_STEPS) {
    check(`a stored "${retired}" resumes on quick's first step`, resumeStep(retired, "quick", ALL) === "about");
    check(`a stored "${retired}" resumes on the tour's first step`, resumeStep(retired, "tour", ALL) === "about");
    check(`a stored "${retired}" resumes on about when nothing is configured`, resumeStep(retired, "tour", BARE) === "about");
  }
  check("a stored tour import resumes on the tour's first step", resumeStep("import", "tour", ALL) === "about");
  check("a stored quick import still resumes as itself", resumeStep("import", "quick", ALL) === "import");
  check("STAGE_LABELS covers exactly the stages", Object.keys(STAGE_LABELS).sort().join(",") === "about,connect,launch,overview,people,welcome");


  console.log("\nthe welcome cards promise only what the progress bar shows (ONBOARD-14)");
  for (const path of ONBOARDING_PATHS) {
    check(`${path}: names accounts when connect is on`, /account/.test(pathSummary(path, ALL)));
    check(`${path}: no accounts promised when connect is off`, !/account/.test(pathSummary(path, BARE)));
  }

  console.log("\nreplaying from Settings opens the chosen path, not the welcome (ONBOARD-11)");
  const actions = readFileSync("src/actions/onboarding.ts", "utf8");
  const reset = actions.slice(actions.indexOf("export async function resetOnboarding"));
  check("resetOnboarding stores About you when a path is chosen and the terms are current", /onboardingStep: opts\.path && !needsTermsAcceptance\(settings\.termsVersion\) \? firstStep\(opts\.path, \{ connectConfigured: true \}\) : "welcome"/.test(reset));
  check("…which resumes on About you", resumeStep(firstStep("tour", ALL), "tour", BARE) === "about" && resumeStep(firstStep("quick", ALL), "quick", BARE) === "about");
  console.log("\nAll onboarding step checks passed.");
}

try {
  main();
  process.exit(0);
} catch (e) {
  console.error("\nFAILED:", e);
  process.exit(1);
}
