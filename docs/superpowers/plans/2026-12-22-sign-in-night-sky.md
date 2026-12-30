# Night-sky sign-in and sign-up. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sign-in and sign-up sit on the landing page's night sky: the form on the left and the solar system on the right from 1024px up, the form centred on the stars below that.

**Architecture:** A new layout for the `(auth)` route group draws the sky, the logo and the two columns, so the scenery stays mounted while pages and sign-in steps change inside it. `ThemeProvider` forces dark on these paths the way it already forces light on `/admin`. The form gets its own Clerk appearance, which fixes the unreadable email box.

**Tech Stack:** Next.js 16 App Router, React, Tailwind v4, `@clerk/nextjs` 7, next-themes, tsx smoke scripts.

**Spec:** `docs/superpowers/specs/2026-12-22-sign-in-night-sky-design.md` (approved 2026-12-22, planets on the right)

**Branch:** `claude/sign-in-night-sky`, worktree `.claude/worktrees/sign-in-sky`, cut from `origin/main` e7648549e.

## Global Constraints

- Split at `lg` (1024px). Below it, neither the solar system's code nor its pictures are requested.
- `LandingStarfield`, `LandingSolarSystem`, the logo, the form's wording and every redirect stay as they are.
- The form never waits for the sky, and a sky that fails to load never takes the form down.
- Scenery is `aria-hidden`, `pointer-events-none`, and never over the form. Apart from the logo's "Orbit", no text sits directly on it: every message is on a card.
- Night tokens only (`bg-night-sky`, `text-night-ink`): no hex classes, no new colours. Use `font-heading`, not the long spelling (`smoke-page-shell` counts it).
- `theme.css` is not edited: four open pull requests (#888, #885, #877, #773) already change it.
- Clerk's rules sit outside any CSS layer and beat utility classes, so form styling is written as style objects.
- Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/layout.md` and `error.md` before Task 3 (AGENTS.md).
- Commit after each task, locally. Push and open a pull request only when Jason says so.

## Review Focus

1. The star or planet code fails to download: an error thrown by this layout is not caught by `(auth)/error.tsx`, so without its own guard the whole sign-in page would go. Expected: a plain dark page with a working form. (Task 3)
2. A wrong email or code: the field must still turn red, not keep the new resting edge. (Task 2, seen in Task 4)
3. Someone tabbing through the form: the email box must still show its focus ring. (Task 2, seen in Task 4)
4. A light-theme user: leaving these pages must bring light back, with the saved theme untouched. (Task 1, seen in Task 4)
5. Resizing or rotating across 1024px with an email half typed: the text must survive. (Task 4)

## Files

| File | Responsibility |
|---|---|
| Create `src/lib/forced-theme.ts` | Which paths force a theme. Pure. |
| Modify `src/components/theme-provider.tsx` | Use it in place of `isAdminPath`. |
| Modify `src/lib/clerk-appearance.ts` | Add the sign-in pages' appearance. |
| Create `src/components/auth/auth-scenery.tsx` | The sky, the wide-only solar system, and the guard around each. |
| Create `src/app/(clerk)/(auth)/layout.tsx` | The frame: sky, logo, two columns. |
| Modify both `(auth)` `page.tsx` files, `(auth)/error.tsx`, `src/components/auth/invite-signed-in-notice.tsx` | Draw only their own card. |
| Modify `src/components/loading/page-skeletons.tsx` | `AuthPageSkeleton` becomes a card the size of the form. |
| Create `scripts/smoke-auth-sky.ts` | One test for all of it, registered as `pure`. |

---

### Task 1: Sign-in and sign-up are always dark

**Files:**
- Create: `src/lib/forced-theme.ts`, `scripts/smoke-auth-sky.ts`
- Modify: `src/components/theme-provider.tsx:22-34`, `scripts/run-smoke.ts` (manifest)

**Interfaces:**
- Produces: `forcedThemeFor(pathname: string | null): "light" | "dark" | undefined`

- [ ] **Step 1: Install.** Run `npm ci --engine-strict=false` in the worktree. A real install, not a junction to another worktree.

- [ ] **Step 2: Write the failing test** in `scripts/smoke-auth-sky.ts`, with the `check(label, ok, detail?)` helper the other smokes use, and add `"smoke-auth-sky": "pure"` to the manifest beside `smoke-marketing-footer`.

```ts
const THEMES: Array<[string | null, "light" | "dark" | undefined]> = [
  ["/sign-in", "dark"], ["/sign-in/factor-one", "dark"], ["/sign-in/sso-callback", "dark"],
  ["/sign-up", "dark"], ["/sign-up/verify-email-address", "dark"],
  ["/sign-in-help", undefined], ["/signup", undefined], ["/", undefined],
  ["/dashboard", undefined], ["/onboarding", undefined], [null, undefined],
  ["/admin", "light"], ["/admin/access", "light"], ["/administrator", undefined],
];
for (const [path, want] of THEMES) check(`${path} forces ${want ?? "nothing"}`, forcedThemeFor(path) === want);

const provider = readFileSync("src/components/theme-provider.tsx", "utf8");
check("the provider asks forcedThemeFor", provider.includes("forcedThemeFor(pathname)"));
check("the saved theme is never written", !/setTheme\(|localStorage\.setItem/.test(provider));
```

- [ ] **Step 3: Run it.** `npx tsx scripts/run-smoke.ts --only smoke-auth-sky`. Expected: FAIL, `forced-theme` not found.

- [ ] **Step 4: Implement `forcedThemeFor`.** A path matches a prefix when it equals it or continues with `/`. In the provider, `const forcedTheme = forcedThemeFor(pathname) ?? props.forcedTheme`, and `isAdminPath` goes. Keep the comment on why the theme is forced at the root, extended to name both cases.

- [ ] **Step 5: Refresh the marketing pages' style list.** `npm run css:site`. The root layout reaches the new file, so `src/app/site-sources.css` gains one line for it. Discard any change that is only line endings.

- [ ] **Step 6: Run** `npx tsx scripts/run-smoke.ts --only smoke-auth-sky smoke-clerk-free-site`. Expected: both pass.

- [ ] **Step 7: Commit** `feat(auth): sign-in and sign-up always use the dark theme`

---

### Task 2: The email box is readable in the dark

**Files:**
- Modify: `src/lib/clerk-appearance.ts`, both `(auth)` `page.tsx` files, `scripts/smoke-auth-sky.ts`

**Interfaces:**
- Produces: `clerkAuthAppearance`, everything in `clerkAppearance` plus the values below. `clerkAppearance` itself does not change, so account windows elsewhere look the same.

- [ ] **Step 1: Write the failing test.** Read the `.dark` block of `theme.css` the way `smoke-tier-contrast.ts` does, and use `contrastRatio` from `src/lib/contrast`.

```ts
const field = clerkAuthAppearance.elements.formFieldInput;
const edgeKey = Object.keys(field).find((k) => "boxShadow" in Object(field[k as keyof typeof field]));
check("the box uses --muted", field.backgroundColor === "var(--muted)");
check("the hint uses --muted-foreground", field["&::placeholder"].color === "var(--muted-foreground)");
check("hint text is at least 4.5:1", contrastRatio(dark("--muted-foreground"), dark("--muted")) >= 4.5);
check("typed text is at least 4.5:1", contrastRatio(dark("--card-foreground"), dark("--muted")) >= 4.5);
check("the edge is at least 3:1 on the card", contrastRatio(dark("--input"), dark("--card")) >= 3);
check("focus and error keep Clerk's own edge", ["focus", "error", "warning"].every((s) => edgeKey?.includes(s)));
check("no resting edge outside that rule", !("boxShadow" in field));
check("the human check is dark too", clerkAuthAppearance.captcha.theme === "dark");
check("other Clerk windows are unchanged", !("formFieldInput" in clerkAppearance.elements));
for (const page of PAGES) check(`${page} uses it`, read(page).includes("appearance={clerkAuthAppearance}"));
```

`PAGES` is the two `(auth)` `page.tsx` paths.

- [ ] **Step 2: Run it.** Expected: FAIL, `clerkAuthAppearance` is not exported.

- [ ] **Step 3: Implement.** The exact values, since the selector is the decision:

```ts
formFieldInput: {
  backgroundColor: "var(--muted)",
  "&::placeholder": { color: "var(--muted-foreground)" },
  // At rest only: Clerk's focus ring and its red and amber edges must still win.
  "&:not(:focus):not([data-feedback='error']):not([data-feedback='warning'])": {
    boxShadow: "0 0 0 1px var(--input)",
  },
},
// Background only: Clerk marks the active and wrong code boxes with their edge.
otpCodeFieldInput: { backgroundColor: "var(--muted)" },
```

Plus `captcha: { theme: "dark" }`: Clerk's default follows the computer's setting, which would put a white box on the dark form. Both pages pass `clerkAuthAppearance`.

- [ ] **Step 4: Run it.** Expected: PASS. Computed while planning: hint 6.5:1, typed text 14.2:1, edge 3.4:1.

- [ ] **Step 5: Commit** `fix(auth): make the sign-in field readable in the dark`

---

### Task 3: The sky, the logo and the two columns

**Files:**
- Create: `src/components/auth/auth-scenery.tsx`, `src/app/(clerk)/(auth)/layout.tsx`
- Modify: both `(auth)` `page.tsx` files, `(auth)/error.tsx`, `src/components/auth/invite-signed-in-notice.tsx`, `src/components/loading/page-skeletons.tsx:560-572`, `docs/brand.md` ("First impressions"), `scripts/smoke-auth-sky.ts`

**Interfaces:**
- Consumes: `clerkAuthAppearance` (Task 2)
- Produces, from `auth-scenery.tsx` (`"use client"`): `AuthSky()`, `AuthSolarSystem()`, and `SceneryBoundary`, a class component that renders `null` once a child throws

- [ ] **Step 1: Write the failing test.**

```ts
const html = renderToStaticMarkup(createElement(AuthLayout, null, createElement("i", { id: "form" })));
check("the page is the night sky", html.includes("landing-root") && html.includes("bg-night-sky"));
check("the logo leads home", /<a[^>]*aria-label="Orbit home"[^>]*href="\/"|<a[^>]*href="\/"[^>]*aria-label="Orbit home"/.test(html));
check("one main landmark", html.split('<main id="main-content"').length === 2);
check("the form comes before the planets", html.indexOf('id="form"') > 0 && html.indexOf('id="form"') < html.indexOf("data-auth-planets"));
check("the server sends no planet pictures", !html.includes("/landing/planets/"));

const broken = new SceneryBoundary({ children: "sky" });
broken.state = SceneryBoundary.getDerivedStateFromError();
check("a sky that fails draws nothing", broken.render() === null);
check("both pieces are guarded", read(SCENERY).split("<SceneryBoundary>").length === 3);

for (const file of [...PAGES, INVITE]) check(`${file} leaves the page to the frame`, !/min-h-dvh|bg-background/.test(read(file)));
for (const page of PAGES) check(`${page} holds the form's place`, read(page).includes("fallback={<AuthPageSkeleton />}"));
for (const file of [...PAGES, INVITE, ERROR]) check(`${file} puts its message on a card`, read(file).includes("bg-card"));
check("the placeholder is a card, not a page", !/min-h-dvh|bg-background/.test(renderToStaticMarkup(createElement(AuthPageSkeleton))));
```

- [ ] **Step 2: Run it.** Expected: FAIL, the layout is not found.

- [ ] **Step 3: Implement `auth-scenery.tsx`.**
  - `AuthSky`: `<LandingStarfield />` in an `aria-hidden` wrapper, `pointer-events-none fixed inset-0 z-0 opacity-0 transition-opacity duration-celestial ease-house has-[canvas]:opacity-100`. The canvas mounts late, so `:has` starts the fade when it arrives. Opacity only.
  - `AuthSolarSystem`: a `data-auth-planets` `aria-hidden` wrapper, always present so the column keeps its width, `pointer-events-none hidden w-full max-w-[min(100%,35rem,calc(100svh-11rem))] justify-self-end lg:block`. `<LandingSolarSystem />` mounts inside it only while `useMediaQuery("(min-width: 1024px)")` is true. Hiding with CSS alone would still download the pictures.
  - Each piece is inside its own `<SceneryBoundary>`.

- [ ] **Step 4: Implement `layout.tsx`**, a server component:
  - Root: `landing-root relative min-h-dvh overflow-x-clip bg-night-sky text-night-ink`, then `<AuthSky />`.
  - Header: `absolute inset-x-0 top-0 z-20 mx-auto w-full max-w-[77rem] px-5 py-5 lg:px-10`, holding the same logo link as `/upgrade` (`OrbitLogo size="sm"`, "Orbit" in `font-heading`).
  - `<main id="main-content">`: `relative z-10 mx-auto grid min-h-dvh w-full max-w-[77rem] items-center gap-12 px-5 py-19 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:px-10`. These are the landing hero's columns, so the planets stay on the same side and in the same column.
  - First cell: `flex min-w-0 justify-center lg:justify-start` around `children`. Second cell: `<AuthSolarSystem />`.

- [ ] **Step 5: Slim the pages.**
  - Both pages return the bare `<SignIn>` or `<SignUp>` with `fallback={<AuthPageSkeleton />}`.
  - "Authentication is not configured" and the invite notice lose their full-page wrapper and become a card: `w-full max-w-[25rem] rounded-xl border border-border bg-card p-8 text-center`. Their words, buttons and behaviour stay. The not-configured card drops its own logo and "Orbit" heading, because the frame shows both.
  - `error.tsx` wraps `ErrorFallback` in the same card, `max-w-lg` and no padding (it has its own). `ErrorFallback` is shared by every route group and does not change.
  - `AuthPageSkeleton` becomes a `LoadingRegion` card, `h-[28rem] w-[min(25rem,calc(100vw-2.5rem))] rounded-xl border border-border bg-card p-8 min-[30em]:h-[25.5rem]`: the form's measured size on a phone (350 by 449) and wider (400 by 409).

- [ ] **Step 6: Point `docs/brand.md` at it.** After "The switch to the light app happens once, as onboarding begins.", add: "The frame is `src/app/(clerk)/(auth)/layout.tsx`; a page in that group draws only its own card."

- [ ] **Step 7: Run** `npx tsx scripts/run-smoke.ts --only smoke-auth-sky smoke-page-shell smoke-public-routes` and `npm run typecheck`. Expected: `smoke-auth-sky`, `smoke-public-routes` and the type check pass. `smoke-page-shell` is a known failure on Windows; compare its output with `main`'s and accept no new line.

- [ ] **Step 8: Commit** `feat(auth): sign-in and sign-up join the night sky`

---

### Task 4: See it work, then run every check

**Files:** none, unless a check finds a fault. Fix a fault in the task that owns it, with a test line where one can hold it.

- [ ] **Step 1: Start the app with the real form.** Take only Orbit's two development Clerk keys from the main checkout, and never its database address. Do not print them.

```bash
export $(grep -E '^(NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY|CLERK_SECRET_KEY)=' /c/JASON/College/Projects/orbit/.env.local | tr -d '"\r')
export DATABASE_URL= ORBIT_PGLITE_DIR="$(cygpath -m "$(mktemp -d)")"
node node_modules/next/dist/bin/next dev --port 3177
```

Confirm the key starts with `pk_test` and that the process runs from this worktree before the first request.

- [ ] **Step 2: Check it in a browser**, with a throwaway Playwright script kept outside the repo, driving the installed Chrome.

| Check | Passes when |
|---|---|
| 390, 768, 1024, 1440 and 2560 wide, and 1280 by 560 | No sideways scrolling; every field and button can be reached; no planet's box meets the form's box, sampled for 10 seconds |
| 390 and 768 wide | No request for `/landing/planets/` |
| Star and planet code blocked | The form still shows and takes typing |
| Type an email, go 1440 to 800 to 1440 wide | The text is still there |
| Tab to the email box | A visible focus ring |
| Submit `not-an-email` | A red edge and Clerk's message |
| Reduced motion on | Two pictures 3 seconds apart are identical |
| Saved theme light, load `/sign-in`, click the logo | The page is dark, then `/` is `light` on `<html>`, and the saved theme is still `light` |
| `/sign-in` to `/sign-up` through the form's link | The star canvas is the same element |
| `/sign-up` | The form fits, or the page scrolls to all of it. If sign-ups are off for development too, say so |
| Browser console | No new errors |

- [ ] **Step 3: Show Jason.** Send pictures of sign-in at 1440 and 390 and sign-up at 1440, plus a short recording of the sky arriving. He reviews the look before anything is pushed.

- [ ] **Step 4: Stop the dev server**, run `node scripts/list-source-readers.mjs --update` (the new test reads source files), then run the full checks. The first group can run together. The suite and the build each need their own database folder, so give each a fresh `ORBIT_PGLITE_DIR`.

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run check:sources
```

```bash
npm test
```

```bash
npm run build && node scripts/check-bundle-budget.mjs
```

Expected: all pass, apart from the Windows-only suite failures `main` already has (compare against a run on `origin/main`; no new name may appear). Budget: 405 KB for a route. Record `/sign-in` before and after.

- [ ] **Step 5: Commit** any fixes and the updated `scripts/smoke/source-readers.json`: `test(auth): cover the sign-in sky`

- [ ] **Step 6: Leave one check to Jason.** Only a real account can finish a sign-in: the code-entry boxes, the return from Google and LinkedIn, and landing in the app in his own theme.
