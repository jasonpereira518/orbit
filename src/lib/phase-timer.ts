/**
 * Process-local wall-clock split of the closeness and constellation hot paths.
 *
 * `query-counter.ts` says how many statements a path issues; this says where its time goes,
 * so a perf change is aimed at a measured phase instead of a guessed one. Off by default and
 * a near no-op when off (one boolean check), so it can stay wired into production code.
 *
 * Phases nest and overlap freely; each name accumulates total ms and a call count. Phases
 * that run inside `Promise.all` overlap, and on PGlite (one connection) siblings also absorb
 * each other's queue time. `startPhaseTimes({ serial: true })` makes the instrumented reads
 * run one at a time so each read's own cost is attributable — a benchmark-only switch.
 */
let active = false;
let serial = false;
let totals = new Map<string, { ms: number; calls: number }>();
let counters = new Map<string, number>();

export function startPhaseTimes(options: { serial?: boolean } = {}) {
  active = true;
  serial = options.serial ?? false;
  totals = new Map();
  counters = new Map();
}

export type PhaseReport = {
  phases: Record<string, { ms: number; calls: number }>;
  counters: Record<string, number>;
};

export function stopPhaseTimes(): PhaseReport {
  active = false;
  serial = false;
  const phases: PhaseReport["phases"] = {};
  for (const [k, v] of totals) phases[k] = { ms: Math.round(v.ms), calls: v.calls };
  return { phases, counters: Object.fromEntries(counters) };
}

export function phaseTimesActive() {
  return active;
}

/** True when a benchmark asked for the instrumented reads to run one at a time. */
export function phaseSerial() {
  return active && serial;
}

export async function timePhase<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
  if (!active) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    const entry = totals.get(name) ?? { ms: 0, calls: 0 };
    entry.ms += performance.now() - t0;
    entry.calls += 1;
    totals.set(name, entry);
  }
}

/** Synchronous variant for pure compute phases. */
export function timePhaseSync<T>(name: string, fn: () => T): T {
  if (!active) return fn();
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    const entry = totals.get(name) ?? { ms: 0, calls: 0 };
    entry.ms += performance.now() - t0;
    entry.calls += 1;
    totals.set(name, entry);
  }
}

/** Add to a named counter (e.g. rows actually written). */
export function notePhaseCount(name: string, n: number) {
  if (!active) return;
  counters.set(name, (counters.get(name) ?? 0) + n);
}

/**
 * Run thunks in parallel normally, or one at a time in a serial benchmark. A typed
 * stand-in for `Promise.all` at instrumented call sites; serial only when a benchmark asked.
 */
export async function allOrSerial<T extends readonly (() => Promise<unknown>)[]>(
  thunks: T
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  if (!phaseSerial()) {
    return (await Promise.all(thunks.map((t) => t()))) as never;
  }
  const out: unknown[] = [];
  for (const t of thunks) out.push(await t());
  return out as never;
}

/** Record a span measured by hand, for a region too large to wrap in a callback. */
export function notePhaseMs(name: string, startedAt: number) {
  if (!active) return;
  const entry = totals.get(name) ?? { ms: 0, calls: 0 };
  entry.ms += performance.now() - startedAt;
  entry.calls += 1;
  totals.set(name, entry);
}
