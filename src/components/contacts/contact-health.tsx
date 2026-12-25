import { ExplainPopover, Facts } from "@/components/contacts/explain-popover";
import { healthTrend } from "@/lib/contact-profile-view";
import type { RelationshipHealth } from "@/lib/relationship-health";

const W = 312;
const H = 84;
/** Room for the line's own width at 100, and for the dot at the end of it. */
const PAD = 5;

function replyPhrase(hours: number): string {
  if (hours < 1) return "replies within the hour";
  if (hours < 36) return `replies in ~${Math.round(hours)}h`;
  return `replies in ~${Math.round(hours / 24)}d`;
}

function balancePhrase(
  inbound: number,
  outbound: number,
  reciprocity: number | null,
): string | null {
  if (reciprocity == null) return null;
  // Raw split, not the score: the score forgives up to 2:1, the label says what happened.
  if (Math.min(inbound, outbound) / Math.max(inbound, outbound) >= 0.5) return "balanced";
  return inbound > outbound ? "mostly them" : "mostly you";
}

/**
 * Someone's relationship health over the last six months, which explains itself when pressed.
 *
 * The house rule against sparklines (admin/primitives.tsx) is about autoscaling: 0,1,0,0,2
 * drawn as a cliff. So the y-domain here is fixed at 0–100 and never fits the data, and the
 * number is always on screen above the line.
 */
export function ContactHealth({ health, today }: { health: RelationshipHealth; today: string }) {
  const { points, current, components: c } = health;
  const { change, from, to, start } = healthTrend(points, today);
  const at = (i: number) => {
    const x = PAD + (i / (points.length - 1)) * (W - 2 * PAD);
    const y = PAD + (1 - points[i] / 100) * (H - 2 * PAD);
    return [x.toFixed(1), y.toFixed(1)] as const;
  };
  const line = points
    .map((_, i) => i)
    .slice(start)
    .map((i, n) => `${n ? "L" : "M"}${at(i).join(" ")}`)
    .join(" ");
  const [firstX] = at(start);
  const [lastX, lastY] = at(points.length - 1);

  const days = Math.round(c.daysSinceTouch);
  const touch = days === 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
  const reply = c.medianReplyHours != null ? replyPhrase(c.medianReplyHours) : null;
  const balance = balancePhrase(c.inbound, c.outbound, c.reciprocity);
  const detail = [reply, balance, `last in touch ${touch.toLowerCase()}`].filter(Boolean).join(", ");
  const sentence = (phrase: string) => phrase[0].toUpperCase() + phrase.slice(1);

  return (
    <ExplainPopover
      more={`${sentence(detail)}. Show what this means`}
      className="flex flex-col gap-2 @lg/profile:-mt-2 @lg/profile:w-83 @4xl/profile:mt-0 @4xl/profile:w-auto"
      title={`Health ${current}: how it’s going`}
      body={
        <>
          <p className="text-muted-foreground">
            Whether the relationship is two-way and active right now. Scored 0–100 on its own, not
            against the rest of your network, and measured against how often you keep in touch.
          </p>
          <Facts
            rows={[
              ["Reply speed", reply ? sentence(reply) : "Not enough yet"],
              ["Who writes", balance ? sentence(balance) : "Not enough yet"],
              ["Last in touch", touch],
            ]}
          />
          <p className="text-muted-foreground">
            Closeness is how much they matter; health is how the conversation is going. Someone
            close can still be going quiet.
          </p>
        </>
      }
    >
      <span className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="text-base/5.5 font-medium tabular-nums">Health {current}</span>
        <span className="type-support">{change}</span>
      </span>
      <svg aria-hidden viewBox={`0 0 ${W} ${H}`} fill="none" className="block h-auto w-full text-ink">
        <path d={`${line} L${lastX} ${H} L${firstX} ${H} Z`} fill="currentColor" fillOpacity={0.07} />
        <path d={line} stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={lastX} cy={lastY} r={4} fill="currentColor" />
      </svg>
      <span aria-hidden className="type-meta flex justify-between">
        <span>{from}</span>
        <span>{to}</span>
      </span>
    </ExplainPopover>
  );
}
