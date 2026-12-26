/**
 * Stopping a meeting before the server has answered its start.
 *
 * Recording begins at once; the meeting gets its id when `createMeetingSession` answers, a
 * moment later or, on a slow phone connection, several seconds later. Pause, Finish and a share
 * that ends in that gap used to find no id and throw the recording away: back to "Start
 * listening", no message, and an empty meeting left on the server.
 *
 * This renders the REAL engine, recorder, live path and upload queue. Only the edges are
 * stand-ins: the browser's audio, `fetch`, the server actions and the toasts. No jsdom, as in
 * `smoke-capture-fanout-hook.ts`.
 *
 * Run: npx tsx scripts/smoke-meeting-early-stop.ts
 */

import { createRequire } from "node:module";
import { StrictMode, createElement, type ComponentType } from "react";
import type { MeetingEngineSlice } from "../src/components/capture/meeting-session";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${ok || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait until the engine has gone quiet: nothing sent and no new phase for a few turns. */
async function settle() {
  let last = "";
  for (let still = 0; still < 4; still++) {
    await sleep(12);
    const now = `${sent.length} ${slice?.phase} ${slice?.sessionId} ${slice?.recorder.state}`;
    if (now !== last) still = 0;
    last = now;
  }
}

// ── The browser ──────────────────────────────────────────────────────────────────────

const RATE = 48_000;
const noop = () => {};
class Track {
  enabled = true;
  stopped = false;
  label = "";
  onended: (() => void) | null = null;
  constructor(readonly kind: "audio" | "video") {}
  stop() {
    this.stopped = true;
  }
  getSettings = () => ({ displaySurface: "browser" });
  applyConstraints = async () => {};
}
class Stream {
  constructor(readonly tracks: Track[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === "audio");
  getVideoTracks = () => this.tracks.filter((t) => t.kind === "video");
}
const node = (extra: object = {}) => ({ connect: noop, disconnect: noop, ...extra });
class Context {
  state = "running";
  sampleRate = RATE;
  currentTime = 0;
  audioWorklet = { addModule: async () => {} };
  createMediaStreamSource = () => node();
  createAnalyser = () => node({ fftSize: 1024, getFloatTimeDomainData: (b: Float32Array) => b.fill(0.2) });
  createGain = () => node({ gain: { value: 1, setTargetAtTime: noop } });
  suspend = async () => void (this.state = "suspended");
  resume = async () => void (this.state = "running");
  close = async () => void (this.state = "closed");
}
type Port = { onmessage: ((e: { data: Float32Array }) => void) | null; postMessage: () => void; close: () => void };
/** The recorder's audio input: the port of the last worklet it made. */
let input: Port | null = null;
class Worklet {
  port: Port = { onmessage: null, postMessage: noop, close: noop };
  connect = noop;
  disconnect = noop;
  constructor() {
    input = this.port;
  }
}
/** The share the last start was given. */
let shared: Stream | null = null;
/** Play `ms` of a steady tone into the recorder. */
function hear(ms: number) {
  const size = 1_536;
  for (let sent = 0; sent < (ms / 1000) * RATE; sent += size) {
    input?.onmessage?.({ data: Float32Array.from({ length: size }, (_, i) => 0.3 * Math.sin((sent + i) / 12)) });
  }
}

const g = globalThis as Record<string, unknown>;
const doc = { title: "Capture", activeElement: null, visibilityState: "visible", addEventListener: noop, removeEventListener: noop };
g.document = doc;
g.MediaStream = Stream;
g.AudioWorkletNode = Worklet;
g.window = {
  event: undefined,
  HTMLIFrameElement: class {},
  document: doc,
  isSecureContext: true,
  AudioContext: Context,
  matchMedia: () => ({ matches: true }),
  addEventListener: noop,
  removeEventListener: noop,
  setTimeout,
  clearTimeout,
};
Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: {
    getDisplayMedia: async () => (shared = new Stream([new Track("audio"), new Track("video")])),
    getUserMedia: async () => new Stream([new Track("audio")]),
  },
});

// ── The server ───────────────────────────────────────────────────────────────────────

