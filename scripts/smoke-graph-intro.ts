/**
 * When the constellation gets a warp intro, and when it must stay out of the way.
 *
 * The animation itself is unverifiable from a script — and from the Browser pane too, which
 * runs at `visibilityState: "hidden"` where rAF is starved and CSS transitions freeze. So this
 * covers the part that actually decides whether a user waits longer than they had to: the
 * predicate, the minimum-beat floor, and the guards that stop a refresh replaying the intro.
 *
 * The load-bearing property, asserted by name below: **when the predicate declines, nothing
 * happens at all.** No run, no timer, no gate. A feature that makes fast loads slower to
 * decorate slow ones would be worse than no feature.
 *
 * Run: npx tsx scripts/smoke-graph-intro.ts
 */
import {
  INTRO_ARRIVING_MS,
  INTRO_COLD_GRACE_MS,
  INTRO_CONTACT_FLOOR,
  INTRO_CRUISE_BURSTS,
  INTRO_LATE_MS,
  INTRO_LOW_CORE_THRESHOLD,
  INTRO_MIN_BEAT_MS,
  INTRO_OPAQUE_MS,
  INTRO_OUTBOUND_MS,
  INTRO_OUTBOUND_SCALE,
  INTRO_RESERVE_FRACTION,
  INTRO_SPIN_LEAD_MS,
  introCoverage,
  introStartDelayMs,
  introFrame,
  introPhase,
  introThrottle,
  predictSlowIntro,
} from "../src/lib/graph/intro-choreography";
import {
  __resetIntroForTests,
  beginIntro,
  beginIntroUnlessReady,
  getIntroRun,
  markGraphViewportReady,
  registerIntroHost,
  subscribe,
  suppressIntro,
} from "../src/lib/graph/intro-signal";
import { STAGE_CHART_Z, STAGE_INTRO_Z } from "../src/lib/graph/stage-layers";
import {
  CONSTELLATION_STAR_PX,
  WARP_STAR_MAX_R,
  WARP_STAR_MIN_R,
  WARP_STAR_SCALE,
} from "../src/lib/graph/starfield-scale";
import { CHRONO_OUT, IGNITION_FRACTIONS } from "../src/lib/warp/chrono";
import { readFileSync } from "node:fs";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------
// The predicate
// ---------------------------------------------------------------------------------------

function predict(over: Partial<Parameters<typeof predictSlowIntro>[0]> = {}) {
  return predictSlowIntro({
    reduced: false,
    chunkLoaded: true,
    contactCount: 10,
    cores: 8,
    ...over,
  });
}

console.log("The predicate…");
check(
  "a cold chunk warps whatever the network size",
  predict({ chunkLoaded: false, contactCount: 1 }).reason === "cold-chunk"
);
check(
  "reduced motion beats even a cold chunk",
  predict({ reduced: true, chunkLoaded: false, contactCount: 5000 }).warp === false
);
check(
  "a warm chunk with no payload yet does NOT warp",
  predict({ contactCount: null }).warp === false,
  "asked-too-early must not read as 'unknown, assume slow'"
);
check(
  "a small network on a warm chunk does not warp",
  predict({ contactCount: INTRO_CONTACT_FLOOR - 1 }).warp === false
);
check(
  "a network at the floor does",
  predict({ contactCount: INTRO_CONTACT_FLOOR }).reason === "layout-cost"
);
check(
  "a low-core device halves the effective floor",
  predict({
    contactCount: Math.ceil(INTRO_CONTACT_FLOOR / 2),
    cores: INTRO_LOW_CORE_THRESHOLD,
  }).warp === true &&
    predict({
      contactCount: Math.ceil(INTRO_CONTACT_FLOOR / 2),
      cores: INTRO_LOW_CORE_THRESHOLD + 4,
    }).warp === false
);

// ---------------------------------------------------------------------------------------
// The interlock with the chart's own fade
// ---------------------------------------------------------------------------------------

console.log("\nHand-off interlock…");
// If this ever fails, `network-graph.tsx` fades <ReactFlow> in over 220ms while the sky behind
// it is already dissolving — the user sees two transitions instead of one arrival.
check(
  "the intro holds full strength for longer than ReactFlow's 220ms opacity fade",
  INTRO_OPAQUE_MS >= 220,
  `INTRO_OPAQUE_MS=${INTRO_OPAQUE_MS.toFixed(0)} vs the "opacity 220ms ease" literal in network-graph.tsx`
);
check(
  "the field is at full strength while the collapse runs",
  introCoverage("arriving", 5000, 0) === 1 &&
    introCoverage("arriving", 5000, INTRO_OPAQUE_MS) === 1
);
check(
  "and gone by the end of the arriving window",
  introCoverage("arriving", 5000, INTRO_ARRIVING_MS) === 0
);
check(
  "never increasing across the hand-off",
  (() => {
    let prev = 1;
    for (let t = 0; t <= INTRO_ARRIVING_MS; t += 10) {
      const c = introCoverage("arriving", 5000, t);
      if (c > prev + 1e-9) return false;
      prev = c;
    }
    return true;
  })()
);

