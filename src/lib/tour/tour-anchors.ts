/**
 * The real controls the guided tour points at. A component spreads `tourAnchor("…")` on the
 * element; the spotlight finds the first visible `[data-tour="…"]`. The ids are a `const`
 * object rather than free strings so a typo in a stop or a component is a compile error,
 * and `scripts/smoke-tour-stops.ts` proves every id here is actually rendered somewhere.
 *
 * Several rows may carry the same id (every reminder's done button, every contact row):
 * the spotlight takes the first one that is visible, which is the one the copy means.
 */
export const TOUR_ANCHORS = {
  "dashboard.stats": "dashboard.stats",
  "contacts.search": "contacts.search",
  "contacts.row": "contacts.row",
  "contact.log-interaction": "contact.log-interaction",
  "capture.notes": "capture.notes",
  "capture.extract": "capture.extract",
  "capture.keep": "capture.keep",
  "reminders.row-done": "reminders.row-done",
  "reminders.rail-today": "reminders.rail-today",
  "chat.suggestions": "chat.suggestions",
  "chat.composer": "chat.composer",
  "graph.stage": "graph.stage",
  "graph.show-all": "graph.show-all",
  "imports.connections": "imports.connections",
  "imports.dropzone": "imports.dropzone",
  "reminders.new": "reminders.new",
  "contacts.add": "contacts.add",
  "compose.email": "compose.email",
  "reminders.title": "reminders.title",
  "reminders.notes": "reminders.notes",
  "reminders.save": "reminders.save",
  "compose.subject": "compose.subject",
  "compose.body": "compose.body",
  "compose.send": "compose.send",
  // Nov 27: more for Cosmo to point at, each page's main buttons, tabs and fields.
  "dashboard.reminders": "dashboard.reminders",
  "dashboard.follow-ups": "dashboard.follow-ups",
  "dashboard.goal": "dashboard.goal",
  "contacts.sort": "contacts.sort",
  "contacts.company": "contacts.company",
  "contacts.recruiters": "contacts.recruiters",
  "contact.edit": "contact.edit",
  "contact.note": "contact.note",
  "contact.log-save": "contact.log-save",
  "chat.new": "chat.new",
  "chat.search": "chat.search",
  "capture.voice": "capture.voice",
  "reminders.search": "reminders.search",
  "reminders.rail-upcoming": "reminders.rail-upcoming",
  "meetings.record": "meetings.record",
  "meetings.search": "meetings.search",
  "meetings.row": "meetings.row",
  "events.add": "events.add",
  "events.past": "events.past",
  "events.row": "events.row",
  "event.notes": "event.notes",
  "event.debrief": "event.debrief",
  "event.guests": "event.guests",
  "graph.search": "graph.search",
  "graph.clusters": "graph.clusters",
  "knowledge.search": "knowledge.search",
  "knowledge.row": "knowledge.row",
  "radar.turn-on": "radar.turn-on",
  "radar.refresh": "radar.refresh",
  "radar.draft": "radar.draft",
  "recruiters.log": "recruiters.log",
  "recruiters.companies": "recruiters.companies",
  "recruiters.row": "recruiters.row",
  "outreach.new": "outreach.new",
  "outreach.campaigns": "outreach.campaigns",
  "find.query": "find.query",
  "find.search": "find.search",
  "settings.plan": "settings.plan",
  "settings.integrations": "settings.integrations",
  "settings.motion": "settings.motion",
} as const;

export type TourAnchorId = keyof typeof TOUR_ANCHORS;

/**
 * What each anchor is, in words. Cosmo is told which of these are on screen (src/lib/cosmo/screen.ts)
 * so it can say "the New reminder button" and point at it: the label comes from here, never from
 * the page's own text, which can hold anything a record says.
 */
