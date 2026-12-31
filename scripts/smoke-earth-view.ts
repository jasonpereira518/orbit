/**
 * The Constellation's second view: when the page shows the Earth instead of the sky, and what
 * the switch is allowed to cost.
 *
 * The page always opens on the sky. The one exception is Back from a person you opened on the
 * Earth, which has to land on the city you left. And because everyone who opens the sky pays for
 * whatever the switch imports, the Earth's own code and the 3 MB city list are held out of that.
 *
 * Run: npx tsx scripts/smoke-earth-view.ts
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}

// A browser's history, as far as this module looks at one.
const target = new EventTarget();
const at = { pathname: "/graph" };
Object.assign(globalThis, { window: Object.assign(target, { location: at }) });
const go = (path: string) => void (at.pathname = path);
const back = (path: string) => {
  go(path);
  target.dispatchEvent(new Event("popstate"));
};
const settle = () => new Promise((r) => setTimeout(r, 5));

async function visits() {
  const { arrive, earthStart, getView, leaveForPerson, setTourRunning, showView, subscribeView } = await import("../src/lib/earth/earth-visit");
  const place = { camera: { lat: 40, lon: -74, zoom: 1 }, panel: { place: 7 } };

  console.log("\nWhich view the page opens on");
  let left = arrive("me");
  check("the sky, first", getView() === "sky" && earthStart() === null);
  let told = 0;
  const stop = subscribeView(() => told++);
  showView("earth");
  check("the Earth when you ask for it", getView() === "earth" && told === 1);
  showView("earth");
  check("asking twice says nothing new", told === 1);

  leaveForPerson(place);
  go("/contacts/abc");
  left();
  await settle();
  check("leaving puts the sky back", getView() === "sky");
  back("/graph");
  left = arrive("me");
  check("Back from a person returns to the Earth", getView() === "earth");
  check("at the same city", earthStart() === place);
  showView("sky");
  showView("earth");
  check("…once: the sky and back starts over", earthStart() === null);

  leaveForPerson(place);
  go("/contacts/abc");
  left();
  await settle();
  go("/dashboard");
  back("/contacts/abc");
  back("/graph");
  left = arrive("me");
  check("Back past other pages still finds it", getView() === "earth" && earthStart() === place);

  // Back before the person's page has loaded: this page is up again before the browser says so,
  // and before its old self has finished leaving.
  showView("sky");
  showView("earth");
  leaveForPerson(place);
  go("/contacts/abc");
  left();
  go("/graph");
  left = arrive("me");
  check("a quick Back finds the city too", getView() === "earth" && earthStart() === place);
  back("/graph");
  await settle();
  check("…and keeps it", getView() === "earth" && earthStart() === place);

  leaveForPerson(place);
  go("/contacts/abc");
  left();
  await settle();
  go("/graph");
  left = arrive("me");
  check("the menu, not Back, opens the sky", getView() === "sky" && earthStart() === null);
  go("/contacts/xyz");
  left();
  await settle();
  back("/graph");
  left = arrive("me");
  check("Back from someone opened on the sky is the sky", getView() === "sky" && earthStart() === null);

  showView("earth");
  leaveForPerson(place);
  go("/contacts/abc");
  left();
  await settle();
  back("/graph");
  left = arrive("me");
  showView("sky");
  go("/contacts/xyz");
  left();
  await settle();
  back("/graph");
  left = arrive("me");
  check("…even if you had been on the Earth before", getView() === "sky" && earthStart() === null);

  showView("earth");
  const found = { ...place, panel: { place: 7, found: { id: "1", name: "Ada", title: null, company: null, typed: null, avatarUrl: null } } };
  leaveForPerson(found);
  go("/contacts/abc");
  left();
  await settle();
  back("/graph");
  left = arrive("someone else");
  check("another account signed in since then gets the sky, and no name from the last one", getView() === "sky" && earthStart() === null);
  left();
  await settle();
  left = arrive("me");

  // No WebGL: there is no camera to go back to, but the city was still open.
  showView("earth");
  leaveForPerson({ camera: null, panel: { place: 7 } });
  go("/contacts/abc");
  left();
  await settle();
  back("/graph");
  left = arrive("me");
  check("Back works without a picture of the Earth too", getView() === "earth" && earthStart()?.panel?.place === 7);

  // React runs an effect, its cleanup, and the effect again while developing.
  left();
  left = arrive("me");
  await settle();
  check("a remount in the same breath keeps the view", getView() === "earth" && earthStart()?.panel?.place === 7);

  console.log("\nThe guided tour");
  const over = setTourRunning();
  check("always gets the sky", getView() === "sky");
  showView("earth");
  check("even if the Earth is asked for", getView() === "sky");
  over();
  check("and hands the choice back", getView() === "sky");
  showView("earth");
  check("so the Earth opens after it", getView() === "earth");
  stop();
  left();
  await settle();
}

/** Pressed, and gone again while the Constellation was still an outline, rendered by real React on a stand-in page. */
async function goneWhileLoading() {
  const [{ createElement }, { createRoot }, { ForgetEarth }, { default: GraphLoading }, { earthStart, getView, openEarthAt }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("../src/components/graph/forget-earth"),
    import("../src/app/(clerk)/(app)/(main)/graph/loading"),
    import("../src/lib/earth/earth-visit"),
  ]);
  const ada = { id: "1", name: "Ada", title: null, company: null, typed: "Austin, Texas", avatarUrl: null };
  const page = { nodeType: 1, nodeName: "DIV", tagName: "DIV", addEventListener() {}, removeEventListener() {}, ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null } };
  Object.assign(window, { HTMLIFrameElement: class {}, document: { activeElement: null } });
  const pause = () => new Promise((r) => setTimeout(r, 30));

  console.log("\nGone while the Constellation was loading");
  const outline = GraphLoading().props.children as { type: unknown }[];
  check("the outline keeps watch", Array.isArray(outline) && outline.some((c) => c.type === ForgetEarth));
  for (const [to, view, label] of [["/dashboard", "sky", "somewhere else: forgotten"], ["/graph", "earth", "the page itself: still on them"]] as const) {
    go("/contacts/1");
    openEarthAt("me", ada);
    go("/graph");
    const root = createRoot(page as never);
    root.render(createElement(ForgetEarth));
    await pause();
    go(to);
    root.unmount();
    await pause();
    check(label, getView() === view && (earthStart() !== null) === (view === "earth"), { view: getView(), start: earthStart() });
  }
}

