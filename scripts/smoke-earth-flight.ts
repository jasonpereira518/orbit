/**
 * Everyone flying home between the sky and the Earth.
 *
 * The whole flight is a drawing of one number, 0 for the sky and 1 for the Earth, and the switch can
 * turn it round at any moment. So what is pinned is that it starts exactly on the stars and ends
 * exactly on the cities, that nothing on the way jumps, and that every light is fully on at the end,
 * whoever flew.
 *
 * Run: npx tsx scripts/smoke-earth-flight.ts
 */
import { CLOSEST, LOW_ORBIT, WHOLE, see, stageFor, type View } from "../src/lib/earth/camera";
import { FLIGHT_MS, LET_GO, MOST_FLYERS, approach, arrivals, ashore, comesOn, flightAt, nearby, onTheWay, pickFlyers, plan, risingEarth, seenIt, step, viewAt } from "../src/lib/earth/flight";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
const steps = (n: number) => Array.from({ length: n + 1 }, (_, i) => i / n);
const stage = stageFor(1048, 732, false);
/** A sky of so many stars, all over a stage and past its edges. */
const sky = (n: number, spread = 1) =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    x: stage.w / 2 + Math.cos(i * 2.4) * Math.sqrt(i / n) * stage.w * 0.5 * spread,
    y: stage.h / 2 + Math.sin(i * 2.4) * Math.sqrt(i / n) * stage.h * 0.5 * spread,
  }));

console.log("\nThe order of things");
{
  const start = flightAt(0);
  const held = flightAt(LET_GO);
  const end = flightAt(1);
  check("it starts as the sky", start.night === 0 && start.earth === 0 && start.names === 0 && start.over === 0, start);
  check("the constellations have let go before the Earth shows", held.night === 1 && held.earth === 0, held);
  check("it ends as the Earth", end.night === 1 && end.earth === 1 && end.camera === 1 && end.names === 1 && end.over === 1, end);
  let worst = 0;
  let back = false;
  let last = flightAt(0);
  for (const p of steps(1000)) {
    const now = flightAt(p);
    for (const k of Object.keys(now) as (keyof typeof now)[]) {
      worst = Math.max(worst, Math.abs(now[k] - last[k]));
      if (now[k] < last[k] - 1e-9) back = true;
    }
    last = now;
  }
  check("nothing jumps", worst < 0.02, worst);
  check("and nothing goes back on itself", !back);
  check("the buttons come last", steps(1000).every((p) => flightAt(p).over <= flightAt(p).names));
}

