/**
 * The constellation's open report sends only what its schema admits, and only for a real open.
 *
 * Pins `src/lib/graph/open-report.ts`: the size buckets, the timing clamp (kept equal to the
 * schema's `CLIENT_TIMING_CAP_MS`, which the chart chunk cannot import without shipping zod),
 * that a payload built from them passes the `constellation_opened` schema, and that both new
 * events are on the browser allow-list. Also that `markOpenStage` reports whether it marked, which
 * is what makes the report fire once per open.
 *
 * Run: npx tsx scripts/smoke-constellation-open-report.ts
 */
import {
  constellationSizeBucket,
  OPEN_TIMING_CAP_MS,
  stageGapMs,
} from "../src/lib/graph/open-report";
import { markOpenStage } from "../src/lib/graph/open-marks";
import {
  CLIENT_EVENTS,
  CLIENT_TIMING_CAP_MS,
  assertNoFreeText,
  eventSchemas,
} from "../src/lib/product-event-schemas";
import { checker } from "./smoke/check";

const t = checker();

console.log("Size buckets");
t.check("0 is lt100", constellationSizeBucket(0) === "lt100");
t.check("99 is lt100", constellationSizeBucket(99) === "lt100");
t.check("100 is lt1k", constellationSizeBucket(100) === "lt1k");
t.check("999 is lt1k", constellationSizeBucket(999) === "lt1k");
t.check("4,999 is lt5k", constellationSizeBucket(4999) === "lt5k");
t.check("the 5,000 cap is 5k_plus", constellationSizeBucket(5000) === "5k_plus");

console.log("Timings");
t.check("rounded", stageGapMs(10, 132.6) === 123);
t.check("never negative", stageGapMs(500, 400) === 0);
t.check("clamped", stageGapMs(0, 10_000_000) === OPEN_TIMING_CAP_MS);
t.check("the clamp matches the schema's cap", OPEN_TIMING_CAP_MS === CLIENT_TIMING_CAP_MS);

console.log("Schema");
const schema = eventSchemas.constellation_opened;
const sample = {
  viewport: "large",
  size: constellationSizeBucket(1234),
  cold: true,
  warp: false,
  data_to_paint_ms: stageGapMs(0, 812.4),
  paint_to_interactive_ms: stageGapMs(0, OPEN_TIMING_CAP_MS * 2),
};
t.check("a report built by the helpers passes", schema.safeParse(sample).success);
t.check("an exact count is refused", !schema.safeParse({ ...sample, size: 1234 }).success);
t.check("a timing over the cap is refused", !schema.safeParse({ ...sample, data_to_paint_ms: CLIENT_TIMING_CAP_MS + 1 }).success);
t.check(
  "no free text in either event",
  assertNoFreeText(schema, "constellation_opened").length === 0 &&
    assertNoFreeText(eventSchemas.constellation_recovered, "constellation_recovered").length === 0
);
t.check(
  "both are on the browser allow-list",
  (CLIENT_EVENTS as readonly string[]).includes("constellation_opened") &&
    (CLIENT_EVENTS as readonly string[]).includes("constellation_recovered")
);
t.check(
  "recovered admits only its kinds",
  eventSchemas.constellation_recovered.safeParse({ kind: "chunk_retry" }).success &&
    !eventSchemas.constellation_recovered.safeParse({ kind: "other" }).success
);

console.log("Once per open");
// `data-received` with no fetch start is itself the start of an open (the server fetched), so
// the once-per-open rule is asserted on a stage inside one.
t.check("an open starts at data-received", markOpenStage("data-received") === true);
t.check("a stage marks the first time", markOpenStage("first-paint") === true);
t.check("and not again in the same open", markOpenStage("first-paint") === false);
t.check("interactive marks once", markOpenStage("interactive") === true && markOpenStage("interactive") === false);
t.check("a new open starts over", markOpenStage("data-fetch-start") === true && markOpenStage("interactive") === true);

t.done("constellation open report smoke tests");