async function fromTheirPage() {
  const { arrive, earthStart, forgetEarthAt, getView, openEarthAt, setTourRunning, showView } = await import("../src/lib/earth/earth-visit");
  const ada = { id: "1", name: "Ada", title: null, company: null, typed: "Austin, Texas", avatarUrl: null };
  const opensOnAda = () => getView() === "earth" && earthStart()?.panel?.found?.id === "1";
  const visit = async (who = "me") => {
    go("/graph");
    const leave = arrive(who);
    await settle();
    return leave;
  };
  const away = async (leave: () => void, to: string) => {
    go(to);
    leave();
    await settle();
  };

  console.log("\nOpened from someone's page");
  go("/contacts/1");
  openEarthAt("me", ada);
  check("the Earth, from the page's first frame", getView() === "earth");
  let leave = await visit();
  check("on them, with a box ready if they have no city", opensOnAda() && earthStart()?.panel?.adding === true && earthStart()?.camera === null, earthStart());
  await away(leave, "/contacts/1");
  leave = await visit();
  check("once: the menu opens the sky again", getView() === "sky" && earthStart() === null);
  await away(leave, "/contacts/1");

  openEarthAt("me", ada);
  go("/dashboard"); // pressed something else before it opened
  forgetEarthAt();
  check("going somewhere else instead forgets it", getView() === "sky" && earthStart() === null);
  leave = await visit();
  check("and the sky is what opens next", getView() === "sky" && earthStart() === null);
  await away(leave, "/contacts/1");

  openEarthAt("me", ada);
  const clock = performance.now;
  performance.now = () => clock.call(performance) + 5 * 60_000;
  leave = await visit();
  performance.now = clock;
  check("so does five minutes", getView() === "sky" && earthStart() === null);
  await away(leave, "/contacts/1");

  openEarthAt("me", ada);
  leave = await visit("someone else");
  check("another account never sees who it was", getView() === "sky" && earthStart() === null);
  await away(leave, "/contacts/1");
  openEarthAt("me", ada);
  leave = await visit();
  check("and signed in again, it still works", opensOnAda());
  showView("sky");
  showView("earth");
  check("the sky and back starts over", earthStart() === null);
  await away(leave, "/contacts/1");

  const over = setTourRunning();
  openEarthAt("me", ada);
  leave = await visit();
  over();
  check("the tour only has the sky", getView() === "sky" && earthStart() === null);
  await away(leave, "/contacts/1");
}

/** Everything a file pulls into the page with it: its imports, and theirs, but not `import()`. */
function pulledIn(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    // A server action's file is a door, not code the browser gets.
    if (/^\s*["']use server["']/.test(text)) continue;
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
      const spec = m[1];
      const base = spec.startsWith("@/") ? join("src", spec.slice(2)) : spec.startsWith(".") ? join(dirname(file), spec) : null;
      if (!base) continue;
      const hit = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((f) => existsSync(f) && statSync(f).isFile());
      if (hit) queue.push(normalize(hit));
    }
  }
  return seen;
}

function weight() {
  console.log("\nWhat it weighs");
  const unix = (s: Set<string>) => [...s].map((f) => f.replaceAll("\\", "/"));
  const page = unix(pulledIn("src/components/graph/sky-or-earth.tsx"));
  const view = unix(pulledIn("src/components/graph/earth/earth-view.tsx"));
  const heavy = (f: string) => f.startsWith("src/db/") || f.endsWith("cities.json") || f.endsWith("earth-data.ts") || f.endsWith("match-place.ts");
  check("opening the sky doesn't load the Earth", !page.some((f) => f.includes("/graph/earth/")), page.filter((f) => f.includes("/graph/earth/")));
  check("the browser never gets the city list or the database", !view.some(heavy), view.filter(heavy));
  check("the Earth's code is what this looked at", view.some((f) => f.endsWith("earth-painter.ts")) && view.some((f) => f.endsWith("camera.ts")));
  const link = unix(pulledIn("src/components/contacts/contact-city-link.tsx"));
  check("someone's page doesn't load the Earth either", link.length > 3 && !link.some((f) => (f.includes("/graph/") && !f.endsWith("/forget-earth.tsx")) || heavy(f)), link);
  const places = readFileSync("src/components/graph/earth/earth-places.tsx", "utf8");
  check("the credit GeoNames asks for is there", /GeoNames/.test(places) && /CC BY 4\.0/.test(places));
  check("and NASA's", /NASA/.test(places));
}

visits()
  .then(fromTheirPage)
  .then(goneWhileLoading)
  .then(weight)
  .then(() => {
    if (failures) {
      console.error(`\n${failures} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nThe sky first, and the Earth where you left it.");
  });
