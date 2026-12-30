import {
  eventStarMap,
  FIGURE_MIN,
  STAR_MAP_SHAPES,
  type FieldStar,
  type StarLink,
  type StarMapShape,
  type StarPoint,
} from "@/lib/events/star-map";
import { STAR_GOLD, STAR_WHITE } from "@/lib/sky-palette";
import { eventSky } from "@/lib/events/theme";

/**
 * An event's night sky, in place of the cover photo it does not have. `star-map.ts` says what
 * the stars mean and where they go; this only draws them.
 *
 * The markup is the cost, because an events list can hold a hundred cards. So stars that look
 * alike share one `<path>`, each a zero-length stroke whose round cap is the dot, and there are no
 * filters. Only the event page gives a gold star an element of its own, so it can light in turn.
 *
 * Hidden from screen readers: the counts it draws are printed in words beside it.
 */

const GOLD = `rgb(${STAR_GOLD})`;
const WHITE = `rgb(${STAR_WHITE})`;
/** What a gold star looks like at its centre. */
const CORE = "#fff3d6";
/** Gold, already dimmed. Opaque, so a lit line covers the dotted one it replaces. */
const GOLD_LINE = "#a98a45";

/** Dots of one size and colour, as one path. */
function Dots({ at, width, color, opacity }: { at: StarPoint[]; width: number; color?: string; opacity?: number }) {
  if (at.length === 0) return null;
  return <path d={at.map((p) => `M${p.x} ${p.y}h0`).join("")} stroke={color} strokeWidth={width} opacity={opacity} />;
}

/** The lines between stars, each stopping short of both ends. */
function linesBetween(stars: StarPoint[], links: StarLink[]): string {
  return links
    .map(([from, to]) => {
      const a = stars[from];
      const b = stars[to];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const gap = Math.min(8, length * 0.24) / length;
      const dx = (b.x - a.x) * gap;
      const dy = (b.y - a.y) * gap;
      return `M${Math.round(a.x + dx)} ${Math.round(a.y + dy)}L${Math.round(b.x - dx)} ${Math.round(b.y - dy)}`;
    })
    .join("");
}

/** A four-pointed glint. Three sizes, so a constellation is not a row of identical stamps. */
function glint(p: StarPoint, i: number): string {
  const r = 7 + (i % 3);
  return `M${p.x - r} ${p.y}q${r} 0 ${r} ${-r}q0 ${r} ${r} ${r}q${-r} 0 ${-r} ${r}q0 ${-r} ${-r} ${-r}`;
}

function Guests({ field }: { field: FieldStar[] }) {
  const white = (size: FieldStar["size"]) => field.filter((s) => !s.gold && s.size === size);
  const gold = field.filter((s) => s.gold);
  return (
    <>
      <Dots at={white(0)} width={1.5} color={WHITE} opacity={0.6} />
      <Dots at={white(1)} width={2.1} color={WHITE} opacity={0.85} />
      <Dots at={white(2)} width={2.8} color={WHITE} />
      <Dots at={white(3)} width={8} color={WHITE} opacity={0.12} />
      <Dots at={white(3)} width={3.4} color="#fff" />
      <Dots at={gold} width={7} color={GOLD} opacity={0.24} />
      <Dots at={gold} width={2.6} color={CORE} />
    </>
  );
}

/** The part of the shape nobody has lit yet, on dotted lines. */
function Faint({ stars, lines }: { stars: StarPoint[]; lines: string }) {
  return (
    <>
      {lines ? <path d={lines} stroke={WHITE} strokeWidth={0.8} strokeDasharray="1.5 4" opacity={0.45} /> : null}
      <Dots at={stars} width={9} color={WHITE} opacity={0.1} />
      <Dots at={stars} width={3.2} color={WHITE} opacity={0.75} />
    </>
  );
}

/** Gold stars sharing their paths. `first` keeps each one's glint the size its place gives it. */
function Gold({ stars, first = 0 }: { stars: StarPoint[]; first?: number }) {
  if (stars.length === 0) return null;
  return (
    <>
      <Dots at={stars} width={18} opacity={0.09} />
      <Dots at={stars} width={11} opacity={0.2} />
      <path d={stars.map((p, i) => glint(p, first + i)).join("")} fill={CORE} stroke="none" opacity={0.88} />
      <Dots at={stars} width={3.4} color="#fff" />
    </>
  );
}

const viewBox = (width: number, height: number) => `0 0 ${width} ${height}`;

export function EventStarMap({
  id,
  color,
  guests,
  known,
  shape,
}: {
  id: string;
  color: string;
  guests: number;
  known: number;
  shape: StarMapShape;
}) {
  const { figure, links, lit, field } = eventStarMap({ id, guests, known, shape });
  const { width, height, figureWidth, figureHeight } = STAR_MAP_SHAPES[shape];
  const sky = { backgroundImage: eventSky(color) };

  if (shape === "card") {
    const litLines = linesBetween(figure, links.slice(0, Math.max(0, lit - 1)));
    return (
      <div data-star-map aria-hidden="true" className="event-sky absolute inset-0" style={sky}>
        <svg
          viewBox={viewBox(width, height)}
          preserveAspectRatio="xMidYMid slice"
          fill="none"
          stroke={GOLD}
          strokeLinecap="round"
          className="relative size-full"
        >
          <Guests field={field} />
          <Faint stars={figure.slice(lit)} lines={linesBetween(figure, links.slice(Math.max(0, lit - 1)))} />
          {litLines ? <path d={litLines} stroke={GOLD_LINE} strokeWidth={0.9} /> : null}
          <Gold stars={figure.slice(0, lit)} />
        </svg>
      </div>
    );
  }

  return (
    <>
      <div data-star-map aria-hidden="true" className="event-sky absolute inset-0" style={sky}>
        {/* Stretched to whatever box the header is, so every guest is in it on a phone too. The
            dots stay round: `.event-star-field` keeps strokes out of the stretching. */}
        <svg
          viewBox={viewBox(width, height)}
          preserveAspectRatio="none"
          fill="none"
          strokeLinecap="round"
          className="event-star-field relative size-full"
        >
          <Guests field={field} />
        </svg>
      </div>
      {/* Above the title on a phone, beside it once there is room for both. */}
      <svg
        aria-hidden="true"
        viewBox={viewBox(figureWidth, figureHeight)}
        fill="none"
        stroke={GOLD}
        strokeLinecap="round"
        className="event-star-figure"
      >
        {/* The faint seven stay under the gold, so a star lights up rather than arriving. */}
        <Faint stars={figure.slice(0, FIGURE_MIN)} lines={linesBetween(figure, links.slice(0, FIGURE_MIN - 1))} />
        {figure.slice(0, lit).map((star, i) => (
          <g key={i} className="event-star-light" style={{ "--i": i } as React.CSSProperties}>
            {i > 0 ? <path d={linesBetween(figure, [links[i - 1]])} stroke={GOLD_LINE} strokeWidth={0.9} /> : null}
            <g>
              <Gold stars={[star]} first={i} />
            </g>
          </g>
        ))}
      </svg>
    </>
  );
}
