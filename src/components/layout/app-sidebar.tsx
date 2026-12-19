"use client";

import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import { preloadCaptureFlow } from "@/components/capture/capture-flow-lazy";
import { preloadChatPanel } from "@/components/chat/chat-panel-lazy";
import { Lock, PanelLeftClose, PanelLeftOpen, Search, Sparkles } from "lucide-react";
import { OPEN_COMMAND_PALETTE_EVENT } from "@/lib/ask-bar-events";
import { motion } from "motion/react";
import {
  APP_NAV_CORE,
  APP_NAV_EXTRAS,
  APP_NAV_SETTINGS,
  APP_NAV_SPECIAL_HREFS,
  isNavActive,
  type AppNavItem,
} from "@/components/layout/app-nav";
import {
  isHrefComingSoon,
  isHrefHidden,
  orderNavItems,
  surfaceKeyForHref,
  tierTagPlan,
  tierTagTitle,
  comingSoonUnlockPlans,
} from "@/lib/surfaces";
import { PLAN_SHORT_LABELS, planList } from "@/lib/plans/plan-config";
import { useViewerPlan } from "@/components/viewer-plan";
import { NavPendingDot } from "@/components/layout/nav-pending-dot";
import { RadarNewText, RadarShimmerIcon } from "@/components/layout/radar-shimmer-icon";
import { SidebarAccount, SidebarAccountPlaceholder } from "@/components/layout/sidebar-account";
import { OrbitLogo } from "@/components/orbit-logo";
import { ThemeToggle } from "@/components/theme-toggle";
import type { Plan } from "@/lib/plan-limits";
import { SPRING_PILL } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useModKeyLabel } from "@/lib/use-mod-key";

/*
 * Two forms, one markup: the wide panel and the icon rail. The rail's styles are the base
 * ones and the wide ones sit under `sidebar-open:` (theme.css), which is on when the window
 * is wide enough AND the person has not closed the sidebar. Icons keep the same x in both
 * forms and labels stay in the flow, faded out and clipped by the panel, so the change is a
 * width easing and a fade with nothing jumping to a new place. A faded label is still read
 * out, which is what the rail needs.
 */

/** A label that is there in the wide form and faded out, still announced, on the rail. */
const LABEL = "whitespace-nowrap opacity-0 transition-opacity duration-base sidebar-open:opacity-100";

/** Nav destinations whose page leans on a lazy client chunk: warmed on hover or focus. */
const CHUNK_WARMERS: Record<string, (() => void) | undefined> = {
  "/capture": preloadCaptureFlow,
  // The recorder on /meetings is the same flow.
  "/meetings": preloadCaptureFlow,
  "/chat": preloadChatPanel,
};

