"use client";

/**
 * Checking people, one at a time: the person on the left, your notes about them on the right.
 *
 * "Save and check" puts this person in contacts and moves to the next; the last one finishes
 * the capture. Three ways to decide, all landing in
 * `decide()`: the buttons, the arrow keys, or dragging the card by its header (motion's
 * `drag="x"`, started from the header only so a pointer-down in a field never moves it). Every
 * decision is written to the server as it is made; the deck itself keeps only the per-card
 * drafts (what you edited) and the animation state.
 */
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useDragControls, useMotionValue, useTransform, type PanInfo } from "motion/react";
import { useReducedMotionPreference } from "@/lib/use-prefers-reduced-motion";
import { Undo2 } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { Button } from "@/components/ui/button";
import { DecisionStamp } from "@/components/capture/review/decision-stamp";
import { NotePanel } from "@/components/capture/review/note-panel";
import { PersonCard, type PersonDraft } from "@/components/capture/review/person-card";
import { clampCloseness } from "@/lib/capture/closeness";
import { summaryToTakeaways } from "@/lib/capture/person-enrichment";
import { firstNameOf, saveAllLabel } from "@/lib/capture/review-copy";
import { clearVerdict, defaultMergeId, parseTagNames, peopleDecisions } from "@/lib/capture/review-reducer";
import type { BulkNotePersonPreview, CaptureDecision, CaptureDecisionKind, CaptureDecisions, CapturePendingCard } from "@/lib/capture/types";
import { useCornerClearanceAbove } from "@/lib/corner-clearance";
import { DUR, EASE_HOUSE } from "@/lib/motion";

const COMMIT_DISTANCE = 120;
const COMMIT_VELOCITY = 600;

/** How long a card's edits sit before they are written to the job, so a reload brings them back. */
const DRAFT_SAVE_DELAY_MS = 600;

export function draftFromItem(item: BulkNotePersonPreview, decision: CaptureDecision | CapturePendingCard | undefined, preferredContactId?: string | null): PersonDraft {
  const edits = decision?.edits ?? {};
  return {
    fields: {
      name: edits.name ?? item.parsed.name ?? "",
      company: edits.company ?? item.parsed.company ?? "",
      role: edits.role ?? item.parsed.role ?? "",
      metAt: edits.metAt ?? item.parsed.met_at ?? "",
      tags: (decision?.tagNames?.length ? decision.tagNames : item.parsed.tags ?? []).join(", "),
      // A decision from before takeaways existed carries a `summary` edit instead.
      takeaways:
        edits.takeaways ??
        (edits.summary != null ? summaryToTakeaways(edits.summary) : null) ??
        (item.parsed.takeaways?.length ? item.parsed.takeaways : summaryToTakeaways(item.parsed.summary)),
      personalDetails: edits.personalDetails ?? item.parsed.personal_details ?? [],
      work: (() => {
        const w = edits.work !== undefined ? edits.work : (item.parsed.work ?? null);
        return {
          team: w?.team ?? "",
          building: w?.building ?? "",
          priorities: w?.priorities ?? [],
          hiring: w?.hiring ?? "",
          lookingFor: w?.looking_for ?? "",
        };
      })(),
      phone: edits.phone ?? item.parsed.phone ?? "",
      xHandle: edits.xHandle ?? item.parsed.x_handle ?? "",
      website: edits.website ?? item.parsed.website ?? "",
      school: edits.school ?? item.parsed.school ?? "",
      industry: edits.industry ?? item.parsed.industry ?? "",
      email: edits.email ?? item.parsed.email ?? "",
      linkedinUrl: edits.linkedinUrl ?? item.parsed.linkedin_url ?? "",
      location: edits.location ?? item.parsed.location ?? "",
    },
    mergeContactId: decision ? decision.mergeContactId : defaultMergeId(item, preferredContactId),
    closeness: clampCloseness(decision?.relationshipScore ?? item.parsed.relationship_score_suggestion),
    closenessChosen: decision?.closenessChosen ?? false,
  };
}

