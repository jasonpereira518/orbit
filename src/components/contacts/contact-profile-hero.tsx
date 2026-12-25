"use client";

import { ExampleTag } from "@/components/onboarding/example-tag";
import { ContactName } from "@/components/contacts/contact-name";
import type { NameGuess } from "@/lib/contact-name-guess";
import { isTourExampleSource } from "@/lib/onboarding-examples/marker";

import { ComposeButton } from "@/components/email/compose-button";
import { AskAboutButton } from "@/components/chat/ask-about-button";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { BackLink } from "@/components/layout/back-link";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { ContactEditSheet } from "@/components/contacts/contact-edit-sheet";
import {
  ContactMoreMenu,
  type ConstellationChoice,
  type ContactMenuChannels,
} from "@/components/contacts/contact-more-menu";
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
import { roleLine } from "@/lib/contact-profile-view";
import { cn } from "@/lib/utils";

/** Contacts-list params that arrange the list without narrowing it: no "results" to go back to. */
const LIST_VIEW_PARAMS = ["sort", "letter", "importId"] as const;

/** The page's own two buttons: 44px high on a phone, 38px beside the name. */
const HERO_BUTTON = "h-11 gap-2 rounded-[0.625rem] px-5 text-[0.9375rem] sm:h-9.5 sm:px-4 [&_svg]:size-4.25";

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

type Actions = {
  contactId: string;
  displayName: string;
  channels: ContactMenuChannels;
  constellation?: ConstellationChoice;
  formInitial: Partial<ContactInput> & { tagNames?: string[] };
};

function StickyMiniBar({
  role,
  firstName,
  fullName,
  profileImageUrl,
  visible,
  topOffset,
  frame,
  ...actions
}: Actions & {
  role: string | null;
  firstName?: string | null;
  fullName: string;
  profileImageUrl?: string | null;
  visible: boolean;
  topOffset: number;
  frame: { left: number; width: number };
}) {
  if (typeof document === "undefined") return null;
  const { contactId, displayName } = actions;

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
        <p className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <bdi className="truncate font-heading text-lg text-ink">{displayName}</bdi>
          {role ? <bdi className="type-support hidden min-w-0 truncate md:inline">{role}</bdi> : null}
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          <ComposeButton contactId={contactId} name={displayName} className="max-w-40" />
          <AskAboutButton contactId={contactId} name={displayName} className="max-sm:hidden" />
          <IconActions {...actions} editClassName="max-sm:hidden" />
        </div>
      </div>
    </div>,
    document.body
  );
}