function SidebarNavLink({
  item,
  pathname,
  hiddenFromUsers = false,
  soon,
  tiers,
  rail,
  iconOnly = false,
}: {
  item: AppNavItem;
  pathname: string;
  /** The plans that may open this page, when an operator limited it (`tierTags`). */
  tiers?: readonly Plan[];
  /** Pages currently marked coming soon (operator-controlled). */
  soon: ReadonlySet<string>;
  /**
   * Visible to this viewer but hidden from everyone else — only ever true for an operator,
   * who is exempt. Marked rather than dropped: the person who can undo a forgotten toggle
   * is the one person who cannot see its effect, so the nav has to tell them.
   */
  hiddenFromUsers?: boolean;
  /** The sidebar is showing as its icon rail, so the label moves into a tooltip. */
  rail: boolean;
  /** A square icon button in the bottom bar: never a visible label, in either form. */
  iconOnly?: boolean;
}) {
  const active = isNavActive(pathname, item.href);
  const Icon = item.icon;
  const { planConfig } = useViewerPlan();
  // Shown to operators too, who still reach the real page: the tag is how they know what
  // everyone else gets. "Hidden" outranks it, because a hidden page is not even announced.
  const comingSoon = !hiddenFromUsers && isHrefComingSoon(item.href, soon);
  // After both: an unreleased or hidden page's plan is beside the point until it opens.
  const tierPlan = !hiddenFromUsers && !comingSoon && tiers ? tierTagPlan(tiers) : null;
  // Hover or focus upgrades a link to a full prefetch, so the click that follows lands
  // without a skeleton (see `@/lib/intent-prefetch`). Not for the page already open. The
  // daily routes (`prefetchFull`) are NOT prefetched in full ahead of that here, unlike the
  // phone nav: a pointer always hovers before it clicks, so the intent prefetch is ready by
  // the click and fresh, where one taken at page load is usually old enough by then that
  // the page has to refresh itself on arrival (`FreshOnArrival`).
  const NavLink = active ? Link : IntentLink;
  // /capture's form and /chat's panel are lazy client chunks the route prefetch does not include.
  const warm = active ? undefined : CHUNK_WARMERS[item.href];
  const title = hiddenFromUsers
    ? `${item.label} — hidden from users`
    : comingSoon
      ? `${item.label} — coming soon · unlocks with ${planList(comingSoonUnlockPlans(surfaceKeyForHref(item.href) ?? "", planConfig))}`
      : tiers && tierPlan
        ? tierTagTitle(item.label, tiers)
        : item.label;
  const tipped = rail || iconOnly;
  return (
    // Always wrapped and switched with `disabled`, never mounted and unmounted: remounting
    // the link would drop focus and restart the active pill's slide.
    <Tooltip disabled={!tipped}>
      <TooltipTrigger
        render={
          <NavLink
            href={item.href}
            aria-current={active ? "page" : undefined}
            onPointerEnter={warm}
            onFocus={warm}
            // The tooltip says it where there is one; a native title would say it twice.
            title={tipped ? undefined : title}
            className={cn(
              "relative flex items-center text-sm",
              iconOnly
                ? "size-8 shrink-0 justify-center rounded-xl transition-colors"
                : // 21px puts the icon on the rail's centre line (the panel's content box is
                  // 70px: 72 less its border); the wide form's 12px sits to its left, and the
                  // padding eases between them with the panel's width.
                  "gap-2.5 rounded-xl py-2.5 pl-[1.3125rem] pr-2 [transition:color_var(--transition-duration-fast),padding_var(--transition-duration-slow)_var(--ease-house)] sidebar-open:px-3 sidebar-open:py-2",
              active
                ? "text-sidebar-accent-foreground"
                : // Hover darkens the label and nothing else. A hover background put a
                  // second bar on screen competing with the one that marks the active
                  // tab, which made the pill's slide read as a glitch rather than a move.
                  "text-muted-foreground hover:text-foreground"
            )}
          >
            {active && (
              <motion.span
                layoutId="app-nav-pill"
                className="absolute inset-0 rounded-xl bg-white/70 shadow-sm ring-1 ring-black/[0.04] dark:bg-white/10 dark:ring-white/10"
                transition={SPRING_PILL}
              />
            )}
            <RadarShimmerIcon icon={Icon} radar={item.href === "/radar"} className="relative z-10 h-4 w-4 shrink-0" />
            <span className={cn("relative z-10", iconOnly ? "sr-only" : LABEL)}>{item.label}</span>
            {item.href === "/radar" && <RadarNewText />}
            {hiddenFromUsers && (
              <span className="relative z-10 ml-auto hidden rounded-full border border-border/70 px-1.5 py-px text-3xs uppercase tracking-wide text-muted-foreground sidebar-open:inline">
                Hidden
              </span>
            )}
            {comingSoon && (
              <>
                <span className="relative z-10 ml-auto hidden rounded-full border border-warning/40 px-1.5 py-px text-3xs uppercase tracking-wide text-warning sidebar-open:inline">
                  Soon
                </span>
                {/* The icon rail has no room for a word, so the tag collapses to its colour. */}
                <span
                  aria-hidden
                  className="absolute top-1.5 right-2.5 z-10 size-1.5 rounded-full bg-warning sidebar-open:hidden"
                />
              </>
            )}
            {tierPlan && (
              <>
                <span
                  data-plan={tierPlan}
                  className="relative z-10 ml-auto hidden items-center gap-1 rounded-full border border-tier-border px-1.5 py-px text-3xs uppercase tracking-wide text-tier-accent sidebar-open:inline-flex"
                >
                  <Lock aria-hidden className="size-2.5" />
                  {PLAN_SHORT_LABELS[tierPlan]}
                </span>
                <span
                  aria-hidden
                  data-plan={tierPlan}
                  className="absolute top-1.5 right-2.5 z-10 size-1.5 rounded-full bg-tier-accent sidebar-open:hidden"
                />
              </>
            )}
            <NavPendingDot />
          </NavLink>
        }
      />
      <TooltipContent side={iconOnly && !rail ? "top" : "right"}>{title}</TooltipContent>
    </Tooltip>
  );
}

