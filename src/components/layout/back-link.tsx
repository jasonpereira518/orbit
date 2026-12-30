"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * The "Contacts" link (with its arrow) on a page opened from a list, going back the way the
 * browser's own Back button does. Every detail page's way back is this one link
 * (docs/brand.md, "Page frame"), usually through PageHeader's `back`.
 *
 * A hard link to the list drops the search and filters someone narrowed it with, and opens
 * it at the top. So when the list is the entry right behind this page, a click is
 * `router.back()`: the list's query string returns and `scroll-restore.ts` puts the scroll
 * back. When it is not (a profile opened by URL, from the dashboard, from another profile),
 * this is an ordinary link to the list as it was last left, or to the plain list if it has
 * not been opened in this tab.
 *
 * `pricing/back-control.tsx` is the public site's version of the same idea. It is tied to
 * the page-transition provider there, which the signed-in app does not load.
 */

const storageKey = (listPath: string) => `orbit:back:${listPath}`;

/**
 * `href` when it is the list itself, with or without a query; never any other address.
 * `notListParam` names a query param that turns the list's own path into a detail view
 * (Knowledge's `?p=`), so an address carrying it is not the list.
 */
function asListHref(href: string | null | undefined, listPath: string, notListParam?: string) {
  if (!(href === listPath || href?.startsWith(`${listPath}?`))) return null;
  if (notListParam && new URLSearchParams(href.split("?")[1] ?? "").has(notListParam)) return null;
  return href;
}

// The Navigation API is in every current browser, but not yet in TypeScript's DOM types.
type NavigationHistory = {
  currentEntry: { index: number } | null;
  entries(): { url: string | null }[];
};

/**
 * The list's address when it is the history entry right behind this one, else null.
 * A browser without the Navigation API answers null, and the link falls back to the
 * remembered address: the filters still return, the scroll position does not.
 */
function previousListHref(listPath: string, notListParam?: string) {
  const history = (window as unknown as { navigation?: NavigationHistory }).navigation;
  const index = history?.currentEntry?.index ?? 0;
  const previous = index > 0 ? history?.entries()[index - 1]?.url : null;
  if (!previous) return null;
  const url = new URL(previous);
  return asListHref(url.pathname + url.search, listPath, notListParam);
}

function rememberedListHref(listPath: string, notListParam?: string) {
  try {
    return asListHref(window.sessionStorage.getItem(storageKey(listPath)), listPath, notListParam);
  } catch {
    return null; // storage is blocked: the plain list is still a fine place to land
  }
}

/** Rendered by a list page so {@link BackLink} can return to it as it was last left. */
export function RememberBackHref() {
  const pathname = usePathname();
  // Null outside the app router: a static header that renders this is also rendered by smokes.
  const search = useSearchParams()?.toString() ?? "";
  useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey(pathname), search ? `${pathname}?${search}` : pathname);
    } catch {
      // Storage is blocked. Back still works through history.
    }
  }, [pathname, search]);
  return null;
}

const neverChanges = () => () => {};

export function BackLink({
  fallbackHref,
  label,
  filteredLabel = label,
  viewParams = [],
  notListParam,
  className,
}: {
  /** The list's own path, e.g. `/contacts`. */
  fallbackHref: string;
  label: ReactNode;
  /** Shown instead of `label` when the list being returned to was searched or filtered. */
  filteredLabel?: ReactNode;
  /** Query params that arrange the list without narrowing it (a sort, a jump-to letter). */
  viewParams?: readonly string[];
  /** A query param that marks a detail view on the list's own path (Knowledge's `p`). */
  notListParam?: string;
  className?: string;
}) {
  const router = useRouter();
  // The server cannot see history or storage, so it draws the plain list; the real target
  // arrives with hydration, with no mismatch.
  const href = useSyncExternalStore(
    neverChanges,
    () =>
      previousListHref(fallbackHref, notListParam) ??
      rememberedListHref(fallbackHref, notListParam) ??
      fallbackHref,
    () => fallbackHref
  );
  const filtered = [...new URLSearchParams(href.split("?")[1] ?? "").keys()].some(
    (key) => !viewParams.includes(key)
  );

  return (
    <Link
      href={href}
      className={cn(
        "inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground",
        className
      )}
      onClick={(e) => {
        // A modified click opens a tab, which has no history to go back through. History
        // is read now, not at render: the page may have pushed entries of its own since.
        const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
        if (!plain || !previousListHref(fallbackHref, notListParam)) return;
        e.preventDefault();
        router.back();
      }}
    >
      <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
      {filtered ? filteredLabel : label}
    </Link>
  );
}
