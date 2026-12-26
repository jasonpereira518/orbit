import { ScrollPlay } from "@/components/landing/scroll-play";
import { cn } from "@/lib/utils";

/**
 * Scene B centerpiece: three groups of people as three constellations, with a company up front.
 * The markup is the finished picture. constellation-gather.ts scatters the stars and gathers them
 * again as the section scrolls in, going by the data attributes written here:
 *   data-star  x, y, loose x, loose y, sets off, lands, opacity once settled
 *   data-line  starts, ends
 *   data-in / data-out  fades in / out from here
 * Times run from 0 (all loose) to 1 (finished).
 */

type Place = [x: number, y: number, radius: number, looseX: number, looseY: number];

/**
 * The real stars, from their J2000 positions on a flat sky chart (east left), tilted to fit.
 * Radius follows brightness, colour the star's own: [colour, wide layout, phone layout].
 */
const STARS: Record<string, [tint: keyof typeof TINTS, wide: Place, phone: Place]> = {
  dubhe: ["orange", [592, 181, 4.4, 306, 257], [309, 233, 3.6, 155, 309]],
  merak: ["white", [614, 297, 3.6, 645, 212], [321, 296, 3, 66, 282]],
  phecda: ["white", [454, 363, 3.5, 45, 377], [235, 331, 2.9, 214, 442]],
  megrez: ["white", [394, 286, 2.4, 655, 451], [203, 289, 1.9, 35, 163]],
  alioth: ["white", [278, 286, 4.4, 451, 284], [140, 290, 3.6, 34, 452]],
  mizar: ["white", [183, 279, 3.8, 117, 106], [88, 286, 3.1, 236, 14]],
  alkaid: ["blue", [58, 361, 4.3, 2, 211], [21, 330, 3.5, 222, 341]],
  caph: ["cream", [193, 33, 2.3, 297, 392], [114, 30, 2, 157, 149]],
  schedar: ["orange", [160, 78, 2.3, 309, 123], [91, 61, 2.1, 260, 218]],
  gammaCas: ["blue", [123, 40, 2.4, 188, 24], [66, 34, 2.1, 308, 258]],
  ruchbah: ["white", [85, 53, 2, -20, 90], [39, 44, 1.8, 28, 349]],
  segin: ["blue", [43, 18, 1.4, 33, 291], [10, 19, 1.3, 264, 144]],
  deneb: ["white", [586, 524, 3.2, 655, 352], [317, 480, 2.8, 191, 245]],
  sadr: ["cream", [523, 534, 2.3, 199, 412], [272, 488, 2.1, 106, 494]],
  gienah: ["orange", [486, 462, 2.1, 595, 296], [246, 436, 1.9, 74, 215]],
  rukh: ["blue", [545, 618, 1.8, 394, 404], [288, 548, 1.6, 289, 356]],
  eta: ["orange", [455, 563, 1, 122, 444], [223, 509, 0.9, 38, 554]],
  albireo: ["orange", [366, 594, 1.6, 8, 450], [159, 531, 1.4, 128, 248]],
};

/** Star, then its glow. */
const TINTS = {
  white: ["#eef6ff", "#bcd9ff"],
  blue: ["#dcebff", "#9cc4ff"],
  cream: ["#fdfcf6", "#eef0f4"],
  orange: ["#ffe3c2", "#ffc48f"],
} as const;