// ---------------------------------------------------------------------------------------
// The jump to lightspeed
// ---------------------------------------------------------------------------------------

// The intro flies INTO the frame rather than turning about a pole, so the one number that
// makes it read as "speeding up" is the throttle. `chronoFrame` still calls it `omega`
// because it was written for a rotation; these pin the shape the stage actually depends on.
console.log("\nThe throttle…");
const throttleAt = (ms: number) => introThrottle(introFrame("outbound", ms, 0));
check(
  "the field is at a standstill when the intro opens",
  throttleAt(0) === 0,
  "starting mid-flight loses the acceleration, which is the whole shot"
);
check(
  "it only ever accelerates on the way out",
  (() => {
    let prev = -1;
    for (let t = 0; t <= INTRO_OUTBOUND_MS; t += 5) {
      const v = throttleAt(t);
      if (v < prev - 1e-9) return false;
      prev = v;
    }
    return true;
  })(),
  "any dip reads as the engine stumbling"
);
check("and reaches full throttle by the hold", introThrottle(introFrame("cruise", 5000, 0)) === 1);
// The floor exists so a run cannot cut away mid-acceleration. Now that it is derived from the
// ramp rather than picked, this is the property that derivation is FOR — and the one that broke
// when the ramp was 1950ms long and the floor was a flat 700ms, where the shortest possible
// intro handed the chart over at 6% of full throttle and read as a field that never moved.
check(
  "the shortest possible run still completes the jump",
  throttleAt(INTRO_MIN_BEAT_MS) > 0.99,
  `${throttleAt(INTRO_MIN_BEAT_MS).toFixed(3)} of full throttle at the end of the ${INTRO_MIN_BEAT_MS.toFixed(0)}ms floor`
);
check(
  "and the floor is a floor, not the whole run — a hold still reaches cruise",
  INTRO_MIN_BEAT_MS < INTRO_OUTBOUND_MS
);

// "Slow, then quick." The ramp runs from the lead-shifted start of the spin window to its end;
// these pin the SHAPE of it, which is the part a reader cannot get from the constants.
const [spinFrom, spinTo] = CHRONO_OUT.spin;
// Chrono time -> intro time: undo the lead, then the compression. `introFrame` applies them in
// the other order, so a literal here would drift the moment either constant moves.
const rampAt = (frac: number) =>
  throttleAt(
    (spinFrom - INTRO_SPIN_LEAD_MS + frac * (spinTo - spinFrom)) /
      INTRO_OUTBOUND_SCALE
  );
check(
  "the field is already drifting a twentieth of the way in, not parked",
  rampAt(0.05) > 0.001,
  `${rampAt(0.05).toExponential(1)} — a dead-still field followed by a surge reads as a cut, not an acceleration`
);
check(
  "and is still only drifting most of the way through",
  rampAt(0.6) < 0.15,
  `${rampAt(0.6).toFixed(3)} at 60% of the ramp`
);
check(
  "so most of the speed arrives in the last third",
  1 - rampAt(0.7) > rampAt(0.7),
  `${(100 * (1 - rampAt(0.7))).toFixed(0)}% of full throttle is gained after the 70% mark`
);