export const TOUR_ANCHOR_LABELS: Record<TourAnchorId, string> = {
  "dashboard.stats": "Network stats on the dashboard",
  "contacts.search": "Contact search box",
  "contacts.row": "A contact in the list",
  "contact.log-interaction": "Log interaction button",
  "capture.notes": "Notes box on Capture",
  "capture.extract": "Extract people button",
  "capture.keep": "Keep this person button",
  "reminders.row-done": "Mark a reminder done",
  "reminders.rail-today": "Today's reminders",
  "chat.suggestions": "Suggested questions in Chat",
  "chat.composer": "Chat message box",
  "graph.stage": "Constellation map",
  "graph.show-all": "Show everyone on the map",
  "imports.connections": "LinkedIn connections import",
  "imports.dropzone": "File drop area for imports",
  "reminders.new": "New reminder button",
  "contacts.add": "Add contact button",
  "compose.email": "Email button",
  "reminders.title": "Reminder title field",
  "reminders.notes": "Reminder notes field",
  "reminders.save": "Add reminder button",
  "compose.subject": "Email subject field",
  "compose.body": "Email message field",
  "compose.send": "Send email button",
  "dashboard.reminders": "Today’s reminders on the dashboard",
  "dashboard.follow-ups": "Today’s follow-ups on the dashboard",
  "dashboard.goal": "New goal field",
  "contacts.sort": "Contact sort menu",
  "contacts.company": "Company filter",
  "contacts.recruiters": "Recruiters view switch",
  "contact.edit": "Edit contact button",
  "contact.note": "Interaction notes field",
  "contact.log-save": "Save interaction button",
  "chat.new": "New chat button",
  "chat.search": "Chat history search box",
  "capture.voice": "Voice tab on Capture",
  "reminders.search": "Reminder search box",
  "reminders.rail-upcoming": "Upcoming reminders",
  "meetings.record": "Start recording button",
  "meetings.search": "Meeting search box",
  "meetings.row": "A meeting in the list",
  "events.add": "Add event button",
  "events.past": "Past events tab",
  "events.row": "An event in the list",
  "event.notes": "Event notes field",
  "event.debrief": "Log who you met button",
  "event.guests": "Guest list field",
  "graph.search": "Constellation search box",
  "graph.clusters": "Clusters menu",
  "knowledge.search": "Knowledge search box",
  "knowledge.row": "A person in Knowledge",
  "radar.turn-on": "Turn on Radar button",
  "radar.refresh": "Refresh Radar button",
  "radar.draft": "Draft button on a Radar card",
  "recruiters.log": "Log recruiter button",
  "recruiters.companies": "Companies tab",
  "recruiters.row": "A recruiter in the list",
  "outreach.new": "New campaign button",
  "outreach.campaigns": "Campaigns tab",
  "find.query": "Find people search box",
  "find.search": "Find people button",
  "settings.plan": "Plan and usage",
  "settings.integrations": "Manage connections button",
  "settings.motion": "Reduce motion setting",
};

/**
 * What Cosmo may do with each control (Cosmo can drive the screen, src/lib/cosmo/actions.ts):
 * - `click`: opens, shows or filters something; nothing is saved or sent by it.
 * - `type`: a text field Cosmo may fill in (never submitted by Cosmo).
 * - `confirm`: saves, sends, deletes or accepts. NEVER pressed by Cosmo: it points, you click.
 * - `view`: something to look at or point to, not to press.
 * Typed against the registry, so a new anchor must say which it is.
 */
export type CosmoAction = "click" | "type" | "confirm" | "view";
export const TOUR_ANCHOR_ACTIONS: Record<TourAnchorId, CosmoAction> = {
  "dashboard.stats": "view",
  "contacts.search": "type",
  "contacts.row": "click",
  "contact.log-interaction": "click",
  "capture.notes": "type",
  "capture.extract": "click",
  "capture.keep": "confirm",
  "reminders.row-done": "confirm",
  "reminders.rail-today": "click",
  "chat.suggestions": "click",
  "chat.composer": "type",
  "graph.stage": "view",
  "graph.show-all": "click",
  "imports.connections": "click",
  "imports.dropzone": "view",
  "reminders.new": "click",
  "contacts.add": "click",
  "compose.email": "click",
  "reminders.title": "type",
  "reminders.notes": "type",
  "reminders.save": "confirm",
  "compose.subject": "type",
  "compose.body": "type",
  "compose.send": "confirm",
  "dashboard.reminders": "view",
  "dashboard.follow-ups": "view",
  "dashboard.goal": "type",
  "contacts.sort": "click",
  "contacts.company": "click",
  "contacts.recruiters": "click",
  "contact.edit": "click",
  "contact.note": "type",
  "contact.log-save": "confirm",
  "chat.new": "click",
  "chat.search": "type",
  "capture.voice": "click",
  "reminders.search": "type",
  "reminders.rail-upcoming": "click",
  // Starts a recording and uses voice minutes.
  "meetings.record": "confirm",
  "meetings.search": "type",
  "meetings.row": "click",
  "events.add": "click",
  "events.past": "click",
  "events.row": "click",
  // Saves itself a moment after every change, so writing in it is saving.
  "event.notes": "confirm",
  "event.debrief": "click",
  "event.guests": "type",
  "graph.search": "type",
  "graph.clusters": "click",
  "knowledge.search": "type",
  "knowledge.row": "click",
  // Each of these starts AI work the person pays for.
  "radar.turn-on": "confirm",
  "radar.refresh": "confirm",
  "radar.draft": "confirm",
  "recruiters.log": "click",
  "recruiters.companies": "click",
  "recruiters.row": "click",
  "outreach.new": "click",
  "outreach.campaigns": "click",
  "find.query": "type",
  // Runs a paid web search.
  "find.search": "confirm",
  "settings.plan": "view",
  "settings.integrations": "click",
  // A setting: theirs to change (Cosmo's only setting is the theme, through set_theme).
  "settings.motion": "confirm",
};

export const TOUR_ANCHOR_ATTR = "data-tour";

/** Spread onto the element the tour should point at. */
export function tourAnchor(id: TourAnchorId): { [TOUR_ANCHOR_ATTR]: TourAnchorId } {
  return { [TOUR_ANCHOR_ATTR]: TOUR_ANCHORS[id] };
}

export function tourAnchorSelector(id: TourAnchorId): string {
  return `[${TOUR_ANCHOR_ATTR}="${TOUR_ANCHORS[id]}"]`;
}
