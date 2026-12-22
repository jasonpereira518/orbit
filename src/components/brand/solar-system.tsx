import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import styles from "./solar-system.module.css";

/**
 * The solar system above an empty sky, and `small` beside the refresh progress on the same page: a
 * gold sun and five planets slowly going round it. Planets
 * are stills from public/brand/solar-system, moved by CSS with transform and opacity only. No
 * hooks, so it renders in server and client components alike. Dark surfaces only. Decorative, so
 * always `aria-hidden`.
 *
 * `className` is for spacing only: the module's own rules beat Tailwind's layered utilities.
 */

/** The orbit plane's tilt (as a vertical squash) and roll, as in solar-system.module.css. */
export const K = Math.sin((38 * Math.PI) / 180);
export const ROLL = -14;
/** The drawing is this many orbit units wide. */
const FRAME = 4;

/** `radius` and `orbit` in frame units, `lap` in seconds, `start` in degrees round the orbit. */
const PLANETS = [
  { name: "earth", radius: 0.128, orbit: 0.68, lap: 46, start: 322 },
  { name: "mars", radius: 0.092, orbit: 0.94, lap: 64, start: 140 },
  { name: "jupiter", radius: 0.222, orbit: 1.25, lap: 94, start: 35 },
  { name: "saturn", radius: 0.15, orbit: 1.58, lap: 126, start: 172 },
  { name: "neptune", radius: 0.112, orbit: 1.86, lap: 160, start: 258 },
];
const MOON = { lap: 16, start: 20 };

type Half = "far" | "near";

/** Where a planet's night side is when its arm is at `deg`: facing away from the sun. */
export function shadePose(deg: number) {
  const r = (deg * Math.PI) / 180;
  let angle = (Math.atan2(K * Math.sin(r), Math.cos(r)) * 180) / Math.PI;
  if (deg > 180) angle += 360; // keep turning the same way past the half lap
  return { angle: angle + ROLL, opacity: 0.66 + 0.22 * Math.sin(r) };
}

const image = (name: string): CSSProperties => ({
  backgroundImage: `url("/brand/solar-system/${name}.webp")`,
});

/** The inline still pose of an arm and what it carries, and the delay that starts each loop there. */
function motion({ lap, start }: { lap: number; start: number }) {
  const time = { animationDuration: `${lap}s`, animationDelay: `${-(lap * start) / 360}s` };
  return {
    time,
    arm: { ...time, transform: `rotate(${start}deg)` },
    upright: { ...time, transform: `rotate(${-start}deg) scaleY(${(1 / K).toFixed(4)}) rotate(${-ROLL}deg)` },
  };
}

function Moon({ half }: { half: Half }) {
  const { arm, upright } = motion(MOON);
  return (
    <i className={cn(styles.fill, styles.plane, styles[half])}>
      <i className={cn(styles.fill, styles.arm)} style={arm}>
        <i
          className={cn(styles.planet, styles.img)}
          style={{ ...upright, width: "30%", height: "30%", left: "125%", top: "35%", ...image("moon") }}
        />
      </i>
    </i>
  );
}

function Planet({ name, radius, orbit, lap, start }: (typeof PLANETS)[number]) {
  const size = (100 * radius * 2.06) / FRAME;
  const { time, arm, upright } = motion({ lap, start });
  const shade = shadePose(start);
  return (
    <i className={cn(styles.fill, styles.arm)} style={arm}>
      <i
        className={styles.planet}
        style={{ ...upright, width: `${size}%`, height: `${size}%`, left: `${50 + (100 * orbit) / FRAME - size / 2}%`, top: `${50 - size / 2}%` }}
      >
        {name === "earth" && <Moon half="far" />}
        <i className={cn(styles.fill, styles.img)} style={image(name)} />
        <i
          className={styles.night}
          // Rounded: Math's last digits differ between engines, which would trip hydration.
          style={{ ...time, transform: `rotate(${shade.angle.toFixed(2)}deg)`, opacity: shade.opacity.toFixed(3) }}
        />
        {name === "saturn" && <i className={styles.img} style={{ inset: "-54.4%", ...image("saturn-ring") }} />}
        {name === "earth" && <Moon half="near" />}
      </i>
    </i>
  );
}

export function SolarSystem({ small = false, className }: { small?: boolean; className?: string }) {
  // One id per size: both can be on the page at once, and a hidden copy's gradient draws nothing.
  const line = small ? "orbit-solar-line-small" : "orbit-solar-line";
  return (
    <span aria-hidden className={cn(styles.sky, small && styles.small, className)}>
      <span className={styles.square}>
        <svg className={styles.fill} viewBox="-200 -200 400 400" style={{ transform: `rotate(${ROLL}deg)` }}>
          <linearGradient id={line} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#d4b469" stopOpacity={0.051} />
            <stop offset="1" stopColor="#d4b469" stopOpacity={0.34} />
          </linearGradient>
          {PLANETS.map(({ name, orbit }) => (
            <ellipse
              key={name}
              rx={orbit * 100}
              ry={(orbit * 100 * K).toFixed(2)}
              fill="none"
              stroke={`url(#${line})`}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <i className={cn(styles.fill, styles.plane, styles.far)}>
          {/* Outermost first, so a nearer planet passes over a farther one. */}
          {[...PLANETS].reverse().map((p) => (
            <Planet key={p.name} {...p} />
          ))}
        </i>
        <i
          className={cn(styles.sun, styles.img)}
          style={{ width: "48%", height: "48%", left: "26%", top: "26%", ...image("sun") }}
        />
        <i className={cn(styles.fill, styles.plane, styles.near)}>
          {PLANETS.map((p) => (
            <Planet key={p.name} {...p} />
          ))}
        </i>
      </span>
    </span>
  );
}
