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
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AuthLayout from "../src/app/(clerk)/(auth)/layout";
import { SceneryBoundary } from "../src/components/auth/auth-scenery";
import { AuthPageSkeleton } from "../src/components/loading/page-skeletons";
import { clerkAppearance, clerkAuthAppearance } from "../src/lib/clerk-appearance";
import { contrastRatio, MIN_CONTRAST } from "../src/lib/contrast";
import { forcedThemeFor } from "../src/lib/forced-theme";

const PAGES = [
  "src/app/(clerk)/(auth)/sign-in/[[...sign-in]]/page.tsx",
  "src/app/(clerk)/(auth)/sign-up/[[...sign-up]]/page.tsx",
];
const ERROR = "src/app/(clerk)/(auth)/error.tsx";
const INVITE = "src/components/auth/invite-signed-in-notice.tsx";
const CLOSED = "src/components/auth/sign-ups-closed-notice.tsx";
const SCENERY = "src/components/auth/auth-scenery.tsx";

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

console.log("\nThe form is readable in the dark");
const css = readFileSync("src/app/theme.css", "utf8");
const darkStart = css.indexOf(".dark {");
const darkBlock = css.slice(darkStart, css.indexOf("\n}", darkStart));
/** A colour token's value in the dark theme. */
function dark(name: string): string {
  const m = darkBlock.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`${name} is not a hex colour in .dark`);
  return m[1];
}
const field = clerkAuthAppearance.elements.formFieldInput;
const edgeKey = Object.keys(field).find((k) => "boxShadow" in Object(field[k as keyof typeof field]));
check("the box uses --muted", field.backgroundColor === "var(--muted)");
check("the hint uses --muted-foreground", field["&::placeholder"].color === "var(--muted-foreground)");
const hint = contrastRatio(dark("--muted-foreground"), dark("--muted"));
check(`hint text is at least ${MIN_CONTRAST}:1`, hint >= MIN_CONTRAST, hint);
const typed = contrastRatio(dark("--card-foreground"), dark("--muted"));
check(`typed text is at least ${MIN_CONTRAST}:1`, typed >= MIN_CONTRAST, typed);
const edge = contrastRatio(dark("--input"), dark("--card"));
check("the edge is at least 3:1 on the card", edge >= 3, edge);
check(
  "focus, error, warning and success keep Clerk's own edge",
  ["focus", "error", "warning", "success"].every((state) => edgeKey?.includes(state)),
  edgeKey,
);
check("no resting edge outside that rule", !("boxShadow" in field));
check("the human check is dark too", clerkAuthAppearance.captcha.theme === "dark");
check("other Clerk windows are unchanged", !("formFieldInput" in clerkAppearance.elements));
for (const page of PAGES) {
  check(`${page} uses it`, read(page).includes("appearance={clerkAuthAppearance}"));
}

console.log("\nThe frame");
const html = renderToStaticMarkup(createElement(AuthLayout, null, createElement("i", { id: "form" })));
check("the page is the night sky", html.includes("landing-root") && html.includes("bg-night-sky"));
check(
  "the logo leads home",
  /<a[^>]*aria-label="Orbit home"[^>]*href="\/"|<a[^>]*href="\/"[^>]*aria-label="Orbit home"/.test(html),
);
check("one main landmark", html.split('<main id="main-content"').length === 2);
check(
  "the form comes before the planets",
  html.indexOf('id="form"') > 0 && html.indexOf('id="form"') < html.indexOf("data-auth-planets"),
);
const planetsTag = html.match(/<div data-auth-planets[^>]*>/)?.[0] ?? "";
check("the planets stand on the left of the form", planetsTag.includes("lg:order-first"), planetsTag);
check("the wider column is the planets' one", html.includes("lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]"));
check("the form keeps to the right", /class="[^"]*lg:justify-end[^"]*"><i id="form"/.test(html));
const formTag = html.match(/<div class="[^"]*">(?=<i id="form")/)?.[0] ?? "";
check(
  "the form fades in only while planets glide",
  /<main[^>]*\bgroup\/auth\b/.test(html) && /group-has-\[\[data-gliding\]\]\/auth:animate-/.test(formTag),
  formTag,
);
check(
  "the planets pass behind the form",
  /class="(?=[^"]*\brelative\b)[^"]*\bz-10\b[^"]*"><i id="form"/.test(html) && !/\bz-/.test(planetsTag),
);
check(
  "and behind the landing page's words on the way back",
  /<motion\.div\s+className="relative z-\[1\] max-w-3xl"/.test(read("src/components/landing/hero-pin.tsx")),
);
check("the server sends no planet pictures", !html.includes("/landing/planets/"));

console.log("\nA sky that fails to load");
const broken = new SceneryBoundary({ children: "sky" });
check("a sky that loads is drawn", broken.render() === "sky");
broken.state = SceneryBoundary.getDerivedStateFromError();
check("a sky that fails draws nothing", broken.render() === null);
check("both pieces are guarded", read(SCENERY).split("<SceneryBoundary>").length === 3);

console.log("\nEvery page draws only its own card");
for (const file of [...PAGES, INVITE, CLOSED]) {
  check(`${file} leaves the page to the frame`, !/min-h-dvh|bg-background/.test(read(file)));
}
for (const page of PAGES) {
  check(`${page} holds the form's place`, read(page).includes("fallback={<AuthPageSkeleton />}"));
}
for (const file of [...PAGES, INVITE, CLOSED, ERROR]) {
  check(`${file} puts its message on a card`, read(file).includes("bg-card"));
}
const placeholder = renderToStaticMarkup(createElement(AuthPageSkeleton));
check("the placeholder is a card, not a page", placeholder.includes("bg-card") && !/min-h-dvh|bg-background/.test(placeholder));

if (failures) {
  console.error(`\nFAILED: ${failures} check(s).`);
  process.exit(1);
}
console.log("\nSign-in and sign-up hold to the night sky.");
process.exit(0);