/** `from`: its first star sets off. `draw`: its lines. `title`: where its name goes, wide and phone. */
const GROUPS = [
  {
    name: "Amazon Web Services",
    note: "7 people you know",
    stars: ["dubhe", "merak", "phecda", "megrez", "alioth", "mizar", "alkaid"],
    lines: ["alkaid mizar", "mizar alioth", "alioth megrez", "megrez phecda", "phecda merak", "merak dubhe", "dubhe megrez"],
    from: 0,
    draw: [0.5, 0.78],
    named: 0.56,
    title: [[76, 372], [0, 132]],
    front: true,
  },
  {
    name: "MIT",
    note: "5 classmates",
    stars: ["caph", "schedar", "gammaCas", "ruchbah", "segin"],
    lines: ["segin ruchbah", "ruchbah gammaCas", "gammaCas schedar", "schedar caph"],
    from: 0.07,
    draw: [0.62, 0.84],
    named: 0.74,
    title: [[214, 28], [132, 18]],
    front: false,
  },
  {
    name: "Airbnb",
    note: "6 from your old team",
    stars: ["deneb", "sadr", "gienah", "rukh", "eta", "albireo"],
    lines: ["deneb sadr", "sadr eta", "eta albireo", "gienah sadr", "sadr rukh"],
    from: 0.13,
    draw: [0.68, 0.9],
    named: 0.8,
    title: [[204, 520], [0, 456]],
    front: false,
  },
] as const;

/** Demo people. The label's middle, in px from the star, wide and phone; in the order they appear. */
const PEOPLE: [star: string, name: string, wide: [number, number], phone: [number, number]][] = [
  ["alkaid", "Elena Petrova", [-18, -44], [6, 16]],
  ["mizar", "Nina Shah", [-6, -42], [-4, -34]],
  ["alioth", "Sarah Chen", [0, 20], [0, 14]],
  ["megrez", "Marcus Webb", [-24, -40], [-14, -34]],
  ["merak", "Dan Kowalski", [0, 20], [-4, 16]],
  ["dubhe", "Maya Patel", [0, -42], [-4, -36]],
];
/** The one to ask first, so this star turns gold. */
const GOLD = { star: "phecda", name: "Leila Haddad", note: "spoke 3 weeks ago", at: 0.86, below: [27, 24] };
/** Its fine rays, each crossing the star: turn in degrees, length in star radii, opacity. */
const RAYS = [[0, 7.2, 1], [90, 7.2, 1], [45, 4.8, 0.75], [135, 4.8, 0.75], [22.5, 3.4, 0.5], [67.5, 3.4, 0.5], [112.5, 3.4, 0.5], [157.5, 3.4, 0.5]];

export function ConstellationFigure({ className }: { className?: string }) {
  return (
    <ScrollPlay aria-hidden scene="constellation" className={cn("pointer-events-none", className)}>
      <Sky phone={false} className="aspect-[640/618] max-sm:hidden" />
      <Sky phone className="mx-auto aspect-[342/560] max-w-96 sm:hidden" />
    </ScrollPlay>
  );
}

