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
  // One or the other: Turn on while Radar is off, Refresh once it is on. Neither while it is locked.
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

/**
 * The control that brings each in-form control onto the screen: the walk to a form's field or
 * its Save goes through it, so "show me how" never skips the click that opens the form.
 */
export const OPENED_BY: Partial<Record<TourAnchorId, TourAnchorId>> = {
  "reminders.title": "reminders.new",
  "reminders.notes": "reminders.new",
  "reminders.save": "reminders.new",
  "compose.subject": "compose.email",
  "compose.body": "compose.email",
  "compose.send": "compose.email",
  "contact.note": "contact.log-interaction",
  "contact.log-save": "contact.log-interaction",
};

/**
 * One step of a pointing walk: go there (a menu link), or this control. `action` is what the
 * person does at it (or Cosmo, when it's driving): a menu link is always a click.
 */
export type PointStep =
  | { kind: "nav"; page: VoicePage; selector: string; label: string; action: "click" }
  | { kind: "target"; id: TourAnchorId; selector: string; label: string; action: CosmoAction };

export const MAX_POINT_TARGETS = 6;

/** The menu link to a page: the sidebar on a computer, the bottom bar on a phone. */
export function navStep(page: VoicePage): Extract<PointStep, { kind: "nav" }> {
  const href = VOICE_PAGES[page];
  return {
    kind: "nav",
    page,
    selector: `[data-app-sidebar] a[href="${href}"], nav a[href="${href}"]`,
    label: `${pageName(page)} in the menu`,
    action: "click",
  };
}

/**
 * The steps to point at `targets` from the current screen. Ids only (never a selector the model
 * wrote); unknown ones are refused. A control on another page gets its menu link first; one
 * inside a form gets the control that opens the form first (OPENED_BY), once; one that needs a
 * record open is refused.
 */
export function planPointing(
  targets: unknown,
  screen: { page: VoicePage | null; targets: readonly TourAnchorId[] },
): { steps: PointStep[] } | { error: string } {
  if (!Array.isArray(targets) || targets.length === 0) return { error: `Give point_at one to ${MAX_POINT_TARGETS} control ids.` };
  if (targets.length > MAX_POINT_TARGETS) return { error: `Point at ${MAX_POINT_TARGETS} controls at most.` };
  const steps: PointStep[] = [];
  let page = screen.page;
  const inWalk = (id: TourAnchorId) => steps.some((step) => step.kind === "target" && step.id === id);
  const visible = (id: TourAnchorId) => page === screen.page && screen.targets.includes(id);
  const place = (id: TourAnchorId): string | null => {
    const label = TOUR_ANCHOR_LABELS[id];
    const opener = OPENED_BY[id];
    if (!visible(id) && opener) {
      // The form isn't open (its control would be on screen): it is opened on the way, once.
      // The opener may well be in view; it still has to be clicked.
      if (!inWalk(opener)) {
        const failed = place(opener);
        if (failed) return failed;
      }
    } else if (!visible(id) && ANCHOR_PAGES[id] !== page) {
      const home = ANCHOR_PAGES[id];
      if (home === null)
        return `The ${label} is only on a page you have to open first (open_page with the record or tab). Then point.`;
      steps.push(navStep(home));
      page = home;
    }
    steps.push({ kind: "target", id, selector: tourAnchorSelector(id), label, action: TOUR_ANCHOR_ACTIONS[id] });
    return null;
  };
  for (const target of targets) {
    if (typeof target !== "string" || !Object.hasOwn(TOUR_ANCHORS, target))
      return { error: `Unknown control "${String(target).slice(0, 60)}". Use an id from the list or the screen.` };
    const failed = place(target as TourAnchorId);
    if (failed) return { error: failed };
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
