/**
 * The corner-clearance claim stores: each CSS variable holds the MAX of its live claims and
 * is removed when the last one is released. Lift and shift are independent stores, so an
 * open notifications window never clears a page's lift (or the other way round). The edge-rail
 * store composes CSS lengths with `max()`, and `liftBesideBar` raises the corner only where a
 * bottom bar and the corner column would meet.
 *
 * No DOM: `document.documentElement.style` is stubbed with a plain map.
 */
import { readFileSync } from "node:fs";
import { checker } from "./smoke/check";

const props = new Map<string, string>();
(globalThis as unknown as { document: unknown }).document = {
  documentElement: {
    style: {
      setProperty: (k: string, v: string) => props.set(k, v),
      removeProperty: (k: string) => props.delete(k),
    },
  },
};

async function main() {
  const { claimCornerLift, claimBarLift, claimCornerShift, claimEdgeRail, liftBesideBar } = await import(
    "../src/lib/corner-clearance"
  );
  const { PANEL_CORNER_SHIFT_PX, PANEL_INSET_PX, PANEL_MAX_W_PX } = await import(
    "../src/lib/floating-panel"
  );
  const t = checker();
  const shift = () => props.get("--orbit-corner-shift");
  const lift = () => props.get("--orbit-corner-lift");

  claimCornerShift("notifications", 400);
  t.check("one shift claim sets the variable", shift() === "400px", shift());
  claimCornerShift("feedback", 250);
  t.check("the larger claim wins", shift() === "400px", shift());
  claimCornerShift("notifications", null);
  t.check("releasing the larger falls back to the remaining claim", shift() === "250px", shift());

  claimCornerLift("capture", 120);
  t.check("lift is its own store", lift() === "120px" && shift() === "250px");
  claimCornerShift("feedback", 0);
  t.check("a 0px claim releases and the variable is removed", shift() === undefined);
  t.check("releasing shift leaves lift alone", lift() === "120px");
  claimCornerLift("capture", null);
  t.check("lift is removed with its last claim", lift() === undefined);

  // A fixed bar's lift is its own store: pages reserve room for it, never for a row's lift
  // (which moves as the page scrolls, so reserving it made Capture's review scroll forever).
  const barLift = () => props.get("--orbit-bar-lift");
  claimCornerLift("capture", 300);
  claimBarLift("ask-bar", 76);
  t.check("bar lift and row lift are separate variables", lift() === "300px" && barLift() === "76px");
  claimCornerLift("capture", null);
  t.check("releasing the row lift leaves the bar lift", lift() === undefined && barLift() === "76px");
  claimBarLift("ask-bar", null);
  t.check("bar lift is removed with its last claim", barLift() === undefined);

  const rail = () => props.get("--orbit-rail-clear");
  claimEdgeRail("letters", "var(--orbit-letter-rail-clear)");
  t.check("one rail claim is published by reference", rail() === "max(var(--orbit-letter-rail-clear))", rail());
  claimEdgeRail("sections", "var(--orbit-section-rail-clear)");
  t.check(
    "two rails: the corner clears the wider",
    rail() === "max(var(--orbit-letter-rail-clear), var(--orbit-section-rail-clear))",
    rail()
  );
  claimEdgeRail("letters", null);
  claimEdgeRail("sections", null);
  t.check("the rail variable is removed with its last claim", rail() === undefined);
  t.check("rails leave lift and shift alone", lift() === undefined && shift() === undefined);

  // A 1024px screen: the ask bar at its widest is 288..736, the corner column 684..1004.
  const column = { left: 684, right: 1004 };
  t.check("bar and column overlapping: lift to the bar's top + gap", liftBesideBar({ left: 288, right: 736 }, column, 68, 8) === 76);
  t.check("bar beside the column: no lift", liftBesideBar({ left: 288, right: 684 }, column, 68, 8) === null);
  t.check("bar well clear (a wide screen): no lift", liftBesideBar({ left: 496, right: 944 }, { left: 1100, right: 1420 }, 68, 8) === null);

  // theme.css: nothing a page reserves at its bottom may depend on a row's lift, at any
  // breakpoint. Follow every custom property the reserve reads, through every declaration.
  const css = readFileSync("src/app/theme.css", "utf8");
  const defs = new Map<string, string[]>();
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    defs.set(m[1], [...(defs.get(m[1]) ?? []), m[2]]);
  }
  const reach = new Set<string>();
  const walk = (name: string) => {
    for (const body of defs.get(name) ?? []) {
      for (const ref of body.matchAll(/var\((--[\w-]+)/g)) {
        if (!reach.has(ref[1])) {
          reach.add(ref[1]);
          walk(ref[1]);
        }
      }
    }
  };
  walk("--orbit-corner-reserve");
  t.check("the page reserve is defined", defs.has("--orbit-corner-reserve"));
  t.check(
    "the page reserve never reads --orbit-corner-lift (a row's lift moves with the scroll)",
    !reach.has("--orbit-corner-lift"),
    [...reach].join(", ")
  );
  t.check("the page reserve does read the bar lift", reach.has("--orbit-bar-lift"));

  // The page side: every bottom padding that clears the corner reads only the reserve, the
  // settled cards or the nav band, never a variable that a measured row can move.
  const allowed = new Set(["--orbit-corner-reserve", "--orbit-corner-cards", "--orbit-bottom-nav"]);
  for (const file of ["src/components/layout/app-shell.tsx", "src/components/chat/chat-panel.tsx"]) {
    const src = readFileSync(file, "utf8");
    // Both arbitrary-value forms: `pb-[max(…, var(--x))]` and Tailwind v4's `pb-(--x)`.
    const padding = [...src.matchAll(/\b(?:[a-z]+:)?(?:scroll-)?pb-(?:\[([^\]]*)\]|\((--[\w-]+)\))/g)].map(
      (m) => m[1] ?? `var(${m[2]})`
    );
    const read = padding.flatMap((p) => [...p.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
    const stray = read.filter((name) => !allowed.has(name));
    t.check(`${file}: the padding check found the corner's paddings`, read.length > 0, String(read.length));
    t.check(`${file}: bottom padding reads only the reserve, the cards or the nav`, stray.length === 0, stray.join(", "));
  }

  t.check(
    "panel shift = window width + right inset",
    PANEL_CORNER_SHIFT_PX === PANEL_MAX_W_PX + PANEL_INSET_PX,
    String(PANEL_CORNER_SHIFT_PX)
  );

  t.done("corner-clearance smoke tests");
}

void main();
