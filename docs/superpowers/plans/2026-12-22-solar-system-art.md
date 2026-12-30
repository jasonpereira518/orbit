# Solar System Art Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a slowly orbiting 3D solar system above "Your sky is empty" on `/graph`.

**Architecture:** Blender renders eight small stills. A hook-free component stacks them, and CSS carries each planet round a tilted orbit. Every planet is drawn twice, once clipped to the far half (under the sun) and once to the near half (over it).

**Tech Stack:** Blender Cycles (CPU), sharp, React 19, CSS modules, tsx smoke scripts.

**Spec:** `docs/superpowers/specs/2026-12-22-solar-system-art-design.md`
**Approved look:** direction B in `docs/superpowers/specs/2026-12-22-solar-system-art-reference/` (`solar3.py` renders it, `build.cjs` animates it, the `.html` shows it).

## Global Constraints

- Branch `claude/solar-system-art`, cut from `origin/main`. The spec and plan are committed; the reference folder is **never** committed.
- Node 24: `export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"`. After switching branch run `npm ci --ignore-scripts`.
- One Blender process at a time, CPU only. Parallel GPU renders crashed this Mac on 2026-12-22.
- Eight WebP files in `public/brand/solar-system/`, at most 60 KB in total.
- Dark version only, 160px wide, one image size, no new dependencies.
- Motion uses transform and opacity only. No hooks and no runtime JavaScript. Decorative, so `aria-hidden`.
- Every element's own style is the start pose, because the reduced-motion clamp in `theme.css` ends each animation on it.
- Untouched: the logo, the planet mark, the nine space objects, "Nobody here yet", "No stars match" and the star chart.
- Before each code commit run `/verify`. Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Do not push or open a PR until Jason says so.

## Review Focus

1. **Phone held sideways:** the card must still show "Add contact", so the art hides when the window is 480px tall or less. (Task 2 test, Task 3 check)
2. **Orbit's own Reduce motion setting, not just the system one:** the planets rest in the start pose, not bunched at 3 o'clock. (Task 2 test, Task 3 check)
3. **Someone with contacts:** no solar system image is requested. (Task 3 test and check)
4. **A planet crossing the left or right edge of its orbit**, where the far and near copies meet: no gap or flicker. (Task 3 check)
5. **Screen readers:** the art adds nothing before the "Your sky is empty" text. (Task 2 test)

## Files

| File | Job |
|---|---|
| `scripts/brand/render-solar-system.py` (new) | Renders eight PNGs |
| `scripts/brand/pack-solar-system.ts` (new) | PNG to WebP, enforces 60 KB |
| `public/brand/solar-system/*.webp` (new) | The images |
| `src/components/brand/solar-system.tsx`, `solar-system.module.css` (new) | The component |
| `scripts/smoke-solar-system.ts` (new), `scripts/run-smoke.ts` | The check and its registration |
| `src/components/graph/graph-canvas-flow.tsx` | Shows it in the empty card |
| `docs/brand.md` | Entry and rule exception |

---

### Task 1: Images

**Files:** Create `scripts/brand/render-solar-system.py`, `scripts/brand/pack-solar-system.ts`, `scripts/smoke-solar-system.ts`, `public/brand/solar-system/`. Modify `scripts/run-smoke.ts` (beside `"smoke-orbit-art": "pure"`).

**Interfaces:**
- Produces: `sun`, `earth`, `moon`, `mars`, `jupiter`, `saturn`, `saturn-ring`, `neptune`, each as `public/brand/solar-system/<name>.webp`.

- [ ] **Step 1: Set up the branch**

```bash
git fetch origin main && git switch -c claude/solar-system-art origin/main
npm ci --ignore-scripts
git add docs/superpowers/specs/2026-12-22-solar-system-art-design.md docs/superpowers/plans/2026-12-22-solar-system-art.md
git commit -m "docs: solar system art design and plan"
```

- [ ] **Step 2: Write the failing check.** Use the `check(label, ok, detail)` helper and exit code from `scripts/smoke-orbit-art.ts`, and register `"smoke-solar-system": "pure"`.

```ts
const DIR = join("public", "brand", "solar-system");
const NAMES = ["sun", "earth", "moon", "mars", "jupiter", "saturn", "saturn-ring", "neptune"];
const files = existsSync(DIR) ? readdirSync(DIR).sort() : [];
check("exactly the eight images", files.join() === NAMES.map((n) => `${n}.webp`).sort().join(), files.join(", "));
const kb = files.reduce((sum, f) => sum + statSync(join(DIR, f)).size, 0) / 1024;
check(`images total ${kb.toFixed(1)} KB, within 60`, kb > 0 && kb <= 60);
```

