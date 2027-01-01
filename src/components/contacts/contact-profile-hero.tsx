"use client";

import { ExampleTag } from "@/components/onboarding/example-tag";
import { ContactName } from "@/components/contacts/contact-name";
import type { NameGuess } from "@/lib/contact-name-guess";
import { isTourExampleSource } from "@/lib/onboarding-examples/marker";

import { ComposeButton } from "@/components/email/compose-button";
import { AskAboutButton } from "@/components/chat/ask-about-button";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { BackLink } from "@/components/layout/back-link";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { ContactCityLink } from "@/components/contacts/contact-city-link";
import { ContactChannelIcons } from "@/components/contacts/contact-profile-icons";
import { ContactEditSheet } from "@/components/contacts/contact-edit-sheet";
import {
  avatarRouteUrl,
  isUnusableAvatarUrl,
  resolveContactPhotoUrl,
} from "@/lib/contact-avatar-url";
import {
  genderAvatarSrc,
  guessGenderFromFirstName,
} from "@/lib/guess-gender";
import type { ContactInput } from "@/actions/contacts";
import { cn } from "@/lib/utils";

/** Contacts-list params that arrange the list without narrowing it: no "results" to go back to. */
const LIST_VIEW_PARAMS = ["sort", "letter", "importId"] as const;

type ChannelProps = {
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  website?: string | null;
};

function resolvePreviewSrc(input: {
  contactId: string;
  firstName?: string | null;
  fullName: string;
  profileImageUrl?: string | null;
  linkedinUrl?: string | null;
}) {
  const hasStored =
    Boolean(input.profileImageUrl?.trim()) &&
    !isUnusableAvatarUrl(input.profileImageUrl);
  if (hasStored || input.linkedinUrl?.trim()) {
    return avatarRouteUrl(input.contactId, hasStored ? input.profileImageUrl : null);
  }
  const resolved = resolveContactPhotoUrl(input.profileImageUrl);
  if (resolved) return resolved;
  return genderAvatarSrc(
    guessGenderFromFirstName(input.firstName, input.fullName)
  );
}

function isDefaultAvatarSrc(src: string) {
  return src.startsWith("/avatars/");
}

