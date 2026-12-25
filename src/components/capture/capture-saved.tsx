"use client";

/**
 * The end: the people just saved joining your orbit, then a line for each with what was kept
 * about them. The receipt page keeps the full account.
 *
 * Undo beside a name takes that person back: out of contacts if this capture added them, back
 * to how they were if they were already here. Their line stays and says which.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { Bell, Plus, Undo2 } from "lucide-react";
import { undoCapturedPerson } from "@/actions/capture-jobs";
import { searchContactsForPicker } from "@/actions/contacts";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { DeepSpace } from "@/components/dashboard/deep-space";
import { Button, buttonVariants } from "@/components/ui/button";
import { IntentLink } from "@/components/ui/intent-link";
import type { CaptureJobView } from "@/lib/capture-jobs";
import { seedCaptureJob } from "@/lib/capture/job-store";
import { firstNameOf, savedHeadline, takenBackLine } from "@/lib/capture/review-copy";
import { acceptedPeople } from "@/lib/capture/review-reducer";
import type { CaptureSavedSummary } from "@/lib/capture/types";
import { formatDay, isoDayToLocalNoon } from "@/lib/dates";
import { EASE_HOUSE } from "@/lib/motion";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

type SavedReminder = NonNullable<CaptureSavedSummary["reminders"]>[number];
type SavedPerson = {
  key: string;
  name: string;
  contactId: string | null;
  takeaway: string | null;
  reminders: SavedReminder[];
  /** What became of them, once undone here. */
  takenBack: NonNullable<CaptureSavedSummary["takenBack"]>[string] | null;
};