/** Edit, then the rest. The pinned bar drops Edit on a phone, so the name has room. */
function IconActions({
  contactId,
  displayName,
  channels,
  constellation,
  formInitial,
  editClassName,
}: Actions & { editClassName?: string }) {
  return (
    <div className="-mr-2 flex text-muted-foreground max-sm:text-foreground sm:mr-0">
      <ContactEditSheet
        contactId={contactId}
        name={displayName}
        initial={formInitial}
        className={cn("max-sm:size-11 [&_svg]:size-4.5", editClassName)}
      />
      <ContactMoreMenu
        contactId={contactId}
        name={displayName}
        channels={channels}
        constellation={constellation}
        className="max-sm:size-11 [&_svg]:size-4.5"
      />
    </div>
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
  lastTouch,
  profileImageUrl,
  linkedinUrl,
  channels,
  constellation,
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
  /** "Last in touch 9 days ago", worded by the page. */
  lastTouch: string;
  profileImageUrl?: string | null;
  linkedinUrl?: string | null;
  channels: ContactMenuChannels;
  constellation?: ConstellationChoice;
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

  const role = roleLine({ title: title ?? null, company: company ?? null });
  const place = [school, location].filter(Boolean).join(" · ");
  const actions = { contactId, displayName, channels, constellation, formInitial };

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
          {...actions}
          role={role}
          firstName={firstName}
          fullName={fullName}
          profileImageUrl={profileImageUrl}
          visible={compact}
          topOffset={topOffset}
          frame={frame}
        />
      ) : null}

      {/*
        A grid, so the buttons can change rows without being drawn twice (the edit sheet holds
        state, and two copies would be two sheets). With room, all of them sit right of the
        name. Without it, the two icons ride on the back-link row, whose right side is
        otherwise empty, and Write and Ask take a row of their own under the name.
        `reading-flow` keeps the Tab key in the order they are drawn, where a browser has it.
      */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 [reading-flow:grid-rows] @3xl/profile:grid-cols-[minmax(0,1fr)_auto_auto]">
        <BackLink
          fallbackHref="/contacts"
          label="Contacts"
          filteredLabel="Back to results"
          viewParams={LIST_VIEW_PARAMS}
          className="col-start-1 row-start-1 min-h-11 justify-self-start max-sm:text-base max-sm:text-foreground @3xl/profile:min-h-5"
        />

        <div
          className={cn(
            "col-start-2 row-start-1 @3xl/profile:col-start-3 @3xl/profile:row-start-2 @3xl/profile:mt-6",
            compact && "invisible"
          )}
          aria-hidden={compact}
        >
          <IconActions {...actions} />
        </div>

        <div
          className={cn(
            "col-span-2 row-start-3 mt-5 flex gap-2 @3xl/profile:col-span-1 @3xl/profile:col-start-2 @3xl/profile:row-start-2 @3xl/profile:mt-6",
            compact && "invisible"
          )}
          aria-hidden={compact}
        >
          <ComposeButton contactId={contactId} name={displayName} className={cn(HERO_BUTTON, "max-w-64 max-sm:max-w-none max-sm:min-w-0 max-sm:flex-1 max-sm:shrink")} />
          <AskAboutButton contactId={contactId} name={displayName} className={cn(HERO_BUTTON, "bg-card")} />
        </div>

        <div className="col-span-2 col-start-1 row-start-2 mt-3 flex min-w-0 items-center gap-4 sm:gap-7 @3xl/profile:col-span-1 @3xl/profile:mt-6">
          <AvatarHoverPreview
            src={previewSrc}
            alt={displayName}
            enabled={
              !compact &&
              hasRealPhoto &&
              !isDefaultAvatarSrc(previewSrc)
            }
          >
            <ContactAvatar
              contactId={contactId}
              firstName={firstName}
              fullName={fullName}
              profileImageUrl={profileImageUrl}
              resolveOnDemand
              size="lg"
              className="size-21 sm:size-33"
            />
          </AvatarHoverPreview>

          {/* `wrap-anywhere`, so a pasted URL or an over-long name wraps instead of running
              off the right edge, past the buttons. */}
          <div className="min-w-0 flex-1 wrap-anywhere">
            {/* Sentinel: when this leaves the viewport top, show the mini-bar */}
            <div ref={sentinelRef} className="h-px w-px" aria-hidden />
            <h1 className="flex flex-wrap items-center gap-x-2 font-heading text-3xl/9 text-ink sm:text-[2.75rem]/[3.125rem] sm:tracking-[-0.015em]">
              {/* Its own box with `min-w-0`: as a bare flex item the name's minimum width was
                  its whole unbroken length, so a 120-character name pushed the page 1,600px
                  wider than a phone. */}
              <span className="min-w-0 max-w-full">
                <ContactName contactId={contactId} name={displayName} guess={nameGuess}>
                  <bdi>{displayName}</bdi>
                </ContactName>
              </span>
              {isTourExampleSource(source) && <ExampleTag className="align-middle" />}
            </h1>
            {preferredName && preferredName !== fullName ? (
              <p className="type-support">
                <bdi>{fullName}</bdi>
              </p>
            ) : null}
            <p className={cn("text-base/5.5 max-sm:mt-0.5 sm:mt-1 sm:text-lg/6.5", !role && "text-muted-foreground")}>
              {role ? <bdi>{role}</bdi> : "No role yet"}
            </p>
            <p className="type-support mt-0.5 sm:mt-1">
              {place ? <><bdi>{place}</bdi>. </> : null}
              {lastTouch}.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
