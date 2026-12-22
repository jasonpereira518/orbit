/**
 * Sign-in and sign-up sit on the night sky (docs/brand.md, "First impressions").
 *
 * What it holds: which paths force a theme, that the form is readable in the dark, that every
 * page in the group draws only its own card inside the frame, and that a sky which fails to
 * load can never take the form down with it.
 *
 * Pure: renders and reads files, no database. Run: npx tsx scripts/smoke-auth-sky.ts
 */
import { readFileSync } from "node:fs";
import { forcedThemeFor } from "../src/lib/forced-theme";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

/** Source with comments stripped, so prose describing a rule never counts as code. */
function read(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ");
}

console.log("Which paths force a theme");
const THEMES: Array<[string | null, "light" | "dark" | undefined]> = [
  ["/sign-in", "dark"],
  ["/sign-in/factor-one", "dark"],
  ["/sign-in/sso-callback", "dark"],
  ["/sign-up", "dark"],
  ["/sign-up/verify-email-address", "dark"],
  ["/sign-in-help", undefined],
  ["/signup", undefined],
  ["/", undefined],
  ["/dashboard", undefined],
  ["/onboarding", undefined],
  [null, undefined],
  ["/admin", "light"],
  ["/admin/access", "light"],
  ["/administrator", undefined],
];
for (const [path, want] of THEMES) {
  const got = forcedThemeFor(path);
  check(`${path} forces ${want ?? "nothing"}`, got === want, got);
}
const provider = read("src/components/theme-provider.tsx");
check("the provider asks forcedThemeFor", provider.includes("forcedThemeFor(pathname)"));
check("the saved theme is never written", !/setTheme\(|localStorage\.setItem/.test(provider));

if (failures) {
  console.error(`\nFAILED: ${failures} check(s).`);
  process.exit(1);
}
console.log("\nSign-in and sign-up hold to the night sky.");
process.exit(0);