function AvatarHoverPreview({
  src,
  alt,
  enabled,
  children,
}: {
  src: string;
  alt: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const active = enabled && pos != null;

  return (
    <div
      className="relative inline-flex"
      onMouseEnter={(e) => {
        if (!enabled) return;
        setPos({ x: e.clientX, y: e.clientY });
      }}
      onMouseMove={(e) => {
        if (!enabled) return;
        setPos({ x: e.clientX, y: e.clientY });
      }}
      onMouseLeave={() => setPos(null)}
    >
      {children}
      {active && typeof document !== "undefined"
        ? createPortal(
            <div
              className="pointer-events-none fixed z-[100] overflow-hidden rounded-xl border-2 border-border bg-card shadow-2xl"
              style={{
                left: Math.min(pos.x + 16, window.innerWidth - 196),
                top: Math.min(pos.y + 16, window.innerHeight - 196),
                width: 180,
                height: 180,
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src}
                alt={alt}
                className="size-full object-cover"
                draggable={false}
              />
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

/** Walk up and collect every element that can scroll (plus window). */
function collectScrollTargets(el: HTMLElement | null): Array<Element | Window> {
  const targets: Array<Element | Window> = [window];
  let node = el?.parentElement ?? null;
  while (node && node !== document.documentElement) {
    const { overflowY } = getComputedStyle(node);
    if (
      overflowY === "auto" ||
      overflowY === "scroll" ||
      overflowY === "overlay"
    ) {
      targets.push(node);
    }
    node = node.parentElement;
  }
  return targets;
}

function StickyMiniBar({
  contactId,
  displayName,
  title,
  firstName,
  fullName,
  profileImageUrl,
  channels,
  formInitial,
  visible,
  topOffset,
  frame,
}: {
  contactId: string;
  displayName: string;
  title?: string | null;
  firstName?: string | null;
  fullName: string;
  profileImageUrl?: string | null;
  channels: ChannelProps;
  formInitial: Partial<ContactInput> & { tagNames?: string[] };
  visible: boolean;
  topOffset: number;
  frame: { left: number; width: number };
}) {
  if (typeof document === "undefined") return null;

  const role = title?.trim() || null;

  return createPortal(
    <div
      className={cn(
        "fixed z-40 border-b border-border/60 bg-background/95 backdrop-blur transition-[transform,opacity] duration-200",
        visible
          ? "pointer-events-auto translate-y-0 opacity-100"
          : "pointer-events-none -translate-y-full opacity-0"
      )}
      style={{
        top: topOffset,
        left: frame.left,
        width: frame.width,
      }}
      // `inert`, not `aria-hidden`: while slid away its buttons were still in the tab order.
      inert={!visible}
      role="region"
      aria-label={`${fullName}, pinned summary`}
    >
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 md:px-10">
        <ContactAvatar
          contactId={contactId}
          firstName={firstName}
          fullName={fullName}
          profileImageUrl={profileImageUrl}
          resolveOnDemand
          size="sm"
          className="size-9 shrink-0"
        />
        <p className="min-w-0 flex-1 truncate font-[family-name:var(--font-display)] text-lg text-ink">
          <bdi>{displayName}</bdi>
          {role ? (
            <>
              <span className="mx-1.5 text-muted-foreground-subtle" aria-hidden>
                ·
              </span>
              <bdi className="font-sans text-base font-normal text-muted-foreground">
                {role}
              </bdi>
            </>
          ) : null}
        </p>
        <div className="hidden sm:block">
          <ContactChannelIcons {...channels} className="justify-end" />
        </div>
        <AskAboutButton contactId={contactId} name={displayName} />
        <ComposeButton contactId={contactId} />
        <ContactEditSheet
          contactId={contactId}
          name={displayName}
          initial={formInitial}
        />
      </div>
    </div>,
    document.body
  );
}

export function ContactProfileHero({
  contactId,
  displayName,
  fullName,
  preferredName,
  firstName,
  title,
  company,
  school,
  location,
  earthOf,
  profileImageUrl,
  linkedinUrl,
  channels,
  formInitial,
  source,
  nameGuess,
}: {
  contactId: string;
  displayName: string;
  fullName: string;
  preferredName?: string | null;
  /** `contacts.source`; only read for the guided tour's "Example" chip. */
  source?: string | null;
  firstName?: string | null;
  title?: string | null;
  company?: string | null;
  school?: string | null;
  location?: string | null;
  /** The account signed in, when it has an Earth this person's city can open. */
  earthOf?: string | null;
  profileImageUrl?: string | null;
  linkedinUrl?: string | null;
  channels: ChannelProps;
  formInitial: Partial<ContactInput> & { tagNames?: string[] };
  /** An unsure name read from a handle: the h1 gets a "?" (`openNameGuess`). */
  nameGuess?: NameGuess | null;
}) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [topOffset, setTopOffset] = useState(0);
  const [frame, setFrame] = useState({ left: 0, width: 0 });
  const previewSrc = resolvePreviewSrc({
    contactId,
    firstName,
    fullName,
    profileImageUrl,
    linkedinUrl,
  });
  const hasRealPhoto =
    Boolean(profileImageUrl?.trim()) && !isUnusableAvatarUrl(profileImageUrl);

  // Each part isolated (<bdi>): an Arabic title beside a Latin company otherwise reorders
  // the whole line, separator included, for both kinds of reader.
  const roleParts = [title, company].filter((part): part is string => Boolean(part));
  const person = { id: contactId, name: displayName, title: title ?? null, company: company ?? null, typed: location ?? null, avatarUrl: profileImageUrl ?? null };
  const metaBits = [school, location?.trim() && (earthOf ? <ContactCityLink who={earthOf} person={person} /> : location)].filter(Boolean);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    // Viewport-rooted observer — works whether window or an overflow parent scrolls.
    const observer = new IntersectionObserver(
      ([entry]) => {
        setCompact(!entry.isIntersecting);
      },
      {
        root: null,
        // Flip once the sentinel (top of the name row) crosses ~8px under the top edge
        rootMargin: "-8px 0px 0px 0px",
        threshold: 0,
      }
    );
    observer.observe(sentinel);

    function updateFromRect() {
      const el = sentinelRef.current;
      if (!el) return;
      setCompact(el.getBoundingClientRect().top < 8);
    }

    function measureChrome() {
      const el = sentinelRef.current;
      // The app's scroll column, not the <main> landmark inside it: the landmark is the
      // centred max-width content, and the compact bar spans the whole column.
      const main =
        el?.closest("#app-main-scroll") ?? document.getElementById("app-main-scroll");
      const next =
        main instanceof HTMLElement
          ? main.getBoundingClientRect()
          : { left: 0, width: window.innerWidth };
      // Runs on every scroll event: handing back the same object when nothing moved lets
      // React skip the render, where a fresh one re-rendered the whole hero per frame.
      setFrame((prev) =>
        prev.left === next.left && prev.width === next.width
          ? prev
          : { left: next.left, width: next.width }
      );

      // Keep the fixed bar below the mobile top header when present
      const mobileHeader = document.querySelector<HTMLElement>("main > header");
      if (mobileHeader && window.matchMedia("(max-width: 767px)").matches) {
        const rect = mobileHeader.getBoundingClientRect();
        setTopOffset(rect.bottom > 0 ? Math.max(0, rect.bottom) : 0);
      } else {
        setTopOffset(0);
      }
    }

    const scrollTargets = collectScrollTargets(sentinel);
    for (const t of scrollTargets) {
      t.addEventListener("scroll", updateFromRect, { passive: true });
      t.addEventListener("scroll", measureChrome, { passive: true });
    }
    window.addEventListener("resize", updateFromRect);
    window.addEventListener("resize", measureChrome);
    measureChrome();
    updateFromRect();

    return () => {
      observer.disconnect();
      for (const t of scrollTargets) {
        t.removeEventListener("scroll", updateFromRect);
        t.removeEventListener("scroll", measureChrome);
      }
      window.removeEventListener("resize", updateFromRect);
      window.removeEventListener("resize", measureChrome);
    };
  }, []);

  return (
    <div>
      {mounted ? (
        <StickyMiniBar
          contactId={contactId}
          displayName={displayName}
          title={title}
          firstName={firstName}
          fullName={fullName}
          profileImageUrl={profileImageUrl}
          channels={channels}
          formInitial={formInitial}
          visible={compact}
          topOffset={topOffset}
          frame={frame}
        />
      ) : null}

      {/*
        A grid, so the actions can change rows without being rendered twice (the edit
        sheet holds state, and two copies would be two sheets).

        Below `sm` the actions ride on the back-link row, whose right side is otherwise
        empty. Left beside the identity at phone width they took ~90px from a text column
        that was already sharing 402pt with a 112px avatar — the name broke onto two
        lines and "Product Manager ·" was orphaned from its company. From `sm` up there
        is room again, and they return to the right of the identity.
      */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5">
        <BackLink
          fallbackHref="/contacts"
          label="Contacts"
          filteredLabel="Back to results"
          viewParams={LIST_VIEW_PARAMS}
          className="col-start-1 row-start-1 justify-self-start"
        />

        <div
          className={cn(
            "col-start-2 row-start-1 flex shrink-0 items-center gap-2 sm:row-start-2",
            compact && "invisible"
          )}
          aria-hidden={compact}
        >
          <ContactChannelIcons {...channels} />
          <AskAboutButton contactId={contactId} name={displayName} />
          <ComposeButton contactId={contactId} />
          <ContactEditSheet
            contactId={contactId}
            name={displayName}
            initial={formInitial}
            fromLink
          />
        </div>

        <div className="col-span-2 col-start-1 row-start-2 mt-4 flex min-w-0 items-center gap-4 sm:col-span-1 sm:gap-6">
          <AvatarHoverPreview
            src={previewSrc}
            alt={displayName}
            enabled={
              !compact &&
              hasRealPhoto &&
              !isDefaultAvatarSrc(previewSrc)
            }
          >
            {/* Glow (a touch quieter in dark mode, where a bright photo's halo reads as milky
                against the dark page): a blurred copy of the photo actually shown (`previewSrc`, which is the
                gender fallback image when there is no photo) behind the avatar, so the
                halo takes the colours of the photo's own edges. The Avatar is `relative`
                and comes later in the DOM, so it paints over this. The browser already
                has the image cached, so this is no second request in practice. */}
            {/* eslint-disable-next-line @next/next/no-img-element -- decorative blurred copy */}
            <img
              src={previewSrc}
              alt=""
              aria-hidden
              draggable={false}
              referrerPolicy="no-referrer"
              className="pointer-events-none absolute inset-0 size-full scale-110 rounded-full object-cover opacity-45 blur-lg dark:opacity-30"
            />
            <ContactAvatar
              contactId={contactId}
              firstName={firstName}
              fullName={fullName}
              profileImageUrl={profileImageUrl}
              resolveOnDemand
              size="lg"
              className="size-24 sm:size-36"
            />
          </AvatarHoverPreview>

          <div className="min-w-0 flex-1">
            {/* Sentinel: when this leaves the viewport top, show the mini-bar */}
            <div ref={sentinelRef} className="h-px w-px" aria-hidden />
            {/* `break-words` so a pasted URL or an over-long name wraps instead of
                running off the right edge, past the Edit button and out of the card. */}
            <h1 className="flex flex-wrap items-center gap-x-2 font-[family-name:var(--font-display)] text-3xl break-words text-ink sm:text-4xl">
              {/* Its own box with `min-w-0` + `wrap-anywhere`: as a bare flex item the name's
                  minimum width was its whole unbroken length, so a 120-character name
                  pushed the page 1,600px wider than a phone. */}
              <span className="min-w-0 max-w-full wrap-anywhere">
                <ContactName contactId={contactId} name={displayName} guess={nameGuess}>
                  <bdi>{displayName}</bdi>
                </ContactName>
              </span>
              {isTourExampleSource(source) && <ExampleTag className="align-middle" />}
            </h1>
            {preferredName && preferredName !== fullName ? (
              <p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">
                <bdi>{fullName}</bdi>
              </p>
            ) : null}
            <p className="mt-1.5 text-base wrap-anywhere text-muted-foreground">
              {roleParts.length > 0
                ? roleParts.map((part, i) => (
                    <Fragment key={i}>
                      {i > 0 ? " · " : null}
                      <bdi>{part}</bdi>
                    </Fragment>
                  ))
                : "No role yet"}
            </p>
            {metaBits.length > 0 ? (
              <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">
                {metaBits.map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 ? " · " : null}
                    <bdi>{part}</bdi>
                  </Fragment>
                ))}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
