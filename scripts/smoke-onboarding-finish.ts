/**
 * Leaving the onboarding stage. Both exits (quick setup's `completeOnboarding`, the tour's
 * `startInAppTour`) stamp the gate flag and then leave with a full page load. Neither action
 * may revalidate: a revalidating action re-renders the page it was posted to, /onboarding,
 * which redirects to the dashboard once the flag is set. That client redirect cut the tour's
 * launch animation short, and on quick setup (where the caller holds a transition open
 * through "Enter orbit") it fired in the same tick as the full load, so the dashboard was
 * fetched three times and the document arrived last.
 *
 * Run: npx tsx scripts/smoke-onboarding-finish.ts
 */
import { readFileSync } from "node:fs";
import { checker } from "./smoke/check";

const t = checker();

/** One exported action's source, comments dropped (they name the call they forbid). */
function action(file: string, name: string) {
  const src = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const start = src.indexOf(`export async function ${name}(`);
  const end = src.indexOf("\n}\n", start);
  if (start < 0 || end < 0) return null;
  return src.slice(start, end).replace(/\/\/.*$/gm, "");
}

const page = readFileSync("src/app/(clerk)/(app)/onboarding/page.tsx", "utf8").replaceAll("\r\n", "\n");
t.check(
  "the premise: /onboarding redirects to the dashboard once the stage is behind the person",
  /onboardingCompletedAt && !settings\.onboardingStep\) \{\s*redirect\("\/dashboard"\)/.test(page) &&
    /tourInProgress\(settings\)\) \{\s*redirect\("\/dashboard"\)/.test(page),
);

for (const [file, name] of [
  ["src/actions/onboarding.ts", "completeOnboarding"],
  ["src/actions/tour.ts", "startInAppTour"],
] as const) {
  const body = action(file, name);
  t.check(`${name} is found in ${file}`, body !== null);
  t.check(`${name} does not revalidate (its caller leaves with a full page load)`, body !== null && !/revalidate\w*\(|refresh\(/.test(body));
}

const scene = readFileSync("src/components/onboarding/orbit-scene.tsx", "utf8").replaceAll("\r\n", "\n");
t.check("Enter orbit lands with a full page load", /window\.location\.replace\(to\)/.test(scene));
t.check(
  "Enter orbit starts loading the destination before it waits out the scene",
  scene.indexOf("void fetch(to)") > 0 && scene.indexOf("void fetch(to)") < scene.indexOf("await sleep(left)"),
);

t.done("onboarding finish smoke tests");