export function decisionFromDraft(kind: CaptureDecisionKind, index: number, draft: PersonDraft): CaptureDecision {
  return {
    decision: kind,
    index,
    mergeContactId: draft.mergeContactId,
    relationshipScore: draft.closeness,
    closenessChosen: draft.closenessChosen ?? false,
    tagNames: parseTagNames(draft.fields.tags),
    edits: {
      name: draft.fields.name.trim() || null,
      company: draft.fields.company.trim() || null,
      role: draft.fields.role.trim() || null,
      metAt: draft.fields.metAt.trim() || null,
      takeaways: draft.fields.takeaways.map((t) => t.trim()).filter(Boolean),
      personalDetails: draft.fields.personalDetails.map((t) => t.trim()).filter(Boolean),
      work: {
        team: draft.fields.work.team.trim() || null,
        building: draft.fields.work.building.trim() || null,
        priorities: draft.fields.work.priorities.map((t) => t.trim()).filter(Boolean),
        hiring: draft.fields.work.hiring.trim() || null,
        looking_for: draft.fields.work.lookingFor.trim() || null,
      },
      phone: draft.fields.phone.trim() || null,
      xHandle: draft.fields.xHandle.trim() || null,
      website: draft.fields.website.trim() || null,
      school: draft.fields.school.trim() || null,
      industry: draft.fields.industry.trim() || null,
      email: draft.fields.email.trim() || null,
      linkedinUrl: draft.fields.linkedinUrl.trim() || null,
      location: draft.fields.location.trim() || null,
    },
    decidedAt: new Date().toISOString(),
  };
}

/** What the buttons offer. Setting someone aside and leaving them for later are one "Skip" now. */
type Verdict = Exclude<CaptureDecisionKind, "reject">;
type Custom = { dir: 1 | -1; leaving: Verdict | "back"; reduced: boolean };
type Leaving = { key: string; kind: Verdict } | null;

const cardVariants = {
  enter: ({ dir, reduced }: Custom) => (reduced ? { opacity: 0, x: 0, rotate: 0 } : { opacity: 0, x: dir * 48, rotate: dir * 1.5 }),
  center: { opacity: 1, x: 0, rotate: 0 },
  // Reduced motion: a crossfade. MotionConfig would otherwise apply the fly-out's transform
  // instantly (a 520px teleport) while only the opacity eased.
  exit: ({ leaving, reduced }: Custom) =>
    reduced
      ? { opacity: 0 }
      : leaving === "accept"
        ? { opacity: 0, x: 520, rotate: 14 }
        : leaving === "skip"
          ? { opacity: 0, x: -520, rotate: -14 }
          : { opacity: 0, x: 56, rotate: 2 },
};

/** The name to call a card by, once it may have been corrected. */
export function cardName(item: BulkNotePersonPreview, decision?: CaptureDecision | CapturePendingCard): string {
  return decision?.edits?.name?.trim() || item.parsed.name?.trim() || "";
}