/** A labelled rule between sidebar groups; on the icon rail the label goes and the rule stays. */
function GroupDivider({ label }: { label: string }) {
  return (
    <div className="my-2 flex items-center gap-2 px-2 sidebar-open:px-3">
      <div className="h-px flex-1 bg-border/60" />
      <span className="hidden text-3xs font-medium uppercase tracking-wider text-muted-foreground-subtle sidebar-open:inline">
        {label}
      </span>
      <div className="hidden h-px flex-1 bg-border/60 sidebar-open:block" />
    </div>
  );
}

/** Closes the sidebar to its icon rail, or opens it again. */
function SidebarToggle({
  collapsed,
  onToggle,
  shortcut,
  className,
}: {
  collapsed: boolean;
  onToggle: () => void;
  shortcut: string;
  className?: string;
}) {
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const label = collapsed ? "Open sidebar" : "Close sidebar";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            // No aria-expanded: the name already says which way it goes, and the sidebar
            // is never gone, only narrower.
            aria-label={label}
            aria-controls="app-sidebar-panel"
            onClick={onToggle}
            className={cn("shrink-0 rounded-full text-muted-foreground hover:text-ink", className)}
          >
            <Icon className="size-4" />
          </Button>
        }
      />
      <TooltipContent side={collapsed ? "right" : "bottom"}>
        {label}
        <kbd className="ml-1.5 rounded border border-current/20 px-1 text-3xs opacity-80">{shortcut}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}

