import type { ReactNode } from "react";
import { along, OWEN, see, STILL, YOU } from "@/components/landing/earth-place";
import earth from "@/components/landing/how-it-works/earth.webp";
import { ScrollPlay } from "@/components/landing/scroll-play";
import { cn } from "@/lib/utils";
import "./earth-story.css";

const STEPS = [
  {
    who: "You do this once",
    you: true,
    title: "Connect",
    body: "Upload your LinkedIn export and link Gmail. Nothing to type in by hand.",
  },
  {
    who: "Orbit does this",
    title: "Contacts populate",
    body: "You meet Owen at a career fair and swap emails. Orbit fills in the rest.",
  },
  {
    who: "You do this",
    you: true,
    title: "Follow up",
    body: "Owen is home in New York by now. Orbit drafts the note, you review and send.",
  },
  {
    who: "Orbit does this",
    title: "Orbit keeps watch",
    body: "Owen goes quiet. Orbit notices, and tells you it is time for a nudge.",
  },
];

/**
 * "How it works": one person's story, told on the Earth as the page scrolls. The markup is the
 * story already told, all four steps beside a still Earth: that is what reduced motion, no
 * JavaScript and short windows show. Otherwise earth-story.css pins it and shows one step at a
 * time, and scroll-play.tsx loads earth-story.ts, which moves it.
 *
 * The heading and the pin share one .landing-scene: the header's menu finds the section it
 * highlights that way (use-active-landing-section.ts).
 */
export function LandingHowItWorks() {
  return (
    <section aria-labelledby="how-heading" className="landing-scene scene-how relative z-10">
      <ScrollPlay scene="earth" className="earth-story">
        <span id="how" className="earth-anchor" />
        <div data-stage className="earth-stage">
          <canvas aria-hidden className="earth-canvas earth-globe" />
          <canvas aria-hidden className="earth-canvas" />
          <div data-frame className="earth-frame">
            <div data-words className="earth-words">
              <p className="text-xs uppercase tracking-[0.16em] text-[#f2c14e]">How it works</p>
              <h2 id="how-heading" className="earth-heading">
                From a conversation to a callback.
              </h2>
              <div className="earth-steps">
                {STEPS.map(({ who, you, title, body }) => (
                  <div key={title} data-step>
                    <p className={cn("earth-who", you && "earth-you")}>{who}</p>
                    <h3 className="earth-title">{title}</h3>
                    <p className="earth-body">{body}</p>
                  </div>
                ))}
                <div data-step>
                  <p className="earth-title earth-end">One hello, all the way to a phone screen.</p>
                  {/* The steps again, so not read out twice. */}
                  <ul aria-hidden className="earth-recap">
                    {STEPS.map(({ who, you, title }) => (
                      <li key={title}>
                        {title}
                        <span className={cn(!you && "text-[#f2c14e]")}>
                          {who.startsWith("Orbit") ? "Orbit" : who.endsWith("once") ? "You, once" : "You"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
            <StillEarth />
            <OwensCard />
            <p data-who aria-hidden className="earth-name">
              You
            </p>
            <p data-who aria-hidden className="earth-name">
              Owen
            </p>
          </div>
        </div>
      </ScrollPlay>
    </section>
  );
}

/** The Earth at the end of the story, with Owen's reply on it. */
function StillEarth() {
  const you = see(STILL, YOU);
  const owen = see(STILL, OWEN);
  const reply = Array.from({ length: 25 }, (_, i) => along(STILL, OWEN, YOU, i / 24));
  return (
    <div aria-hidden className="earth-still">
      {/* eslint-disable-next-line @next/next/no-img-element -- local landing bitmap */}
      <img src={earth.src} width={earth.width} height={earth.height} alt="" loading="lazy" decoding="async" />
      <svg viewBox="0 0 100 100">
        <polyline
          points={reply.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ")}
          fill="none"
          stroke="#ffd67a"
          strokeWidth="0.5"
          strokeLinecap="round"
        />
        {[you, owen].map(({ x, y }, i) => (
          <g key={i} fill="#fff3d2">
            <circle cx={x} cy={y} r="2" opacity="0.25" />
            <circle cx={x} cy={y} r="0.8" />
          </g>
        ))}
        <g fill="#e8f3f1" fontSize="3.4">
          <text x={you.x - 2.2} y={you.y + 3.4} textAnchor="end">
            You
          </text>
          <text x={owen.x + 2.6} y={owen.y - 0.6}>
            Owen
          </text>
        </g>
      </svg>
    </div>
  );
}

/** What Orbit knows about Owen: one note per part of the story, the last one with it all done. */
function OwensCard() {
  return (
    <div data-card aria-hidden className="earth-card">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#f2c14e] text-[0.875rem] font-medium text-[#0b1226]">
          OB
        </span>
        <div>
          <p className="text-lg leading-snug font-medium text-[#f3f8f6]">Owen Brooks</p>
          <p className="text-[#b4c4c0]">Recruiter, Google</p>
        </div>
      </div>
      <div className="earth-notes">
        <dl data-note>
          <Fact name="Met">Campus career fair</Fact>
          <Fact name="Topic">Summer internships</Fact>
          <Fact name="Lives in">New York</Fact>
          <Fact name="Last email">Today</Fact>
        </dl>
        <div data-note>
          <p>Hi Owen, good to meet you at the career fair. Could I send you my resume?</p>
          <Press now="Review and send" done="Sent" />
        </div>
        <div data-note>
          <p className="text-[#b4c4c0]">
            <span className="text-[#f2c14e]">Quiet for 9 days.</span> You wrote on October 2. Worth a nudge today.
          </p>
          <Press now="Write a nudge" done="Nudge sent" />
        </div>
        <ul data-note>
          <Event on="Oct 1">Met at career fair</Event>
          <Event on="Oct 2">Follow-up sent</Event>
          <Event on="Oct 11">Nudge sent</Event>
          <Event on="Oct 13" booked>
            Phone screen booked
          </Event>
        </ul>
      </div>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3.5 whitespace-nowrap">
      <dt className="text-[#93a5a0]">{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Event({ on, booked, children }: { on: string; booked?: boolean; children: ReactNode }) {
  return (
    <li data-booked={booked} className="earth-event">
      <span className="text-[#93a5a0]">{on}</span>
      <i />
      <span>{children}</span>
    </li>
  );
}

/** A drawing of a button being pressed. earth-story.ts sets --done from 0 to 1. */
function Press({ now, done }: { now: string; done: string }) {
  return (
    <p data-press className="earth-press">
      <span>{now}</span>
      <span>{done}</span>
    </p>
  );
}