export function PersonDeck({
  items,
  decisions,
  index,
  noteText,
  preferredContactId,
  lead,
  renderExtras,
  onDecide,
  onBack,
  onSaveDraft,
  onStartOver,
}: {
  items: BulkNotePersonPreview[];
  decisions: CaptureDecisions;
  /** The current card. Derived by the flow from the decisions, so a reload lands here too. */
  index: number;
  /** The notes as they were captured, for the panel beside the card. Empty when there is no one text. */
  noteText: string;
  preferredContactId?: string | null;
  /** The sentence over the card. Inside the deck, so moving to the next person scrolls to it. */
  lead?: React.ReactNode;
  /** This person's reminders and opportunities, given the card as it stands. */
  renderExtras: (item: BulkNotePersonPreview, draft: PersonDraft, isLast: boolean) => React.ReactNode;
  /** One card, or every card left at once. Each is saved as it is decided; the last one finishes. */
  onDecide: (decided: Record<string, CaptureDecision>) => void;
  /** Reopen the previous card (its verdict is cleared; what was edited on it stays). */
  onBack: (key: string) => void;
  /** A card edited but not yet decided, a moment after the last keystroke — stored so a reload keeps it. */
  onSaveDraft?: (key: string, card: CapturePendingCard) => void;
  /** Abandon the whole capture. */
  onStartOver?: () => void;
}) {
  const people = peopleDecisions(decisions);
  const [drafts, setDrafts] = useState<Record<string, PersonDraft>>({});
  // ponytail: a pending save is dropped, not flushed, when the deck goes away — the last
  // 600ms of typing before leaving the page is the ceiling. Flush on pagehide if that bites.
  const draftSave = useRef<number | null>(null);
  const dropDraftSave = useCallback(() => {
    if (draftSave.current !== null) window.clearTimeout(draftSave.current);
    draftSave.current = null;
  }, []);
  useEffect(() => dropDraftSave, [dropDraftSave]);
  const reduced = useReducedMotionPreference() ?? false;
  const [custom, setCustom] = useState<Custom>({ dir: 1, leaving: "back", reduced });
  /** The card whose stamp is forced on for its fly-out — only that card, never the next. */
  const [leaving, setLeaving] = useState<Leaving>(null);
  const [announce, setAnnounce] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const actionRowRef = useRef<HTMLDivElement>(null);
  useCornerClearanceAbove(actionRowRef, true);

  const current = items[index] ?? null;
  const pending = useMemo(() => items.filter((it) => !people[it.key]), [items, people]);
  const next = pending.find((it) => it.key !== current?.key) ?? null;
  const previousDecided = useMemo(() => {
    for (let i = index - 1; i >= 0; i--) if (people[items[i].key]) return i;
    return -1;
  }, [index, items, people]);

  // From the stored card, decided or not: a card reopened by Back, or edited before a
  // reload, comes back with what was typed on it.
  const stored = decisions.people;
  const draftFor = useCallback(
    (item: BulkNotePersonPreview) => drafts[item.key] ?? draftFromItem(item, stored?.[item.key], preferredContactId),
    [drafts, stored, preferredContactId]
  );

  const keepAll = useCallback(() => {
    dropDraftSave();
    onDecide(Object.fromEntries(pending.map((it) => [it.key, decisionFromDraft("accept", items.indexOf(it), draftFor(it))])));
  }, [draftFor, dropDraftSave, items, onDecide, pending]);

  // The next person starts at the top: the buttons sit under a card that can be a screen long.
  const shownIndex = useRef(index);
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    if (shownIndex.current !== index) rootRef.current?.scrollIntoView({ block: "start" });
    shownIndex.current = index;
  }, [index]);

  const decide = useCallback(
    (kind: Verdict) => {
      if (!current || leaving?.key === current.key) return;
      // The verdict carries the edits; a draft write landing after it would undo the verdict.
      dropDraftSave();
      const draft = draftFor(current);
      setCustom({ dir: 1, leaving: kind, reduced });
      // Two renders on purpose: first the stamp lands on THIS card, then the card leaves.
      // Done in one render, AnimatePresence would keep the card's previous props (no stamp)
      // for the fly-out.
      setLeaving({ key: current.key, kind });
      const name = draft.fields.name.trim() || "This person";
      setAnnounce(`${name} ${kind === "accept" ? "saved" : "skipped"}. ${next ? `Next: ${cardName(next) || "Unnamed person"}.` : "That was the last person."}`);
      const decision = decisionFromDraft(kind, index, draft);
      window.setTimeout(() => {
        setLeaving(null);
        onDecide({ [current.key]: decision });
      }, 40);
    },
    [current, draftFor, dropDraftSave, index, leaving, next, onDecide, reduced]
  );

  const back = useCallback(() => {
    if (previousDecided < 0) return;
    setCustom({ dir: -1, leaving: "back", reduced });
    const prev = items[previousDecided];
    setAnnounce(`Back to ${cardName(prev) || "the previous person"}.`);
    onBack(prev.key);
  }, [items, onBack, previousDecided, reduced]);

  // The shortcuts work wherever focus is while the deck is open — they used to need focus
  // inside the deck, which is mostly fields. Never while typing (⌘↵ excepted, which is the
  // app's "done" in a field), never with another modifier (⌘← is the browser's Back), and
  // never inside a control that uses the arrows itself or a dialog or menu open over the deck.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("[role=dialog], [role=menu], [role=listbox]")) return;
      if (e.metaKey || e.ctrlKey) {
        if (e.key !== "Enter") return;
        decide("accept");
      } else if (target?.closest("input, textarea, select, [contenteditable], [role=radiogroup]")) return;
      else if (e.key === "ArrowRight") decide("accept");
      else if (e.key === "ArrowLeft") decide("skip");
      else if (e.key === "Backspace" || e.key.toLowerCase() === "z") back();
      else return;
      e.preventDefault();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [decide, back]);

  if (!current) return null;
  const draft = draftFor(current);
  const who = firstNameOf(draft.fields.name);
  const kept = items.filter((it) => people[it.key]?.decision === "accept").map((it) => cardName(it, people[it.key]));
  const isLast = !next;
  const skipLabel = isLast && kept.length ? `Skip ${who} and save` : `Skip ${who}`;

  function editDraft(item: BulkNotePersonPreview, patch: Partial<PersonDraft>) {
    const edited = { ...draftFor(item), ...patch };
    setDrafts((prev) => ({ ...prev, [item.key]: edited }));
    if (!onSaveDraft) return;
    dropDraftSave();
    draftSave.current = window.setTimeout(() => {
      draftSave.current = null;
      onSaveDraft(item.key, clearVerdict(decisionFromDraft("skip", index, edited)));
    }, DRAFT_SAVE_DELAY_MS);
  }

  const saveAll = isLast ? null : (
    <Button type="button" variant="outline" className="h-11 rounded-full px-5" title="Save everyone left, as suggested" onClick={keepAll}>
      {saveAllLabel([...kept, ...pending.map((it) => cardName(it))])}
    </Button>
  );

  return (
    <div ref={rootRef} tabIndex={-1} className="@container scroll-mt-4 space-y-5 outline-none">
      {lead}
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>

      <div className="grid items-start gap-5 @min-[52rem]:grid-cols-[minmax(0,1fr)_18rem] @5xl:grid-cols-[minmax(0,1fr)_21.5rem]">
        <AnimatePresence initial={false} custom={custom} mode="popLayout">
          <DeckCard
            key={current.key}
            label={`${index + 1} of ${items.length}: ${cardName(current) || "Unnamed person"}`}
            custom={custom}
            leaving={leaving?.key === current.key ? leaving.kind : null}
            onSwipe={decide}
          >
            {(handleProps) => (
              <PersonCard
                item={current}
                draft={draft}
                onDraft={(patch) => editDraft(current, patch)}
                idPrefix={`card-${index}`}
                handleProps={handleProps}
                nextUp={next && <NextUp item={next} contactId={draftFor(next).mergeContactId} />}
              >
                {renderExtras(current, draft, isLast)}
              </PersonCard>
            )}
          </DeckCard>
        </AnimatePresence>
        <NotePanel key={current.key} text={noteText} slice={current.notes} who={who} />
      </div>

      {/*
        Sticky on phones so a long card never hides the two answers — parked just above the
        fixed bottom nav (the shell's mobile tab bar is ~4rem tall plus the safe area), not at
        the viewport edge where the nav would cover it.
      */}
      <div
        ref={actionRowRef}
        data-cosmo-avoid
        className="sticky bottom-[calc(var(--orbit-bottom-nav)+0.5rem)] z-20 flex items-center gap-2 rounded-full border border-border/60 bg-card/95 p-1.5 shadow-lg backdrop-blur md:static md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none"
      >
        <Button type="button" variant="outline" title="Skip (←)" className="h-11 rounded-full px-5 md:border-transparent md:bg-transparent md:text-muted-foreground md:shadow-none" onClick={() => decide("skip")} aria-label={skipLabel}>
          <span className="md:hidden">Skip</span>
          <span className="hidden md:inline">{skipLabel}</span>
        </Button>
        <div className="hidden md:ml-auto md:block">{saveAll}</div>
        <Button type="button" {...tourAnchor("capture.keep")} title="Save (→)" className="h-11 min-w-0 flex-1 rounded-full px-6 md:flex-none" onClick={() => decide("accept")}>
          <span className="truncate">{next ? `Save and check ${firstNameOf(cardName(next))}` : saveAllLabel([...kept, draft.fields.name])}</span>
        </Button>
      </div>

      {/* Last in the deck, after the two answers: Start over used to be the first Tab stop, one
          keypress from discarding the whole capture. */}
      <div className="flex flex-wrap items-center justify-center gap-2 md:justify-start">
        <div className="md:hidden">{saveAll}</div>
        {previousDecided >= 0 && (
          <Button variant="ghost" className="rounded-full px-5 text-muted-foreground" onClick={back}>
            <Undo2 /> Back to {firstNameOf(cardName(items[previousDecided], people[items[previousDecided].key]))}
          </Button>
        )}
        {onStartOver && (
          <Button variant="ghost" className="rounded-full px-5 text-muted-foreground" onClick={onStartOver}>
            Start over
          </Button>
        )}
      </div>
    </div>
  );
}