/** Everything that reached the server, in order. */
let sent: string[] = [];
/** While set, `create` and `resume` wait for `answer()`. */
let held: { answer: () => void; wait: Promise<void> } | null = null;
let answerWith: "ok" | "refuse" | "offline" = "ok";
let nextId = 0;
/** What an audio upload is answered with. */
let uploadStatus = 200;
function hold() {
  let answer = noop;
  const wait = new Promise<void>((r) => (answer = r));
  held = { answer, wait };
}
async function answer() {
  held?.answer();
  held = null;
  await settle();
}
async function opened(id: string) {
  await held?.wait;
  if (answerWith === "offline") throw new TypeError("Failed to fetch");
  if (answerWith === "refuse") return { ok: false, error: "Those hours are gone" };
  return { ok: true, id, startedAtIso: "2026-12-26T10:00:00.000Z", lastSeq: -1, durationMs: 0 };
}
const actions = {
  createMeetingSession: async () => {
    const id = `m${++nextId}`;
    sent.push(`create ${id}`);
    return opened(id);
  },
  resumeMeetingSession: async (id: string) => {
    sent.push(`resume ${id}`);
    return opened(id);
  },
  endMeetingSession: async (id: string, ms: number) => {
    sent.push(`end ${id} ${Math.round(ms / 100) * 100}`);
    await sleep(20);
    return { ok: true };
  },
  analyzeMeetingSession: async (id: string) => {
    sent.push(`analyze ${id}`);
    return { ok: true, analysis: {} };
  },
  discardMeetingSession: async (id: string) => {
    sent.push(`discard ${id}`);
    return { ok: true };
  },
  loadMeetingTranscript: async () => ({ ok: false }),
  relabelMeetingSpeaker: async () => ({ ok: false }),
  saveMeetingNotes: async () => ({ ok: true }),
};
g.fetch = async (url: string) => {
  await sleep(5);
  const [, id, what] = /meetings\/([^/]+)\/([a-z-]+)/.exec(url)!;
  if (what === "stream-token") {
    sent.push(`live ${id}`);
    return new Response("{}", { status: 503 });
  }
  const q = new URL(url, "http://x").searchParams;
  sent.push(`audio ${id} ${q.get("seq")} ${Math.round(Number(q.get("startMs")) / 100) * 100}-${Math.round(Number(q.get("endMs")) / 100) * 100}`);
  if (uploadStatus !== 200) return Response.json({ error: "no" }, { status: uploadStatus });
  return Response.json({ seq: Number(q.get("seq")), text: "hello" });
};

// ── The engine, with its edges swapped ───────────────────────────────────────────────

let slice!: MeetingEngineSlice;
let hasPending = false;
const toasts: string[] = [];
const say = (m: string) => void toasts.push(m);
const req = createRequire(__filename);
function plant(id: string, exports: unknown) {
  const path = req.resolve(id);
  const Module = req("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
  const stub = new Module(path);
  stub.filename = path;
  stub.loaded = true;
  stub.exports = exports;
  (req.cache as Record<string, unknown>)[path] = stub;
}
plant("next/navigation", { useRouter: () => ({ refresh: noop }), usePathname: () => "/capture" });
plant("../src/actions/meetings.ts", actions);
plant("../src/lib/toast.tsx", { toast: { info: say, error: say, success: say } });
plant("../src/components/capture/meeting-session.tsx", {
  publishEngine: (v: { slice: MeetingEngineSlice; flow: { hasPendingAnalysis: boolean } } | null) => {
    if (!v) return;
    slice = v.slice;
    hasPending = v.flow.hasPendingAnalysis;
  },
});
const { MeetingEngine } = req("../src/components/capture/meeting-engine.tsx") as { MeetingEngine: ComponentType<{ form: unknown }> };
const { createRoot } = req("react-dom/client") as typeof import("react-dom/client");

function container(): Element {
  const owner: Record<string, unknown> = { nodeType: 9, addEventListener: noop, removeEventListener: noop };
  const el = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: owner, addEventListener: noop, removeEventListener: noop };
  owner.documentElement = el;
  return el as unknown as Element;
}
const form = { title: "", attendeesText: "", includeMic: false, calendarEventKey: null, calendarSeriesId: null, calendarAgenda: null, emailsRef: { current: {} } };

