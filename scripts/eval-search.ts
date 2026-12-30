/**
 * People search benchmark: the live search beside a frozen copy of how it ranked before, on
 * the same made-up network and the same graded questions.
 *
 *   npm run eval:search -- [--size 340|5000|50000] [--set tuning|heldback|all] [--rounds N] [--json <path>]
 *
 * At 340 people, the size the answers are graded against, it prints scores and times. Above
 * that it prints only time and database work: an added person can match a question by
 * accident, which would make the order scores mean something else.
 *
 * `--json` records totals and per-kind scores, never a question. Held-back questions are never
 * printed either: whoever has read them cannot tune the search fairly.
 *
 * Runs on a temporary PGlite folder that it removes. No AI key is used, so no meaning matches.
 *
 * The benchmark itself runs in a second copy of this script. PGlite can hold the event loop for
 * minutes, so a process using it cannot react to Ctrl+C; the first copy only waits, and can
 * remove the folder.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { KINDS, loadQuestions } from "./lib/search-eval/questions";
import { summarise } from "./lib/search-eval/metrics";

const USER = "eval-search-user";
const SIZES = [340, 5000, 50000] as const;
const SETS = ["tuning", "heldback", "all"] as const;
/** Above 340, how many tuning questions of each kind are timed. */
const TIMED_PER_KIND = 5;
/** Set for the second copy, to the folder the first one made. */
const FOLDER = "ORBIT_EVAL_SEARCH_FOLDER";

function readArgs() {
  const { values } = parseArgs({
    options: {
      size: { type: "string", default: "340" },
      set: { type: "string" },
      rounds: { type: "string" },
      json: { type: "string" },
    },
  });
  const size = SIZES.find((s) => String(s) === values.size);
  if (!size) throw new Error(`--size must be one of ${SIZES.join(", ")}.`);
  const set = SETS.find((s) => s === (values.set ?? "all"));
  if (!set) throw new Error(`--set must be one of ${SETS.join(", ")}.`);
  const graded = size === 340;
  if (!graded && values.set && set !== "tuning") {
    throw new Error("Above 340 people only tuning questions are timed. Leave --set out.");
  }
  const rounds = Number(values.rounds ?? (graded ? 1 : 4));
  // The sides swap who goes first each round, so an odd number would favour one of them.
  if (!Number.isInteger(rounds) || rounds < 1 || (rounds > 1 && rounds % 2)) {
    throw new Error("--rounds must be 1 or an even number.");
  }
  if (values.json && !(graded && set === "all")) {
    throw new Error("--json records both sets at 340 people. Leave out --size and --set.");
  }
  return { size, set, graded, rounds, json: values.json };
}

async function benchmark({ size, set, graded, rounds, json }: ReturnType<typeof readArgs>) {
  // Imported only here, where ORBIT_PGLITE_DIR already points at the throwaway folder.
  const { closeDb, getDb } = await import("../src/db");
  try {
    const { sql } = await import("drizzle-orm");
    const { hybridSearchContacts } = await import("../src/lib/hybrid-search");
    const { legacyHybridSearchContacts } = await import("./lib/legacy-hybrid-search");
    const { seedSearchNetwork } = await import("./lib/search-eval/network");
    const { formatReport, runSearchEval, scoreTable } = await import("./lib/search-eval/run");

    const tuning = set === "heldback" ? [] : loadQuestions("tuning");
    const heldback = graded && set !== "tuning" ? loadQuestions("heldback") : [];
    const questions = graded
      ? [...tuning, ...heldback]
      : KINDS.flatMap((kind) => tuning.filter((q) => q.kind === kind).slice(0, TIMED_PER_KIND));

    console.log(`Seeding ${size} people...`);
    const idByEmail = await seedSearchNetwork(USER, size);
    // PGlite has no autovacuum, so without this it plans blind where production does not.
    await (await getDb()).execute(sql`analyze`);

    console.log(`Asking ${questions.length} questions, ${rounds} round(s)...\n`);
    const report = await runSearchEval({
      userId: USER,
      idByEmail,
      questions,
      rankers: { today: legacyHybridSearchContacts, new: hybridSearchContacts },
      rounds,
      mayName: new Set(tuning.map((q) => q.id)),
    });

    const hidden = new Set(heldback.map((q) => q.id));
    // Per-kind scores of held-back questions are only shown mixed with the tuning ones.
    console.log(formatReport(report, hidden, { scores: graded, kinds: set !== "heldback" }));
    if (!graded) return;

    const totals = (side: "today" | "new", held: boolean) =>
      summarise(report.rows.filter((row) => row.side === side && hidden.has(row.id) === held)).overall;
    if (tuning.length && heldback.length) {
      console.log(`\n${scoreTable("Tuning questions", totals("today", false), totals("new", false))}`);
      console.log(`\n${scoreTable("Held-back questions", totals("today", true), totals("new", true))}`);
    }

    if (json) {
      const record = {
        tuning: { today: totals("today", false), new: totals("new", false) },
        heldback: { today: totals("today", true), new: totals("new", true) },
        kinds: { today: report.today.kinds, new: report.new.kinds },
      };
      writeFileSync(json, `${JSON.stringify(record, null, 2)}\n`);
      console.log(`\nScores written to ${json}`);
    }
  } finally {
    await closeDb();
  }
}

/** Runs the benchmark in a second copy of this script, and removes its folder however that ends. */
async function inThrowawayFolder(): Promise<number> {
  const folder = mkdtempSync(path.join(tmpdir(), "orbit-eval-search-"));
  try {
    const child = spawn(process.execPath, ["--import", "tsx", process.argv[1], ...process.argv.slice(2)], {
      stdio: "inherit",
      env: { ...process.env, ORBIT_PGLITE_DIR: folder, [FOLDER]: folder },
    });
    let interrupted = false;
    const stop = () => {
      interrupted = true;
      child.kill();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", resolve);
    });
    return interrupted ? 130 : (code ?? 1);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main(): Promise<number> {
  const args = readArgs();
  if (process.env.DATABASE_URL) throw new Error("Unset DATABASE_URL first. This runs on a throwaway local database.");
  const folder = process.env[FOLDER];
  if (!folder) return inThrowawayFolder();
  await benchmark(args);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
