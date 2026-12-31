/**
 * The orbit motif.
 *
 * It appears in three places: the band's night sky, where the photo sits at the
 * centre of its rings (SkyBand.tsx); the small mark beside the tier's name,
 * under the headline; and the gold ring closing around the photo when a contact
 * is created. The sky is one still drawing. Nothing in it moves, and there are
 * no orbits anywhere below the band: the landing page has the constellation
 * set-piece, and the panel is the working tool.
 *
 * Tier colours are taken from the app's
 * src/components/dashboard/closeness-tier-badge.tsx — emerald / sky / amber.
 * There's a fair argument that inner/mid/outer are *positional* rather than
 * qualitative, and that colouring them implies "outer is bad". But the app
 * already made this call and users meet it on the dashboard first; an
 * extension that renders the same contact in different colours is worse than
 * an imperfect scale. Consistency wins.
 */
import type { ClosenessTier } from "@contract";

const TIER_LABEL: Record<ClosenessTier, string> = {
  inner: "Inner orbit",
  mid: "Mid orbit",
  outer: "Outer orbit",
};

const TIER_STROKE: Record<ClosenessTier, string> = {
  inner: "rgb(16 185 129)",
  mid: "rgb(14 165 233)",
  outer: "rgb(245 158 11)",
};

/** Which of the three rings is lit: inner = innermost. */
const TIER_RING: Record<ClosenessTier, number> = { inner: 0, mid: 1, outer: 2 };

const RADII = [2.5, 5, 7.5];

/**
 * Three concentric rings with the person's tier lit — and a dot sitting *on*
 * that ring's circumference. The dot is the whole metaphor: a body in orbit,
 * not merely a highlighted circle. It costs twelve characters of SVG.
 */
function OrbitGlyph({ tier }: { tier: ClosenessTier }) {
  const active = TIER_RING[tier];
  const r = RADII[active];
  // 45°, so the dot never collides with the label sitting to the right.
  const cx = 9 + r * Math.cos(-Math.PI / 4);
  const cy = 9 + r * Math.sin(-Math.PI / 4);

  return (
    <svg width="16" height="16" viewBox="0 0 18 18" className="shrink-0" aria-hidden>
      {RADII.map((radius, i) => (
        <circle
          key={radius}
          cx="9"
          cy="9"
          r={radius}
          fill="none"
          stroke={i === active ? TIER_STROKE[tier] : "var(--border)"}
          strokeWidth={i === active ? 1.4 : 1}
        />
      ))}
      <circle cx={cx} cy={cy} r="1.6" fill={TIER_STROKE[tier]} />
    </svg>
  );
}

/** The mark and its name, under the headline. */
export function Tier({ tier }: { tier: ClosenessTier }) {
  return (
    <span className="flex items-center gap-1.5 text-[12px] text-[var(--muted-foreground)]">
      <OrbitGlyph tier={tier} />
      {TIER_LABEL[tier]}
    </span>
  );
}

/**
 * The Seal: a ring drawing clockwise around the avatar as a contact is created.
 *
 * The panel's one hero animation, which is exactly why it lands. `drawn`
 * toggles the stroke offset; reversing it un-draws on a failed save. It closes
 * over the dashed ring of someone new, and is the gold one they have from then on.
 */
export function SealRing({ size, drawn }: { size: number; drawn: boolean }) {
  const r = size / 2 - 1;
  const circumference = 2 * Math.PI * r;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="pointer-events-none absolute inset-0"
      aria-hidden
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--gold)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={drawn ? 0 : circumference}
        // From 12 o'clock, clockwise.
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{
          transition:
            "stroke-dashoffset var(--transition-duration-slow, 320ms) var(--ease-house, ease)",
        }}
      />
    </svg>
  );
}