- [ ] **Step 3: Run it.** `npx tsx scripts/smoke-solar-system.ts` → both checks FAIL.

- [ ] **Step 4: Write `render-solar-system.py`**, run as `Blender -b --factory-startup -P scripts/brand/render-solar-system.py -- --out <dir>`. Port `solar3.py` without changing any color, noise, lamp or size value. Differences:
  - Keep only what direction B uses, under these names: `ear`→`earth`, `moon`, `mar`→`mars`, `jup`→`jupiter`, `sat`→`saturn`, `nep`→`neptune`, `satring`→`saturn-ring`, `sunB`→`sun`. Drop the model balls, the other planets and suns A and C.
  - Import `orbit_scene` from the script's own folder, not a fixed path.
  - Keep the CPU block after `S.setup()` and say in the header why it is there: one process, never parallel.

- [ ] **Step 5: Write `pack-solar-system.ts <dir>`.** Each PNG becomes WebP with `{ quality: 84, alphaQuality: 80, effort: 6 }`, not resized. Print the total and exit 1 over 60 KB.

- [ ] **Step 6: Render, pack, check**

```bash
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P scripts/brand/render-solar-system.py -- --out "$SCRATCH/solar"
npx tsx scripts/brand/pack-solar-system.ts "$SCRATCH/solar"
npx tsx scripts/smoke-solar-system.ts
```

`$SCRATCH` is the session scratchpad. Expected: about 12 seconds, about 48 KB, all checks pass. Open the PNGs beside `directions.png`: same planets, same calm sun.

- [ ] **Step 7: Commit** `feat(brand): render the solar system art`

---

### Task 2: Component

**Files:** Create `src/components/brand/solar-system.tsx`, `src/components/brand/solar-system.module.css`. Test: `scripts/smoke-solar-system.ts`.

**Interfaces:**
- Consumes: the eight images from Task 1.
- Produces: `SolarSystem({ className }: { className?: string })` and `shadePose(deg: number): { angle: number; opacity: number }`.

**Values:** K = sin 38°, ROLL = -14°, frame F = 4.

| Planet | radius | orbit | lap s | start° |
|---|---|---|---|---|
| earth | .128 | .68 | 46 | 322 |
| mars | .092 | .94 | 64 | 140 |
| jupiter | .222 | 1.25 | 94 | 35 |
| saturn | .150 | 1.58 | 126 | 172 |
| neptune | .112 | 1.86 | 160 | 258 |

Sun box 48% wide, centered. Planet box `100·radius·2.06/F` %, its center at `50 + 100·orbit/F` % across and 50% down. Moon box 30% of Earth's, `left: 125%; top: 35%`, lap 16 s, start 20°. Saturn's ring `inset: -54.4%`.

- [ ] **Step 1: Add the failing checks.** Import `./lib/css-modules-stub` first, as `smoke-import-history-render.ts` does.

```ts
const html = renderToStaticMarkup(React.createElement(SolarSystem));
const at = (s: string) => [...html.matchAll(new RegExp(`solar-system/${s}\\.webp`, "g"))].map((m) => m.index);
check("hidden from screen readers", /^<span[^>]*aria-hidden="true"/.test(html));
check("no text", html.replace(/<[^>]+>/g, "") === "");
const [sun] = at("sun");
for (const p of ["earth", "moon", "mars", "jupiter", "saturn", "saturn-ring", "neptune"]) {
  // the moon has a far and near half inside each copy of Earth
  const want = p === "moon" ? 2 : 1;
  check(`${p}: far copy under the sun, near copy over it`,
    at(p).filter((i) => i < sun).length === want && at(p).filter((i) => i > sun).length === want);
}
check("earth's arm rests at its start angle", html.includes("rotate(322deg)"));

const css = readFileSync("src/components/brand/solar-system.module.css", "utf8");
const stops = [...css.matchAll(/([\d.]+)%\s*\{\s*transform:\s*rotate\(([-\d.]+)deg\);\s*opacity:\s*([\d.]+)/g)];
check("the night side has 25 stops", stops.length === 25);
check("shadePose matches the keyframes", stops.every(([, pct, angle, opacity]) => {
  const pose = shadePose(Number(pct) * 3.6);
  return Math.abs(pose.angle - Number(angle)) < 0.05 && Math.abs(pose.opacity - Number(opacity)) < 0.005;
}));
check("hides on short screens", /@media \(max-height: 480px\)/.test(css));
```

- [ ] **Step 2: Run it.** Expected: FAIL, module not found.

