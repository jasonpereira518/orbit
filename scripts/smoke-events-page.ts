/**
 * The events UI's honest copy, and the structural rules that keep it honest.
 *
 * Two classes of thing are pinned here: the event card's copy, and structure.
 *
 * Structure: the client components must not reach the database (a client
 * component transitively importing `@/db` fails the build with a `node:fs` chunking error
 * naming neither file, per `src/lib/surfaces.ts`), the shared header must not fetch, and the
 * background sync must never create contacts.
 */
import React from "react";
import { readFileSync } from "node:fs";

/**
 * Read a module with its comments stripped.
 *
 * The structural checks below look for imports and calls, and every one of these files
 * DESCRIBES the rule it follows in its own header — so matching raw source finds the prose
 * and reports a violation that does not exist. Strip first, then assert on code.
 */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ");
}
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { EventsHeader } from "../src/components/events/events-header";
import { EventCard as BareEventCard } from "../src/components/events/event-card";
import { IntentLink } from "../src/components/ui/intent-link";
import { APP_NAV_CORE, APP_NAV_EXTRAS, MOBILE_MORE_NAV } from "../src/components/layout/app-nav";
import { surfaceKeyForHref } from "../src/lib/surfaces";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** The card under a router, as on every page: its link prefetches through one. */
function EventCard(props: React.ComponentProps<typeof BareEventCard>) {
  const router = {} as AppRouterInstance;
  return React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(BareEventCard, props));
}

function html(el: React.ReactElement): string {
  return renderToStaticMarkup(el);
}

function text(el: React.ReactElement): string {
  return html(el)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function main() {
  console.log("\nthe hosted / attended distinction is visible");
  {
    const base = {
      id: "e1",
      title: "Deep Learning Summit",
      startsAt: new Date("2026-03-04T18:00:00Z"),
      endsAt: null,
      timezone: null,
      venue: "Moscone",
      city: "San Francisco",
      url: null,
      source: "manual" as const,
      coverImageUrl: null,
      themeColor: "#7c3aed",
      discoveredVia: null,
      rsvpStatus: null,
      attendeeCount: 40,
      connectedCount: 6,
    };
    const hosted = text(React.createElement(EventCard, { event: { ...base, role: "hosted" as const } }));
    const attended = text(React.createElement(EventCard, { event: { ...base, role: "attended" as const } }));
    check("a hosted event is badged", hosted.includes("Hosted"), hosted);
    check("an attended event is not", !attended.includes("Hosted"), attended);
    // Both numbers, always: "40 people" hides whether any of them became contacts.
    check("both counts are shown", attended.includes("6 of 40"), attended);
    check("a dateless event says so", text(React.createElement(EventCard, { event: { ...base, role: "attended" as const, startsAt: null } })).includes("Date not set"));
    // Without `grid-cols-1` a phone's one column is as wide as the longest title, and every card
    // on the page runs off the right edge with it.
    const grids = ["src/app/(clerk)/(app)/(main)/events/page.tsx", "src/components/events/recommended-events-tab.tsx"]
      .flatMap((file) => readFileSync(file, "utf8").match(/"[^"]*\bgrid gap-[^"]*sm:grid-cols-2"/g) ?? []);
    check("a long title cannot push the cards off a phone", grids.length === 0, grids.join(" "));
    check("a themed card renders without a cover", html(React.createElement(EventCard, { event: { ...base, role: "attended" as const } })).includes("linear-gradient"));
    // A date typed with no time is stored as UTC midnight; the card must not slide it back a day.
    const dayOnly = text(React.createElement(EventCard, { event: { ...base, role: "attended" as const, startsAt: new Date("2026-10-25T00:00:00.000Z") } }));
    check("a date-only event shows its own day", dayOnly.includes("25"), dayOnly);
    const nobody = { ...base, role: "attended" as const, connectedCount: 0 };
    check("a past card with nobody logged offers the debrief", html(React.createElement(EventCard, { event: nobody, past: true })).includes(`/capture?eventId=${base.id}`));
    check("an upcoming one does not", !html(React.createElement(EventCard, { event: nobody })).includes("/capture?eventId="));
    check("nor a past one with people logged", !html(React.createElement(EventCard, { event: { ...base, role: "attended" as const }, past: true })).includes("/capture?eventId="));
    // `/events/[id]` has a loading.tsx: a plain Link would show it for 300 ms on every open.
    const parts = React.Children.toArray(BareEventCard({ event: nobody }).props.children) as React.ReactElement<React.ComponentProps<typeof IntentLink>>[];
    const link = parts.find((p) => p.props.href === `/events/${base.id}`);
    check("the card opens a page prefetched on hover", link?.type === IntentLink);
    // An event page can read every contact, and a pointer crosses many cards on its way to one.
    check("  once the pointer rests on it", link?.props.prefetchOnRest === true);
  }

  console.log("\nnav and surface registration");
  {
    const hrefs = [...APP_NAV_CORE, ...APP_NAV_EXTRAS].map((i) => i.href);
    check("/events is in the sidebar", hrefs.includes("/events"), hrefs.join(" "));
    // Without this the page is unreachable on mobile.
    check("/events is in the mobile More menu", MOBILE_MORE_NAV.some((i) => i.href === "/events"));
    // An exact-href match, or the nav cannot hide it and smoke-surface-visibility fails.
    check("/events maps to its surface key", surfaceKeyForHref("/events") === "page.events", String(surfaceKeyForHref("/events")));
  }

  console.log("\nstructure");
  {
    const headerSource = code("src/components/events/events-header.tsx");
    // Rendered by BOTH page.tsx and loading.tsx, so the pixels match across the streaming
    // handoff. A fetch here would run twice and defeat the point.
    check(
      "the shared header does not fetch",
      !headerSource.includes("await") && !headerSource.includes("@/actions")
    );
    check(
      "and it renders standalone, with no props",
      text(React.createElement(EventsHeader)).includes("Events")
    );

    for (const file of [
      "src/components/events/attendee-roster.tsx",
      "src/components/events/cover-palette-probe.tsx",
      "src/components/events/roster-import-panel.tsx",
      "src/components/events/event-connections-card.tsx",
    ]) {
      const source = code(file);
      // A VALUE import of the database is the failure mode: a client component that pulls it
      // in transitively fails the build with a `node:fs` chunking error naming neither file.
      // `import type` is erased before bundling, so it is allowed.
      const valueDbImport = /import\s+(?!type\b)[^;]*from\s+["']@\/db/.test(source);
      const storeImport = /from\s+["']@\/lib\/events\/store["']/.test(source);
      check(`${file.split("/").pop()} never value-imports the store or db`, !valueDbImport && !storeImport);
    }

    // The rule that keeps the plan cap honest: the connector fills the roster, the human
    // decides who becomes a contact.
    const sync = code("src/lib/events/sync.ts");
    const actions = readFileSync("src/actions/events.ts", "utf8");
    const listing = actions.slice(actions.indexOf("export async function listEventsByTab"), actions.indexOf("export async function listHiddenEvents"));
    check("opening the page never hides an event (it undid Add back)", listing.length > 0 && !listing.includes("dismiss"));
    check("the background sync never calls ingestEvents", !sync.includes("ingestEvents"));

    // theme.ts is imported by a client component, so it must stay free of server-only deps.
    const theme = code("src/lib/events/theme.ts");
    check("theme.ts stays client-safe", !/@\/db|next\/server|next\/cache/.test(theme));
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll events page checks passed.");
}

main();
