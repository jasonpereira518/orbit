# Journey benchmark

Orbit used the way a person uses it, timed in real Chrome against production builds, on seeded
accounts of six sizes. Nothing here touches production, a real account or a paid provider.

It answers "did this change make Orbit faster or slower to use?" with two builds measured side by
side. For statement counts and plans use `latency/server-ops.ts` and `scripts/dev/perf/`.

## Compare your branch with another commit

```bash
# 1. Seed once per size (writes .data/perf-tiers/500)
ORBIT_PGLITE_DIR=.data/perf-tiers/500 npx tsx latency/seed.ts --tier 500 --touches 5

# 2. Build both sides (commit first; the build edits three files and puts them back)
git checkout <old> && node scripts/dev/perf/journeys/build.mjs base
git checkout <new> && node scripts/dev/perf/journeys/build.mjs opt

# 3. Everything, both builds alternating, servers started and stopped for you (about 3 h;
#    needs the tiers 100, 500, 2000, 5000 and 10000), or one stage with --only
npm run perf:journeys -- --builds=base,opt --out=.data/raw/mine [--only=work-desktop-500]
npm run perf:journeys:report -- .data/raw/mine/work-desktop-500.json --compare=base,opt --gate=5
```

Or by hand:

```bash
# Serve both, each on its own copy of the account
node scripts/dev/perf/journeys/serve.mjs --build=base --tier=500 --port=4101 &
node scripts/dev/perf/journeys/serve.mjs --build=opt  --tier=500 --port=4102 &

# Measure alternately, then compare
node scripts/dev/perf/journeys/bench.mjs --suite=work  --targets=base=4101,opt=4102 --runs=30 --out=work.json
node scripts/dev/perf/journeys/bench.mjs --suite=loads --targets=base=4101,opt=4102 --runs=30 --out=loads.json
node scripts/dev/perf/journeys/report.mjs work.json --compare=base,opt --gate=5
```

To look closer at one result, add `--runs=24` and `--pages=/contacts,/graph` to a single stage.

`--gate=5` exits non-zero when a workflow is more than 5% slower and the difference is not noise.
Keep the machine idle while it runs, and never run two benches at once.

| Script | Does |
|---|---|
| `build.mjs <name>` | production build into `.data/perf-build/<name>`, with the demo account allowed (never commit those edits) |
| `serve.mjs` | serves a build over HTTPS and HTTP/2 on a fresh copy of a tier; 20 ms per database statement, 400 ms per outside lookup |
| `bench.mjs --suite=loads` | every page, first visit and repeat visit |
| `bench.mjs --suite=work` | one returning person's session, 33 timed steps |
| `suite.mjs` | all stages of the audit; halfway through each, the builds swap servers, because the first and second server were not equally fast |
| `newuser.mjs` | a new person's first session on an empty account, one server per run |
| `ai.mjs` | a chat answer through the production server: first word and whole answer, with a stand-in provider (needs `serve.mjs --ai=1` and `latency/mock-providers.mjs`) |
| `trace.mjs` | waterfall, screenshots and a Playwright trace of three slow workflows; for looking, not for timing |
| `report.mjs` | spread per step, or before/after with a bootstrap interval |

## What to keep in mind

- **HTTP/2 matters.** Over plain `next start` (HTTP/1.1) Chrome allows six requests at a time, and
  photo lookups on /contacts used all six: the next page then looked over a second slower than it is.
- The database is PGlite: one statement at a time, in the server's own process. Work that runs side
  by side on Neon queues here, so big accounts look worse than they are.
- Sign-in (Clerk), real AI answers, pgvector and Vercel cold starts are not covered.
- These runs take 30 to 60 minutes and need a quiet machine, so they are not in CI. CI keeps the
  checks that do not depend on the machine: `smoke-no-double-render`, `smoke-page-budgets`, the
  bundle budget.