export function AppSidebar({
  pathname,
  clerkOn,
  demoMode,
  plan,
  hidden,
  hiddenForUsers,
  comingSoon,
  navOrder,
  tierTags,
  collapsed,
  rail,
  onToggle,
}: {
  pathname: string;
  clerkOn: boolean;
  demoMode: boolean;
  plan: Plan;
  /** Surfaces hidden from this viewer. Empty for an exempt operator. */
  hidden: ReadonlySet<string>;
  /** Surfaces hidden from ordinary users, whether or not this viewer is exempt. */
  hiddenForUsers: ReadonlySet<string>;
  /** Pages marked coming soon, whether or not this viewer is previewing them. */
  comingSoon: ReadonlySet<string>;
  /** Operator-chosen order, as surface keys. */
  navOrder: readonly string[];
  /** Tier-limited pages → the plans that may open them. */
  tierTags: Readonly<Record<string, Plan[]>>;
  /** The person closed the sidebar to its icon rail. */
  collapsed: boolean;
  /**
   * The rail is what is on screen: closed, or a window too narrow for the wide form. Known
   * only after hydration, so it gates nothing but tooltips; the layout is CSS.
   */
  rail: boolean;
  onToggle: () => void;
}) {
  // One ordered list, then split: a page marked coming soon always drops below the divider,
  // whatever group the code declared it in, and keeps its place in the operator's order
  // within that group.
  // /capture is left out: the primary button above the list is its door.
  const ordered = orderNavItems([...APP_NAV_CORE, ...APP_NAV_EXTRAS], navOrder).filter(
    (item) => item.href !== "/capture" && !isHrefHidden(item.href, hidden)
  );
  const isSoon = (item: AppNavItem) => isHrefComingSoon(item.href, comingSoon);
  const isSpecial = (item: AppNavItem) => APP_NAV_SPECIAL_HREFS.includes(item.href);
  const special = ordered.filter((item) => !isSoon(item) && isSpecial(item));
  const core = ordered.filter((item) => !isSoon(item) && !isSpecial(item));
  const extras = ordered.filter(isSoon);
  const captureHidden = hidden.has("page.capture");
  const mod = useModKeyLabel();
  const shortcut = mod === "⌘" ? "⌘K" : "Ctrl K";
  const toggleShortcut = mod === "⌘" ? "⌘B" : "Ctrl B";
  const tagged = (item: AppNavItem) => {
    const key = surfaceKeyForHref(item.href);
    return key !== null && hiddenForUsers.has(key);
  };
  const tiersOf = (item: AppNavItem) => {
    const key = surfaceKeyForHref(item.href);
    return key === null ? undefined : tierTags[key];
  };
  const openPalette = () => window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));

  return (
    // The desktop banner: logo, the main action and the navigation. Not <aside> (it is not
    // complementary content, and a second complementary landmark clashed with pages that
    // have their own). Only one banner exists at a time: the phone header is display:none
    // from md, where this appears.
    <header
      id="app-sidebar-panel"
      className="liquid-glass flex h-full w-[4.5rem] flex-col text-sidebar-foreground sidebar-open:w-60"
    >
      {/* 19px of padding centres the 32px logo in the rail's 70px content box and is the wide
          form's inset too, so the logo does not move inside the panel when the sidebar closes. */}
      <div className="flex items-center justify-between gap-2 px-[1.1875rem] pb-3 pt-5">
        <Link href="/" className="flex min-w-0 items-center gap-2.5" title="Back to landing page">
          <span data-app-logo className="inline-flex shrink-0">
            <OrbitLogo size="md" plan={plan} />
          </span>
          <div className={LABEL}>
            <p className="font-[family-name:var(--font-display)] text-lg leading-none tracking-tight text-sidebar-primary">
              Orbit
            </p>
            <p className="mt-0.5 text-2xs text-muted-foreground">Network tracker</p>
          </div>
        </Link>
        <SidebarToggle
          collapsed={collapsed}
          onToggle={onToggle}
          shortcut={toggleShortcut}
          className="hidden sidebar-open:inline-flex"
        />
      </div>
      {/* The way back from the rail. Only when the person closed it: a window too narrow
          for the wide form has nothing to open into. */}
      {collapsed && (
        <div className="hidden justify-center pb-3 lg:flex">
          <SidebarToggle collapsed onToggle={onToggle} shortcut={toggleShortcut} />
        </div>
      )}

      {/* The palette's visible door. A 40px circle on the rail, a full-width field when
          open: the same button, with its words clipped rather than removed. */}
      <div className="px-[0.9375rem] pb-2 transition-[padding] duration-slow ease-house sidebar-open:px-3">
        <Tooltip disabled={!rail}>
          <TooltipTrigger
            render={
              <button
                type="button"
                // Named by its own text ("Search ⌘K"), which stays in the tree on the rail.
                // An aria-label that words it differently fails label-content-name-mismatch.
                onClick={openPalette}
                className="flex h-10 w-full items-center gap-2 overflow-hidden rounded-full border border-border/70 bg-white/50 pl-[0.6875rem] pr-2 text-sm text-muted-foreground outline-none transition-colors hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-white/[0.06] sidebar-open:h-9"
              >
                <Search className="size-4 shrink-0" />
                <span className={LABEL}>Search</span>{" "}
                <kbd className={cn(LABEL, "ml-auto rounded-md border border-border/70 px-1.5 py-px font-sans text-2xs")}>
                  {shortcut}
                </kbd>
              </button>
            }
          />
          <TooltipContent side="right">
            Search
            <kbd className="ml-1.5 rounded border border-current/20 px-1 text-3xs opacity-80">{shortcut}</kbd>
          </TooltipContent>
        </Tooltip>
      </div>

      {/* Not part of the nav array, so filtering that list would leave this shortcut as a
          live door into a hidden page. */}
      {!captureHidden && (
        <div className="px-[0.9375rem] pb-3 transition-[padding] duration-slow ease-house sidebar-open:px-3">
          {/* The only door into /capture here (the nav list skips it): hover or focus fetches the whole route and the
              form's code, so the click lands with neither a skeleton nor a chunk wait. */}
          <Tooltip disabled={!rail}>
            <TooltipTrigger
              render={
                <IntentLink
                  href="/capture"
                  onPointerEnter={preloadCaptureFlow}
                  onFocus={preloadCaptureFlow}
                  title={rail ? undefined : "Capture"}
                  className={cn(
                    buttonVariants({ size: "icon" }),
                    "flex h-10 w-full justify-start gap-2 overflow-hidden pl-[0.6875rem] pr-3 sidebar-open:h-9",
                    "bg-primary text-primary-foreground shadow-sm hover:bg-primary/90"
                  )}
                >
                  <Sparkles className="h-4 w-4" />
                  <span className={LABEL}>Capture</span>
                </IntentLink>
              }
            />
            <TooltipContent side="right">Capture</TooltipContent>
          </Tooltip>
        </div>
      )}

      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
        {/* Only the page list scrolls; the bottom bar stays pinned below it, so a short window
            never clips it. `-mt-1 pt-1` leaves room for the active pill's ring at the top, and
            the last 12px fade out, over padding, so a long list dissolves into the bar. */}
        <div className="relative -mt-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain px-1.5 pb-3 pt-1 transition-[padding] duration-slow ease-house [mask-image:linear-gradient(to_bottom,black_calc(100%_-_0.75rem),transparent)] [scrollbar-width:thin] sidebar-open:px-2">
          {core.map((item) => (
            <SidebarNavLink
              soon={comingSoon}
              key={item.href}
              item={item}
              pathname={pathname}
              hiddenFromUsers={tagged(item)}
              tiers={tiersOf(item)}
              rail={rail}
            />
          ))}

          {/* A divider labels the group below it, so it goes when the group does. */}
          {special.length > 0 && (
            <>
              <GroupDivider label="Special features" />
              {special.map((item) => (
                <SidebarNavLink
                  soon={comingSoon}
                  key={item.href}
                  item={item}
                  pathname={pathname}
                  hiddenFromUsers={tagged(item)}
                  tiers={tiersOf(item)}
                  rail={rail}
                />
              ))}
            </>
          )}

          {extras.length > 0 && <GroupDivider label="Coming soon" />}

          {extras.map((item) => (
            <SidebarNavLink
              soon={comingSoon}
              key={item.href}
              item={item}
              pathname={pathname}
              hiddenFromUsers={tagged(item)}
              tiers={tiersOf(item)}
              rail={rail}
            />
          ))}
        </div>

        {/* The bottom bar: who is signed in (and their menu), then Settings and the theme.
            One row when open; on the rail the icons stack above the photo, which stays put. */}
        <div className="mx-[0.6875rem] mb-3 flex shrink-0 flex-col-reverse gap-1 rounded-2xl bg-white/55 p-1.5 ring-1 ring-black/[0.05] dark:bg-white/[0.06] dark:ring-white/10 sidebar-open:flex-row sidebar-open:items-center">
          {clerkOn ? (
            <SidebarAccount plan={plan} />
          ) : (
            <SidebarAccountPlaceholder
              name={demoMode ? "Demo account" : "Signed out"}
              detail={demoMode ? "Demo mode" : "Sign in required"}
            />
          )}
          <div className="flex shrink-0 flex-col items-center gap-1 sidebar-open:flex-row sidebar-open:gap-0.5">
            <SidebarNavLink soon={comingSoon} item={APP_NAV_SETTINGS} pathname={pathname} rail={rail} iconOnly />
            <ThemeToggle className="border-transparent bg-transparent shadow-none dark:border-transparent dark:bg-transparent" />
          </div>
        </div>
      </nav>
    </header>
  );
}