console.log("\nThe beat the reserve lives on…");
// This was unreachable until the mapping moved out of the stage: anything not arriving was
// called "outbound", where the burst count tops out at the scripted seven, so a long hold
// quietly stopped growing while the check below passed against a phase nothing ever passed.
check(
  "a run that is still waiting reaches cruise",
  introPhase("running", INTRO_OUTBOUND_MS) === "cruise" &&
    introPhase("running", INTRO_OUTBOUND_MS - 1) === "outbound" &&
    introPhase("running", 0) === "outbound"
);
check(
  "and an arriving or finished one never does",
  introPhase("arriving", 60_000) === "arriving" &&
    introPhase("done", 60_000) === "arriving"
);
check(
  "the handover is continuous — no jolt at the seam",
  (() => {
    // At `INTRO_OUTBOUND_MS`, not `CHRONO_OUTBOUND_MS`: the intro's ramp is compressed onto the
    // shared one, so this is the elapsed time at which the two clocks agree, and the only
    // moment continuity is actually claimed.
    const a = introFrame("outbound", INTRO_OUTBOUND_MS, 0);
    const b = introFrame("cruise", INTRO_OUTBOUND_MS, 0);
    // Within an epsilon, not equal: outbound reaches ALPHA_FAST by lerping onto it and lands
    // on 0.04500000000000004, while cruise names the constant. A seam nobody can see.
    return (
      a.omega === b.omega &&
      Math.abs(a.alpha - b.alpha) < 1e-9 &&
      a.bursts === b.bursts
    );
  })()
);
check(
  "the collapse brings it back to a dead stop",
  introThrottle(introFrame("arriving", 5000, INTRO_ARRIVING_MS)) === 0,
  "the chart is handed over from rest, not mid-streak"
);
check(
  "and never runs backwards",
  (() => {
    for (let t = 0; t <= INTRO_ARRIVING_MS; t += 10) {
      if (introThrottle(introFrame("arriving", 5000, t)) < 0) return false;
    }
    return true;
  })(),
  "`omega` goes negative in the rewind phase the intro never enters; a stray negative must stop the field, not reverse it"
);

// ---------------------------------------------------------------------------------------
// The two fields drawn over the same box
// ---------------------------------------------------------------------------------------

check(
  "the chart sits above the intro, so the stars fly behind the nodes",
  STAGE_CHART_Z > STAGE_INTRO_Z,
  `chart z-${STAGE_CHART_Z} vs intro z-${STAGE_INTRO_Z}; inverted, the warp covers the constellation instead of arriving into it`
);

console.log("\nThe warp's stars against the graph's own…");
// Radii here, diameters there — the halving is where this last drifted apart.
check(
  "the commonest warp star is larger than the commonest background star",
  2 * WARP_STAR_MIN_R > CONSTELLATION_STAR_PX.common,
  `${(2 * WARP_STAR_MIN_R).toFixed(2)}px vs ${CONSTELLATION_STAR_PX.common}px — a finer field reads as being behind the ground it is flying over`
);
check(
  "and so is the biggest",
  2 * WARP_STAR_MAX_R > CONSTELLATION_STAR_PX.brightest,
  `${(2 * WARP_STAR_MAX_R).toFixed(2)}px vs ${CONSTELLATION_STAR_PX.brightest}px`
);
check(
  "but only slightly — the hand-off must not show a change of size",
  WARP_STAR_SCALE > 1 && WARP_STAR_SCALE < 2,
  `${WARP_STAR_SCALE}x; the intro gives its canvas to the graph's own sky, and the closer the two agree the less that reads as a swap`
);

console.log("\nA hold longer than a route transition…");
check(
  "the sky keeps growing well past the warp's own 4s cap",
  introFrame("cruise", 8000, 0).bursts >
    introFrame("cruise", 4200, 0).bursts
);
check(
  "but never past the reserve the stage seeded",
  introFrame("cruise", 60_000, 0).bursts ===
    IGNITION_FRACTIONS.length + INTRO_CRUISE_BURSTS
);
check(
  "and the reserve is big enough to actually fill those waves on a small canvas",
  // Two stars per wave in the stage's reserve loop; a wave with nothing in it is a tick of a
  // counter that puts no new stars on screen, which is the loop the reserve exists to prevent.
  Math.floor(360 * INTRO_RESERVE_FRACTION) >= 2 * INTRO_CRUISE_BURSTS,
  `${Math.floor(360 * INTRO_RESERVE_FRACTION)} reserve stars for ${INTRO_CRUISE_BURSTS} waves`
);
check(
  "waves reached during a hold carry into the landing, so the sky does not empty",
  introFrame("arriving", 8000, 0).bursts === introFrame("cruise", 8000, 0).bursts
);

// ---------------------------------------------------------------------------------------
// The run: the fast path, the floor, and the replay guards
// ---------------------------------------------------------------------------------------