- [ ] **Step 3: Write the CSS module.** Port `build.cjs`'s styles (`.plane`, `.far`, `.near`, `.arm`, `.pl`, `.sh`, the sun's 9 s glow) with these decisions:
  - Copy `@keyframes shade` word for word from the reference HTML.
  - `.far` clips at `calc(50% - 1px)`, as `orbit-art.module.css` does, so the two halves overlap by a pixel.
  - The outer box is 160px by 112px. Inside it is a 160px square at `top: -24px`, which trims the empty space.
  - `@media (max-height: 480px)` sets the outer box to `display: none`.
  - `pointer-events: none` on the outer box.

- [ ] **Step 4: Write the component.** Layers and nesting follow `sys()` and `planet()` in `build.cjs`. Differences:
  - Each planet's arm, planet and night side get an inline still pose as well as `animationDuration` and `animationDelay: -(lap · start / 360)s`:
    - arm: `rotate(θ)`
    - planet: `rotate(-θ) scaleY(1/K) rotate(14deg)`
    - night side: `shadePose(θ)`
    - the moon's arm and picture use the first two with its own numbers
  - Orbit lines use `useId`-free gradient id `orbit-solar-line`, color `#d4b469`, opacity .051 at the back and .34 at the front.
  - Images are inline `backgroundImage: url("/brand/solar-system/<name>.webp")`, so nothing downloads until the component is on the page.

`shadePose` is the one formula to get exactly right:

```ts
export function shadePose(deg: number) {
  const r = (deg * Math.PI) / 180;
  let angle = (Math.atan2(K * Math.sin(r), Math.cos(r)) * 180) / Math.PI;
  if (deg > 180) angle += 360; // keep turning the same way past the half lap
  return { angle: angle + ROLL, opacity: 0.66 + 0.22 * Math.sin(r) };
}
```

- [ ] **Step 5: Run it.** `npx tsx scripts/smoke-solar-system.ts` → all pass. Then `npm run typecheck` and `npm run lint` → clean.

- [ ] **Step 6: Commit** `feat(brand): add the SolarSystem component`

---

### Task 3: Empty card, brand guide and real-page checks

**Files:** Modify `src/components/graph/graph-canvas-flow.tsx` (the `data.summary.total === 0` branch, near line 2568), `docs/brand.md`. Test: `scripts/smoke-solar-system.ts`.

**Interfaces:** Consumes `SolarSystem` from Task 2.

- [ ] **Step 1: Add the failing check**

```ts
const flow = readFileSync("src/components/graph/graph-canvas-flow.tsx", "utf8");
const branch = flow.slice(flow.indexOf("data.summary.total === 0 ?"), flow.indexOf(") : constellationFilterOn &&"));
check("shown once, only when there are no contacts at all",
  flow.split("<SolarSystem").length === 2 && branch.includes("<SolarSystem"));
```

- [ ] **Step 2: Run it.** Expected: only this check fails.

- [ ] **Step 3: Place it.** `<SolarSystem className="mx-auto mb-3" />` as the first child of that branch, above "Your sky is empty". Change nothing else in the card.

- [ ] **Step 4: Update `docs/brand.md`.** After the space objects entry, add a "Solar system" entry: what it shows, that it stands for the constellation, where it appears, dark only, 160px, and the render and pack commands with "one at a time, on the CPU". In the space objects rules, after "no object has an orbiting body, so the planet with its moon stays the one 'working' signal", add: "The one exception is the solar system: slow planets round a sun, at 160px or larger, never as a loading sign."

- [ ] **Step 5: Run the checks.** `npx tsx scripts/smoke-solar-system.ts`, `npx tsx scripts/smoke-orbit-art.ts`, `npm run typecheck`, `npm run lint`, then `npm test`. Rerun any failure on its own before calling it real, since the full suite flakes under load.

- [ ] **Step 6: Look at the real page.** Add a temporary `.claude/launch.json` entry that runs `env ORBIT_DEMO_DATA=off bash .claude/preview-demo.sh`, start it with `preview_start`, skip onboarding, and open `/graph`. If the Browser pane is hidden, use Playwright with `channel: "chrome"`. Check each:
  - 1280x800 and 375x667: the art shows, "Add contact" is fully visible, planets pass behind and in front of the sun.
  - 667x375: the art is hidden and "Add contact" is visible.
  - Step the animations through one Earth lap, with close shots as Earth crosses each side: no gap or flicker.
  - System reduced motion, and separately `data-motion="reduce"` on `<html>`: planets rest at their start angles and match a normal first frame.
  - Safari: open the same address in the iOS Simulator. Same picture, smooth motion.
  - Add one contact and reload: no request for `/brand/solar-system/`.

- [ ] **Step 7: Clean up and commit.** Remove the temporary launch entry and stop that server. `git status` must show the reference folder still untracked. Commit `feat(graph): show the solar system on an empty constellation`.

- [ ] **Step 8: Show Jason** the desktop, phone and reduced-motion screenshots, then ask before pushing or opening a PR.
