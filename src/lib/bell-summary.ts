/**
 * The bell's badge and the line under its panel's title, from the same numbers.
 *
 * They were worked out apart: the badge added running jobs, missed notifications and Radar's
 * Today moments, the line named only reminders and follow-ups, so a fresh load read 13 on the
 * bell and "12 due" in the panel (page audit, SHELL-1). `line` names every part `count` adds
 * up, so the two cannot disagree. Checked by `scripts/smoke-nav-parity.ts`.
 */
export type BellParts = {
  reminders: number;
  followUps: number;
  /** Feedback replies not yet cleared: due, but neither a reminder nor a follow-up. */
  replies: number;
  radarToday: number;
  /** Radar can now be turned on. One row, until it is seen or cleared. */
  radarReady: boolean;
  inProgress: number;
  missed: number;
};

const some = (n: number, one: string, many = one) => (n > 0 ? `${n} ${n === 1 ? one : many}` : null);

export function bellSummary(p: BellParts): { count: number; line: string } {
  const due = p.reminders + p.followUps + p.replies;
  return {
    count: due + p.radarToday + (p.radarReady ? 1 : 0) + p.inProgress + p.missed,
    line: [
      some(due, "due"),
      some(p.reminders, "reminder", "reminders"),
      some(p.followUps, "follow-up", "follow-ups"),
      some(p.replies, "reply", "replies"),
      some(p.radarToday, "on Radar today"),
      p.radarReady ? "Radar is ready" : null,
      some(p.inProgress, "in progress"),
      some(p.missed, "missed"),
    ]
      .filter(Boolean)
      .join(" · "),
  };
}