function Sky({ phone, className }: { phone: boolean; className: string }) {
  const [w, h] = phone ? [342, 560] : [640, 618];
  const layout = phone ? 1 : 0;
  const place = (star: string) => STARS[star][phone ? 2 : 1];
  /** Where a label goes: a point in the drawing, then px off it that grow with the text. */
  const at = (x: number, y: number, dx = 0, dy = 0) => ({
    left: `calc(${(x / w) * 100}% + ${dx / 16}rem)`,
    top: `calc(${(y / h) * 100}% + ${dy / 16}rem)`,
  });
  const byStar = (star: string, [dx, dy]: readonly number[]) => at(place(star)[0], place(star)[1], dx, dy);
  const id = phone ? "gather-phone" : "gather"; // both drawings are in the page, so their glows need their own ids

  return (
    <div className={cn("relative w-full whitespace-nowrap", className)}>
      <svg viewBox={`0 0 ${w} ${h}`} className="absolute inset-0 size-full overflow-visible">
        <defs>
          {Object.entries(TINTS).map(([tint, [, glow]]) => (
            <Glow key={tint} id={`${id}-${tint}`} color={glow} strength={0.6} />
          ))}
          <Glow id={`${id}-gold`} color="#ffcf5e" strength={0.9} />
          <radialGradient id={`${id}-ray`}>
            <stop offset="0" stopColor="#fff3d0" stopOpacity="0.95" />
            <stop offset="0.4" stopColor="#ffdf94" stopOpacity="0.6" />
            <stop offset="1" stopColor="#ffcf5e" stopOpacity="0" />
          </radialGradient>
        </defs>

        {GROUPS.map(({ name, lines, draw: [from, to], front }) => (
          <g key={name} stroke="#cfe0ea" strokeOpacity={front ? 0.46 : 0.26} strokeWidth={front ? 1.15 : 0.9} strokeLinecap="round">
            {lines.map((line, i) => {
              const [a, b] = line.split(" ").map(place);
              const each = (to - from) / lines.length;
              // Lines stop short of their stars.
              const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
              const off = (radius: number) => (radius * 1.5 + (front ? 8 : 5)) / d;
              const along = (t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t].map(round);
              const [x1, y1] = along(off(a[2]));
              const [x2, y2] = along(1 - off(b[2]));
              return (
                <line
                  key={line}
                  data-line={[from + i * each, from + (i + 1) * each].map(round).join(" ")}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  pathLength={1}
                  strokeDasharray={1}
                />
              );
            })}
          </g>
        ))}

        {GROUPS.flatMap(({ stars, from, front }) =>
          stars.map((star, i) => {
            const [tint] = STARS[star];
            const [x, y, r, looseX, looseY] = place(star);
            const leaves = from + i * 0.02;
            const rest = front ? 1 : 0.72;
            const body = (
              <>
                <circle r={r * 7.5} fill={`url(#${id}-${tint})`} />
                <circle r={r} fill={TINTS[tint][0]} />
              </>
            );
            return (
              <g
                key={star}
                data-star={[x, y, looseX, looseY, leaves, leaves + 0.46, rest].map(round).join(" ")}
                transform={`translate(${x} ${y})`}
                opacity={rest}
              >
                {star === GOLD.star ? (
                  <>
                    <g data-out={GOLD.at} opacity={0}>
                      {body}
                    </g>
                    <g data-in={GOLD.at}>
                      <circle r={r * 11} fill={`url(#${id}-gold)`} />
                      {RAYS.map(([turn, length, opacity]) => (
                        <path
                          key={turn}
                          d={`M0 ${-r * length}L${r * 0.3} 0L0 ${r * length}L${-r * 0.3} 0Z`}
                          transform={`rotate(${turn})`}
                          fill={`url(#${id}-ray)`}
                          opacity={opacity}
                        />
                      ))}
                      <circle r={r * 1.5} fill="#fff4d4" />
                    </g>
                  </>
                ) : (
                  body
                )}
              </g>
            );
          })
        )}
      </svg>

      {PEOPLE.map(([star, name, ...offsets], i) => (
        <p
          key={star}
          data-in={round(0.6 + i * 0.035)}
          className="absolute -translate-x-1/2 text-[0.9375rem] leading-5 text-[#d6e3e0]"
          style={byStar(star, offsets[layout])}
        >
          {phone ? name.split(" ")[0] : name}
        </p>
      ))}
      <div data-in={GOLD.at} className="absolute -translate-x-1/2 text-center" style={byStar(GOLD.star, [0, GOLD.below[layout]])}>
        <p className="text-[1.0625rem] leading-snug font-medium text-[#f2c14e]">{GOLD.name}</p>
        <p className="text-sm text-[#b7c6c2]">{GOLD.note}</p>
      </div>

      {GROUPS.map(({ name, note, title, named, front }) => (
        <div key={name} data-in={named} className="absolute" style={at(title[layout][0], title[layout][1])}>
          <p
            className={cn(
              "font-[family-name:var(--font-display)] tracking-[-0.01em]",
              front ? "text-2xl leading-tight text-[#e8f3f1]" : "text-xl leading-tight text-[#c3d2ce]"
            )}
          >
            {name}
          </p>
          <p className={front ? "text-base text-[#a3b5b0]" : "text-sm text-[#93a6a1]"}>{note}</p>
        </div>
      ))}
    </div>
  );
}

function Glow({ id, color, strength }: { id: string; color: string; strength: number }) {
  return (
    <radialGradient id={id}>
      {[[0, 1], [0.22, 0.34], [0.55, 0.07], [1, 0]].map(([offset, share]) => (
        <stop key={offset} offset={offset} stopColor={color} stopOpacity={round(strength * share)} />
      ))}
    </radialGradient>
  );
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
