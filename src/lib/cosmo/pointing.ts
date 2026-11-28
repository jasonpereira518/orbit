import { VOICE_PAGES, type VoicePage } from "@/lib/voice/policy";
import { TOUR_ANCHORS, TOUR_ANCHOR_ACTIONS, TOUR_ANCHOR_LABELS, tourAnchorSelector, type CosmoAction, type TourAnchorId } from "@/lib/tour/tour-anchors";

/**
 * The page each pointable control lives on. Null when a plain visit won't show it (a record's
 * page, Capture's Imports tab): Cosmo must open that first. Typed against the registry, so a new
 * anchor without an entry is a compile error.
 */
export const ANCHOR_PAGES: Record<TourAnchorId, VoicePage | null> = {
  "dashboard.stats": "dashboard",
  "contacts.search": "contacts",
  "contacts.row": "contacts",
  "contact.log-interaction": null,
  "capture.notes": "capture",
  "capture.extract": "capture",
  "capture.keep": "capture",
  "reminders.row-done": "reminders",
  "reminders.rail-today": "reminders",
  "chat.suggestions": "chat",
  "chat.composer": "chat",
  "graph.stage": "constellation",
  "graph.show-all": "constellation",
  "imports.connections": null,
  "imports.dropzone": null,
  "reminders.new": "reminders",
  "contacts.add": "contacts",
  "compose.email": null,
  // Inside a form Cosmo (or you) opens first: on screen once it's open.
  "reminders.title": null,
  "reminders.notes": null,
  "reminders.save": null,
  "compose.subject": null,
  "compose.body": null,
  "compose.send": null,
  "dashboard.reminders": "dashboard",
  "dashboard.follow-ups": "dashboard",
  "dashboard.goal": "dashboard",
  "contacts.sort": "contacts",
  "contacts.company": "contacts",
  "contacts.recruiters": "contacts",
  // A person's page, and the Log interaction sheet on it.
  "contact.edit": null,
  "contact.note": null,
  "contact.log-save": null,
  "chat.new": "chat",
  "chat.search": "chat",
  "capture.voice": "capture",
  "reminders.search": "reminders",
  "reminders.rail-upcoming": "reminders",
  "meetings.record": "meetings",
  "meetings.search": "meetings",
  // A row is only there once there is something to list.
  "meetings.row": null,
  "events.add": "events",
  "events.past": "events",
  "events.row": null,
  "event.notes": null,
  "event.debrief": null,
  "event.guests": null,
  "graph.search": "constellation",
  "graph.clusters": "constellation",
  "knowledge.search": "knowledge",
  "knowledge.row": null,
  // One or the other: Turn on while Radar is off, Refresh once it is on.
  "radar.turn-on": "radar",
  "radar.refresh": "radar",
  "radar.draft": null,
  // Recruiters has no link in the menu (it is a view of Contacts), so it is opened, not walked to.
  "recruiters.log": null,
  "recruiters.companies": null,
  "recruiters.row": null,
  "outreach.new": "outreach",
  "outreach.campaigns": "outreach",
  // Find people is Outreach's first tab (/find redirects there).
  "find.query": "outreach",
  "find.search": "outreach",
  "settings.plan": "settings",
  "settings.integrations": "settings",
  "settings.motion": "settings",
};

const PAGE_NAMES: Partial<Record<VoicePage, string>> = { constellation: "Constellation", find_people: "Find people" };
const pageName = (page: VoicePage) => PAGE_NAMES[page] ?? page[0].toUpperCase() + page.slice(1);

/** One step of a pointing walk: go there (a nav link), or press this. */
export type PointStep =
  | { kind: "nav"; page: VoicePage; selector: string; label: string }
  | { kind: "target"; id: TourAnchorId; selector: string; label: string };

export const MAX_POINT_TARGETS = 4;

/**
 * The steps to point at `targets` from the current screen. Ids only (never a selector the model
 * wrote); unknown ones are refused, as is a control that needs a record or tab open first.
 */
export function planPointing(
  targets: unknown,
  screen: { page: VoicePage | null; targets: readonly TourAnchorId[] },
): { steps: PointStep[] } | { error: string } {
  if (!Array.isArray(targets) || targets.length === 0) return { error: "Give point_at one to four control ids." };
  if (targets.length > MAX_POINT_TARGETS) return { error: `Point at ${MAX_POINT_TARGETS} controls at most.` };
  const steps: PointStep[] = [];
  let page = screen.page;
  for (const target of targets) {
    if (typeof target !== "string" || !Object.hasOwn(TOUR_ANCHORS, target))
      return { error: `Unknown control "${String(target).slice(0, 60)}". Use an id from the list or the screen.` };
    const id = target as TourAnchorId;
    const label = TOUR_ANCHOR_LABELS[id];
    const home = ANCHOR_PAGES[id];
    const onScreen = page === screen.page && screen.targets.includes(id);
    if (!onScreen && home !== page) {
      if (home === null)
        return { error: `The ${label} is only on a page you have to open first (open_page with the record or tab). Then point.` };
      const href = VOICE_PAGES[home];
      steps.push({
        kind: "nav",
        page: home,
        selector: `[data-app-sidebar] a[href="${href}"], nav a[href="${href}"]`,
        label: `${pageName(home)} in the menu`,
      });
      page = home;
    }
    steps.push({ kind: "target", id, selector: tourAnchorSelector(id), label });
  }
  return { steps };
}

/** How a control is marked in the prompt's list: what Cosmo may do with it beyond pointing. */
export const ACTION_MARKS: Record<CosmoAction, string> = { click: "*", type: "~", confirm: "!", view: "" };

/**
 * The pointable controls, for the prompt, as short as they can be said (the prompt has a hard
 * size budget and this list is its fastest-growing part): grouped by the id's first half, each
 * name marked with what Cosmo may do, e.g. `reminders: new* title~ save!`. Labels are left out:
 * the ids say what they are, and the screen line names whatever is in view.
 */
export function pointingCatalog(): string {
  const groups = new Map<string, string[]>();
  for (const id of Object.keys(TOUR_ANCHORS) as TourAnchorId[]) {
    const dot = id.indexOf(".");
    const group = id.slice(0, dot);
    groups.set(group, [...(groups.get(group) ?? []), `${id.slice(dot + 1)}${ACTION_MARKS[TOUR_ANCHOR_ACTIONS[id]]}`]);
  }
  return [...groups].map(([group, names]) => `${group}: ${names.join(" ")}`).join("; ");
}