function NextUp({ item, contactId }: { item: BulkNotePersonPreview; contactId: string | null }) {
  const name = cardName(item);
  return (
    <p className="type-support hidden shrink-0 items-center gap-2 @lg:flex">
      Next, {firstNameOf(name)}
      <ContactAvatar contactId={contactId} fullName={name || "Unnamed person"} resolveOnDemand={Boolean(contactId)} className="size-9" />
    </p>
  );
}

/**
 * One card in the deck, with its own drag state. Per card on purpose: a MotionValue shared
 * between the card flying out and the card sliding in makes the two fight, and the exit
 * never completes.
 */
function DeckCard({
  label,
  custom,
  leaving,
  onSwipe,
  children,
}: {
  label: string;
  custom: Custom;
  leaving: Verdict | null;
  onSwipe: (kind: Verdict) => void;
  children: (handleProps: { onPointerDown: (e: React.PointerEvent) => void }) => React.ReactNode;
}) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-240, 240], [-8, 8]);
  const keepOpacity = useTransform(x, [40, 140], [0, 1]);
  const skipOpacity = useTransform(x, [-140, -40], [1, 0]);
  const controls = useDragControls();

  function onDragEnd(_: unknown, info: PanInfo) {
    const past = Math.abs(info.offset.x) > COMMIT_DISTANCE || Math.abs(info.velocity.x) > COMMIT_VELOCITY;
    if (!past) return;
    onSwipe(info.offset.x > 0 || info.velocity.x > 0 ? "accept" : "skip");
  }

  return (
    <motion.div
      role="group"
      aria-roledescription="review card"
      aria-label={label}
      data-leaving={leaving ?? undefined}
      custom={custom}
      variants={cardVariants}
      initial="enter"
      animate="center"
      exit="exit"
      transition={{ duration: DUR.slow, ease: EASE_HOUSE }}
      drag={leaving ? false : "x"}
      dragListener={false}
      dragControls={controls}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.9}
      dragMomentum={false}
      onDragEnd={onDragEnd}
      style={{ x, rotate, touchAction: "pan-y" }}
      className="relative z-10 min-w-0"
    >
      <DecisionStamp kind="accept" side="left" opacity={leaving === "accept" ? 1 : keepOpacity} />
      <DecisionStamp kind="skip" side="right" opacity={leaving === "skip" ? 1 : skipOpacity} />
      {children({
        // The header holds the name field and a button or two; those keep their own gestures.
        onPointerDown: (e) => {
          if (!(e.target as Element).closest("input, button, a, label")) controls.start(e);
        },
      })}
    </motion.div>
  );
}