export function CaptureSaved({ job, onCaptureMore }: { job: CaptureJobView; onCaptureMore: () => void }) {
  const result = job.result!;
  const { decisions } = job;
  const saved = result.saved;
  const [undoing, setUndoing] = useState<string | null>(null);

  const { people, loose } = useMemo(() => {
    const made = result.saved?.reminders ?? [];
    const people: SavedPerson[] = acceptedPeople(result.items, decisions).map(({ item, decision }) => {
      const contactId = result.saved?.contactIdByKey[item.key] ?? null;
      return {
        key: item.key,
        name: decision.edits?.name || item.parsed.name || "Unnamed person",
        contactId,
        takeaway: (decision.edits?.takeaways ?? item.parsed.takeaways ?? [])[0] ?? null,
        reminders: contactId ? made.filter((r) => r.contactId === contactId) : [],
        takenBack: result.saved?.takenBack?.[item.key] ?? null,
      };
    });
    const shown = new Set(people.map((p) => p.contactId));
    return { people, loose: made.filter((r) => !r.contactId || !shown.has(r.contactId)) };
  }, [result, decisions]);

  const still = people.filter((p) => !p.takenBack);
  const { title, sub } = savedHeadline({
    names: still.map((p) => p.name),
    takenBack: people.length - still.length,
    created: saved?.created ?? 0,
    updated: saved?.updated ?? 0,
    reminders: saved?.remindersCreated ?? 0,
  });

  async function undo(person: SavedPerson) {
    setUndoing(person.key);
    const res = await undoCapturedPerson(job.id, person.contactId!).catch(() => ({ ok: false as const, error: "Couldn’t undo that — try again?" }));
    setUndoing(null);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    seedCaptureJob(res.job, { force: true });
    // The button just pressed is gone. What happened is read out from where it was.
    requestAnimationFrame(() => document.getElementById(`taken-back-${person.key}`)?.focus());
  }

  return (
    <div className="@container space-y-8">
      <section className="relative isolate h-[27rem] overflow-hidden rounded-[1.375rem] bg-night-sky text-night-ink @min-[52rem]:h-[23.75rem]">
        <DeepSpace />
        {/* Clears the stars from under the words. */}
        <span aria-hidden className="absolute inset-0 bg-linear-to-t from-night-sky from-45% to-transparent to-65% @min-[52rem]:bg-linear-to-r" />
        <SavedOrbit people={still} />
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE_HOUSE }}
          className="absolute inset-x-6 bottom-6 @min-[52rem]:inset-x-auto @min-[52rem]:inset-y-0 @min-[52rem]:left-12 @min-[52rem]:flex @min-[52rem]:w-[24rem] @5xl:w-[27.5rem] @min-[52rem]:flex-col @min-[52rem]:justify-center"
        >
          <p aria-hidden className="text-base font-medium text-night-muted">
            Capture
          </p>
          <h2 className="mt-2 font-heading text-3xl leading-[1.1] tracking-[-0.013em] text-balance @min-[52rem]:text-[2.75rem]">{title}</h2>
          {sub && <p className="mt-2 text-night-muted">{sub}</p>}
          <div className="mt-5">
            <Button className="h-11 rounded-full bg-night-ink px-5 text-night-sky hover:bg-night-ink/90" onClick={onCaptureMore}>
              <Plus /> Capture someone else
            </Button>
          </div>
        </motion.div>
      </section>

      {(people.length > 0 || loose.length > 0) && (
        <section aria-labelledby="capture-saved-list">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h3 id="capture-saved-list" className="type-section">
              What was saved
            </h3>
            {Boolean(saved?.remindersCreated) && (
              <Link href="/reminders" className={cn(buttonVariants({ variant: "ghost" }), "-ml-2.5 rounded-full @lg:-mr-2.5 @lg:ml-0")}>
                Go to reminders
              </Link>
            )}
          </div>
          <ul className="mt-2 divide-y divide-border/70">
            {people.map((person) => {
              const { takenBack } = person;
              const profileId = takenBack ? (takenBack.outcome === "removed" ? null : takenBack.contactId) : person.contactId;
              return (
                <li key={person.key} className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4 @lg:flex-nowrap">
                  <ContactAvatar contactId={profileId} fullName={person.name} resolveOnDemand={Boolean(profileId)} className={cn("size-12 self-start", takenBack && "opacity-50")} />
                  {/* Wide enough on a phone that the buttons wrap under it instead of squeezing it. */}
                  <div className="min-w-0 flex-1 basis-[calc(100%-4rem)] @lg:basis-0">
                    <p className={cn("type-row truncate", takenBack && "text-muted-foreground")}>{person.name}</p>
                    {takenBack ? (
                      <p id={`taken-back-${person.key}`} tabIndex={-1} className="type-support outline-none">
                        {takenBackLine(takenBack.outcome)}
                      </p>
                    ) : (
                      <>
                        {person.takeaway && <p className="type-support line-clamp-2">{person.takeaway}</p>}
                        <ReminderLines reminders={person.reminders} />
                      </>
                    )}
                  </div>
                  {(profileId || !takenBack) && (
                    <div className="ml-16 flex items-center gap-1 @lg:ml-0">
                      {!takenBack && person.contactId && (
                        <Button
                          variant="ghost"
                          className="order-last rounded-full text-muted-foreground @lg:order-first"
                          disabled={undoing !== null}
                          aria-label={`Undo saving ${person.name}`}
                          onClick={() => void undo(person)}
                        >
                          <Undo2 /> {undoing === person.key ? "Undoing…" : "Undo"}
                        </Button>
                      )}
                      {profileId && (
                        <IntentLink href={`/contacts/${profileId}`} aria-label={`Open ${firstNameOf(person.name)}’s profile`} className={cn(buttonVariants({ variant: "outline" }), "rounded-full")}>
                          Open profile
                        </IntentLink>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
            {loose.length > 0 && (
              <li className="py-4">
                <p className="type-row">Other reminders</p>
                <ReminderLines reminders={loose} />
              </li>
            )}
          </ul>
          {saved?.batchId && (
            <Link href={`/capture/${saved.batchId}`} className="type-support underline-offset-2 hover:text-foreground hover:underline">
              See everything this capture made
            </Link>
          )}
        </section>
      )}
    </div>
  );
}

function ReminderLines({ reminders }: { reminders: readonly SavedReminder[] }) {
  if (!reminders.length) return null;
  return (
    <ul className="mt-1.5 space-y-1">
      {reminders.map((r) => (
        <li key={`${r.title}-${r.dueIso}`} className="flex items-start gap-2 text-sm text-foreground">
          <Bell aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            {r.title}, <span className="whitespace-nowrap">{formatDay(isoDayToLocalNoon(r.dueIso))}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Ring radii as a share of the outer one, and where people sit on them (degrees, 0 = right). */
const RINGS = [0.43, 0.72, 1];
const SEATS: ReadonlyArray<{ ring: number; at: number }> = [
  { ring: 1, at: -42 },
  { ring: 2, at: 168 },
  { ring: 1, at: 78 },
  { ring: 2, at: 38 },
];
const OTHERS: ReadonlyArray<{ ring: number; at: number }> = [
  { ring: 0, at: 205 },
  { ring: 1, at: 150 },
  { ring: 2, at: -100 },
  { ring: 2, at: 100 },
  { ring: 0, at: 20 },
];
const point = (ring: number, at: number) => {
  const rad = (at * Math.PI) / 180;
  return { x: 50 + Math.cos(rad) * RINGS[ring] * 47, y: 50 + Math.sin(rad) * RINGS[ring] * 47 };
};
const place = ({ ring, at }: { ring: number; at: number }) => {
  const { x, y } = point(ring, at);
  return { left: `${x}%`, top: `${y}%` };
};

/** The moment itself: people you know dimmed on their rings, the new ones arriving on a trail. */
function SavedOrbit({ people }: { people: readonly SavedPerson[] }) {
  const [others, setOthers] = useState<Array<{ id: string; fullName: string; avatarUrl?: string | null }>>([]);
  const savedIds = people.map((p) => p.contactId).join();
  useEffect(() => {
    let alive = true;
    // Decoration: with no answer the rings are simply emptier.
    void searchContactsForPicker(undefined, OTHERS.length + SEATS.length, "recent")
      .then((rows) => alive && setOthers(rows.filter((r) => !savedIds.includes(r.id)).slice(0, OTHERS.length)))
      .catch(() => null);
    return () => {
      alive = false;
    };
  }, [savedIds]);

  return (
    <div aria-hidden className="absolute top-4 left-1/2 size-[13.5rem] -translate-x-1/2 @min-[52rem]:top-1/2 @min-[52rem]:right-14 @min-[52rem]:left-auto @min-[52rem]:size-[19rem] @5xl:size-[21.5rem] @min-[52rem]:translate-x-0 @min-[52rem]:-translate-y-1/2">
      <svg viewBox="0 0 100 100" className="absolute inset-0 size-full overflow-visible" fill="none">
        {RINGS.map((r) => (
          <circle key={r} cx="50" cy="50" r={r * 47} className="stroke-night-ink/15" strokeWidth="0.35" />
        ))}
        {people.slice(0, SEATS.length).map((p, i) => {
          const { ring, at } = SEATS[i];
          return (
            <motion.g key={p.key} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3 + i * 0.15, duration: 0.7 }}>
              {Array.from({ length: 9 }, (_, s) => {
                const from = point(ring, at - 72 + s * 8);
                const to = point(ring, at - 64 + s * 8);
                const r = RINGS[ring] * 47;
                return <path key={s} d={`M${from.x} ${from.y}A${r} ${r} 0 0 1 ${to.x} ${to.y}`} className="stroke-night-gold" strokeOpacity={(s + 1) / 14} strokeWidth="0.7" />;
              })}
            </motion.g>
          );
        })}
      </svg>
      <span className="absolute top-1/2 left-1/2 size-[34%] -translate-1/2 rounded-full bg-[radial-gradient(circle,var(--color-night-gold),transparent_68%)] opacity-30" />
      <span className="absolute top-1/2 left-1/2 size-[9%] -translate-1/2 rounded-full bg-night-gold" />
      {others.map((c, i) => (
        <motion.span key={c.id} style={place(OTHERS[i])} initial={{ opacity: 0 }} animate={{ opacity: 0.5 }} transition={{ duration: 0.6 }} className="absolute -translate-1/2">
          <ContactAvatar contactId={c.id} fullName={c.fullName} profileImageUrl={c.avatarUrl ?? null} className="size-6 @min-[52rem]:size-9" />
        </motion.span>
      ))}
      {people.slice(0, SEATS.length).map((p, i) => (
        <span key={p.key} style={place(SEATS[i])} className="absolute -translate-1/2">
          <motion.span
            initial={{ opacity: 0, scale: 0.4, x: 36, y: -36 }}
            animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
            transition={{ delay: 0.15 + i * 0.15, duration: 0.7, ease: EASE_HOUSE }}
            className="relative block"
          >
            <ContactAvatar contactId={p.contactId} fullName={p.name} resolveOnDemand={Boolean(p.contactId)} className="size-9 ring-2 ring-night-ink @min-[52rem]:size-12" />
            <span className="absolute top-full left-1/2 mt-1 max-w-24 -translate-x-1/2 truncate text-xs font-medium">{firstNameOf(p.name)}</span>
          </motion.span>
        </span>
      ))}
    </div>
  );
}