async function runChecks() {
  console.log("\nThe fast path costs nothing…");
  __resetIntroForTests();
  const release = registerIntroHost();
  // The predicate declined, so nothing calls beginIntro. This is the whole feature's contract.
  markGraphViewportReady();
  check("no run is started by a ready signal alone", getIntroRun().status === "idle");
  release();

  /**
   * The canvas renderer suppresses the intro outright, and suppression has to hold for
   * the whole life of the page — not just against the two predictive triggers.
   *
   * This is the same shape as the `?warp=off` bug the file already guards: "off" blocked
   * both predictions and then the safety net fired 1.2s later anyway. On a phone that
   * would put a 520-star warp canvas on screen alongside the chart canvas, in the exact
   * window this whole renderer exists to keep clear.
   */
  console.log("\nThe canvas renderer never warps…");
  __resetIntroForTests();
  const releaseCanvas = registerIntroHost();
  suppressIntro();
  check(
    "a suppressed intro refuses every reason",
    !beginIntro("layout-cost") && !beginIntro("cold-chunk") && !beginIntro("forced")
  );
  markGraphViewportReady();
  check("...and starts nothing on the ready signal", getIntroRun().status === "idle");
  await sleep(INTRO_LATE_MS + 60);
  check(
    "...and the late fallback stays dead too",
    getIntroRun().status === "idle",
    "suppression must cancel the safety net, not just the predictions"
  );
  releaseCanvas();

  console.log("\nThe minimum beat…");
  __resetIntroForTests();
  const release2 = registerIntroHost();
  beginIntro("layout-cost");
  const started = getIntroRun().startedAt;
  markGraphViewportReady(); // ready almost immediately
  check("ready does not collapse the run instantly", getIntroRun().status === "running");
  await sleep(INTRO_MIN_BEAT_MS + 90);
  const arrivedAt = getIntroRun().arrivingAt;
  check(
    "the collapse waits out the full beat",
    getIntroRun().status === "arriving" &&
      arrivedAt !== null &&
      arrivedAt - started >= INTRO_MIN_BEAT_MS - 5,
    `held ${arrivedAt === null ? "n/a" : (arrivedAt - started).toFixed(0)}ms`
  );
  release2();

  console.log("\nA slow load is not padded further…");
  __resetIntroForTests();
  const release3 = registerIntroHost();
  beginIntro("cold-chunk");
  await sleep(INTRO_MIN_BEAT_MS + 120);
  const before = Date.now();
  markGraphViewportReady();
  await sleep(40);
  check(
    "a run that already outlasted the beat collapses at once",
    getIntroRun().status === "arriving" && Date.now() - before < 120
  );
  release3();

  console.log("\nThe replay guards — refresh remounts must not restart it…");
  __resetIntroForTests();
  const release4 = registerIntroHost();
  beginIntro("cold-chunk");
  const firstStart = getIntroRun().startedAt;
  check("a second begin is ignored", beginIntro("layout-cost") === false);
  check("and does not move the clock", getIntroRun().startedAt === firstStart);
  // `runRefresh` bumps resetToken per batch; every bump remounts GraphCanvasInner and re-fires
  // viewportReady. Ten of those must not produce ten intros.
  for (let i = 0; i < 10; i++) markGraphViewportReady();
  await sleep(INTRO_MIN_BEAT_MS + INTRO_ARRIVING_MS + 140);
  check("the run reaches done exactly once", getIntroRun().status === "done");
  markGraphViewportReady();
  check("a ready signal after done changes nothing", getIntroRun().status === "done");
  check("and a fresh begin cannot restart it", beginIntro("late") === false);
  release4();

  console.log("\nWithout a host there is nowhere to draw…");
  __resetIntroForTests();
  check(
    "begin is refused when no intro is mounted (the dashboard preview case)",
    beginIntro("cold-chunk") === false && getIntroRun().status === "idle"
  );

  console.log("\nSuppression is total…");
  __resetIntroForTests();
  const release6 = registerIntroHost();
  suppressIntro();
  check("an explicit off blocks the predictive triggers", beginIntro("cold-chunk") === false);
  await sleep(INTRO_LATE_MS + 150);
  check(
    "and the late fallback too — 'off' has to mean no intro at all",
    getIntroRun().status === "idle",
    "the first browser check caught exactly this: off suppressed the predictors but the net still fired"
  );
  release6();

  console.log("\nThe late fallback…");
  check(
    "fires far beyond any fast load",
    INTRO_LATE_MS > 4 * 150,
    `${INTRO_LATE_MS}ms vs a ~120-150ms warm settle`
  );
  __resetIntroForTests();
  const release5 = registerIntroHost();
  markGraphViewportReady(); // settles well before the fallback would fire
  await sleep(INTRO_LATE_MS + 120);
  check(
    "a chart that settles first never trips it",
    getIntroRun().status === "idle",
    "a near-miss settle must not start a warp and then hold it for the beat"
  );
  release5();

  /**
   * The warp that never ended.
   *
   * The host's effect is torn down and re-run on every dev mount (StrictMode) and on any real
   * remount. The teardown resets the bus to idle — but the host used to unsubscribe FIRST, so
   * it never heard the reset: its own copy of the run stayed "running" while the bus was idle,
   * the chart's ready signal found nothing to end, and the stars flew forever over a finished
   * chart. Reproduced in the browser every time on a cold /dashboard → /graph click.
   */
  console.log("\nA host that remounts mid-run…");
  __resetIntroForTests();
  let heard = getIntroRun();
  const stopListening = subscribe((next) => {
    heard = next;
  });
  const releaseFirst = registerIntroHost();
  beginIntro("cold-chunk");
  // The old teardown order: stop listening, then release.
  stopListening();
  releaseFirst();
  check(
    "a subscriber that left before the release never hears the reset",
    heard.status === "running" && getIntroRun().status === "idle",
    "so the host must re-read the bus on resubscribe (useSyncExternalStore), not keep its own copy"
  );
  const releaseSecond = registerIntroHost();
  // The remounted host decides again; a carried-over "already decided" left it with no run.
  check("the remounted host can start a fresh run", beginIntro("cold-chunk") === true);
  markGraphViewportReady();
  await sleep(INTRO_MIN_BEAT_MS + 80);
  check(
    "and the chart's ready signal ends it",
    getIntroRun().status === "arriving" || getIntroRun().status === "done"
  );
  await sleep(INTRO_ARRIVING_MS + 80);
  check("all the way to done", getIntroRun().status === "done");
  releaseSecond();

  const hostSource = readFileSync(
    new URL("../src/components/graph/constellation-intro.tsx", import.meta.url),
    "utf8"
  );
  check(
    "the host reads the bus through useSyncExternalStore",
    /useSyncExternalStore\(\s*subscribe,\s*getIntroRun/.test(hostSource) &&
      !/import\s*\{[^}]*\b(useState|useRef)\b[^}]*\}\s*from\s*"react"/.test(hostSource),
    "a useState copy of the run is what went stale"
  );

  /**
   * A cold chunk is true of every first visit, so it only arms the intro: a first visit that is
   * fast anyway must see no run, pay no beat, and leave no timer behind.
   */
  console.log("\nA cold chunk waits out the grace before it warps…");
  check("only a cold chunk is deferred", introStartDelayMs("cold-chunk") === INTRO_COLD_GRACE_MS);
  check(
    "a big network starts at once",
    introStartDelayMs("layout-cost") === 0 && introStartDelayMs(null) === 0
  );
  check(
    "the grace sits well inside the late fallback",
    INTRO_COLD_GRACE_MS > 0 && INTRO_COLD_GRACE_MS * 2 <= INTRO_LATE_MS,
    `${INTRO_COLD_GRACE_MS}ms vs ${INTRO_LATE_MS}ms`
  );

  __resetIntroForTests();
  const releaseFast = registerIntroHost();
  beginIntroUnlessReady("cold-chunk", INTRO_COLD_GRACE_MS);
  check("arming starts nothing", getIntroRun().status === "idle");
  markGraphViewportReady(); // a fast first visit: ready inside the grace
  await sleep(INTRO_COLD_GRACE_MS + 80);
  check("a chart ready inside the grace never warps", getIntroRun().status === "idle");
  await sleep(INTRO_LATE_MS - INTRO_COLD_GRACE_MS + 80);
  check("and nothing fires later either", getIntroRun().status === "idle");
  releaseFast();

  __resetIntroForTests();
  const releaseSlow = registerIntroHost();
  beginIntroUnlessReady("cold-chunk", INTRO_COLD_GRACE_MS);
  await sleep(INTRO_COLD_GRACE_MS + 80);
  check(
    "a chart still loading after the grace warps",
    getIntroRun().status === "running" && getIntroRun().reason === "cold-chunk"
  );
  markGraphViewportReady();
  await sleep(INTRO_MIN_BEAT_MS + INTRO_ARRIVING_MS + 120);
  check("and the ready signal still ends it", getIntroRun().status === "done");
  releaseSlow();

  __resetIntroForTests();
  const releaseOff = registerIntroHost();
  beginIntroUnlessReady("cold-chunk", INTRO_COLD_GRACE_MS);
  suppressIntro();
  await sleep(INTRO_COLD_GRACE_MS + 80);
  check("?warp=off also cancels an armed start", getIntroRun().status === "idle");
  releaseOff();

  __resetIntroForTests();
  const releaseGone = registerIntroHost();
  beginIntroUnlessReady("cold-chunk", INTRO_COLD_GRACE_MS);
  releaseGone(); // left the page inside the grace
  const releaseBack = registerIntroHost();
  await sleep(INTRO_COLD_GRACE_MS + 80);
  check("leaving the page cancels an armed start", getIntroRun().status === "idle");
  releaseBack();
  __resetIntroForTests();
}

runChecks()
  .then(() => {
    console.log("\nAll constellation intro checks passed.");
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
