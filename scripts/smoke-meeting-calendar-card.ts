/**
 * The calendar card on the meeting form reads the calendar once, however often the form redraws.
 *
 * Every read is a Google request, and server actions go out one at a time: a card that reads
 * again on each redraw also makes Start wait in line behind it.
 *
 * Renders the real session provider and card into a bare root. No jsdom, as in
 * `smoke-meeting-early-stop.ts`.
 *
 *   npx tsx scripts/smoke-meeting-calendar-card.ts
 */
import { createRequire } from "node:module";
import { createElement, useEffect, type ComponentType, type ReactNode } from "react";
import type { MeetingSession } from "../src/components/capture/meeting-session";

const noop = () => {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = globalThis as Record<string, unknown>;
g.window = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
g.document = { addEventListener: noop, removeEventListener: noop, activeElement: null };

const req = createRequire(__filename);
let reads = 0;
const path = req.resolve("../src/actions/meetings.ts");
const Module = req("node:module") as new (id: string) => { filename: string; loaded: boolean; exports: unknown };
(req.cache as Record<string, unknown>)[path] = Object.assign(new Module(path), {
  filename: path,
  loaded: true,
  exports: { getMeetingCandidates: async () => (reads++, { ok: true, status: "not-connected", events: [] }) },
});

const { MeetingSessionProvider, useMeetingSession } = req("../src/components/capture/meeting-session.tsx") as {
  MeetingSessionProvider: ComponentType<{ canUseMeetings: boolean; children?: ReactNode }>;
  useMeetingSession: () => MeetingSession | null;
};
const { MeetingCalendarSuggestions } = req("../src/components/capture/meeting-calendar-suggestions.tsx") as {
  MeetingCalendarSuggestions: ComponentType<{ onUse: MeetingSession["applyCalendarMeeting"] }>;
};
const { createRoot } = req("react-dom/client") as typeof import("react-dom/client");

let session: MeetingSession | null = null;
let draws = 0;
function Form() {
  const s = useMeetingSession();
  useEffect(() => {
    session = s;
    draws++;
  });
  return s && createElement(MeetingCalendarSuggestions, { onUse: s.applyCalendarMeeting });
}

async function main() {
  const owner: Record<string, unknown> = { nodeType: 9, addEventListener: noop, removeEventListener: noop };
  const el = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: owner, addEventListener: noop, removeEventListener: noop };
  owner.documentElement = el;
  const root = createRoot(el as unknown as Element);
  root.render(createElement(MeetingSessionProvider, { canUseMeetings: true }, createElement(Form)));
  await sleep(50);
  for (const title of ["W", "We", "Weekly"]) {
    session!.setTitle(title);
    await sleep(20);
  }
  root.unmount();
  if (draws < 4 || session!.title !== "Weekly") throw new Error(`the form never redrew (${draws})`);
  const ok = reads === 1;
  console.log(`${ok ? "  ok  " : "  FAIL"}  one calendar read over ${draws} redraws — ${reads}`);
  process.exit(ok ? 0 : 1);
}
void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