console.log("\nEveryone's way");
{
  const stars = sky(85);
  const places = [{ lat: 35.8, lon: -78.6 }, { lat: 37.8, lon: -122.4 }, { lat: 51.5, lon: -0.1 }, { lat: -33.9, lon: 151.2 }];
  const end: View = { lat: 38, lon: -95, zoom: LOW_ORBIT };
  const flyers = plan(stars, stars.map((_, i) => i % 5 === 4 ? null : i % 5), stage);
  const at = (p: number) => risingEarth(end, p, stage);
  const where = (i: number, p: number) => {
    const f = flyers[i];
    return onTheWay(f, p, f.place === null ? null : nearby(ashore(at(p), see(at(p), places[f.place])), stage));
  };
  check("nobody moves before the constellations have let go", stars.every((s, i) => { const w = where(i, LET_GO); return w.x === s.x && w.y === s.y && w.gold === 0; }));
  check("everyone is still there then", stars.every((_, i) => where(i, LET_GO).alpha === 1));
  const landed = stars.every((_, i) => {
    const f = flyers[i];
    const w = where(i, 1);
    if (f.place === null) return w.alpha === 0;
    const to = nearby(ashore(at(1), see(at(1), places[f.place])), stage);
    return Math.hypot(w.x - to.x, w.y - to.y) < 0.01 && w.alpha === 0 && w.home === 1;
  });
  check("everyone with a city ends on it, as its light", landed);
  check("someone with no city stays put and fades", steps(100).every((p) => { const w = where(4, p); return w.x === stars[4].x && w.y === stars[4].y; }) && where(4, 0.5).alpha === 0);
  let hop = 0;
  let dim = 0;
  for (let i = 0; i < stars.length; i++) {
    let last = where(i, 0);
    // Frames of the longest flight, at 60 a second.
    for (const p of steps(114)) {
      const now = where(i, p);
      hop = Math.max(hop, Math.hypot(now.x - last.x, now.y - last.y));
      dim = Math.max(dim, Math.abs(now.alpha - last.alpha));
      last = now;
    }
  }
  check("nobody jumps between two frames", hop < 60, hop);
  check("nobody blinks", dim < 0.3, dim);
  check("the middle of the sky leaves first", flyers[0].wait < flyers[80].wait, [flyers[0].wait, flyers[80].wait]);
  check("everyone has landed before it ends", stars.every((_, i) => flyers[i].place === null || where(i, 0.93).home === 1));
  check("a light nobody flies to comes on by itself, nearest first", [0, 0.5, 1].every((o) => comesOn(LET_GO, o) === 0 && comesOn(1, o) === 1) && comesOn(0.7, 0) > comesOn(0.7, 0.5));
  check("they don't all leave at once", new Set(flyers.map((f) => f.wait.toFixed(2))).size > 20);

  const lit = (p: number) => arrivals(flyers.map((f, i) => ({ place: f.place, home: where(i, p).home })));
  check("no light before anyone is home", [...lit(LET_GO).values()].every((v) => v === 0));
  check("every city they fly to is fully lit at the end", lit(1).size === 4 && [...lit(1).values()].every((v) => v === 1), [...lit(1)]);
  let growth = 0;
  let last = lit(0);
  for (const p of steps(114)) {
    const now = lit(p);
    for (const [id, v] of now) growth = Math.max(growth, Math.abs(v - (last.get(id) ?? 0)));
    last = now;
  }
  check("a light grows, it doesn't switch on", growth < 0.45, growth);

  // Sydney is round the back from here: nobody flies across the front of the globe to get there.
  const e = at(1);
  const hidden = see(e, places[3]);
  const edge = ashore(e, hidden);
  check("a city round the back is met at the globe's edge", hidden.z < 0 && Math.abs(Math.hypot(edge.x - e.x, edge.y - e.y) - e.r) < 0.01);
  // From right over London, Sydney's edge of the globe is some twenty screens away.
  const far = risingEarth({ ...places[2], zoom: CLOSEST }, 1, stage);
  const wayOff = ashore(far, see(far, places[3]));
  const met = nearby(wayOff, stage);
  check("someone far off the screen is met just outside it", Math.hypot(wayOff.x, wayOff.y) > 5000 && (met.x < 0 || met.x > stage.w || met.y < 0 || met.y > stage.h) && Math.hypot(met.x - stage.w / 2, met.y - stage.h / 2) < 800, [wayOff, met]);
  check("and in the same direction", Math.abs(Math.atan2(wayOff.y - stage.h / 2, wayOff.x - stage.w / 2) - Math.atan2(met.y - stage.h / 2, met.x - stage.w / 2)) < 1e-6);
  check("so is a star off the edge of the sky", (() => { const [f] = plan([{ x: 9000, y: 300 }], [0], stage); return f.x > stage.w && f.x < stage.w + 80; })());
  const near = see(e, places[0]);
  check("one in front is met where it is", ashore(e, near).x === near.x && ashore(e, near).y === near.y);
}

console.log("\nThe camera");
for (const zoom of [WHOLE, LOW_ORBIT, 2.4, CLOSEST]) {
  const end: View = { lat: 40, lon: 175, zoom };
  const from = approach(end);
  const views = steps(114).map((p) => viewAt(end, p));
  const on = views[views.length - 1];
  check(`zoom ${zoom}: it ends where it was left`, Math.abs(on.lat - 40) < 1e-6 && Math.abs(on.lon - 175) < 1e-6 && Math.abs(on.zoom - zoom) < 1e-6, on);
  let slide = 0;
  for (let i = 1; i < views.length; i++) {
    const [a, b] = [risingEarth(end, (i - 1) / 114, stage), risingEarth(end, i / 114, stage)];
    // How far the ground under the middle of the view moves in one frame.
    const [p, q] = [see(a, views[i]), see(b, views[i])];
    slide = Math.max(slide, Math.hypot(p.x - q.x, p.y - q.y));
  }
  check(`zoom ${zoom}: and never rushes there`, slide < 70, slide);
  check(`zoom ${zoom}: from further out, not closer`, from.zoom <= zoom && from.zoom >= WHOLE);
}

