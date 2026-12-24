import { shortDayLabel } from "@/lib/reminder-due-bucket";

/**
 * How a proposed change reads on its card: what the button says, and the stored sentence as a
 * title and a quieter second line. Pure, so `scripts/smoke-chat-change-copy.ts` can check it.
 */

/** The word on a change's button, by chat write (`CHAT_WRITES`): what pressing it does. */
const VERB: Record<string, string> = {
  log_note: "Save note",
  update_contact: "Save changes",
  add_tags: "Tag",
  remove_tags: "Untag",
  create_contact: "Add contact",
  delete_contact: "Delete",
  complete_action_item: "Mark done",
  create_reminder: "Set reminder",
  create_meeting: "Add meeting",
  complete_reminder: "Mark done",
  snooze_reminder: "Snooze",
  reschedule_reminder: "Move reminder",
  delete_reminder: "Delete",
  schedule_follow_up: "Set follow-up",
  create_event: "Add event",
  mark_spoke_to: "Mark spoken to",
  delete_event: "Delete",
  remember: "Remember",
  add_goal: "Add goal",
  remove_goal: "Remove goal",
  set_schools: "Save schools",
  create_opportunity: "Add opportunity",
  update_opportunity: "Save changes",
  set_opportunity_status: "Update status",
  delete_opportunity: "Delete",
  schedule_recommendation: "Set follow-up",
  snooze_recommendation: "Snooze",
  dismiss_recommendation: "Dismiss card",
  update_campaign: "Save changes",
  update_outreach_draft: "Save draft",
  log_outreach_outcome: "Log outcome",
  log_recruiter: "Add recruiter",
  update_recruiter_link: "Save changes",
  rename_meeting: "Rename",
  link_meeting_to_event: "Link meeting",
  discard_meeting: "Discard",
  draft_email: "Review and send",
  set_radar_autopilot: "Save setting",
};

export const changeVerb = (tool: string): string => VERB[tool] ?? "Confirm";

const CANNOT_UNDO = /\s*This cannot be undone\.$/;
// The catalog's two date forms: "Fri, Dec 25, 9:00 AM" and "2026-12-25".
const WHEN = String.raw`(?:[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s[AP]M|\d{4}-\d{2}-\d{2})`;
const DATED = new RegExp(String.raw`^(.+)(?:,| by| on) (${WHEN})( at .+)?$`, "s");
/** Writes whose sentence is "who: the words", and the words can be long. */
const QUOTED = new Set(["log_note", "update_contact", "draft_email"]);

/**
 * A change's stored sentence (`preview`, the exact words of what will happen) split over two
 * lines. It only ever cuts and moves: every name, quote and date is still on the card. A
 * sentence with no such seam stays whole.
 */
export function changeLines(action: { args: { tool: string }; preview: string; destructive?: boolean }): {
  title: string;
  detail: string | null;
} {
  const { preview } = action;
  if (action.destructive) return { title: preview.replace(CANNOT_UNDO, ""), detail: "This can’t be undone." };
  const { tool } = action.args;
  const colon = QUOTED.has(tool) ? preview.indexOf(": ") : -1;
  if (colon > 0) return { title: preview.slice(0, colon), detail: preview.slice(colon + 2) };
  if (tool !== "create_reminder" && tool !== "create_meeting" && tool !== "create_event") return { title: preview, detail: null };
  const [, head = preview, when = "", place = ""] = DATED.exec(preview) ?? [];
  // "Remind you: Send the deck — Priya Shah": the person goes beside the date, under the task.
  const dash = tool === "create_reminder" ? head.lastIndexOf(" — ") : -1;
  const day = /^\d{4}/.test(when) ? shortDayLabel(when) : when;
  const detail = [dash > 0 && head.slice(dash + 3), day && day + place].filter(Boolean).join(" · ");
  return { title: dash > 0 ? head.slice(0, dash) : head, detail: detail || null };
}
