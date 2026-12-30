/**
 * Whether the chat history rail is open — a per-browser preference, kept across visits.
 *
 * Shared by the panel and by its loading placeholder, so the placeholder holds the same space
 * the rail will: a sidebar that appears (or vanishes) the moment the panel finishes loading
 * reads as it having been closed and reopened.
 */
/**
 * The rail's two widths. Here, not in the rail component, because the loading placeholder
 * needs them and is rendered by page skeletons far outside chat: importing them from the
 * component pulled the whole rail into those pages' bundles.
 * Open is wide enough for a title to wrap to two lines; closed is room for one icon button.
 */
export const RAIL_OPEN_WIDTH = 252;
export const RAIL_CLOSED_WIDTH = 56;

/**
 * The page's box and the white panel's, shared by the page and its loading placeholder so the
 * load doesn't jump. On a phone the panel runs edge to edge (`-mx-4` undoes the shell's gutter)
 * and down behind the floating nav; its bottom padding is what clears the raised Capture button,
 * safe area included. Measured at 375x812: page top 89px, Capture top 720px.
 *
 * Under 500px tall (a landscape phone, 200% zoom) the shell scrolls instead of fitting the
 * viewport (app-shell.tsx), and a viewport-relative height left the thread 0px tall.
 */
export const CHAT_PAGE_FRAME =
  "flex h-[calc(100dvh-5.5625rem)] min-h-0 flex-col gap-4.5 max-md:-mx-4 md:h-[calc(100dvh-4rem)] [@media(max-height:500px)]:h-[30rem]";
export const CHAT_PANEL_FRAME =
  "panel flex min-h-0 w-full flex-1 flex-row overflow-hidden pb-[calc(5.8125rem+env(safe-area-inset-bottom))] shadow-md max-md:rounded-t-3xl max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 md:pb-0 [@media(max-height:500px)]:pb-0";

export const RAIL_OPEN_KEY = "orbit:chat-rail-open";

/** Open unless the person closed it: a first visit, or storage that cannot be read, gets the rail. */
export function readRailOpen(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(RAIL_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeRailOpen(open: boolean) {
  try {
    window.localStorage.setItem(RAIL_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Private mode or blocked storage: the toggle still works, it just is not remembered.
  }
}
