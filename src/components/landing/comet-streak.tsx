import dust from "@/components/landing/comet/dust.webp";
import gas from "@/components/landing/comet/gas.webp";
import haze from "@/components/landing/comet/haze.webp";
import rock from "@/components/landing/comet/rock.webp";
import { ScrollPlay } from "@/components/landing/scroll-play";
import "./comet-streak.css";

const ART = { dust, gas, haze, rock };

/**
 * Scene C centerpiece: a small comet flying through the reminders section with the person's
 * name under it. Beside the copy from lg, under the card below that (the section's bottom
 * padding makes the room).
 *
 * The markup is the comet at rest: that is what reduced motion and no JavaScript show. Otherwise
 * scroll-play.tsx loads comet-flight.ts, which flies it with the scroll, and comet-gl.ts draws the
 * tails and dust on the canvas in place of the two still tail pictures, which stay if there is no
 * WebGL.
 * The images come from scripts/brand/landing-comet-{rock,tails}.py. They are imported, not kept
 * in public/, because their positions are written in the code: an old picture from the browser's
 * cache would come loose from the rock.
 */
export function CometStreak() {
  return (
    <ScrollPlay aria-hidden scene="comet" className="comet-sky pointer-events-none absolute inset-0 overflow-hidden">
      <canvas className="absolute inset-0 size-full" />
      <div className="comet">
        <div className="comet-body">
          <Art name="dust" />
          <Art name="gas" />
          <Art name="rock" />
          <Art name="haze" />
          <div data-comet-name className="comet-name text-center whitespace-nowrap">
            <p className="font-[family-name:var(--font-display)] text-2xl leading-tight text-[#e8f3f1]">
              Priya Raman
            </p>
            <p className="mt-0.5 text-base text-[#f2c14e]">3 weeks since you spoke</p>
          </div>
        </div>
      </div>
    </ScrollPlay>
  );
}

function Art({ name }: { name: keyof typeof ART }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- local landing bitmap
    <img
      src={ART[name].src}
      alt=""
      draggable={false}
      loading="lazy"
      decoding="async"
      className={`comet-art comet-${name}`}
    />
  );
}
