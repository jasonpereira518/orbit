/**
 * Where each star of the sky is on screen, for the flight to the Earth.
 *
 * The flying stars are copies laid exactly over the real ones, so a wrong place, size or
 * brightness is a jump on the first frame. The sky draws a star three ways (a DOM star, a star on
 * the window canvas, a dot in the far view), and a copy has to match whichever one it is.
 *
 * Run: npx tsx scripts/smoke-sky-stars.ts
 */
import type { SkyFocusState } from "../src/lib/graph/sky-emphasis";
import { beginIntro, registerIntroHost } from "../src/lib/graph/intro-signal";
import { askSkyStars, offerSkyStars, onSkyStars, starsOnScreen, type SkyContact } from "../src/lib/graph/sky-stars";
import { starVisual, zoomRelief } from "../src/lib/graph/star-style";
import type { GraphNodeData } from "../src/lib/graph-layout";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
const near = (a: number, b: number, by = 0.01) => Math.abs(a - b) <= by;

const person = (id: string, x: number, y: number, data: Partial<GraphNodeData> = {}): [string, SkyContact] => [
  id,
  { id, position: { x, y }, data: { label: id, score: 3, clusterColor: "#5fb3a1", figureRole: "figure", ...data } as unknown as GraphNodeData },
];
const contacts = new Map([
  person("ada", 0, 0),
  person("ben", 100, -40),
  person("cy", -300, 260, { figureRole: "scatter", score: 1 }),
  person("dee", 40, 40, { comet: true } as Partial<GraphNodeData>),
]);
const calm: SkyFocusState = { hoveredId: null, selectedContactId: null, searchHitIds: new Set(), searchDimActive: false };
const everyone = new Set(contacts.keys());
const nobody = new Set<string>();
const at = (k: number, more: { focus?: SkyFocusState; drawn?: Set<string>; dots?: boolean } = {}) =>
  new Map(starsOnScreen({ contacts, camera: { x: 500, y: 300, k }, focus: calm, drawn: everyone, dots: false, ...more }).map((s) => [s.id, s]));

console.log("\nWhere");
for (const k of [0.2, 0.5, 1, 2.3]) {
  const s = at(k).get("ben")!;
  check(`at zoom ${k}, where the camera puts it`, near(s.x, 500 + 100 * k) && near(s.y, 300 - 40 * k), s);
}
check("everyone in the sky, on screen or not", at(2.3).size === 4);

console.log("\nHow big and how bright");
{
  const look = starVisual(contacts.get("ada")!.data as GraphNodeData, false, false);
  const halo = Math.round(look.disc + look.glow * 6);
  check("a star is as big as its glow, with the sky's own relief when far", near(at(1).get("ada")!.size, halo) && near(at(0.5).get("ada")!.size, halo * zoomRelief(look.disc, 0.5) * 0.5), [at(1).get("ada")!.size, halo]);
  check("everyone is at full strength in a calm sky", [...at(1).values()].every((s) => s.alpha === 1));
  const search: SkyFocusState = { ...calm, searchHitIds: new Set(["ada"]), searchDimActive: true };
  const found = at(1, { focus: search });
  check("a search leaves the others as dim as they are", found.get("ben")!.alpha === 0.35 && found.get("ada")!.alpha === 1, found.get("ben"));
  check("and the one it found bigger", found.get("ada")!.size > at(1).get("ada")!.size);
  check("the chosen one is bright, the rest faint", at(1, { focus: { ...calm, selectedContactId: "ben" } }).get("ada")!.alpha === 0.15);
}

console.log("\nThe far view");
{
  const far = at(0.1, { drawn: nobody, dots: true });
  const ada = far.get("ada")!;
  check("everyone is a dot of their own color", typeof ada.look === "string" && ada.look !== far.get("dee")!.look, ada.look);
  check("never too small to see", [...far.values()].every((s) => s.size >= 1.5));
  check("the dots are as strong as the sky's own", near(ada.alpha, 0.9) && far.get("cy")!.alpha < 0.6);
  check("someone the sky still draws in full stays that way", typeof at(0.1, { drawn: new Set(["ada"]), dots: true }).get("ada")!.look === "object");
}

console.log("\nAsking for them");
{
  const box = { left: 10, top: 20 } as DOMRect;
  let heard = 0;
  const deaf = onSkyStars(() => heard++);
  check("no sky, no stars", askSkyStars(box) === null && heard === 0);
  const first = offerSkyStars(() => []);
  check("whoever is waiting hears when the sky is ready", heard === 1);
  onSkyStars(() => heard++)();
  check("and at once if it already is", heard === 2);
  const second = offerSkyStars((b) => starsOnScreen({ contacts, camera: { x: 500 - b.left, y: 300 - b.top, k: 1 }, focus: calm, drawn: everyone, dots: false }));
  first();
  check("an old sky leaving doesn't take the new one's stars with it", askSkyStars(box)?.length === 4);
  check("measured from the corner of the box asked about", askSkyStars(box)!.find((s) => s.id === "ada")!.x === 490);
  const away = registerIntroHost();
  beginIntro("forced");
  check("nor while the sky is still playing its opening", askSkyStars(box) === null);
  away();
  check("but once that is over", askSkyStars(box)?.length === 4);
  second();
  check("a sky that has gone has none", askSkyStars(box) === null);
  deaf();
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nA copy lies exactly over its star.");