console.log("\nWho flies");
{
  const few = sky(85);
  check("everyone, in a sky of 85", pickFlyers(few, stage).length === 85);
  const many = sky(5000, 6);
  const on = (s: { x: number; y: number }) => s.x >= 0 && s.x <= stage.w && s.y >= 0 && s.y <= stage.h;
  const some = pickFlyers(many, stage);
  check("400 at most", MOST_FLYERS === 400 && some.length === 400 && new Set(some.map((s) => s.id)).size === 400, some.length);
  check("everyone on screen, when there is room", many.filter(on).length < 400 && many.filter(on).every((s) => some.includes(s)), many.filter(on).length);
  const rest = some.filter((s) => !on(s)).map((s) => Number(s.id.slice(1)));
  check("then an even share of the rest, not the first ones", Math.max(...rest) > 4900 && rest.filter((i) => i > 2500).length > rest.length * 0.35, [Math.max(...rest), rest.length]);
  const crowd = pickFlyers(sky(5000), stage);
  check("an even share of the screen when it is full", crowd.length === 400 && crowd.filter((s) => Number(s.id.slice(1)) > 2500).length > 150);
  check("fewer on a machine that struggles", pickFlyers(many, stage, 0.5).length === 200);
  const phone = stageFor(390, 700, false);
  check("half as many on a phone, where they would only be a crowd", pickFlyers(many, phone).length === 200 && pickFlyers(many, phone, 0.5).length === 100);
  check("nobody, in an empty sky", pickFlyers([], stage).length === 0 && plan([], [], stage).length === 0);
}

console.log("\nIts clock");
{
  check("1.9 s there and 1.4 s back, the first time", FLIGHT_MS.first.earth === 1900 && FLIGHT_MS.first.sky === 1400);
  check("about half that afterwards", FLIGHT_MS.again.earth === 1000 && FLIGHT_MS.again.sky === 800);
  const run = (gap: number, ready = true) => {
    let p = 0;
    let ms = 0;
    while (p < 1 && ms < 20_000) [p, ms] = [step(p, gap, "earth", true, ready), ms + gap];
    return { p, ms };
  };
  check("it takes that long at 60 and at 240 frames a second", Math.abs(run(16.67).ms - 1900) < 40 && Math.abs(run(4.17).ms - 1900) < 10, [run(16.67).ms, run(4.17).ms]);
  check("a slow frame slows it down and never skips ahead", step(0.5, 400, "earth", true, true) - 0.5 < 0.02, step(0.5, 400, "earth", true, true));
  check("it waits with the stars in place until the Earth is ready", run(16.67, false).p === LET_GO);
  check("going back needs nothing", step(0.1, 16, "sky", true, false) < 0.1 && step(0.6, 16, "sky", true, false) < 0.6);
  check("one that got anywhere counts, so the next is the shorter one", seenIt(1, "earth") && seenIt(0, "sky") && seenIt(0.5, "sky") && seenIt(0.5, "earth"));
  check("one that hardly left doesn't", !seenIt(LET_GO, "earth") && !seenIt(0.95, "sky"));
  check("it stops at the ends", step(0.999, 30, "earth", false, true) === 1 && step(0.001, 30, "sky", false, true) === 0);
  let p = 0.63;
  const there = step(p, 16, "earth", true, true);
  p = step(there, 16, "sky", true, true);
  check("turned round, it goes on from where it is", Math.abs(p - 0.63) < 0.01, p);
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nEveryone gets home, and back.");