/** A fresh engine on a fresh page, for one scenario. */
async function scenario(name: string, run: (page: { leave: () => Promise<void> }) => Promise<void>) {
  console.log(`\n${name}`);
  sent = [];
  toasts.length = 0;
  held = null;
  answerWith = "ok";
  uploadStatus = 200;
  nextId = 0;
  const root = createRoot(container());
  root.render(createElement(StrictMode, null, createElement(MeetingEngine, { form })));
  await settle();
  let left = false;
  const leave = async () => {
    left = true;
    root.unmount();
    await settle();
  };
  await run({ leave });
  if (!left) await leave();
}
/** Start a new meeting whose answer is held back, and talk for a second. */
async function startHeld() {
  hold();
  slice.startRecording(null, "display");
  await settle();
  hear(1000);
}
const released = () => shared!.getTracks().every((t) => t.stopped);
const count = (what: string) => sent.filter((s) => s.startsWith(what)).length;
const before = (a: string, b: string) => sent.findIndex((s) => s.startsWith(a)) < sent.findIndex((s) => s.startsWith(b));

async function main() {
  await scenario("the usual order: the answer first, then Pause", async () => {
    slice.startRecording(null, "display");
    await settle();
    check("recording", slice.phase === "live" && slice.sessionId === "m1", [slice.phase, slice.sessionId]);
    check("live transcription is asked for once", count("live m1") === 1, sent);
    hear(1000);
    slice.pause();
    await settle();
    check("paused, sharing kept", slice.phase === "paused" && slice.shareKept, slice.phase);
    check("its audio and its length are on the server", count("audio m1 0 0-1000") === 1 && count("end m1 1000") === 1, sent);
  });

  await scenario("Pause before the answer", async () => {
    await startHeld();
    slice.pause();
    await settle();
    check("it says it is saving, not Start listening", slice.phase === "pausing", slice.phase);
    await answer();
    check("then paused, sharing kept", slice.phase === "paused" && slice.shareKept && !released(), slice.phase);
    check("the meeting is this one", slice.sessionId === "m1", slice.sessionId);
    check("what was said is on the server", count("audio m1 0 0-1000") === 1, sent);
    check("ended once, at its real length", count("end") === 1 && count("end m1 1000") === 1, sent);
    check("one meeting, not two", count("create") === 1, sent);
    check("no live connection is opened for a paused meeting", count("live") === 0, sent);

    slice.resume();
    await settle();
    hear(1000);
    slice.pause();
    await settle();
    check("Resume carries on where it stopped", count("audio m1 1 1000-2000") === 1 && count("end m1 2000") === 1, sent);
  });

  await scenario("Pause that lets the share go, before the answer", async () => {
    await startHeld();
    slice.pause({ release: true });
    await answer();
    check("paused, share released", slice.phase === "paused" && !slice.shareKept && released(), slice.phase);
    check("what was said is on the server", count("audio m1 0 0-1000") === 1 && count("end m1 1000") === 1, sent);
  });

  await scenario("the share ends before the answer", async () => {
    await startHeld();
    shared!.getAudioTracks()[0].onended?.();
    await answer();
    check("paused, not lost, as the message says", slice.phase === "paused" && toasts.some((t) => t.includes("paused, not lost")), [slice.phase, toasts]);
    check("what was said is on the server", count("audio m1 0 0-1000") === 1 && count("end m1 1000") === 1, sent);
    check("no live connection is opened", count("live") === 0, sent);
  });

  await scenario("Finish before the answer", async () => {
    await startHeld();
    slice.finish();
    await settle();
    check("it says it is finishing", slice.phase === "finishing", slice.phase);
    await answer();
    check("the summary is ready", hasPending && slice.phase === "setup", [hasPending, slice.phase]);
    check("summarized once, after its audio arrived", count("analyze m1") === 1 && before("audio m1", "analyze"), sent);
    check("no live connection is opened", count("live") === 0, sent);
  });

  for (const [how, error] of [["refuse", "Those hours are gone"], ["offline", "Couldn’t reach Orbit"]] as const) {
    for (const stop of ["pause", "finish", null] as const) {
      await scenario(`the start fails (${how}), ${stop ? `after ${stop}` : "still recording"}`, async () => {
        await startHeld();
        answerWith = how;
        if (stop) slice[stop]();
        await settle();
        await answer();
        check("back to the start, with the reason", slice.phase === "setup" && Boolean(slice.fatal?.includes(error)), [slice.phase, slice.fatal]);
        check("the share is let go", released());
        check("nothing else is sent", sent.length === 1, sent);

        answerWith = "ok";
        slice.startRecording(null, "display");
        await settle();
        hear(1000);
        slice.pause();
        await settle();
        check("starting again works", slice.phase === "paused" && !slice.fatal && count("audio m2 0 0-1000") === 1, [slice.phase, slice.fatal, sent]);
      });
    }
  }

  await scenario("Pause before a Resume is answered", async () => {
    slice.startRecording(null, "display");
    await settle();
    hear(1000);
    slice.pause();
    await settle();
    sent = [];
    hold();
    slice.resume();
    await settle();
    hear(1000);
    slice.pause();
    await settle();
    check("it waits", slice.phase === "pausing" && count("end") === 0, [slice.phase, sent]);
    await answer();
    check("paused again", slice.phase === "paused" && slice.shareKept, slice.phase);
    check("the new stretch is on the server", count("audio m1 1 1000-2000") === 1 && count("end m1 2000") === 1, sent);
    check("no live connection is opened for a paused meeting", count("live") === 0, sent);
  });

  await scenario("a Resume that fails after Pause", async () => {
    slice.startRecording(null, "display");
    await settle();
    hear(1000);
    slice.pause();
    await settle();
    hold();
    answerWith = "offline";
    slice.resume();
    await settle();
    hear(1000);
    slice.pause();
    await answer();
    check("not stuck on saving, and it says why", slice.phase === "setup" && Boolean(slice.fatal), [slice.phase, slice.fatal]);
    check("the share is let go", released());
  });

  await scenario("Pause before another meeting's Resume is answered", async () => {
    slice.startRecording(null, "display");
    await settle();
    hear(1000);
    slice.finish();
    await settle();
    sent = [];
    hold();
    slice.startRecording({ id: "old", startSeq: 5, offsetMs: 60_000, reload: true }, "display");
    await settle();
    hear(1000);
    slice.pause();
    await answer();
    check("paused on the resumed meeting", slice.phase === "paused" && slice.sessionId === "old", [slice.phase, slice.sessionId]);
    check("its audio goes to it", count("audio old 5 60000-61000") === 1 && count("end old 61000") === 1, sent);
    check("the finished meeting is left alone", !sent.some((s) => s.includes("m1")), sent);
  });

  await scenario("Discard before a Resume is answered", async () => {
    slice.startRecording(null, "display");
    await settle();
    hear(1000);
    slice.pause();
    await settle();
    sent = [];
    hold();
    slice.resume();
    await settle();
    hear(1000);
    void slice.discard("m1");
    await settle();
    await answer();
    check("gone, with nothing left over", slice.phase === "setup" && slice.sessionId === null && !slice.fatal && released(), [slice.phase, slice.sessionId, slice.fatal]);
    check("nothing is sent after the discard", sent.at(-1) === "discard m1", sent);
    check("no live connection is opened", count("live") === 0, sent);
  });

  for (const stop of ["pause", "finish"] as const) {
    await scenario(`signed out by the time ${stop} saves the last of it`, async () => {
      slice.startRecording(null, "display");
      await settle();
      hear(1000);
      uploadStatus = 401;
      slice[stop]();
      await settle();
      check("not stuck on saving, and it says why", slice.phase === "setup" && Boolean(slice.fatal), [slice.phase, slice.fatal]);
      check("the share is let go", released());
    });
  }

  await scenario("leaving before the answer", async ({ leave }) => {
    await startHeld();
    await leave();
    check("the share is let go", released());
    await answer();
    check("no live connection is opened for a page that is gone", count("live") === 0, sent);
    check("what was said still arrives", count("audio m1 0 0-1000") === 1, sent);
  });

  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll early-stop checks passed.");
  process.exit(0);
}

process.on("unhandledRejection", (err) => {
  check("no unhandled rejection", false, String(err));
});
void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
