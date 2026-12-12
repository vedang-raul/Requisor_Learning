// The learn page's layout around the lecture player, as the width tests read it (bar-width.test.ts
// and bar-layout.test.ts): the player box's width in a window of a given width. Moved here from
// bar-width.test.ts, unchanged, for board row FBQ-MID, so both files lay the page out alike.

export const SIDEBAR_OPEN = 256;
export const SIDEBAR_COLLAPSED = 76;
/** Windows' classic scrollbar, which takes its width from the page; macOS, iOS and Android draw theirs over it. */
export const SCROLLBAR = 17;
/** The root's font size: the browser's default, and under the app's Larger text, 118.75% of it (globals.css). */
export const ROOT = 16;
export const LARGER_TEXT = 19;

export type Layout = { readonly sidebar?: number; readonly scrollbar?: number; readonly root?: number };

/**
 * The player box's width in a window of the width given, as the learn page lays it out: main
 * (app-shell.tsx) 1 rem in from each side below md (768 px) and 2 rem from it, at most 80 rem wide
 * (max-w-7xl); from md the sidebar beside it (sidebar.tsx: 256 px open, the default, and 76 px
 * collapsed); from xl (1280 px) the course contents beside the video (learn/page.tsx: 340 px, with
 * a 1.5 rem gap); and the frame's 1 px border at each side (uploaded-video.tsx). The breakpoints read
 * the window's width in px, whatever the root's font size, and the layout the page's, which a
 * classic scrollbar takes its width from.
 */
export function playerWidthIn(window: number, { sidebar = SIDEBAR_OPEN, scrollbar = 0, root = ROOT }: Layout = {}): number {
  const page = window - scrollbar;
  if (window < 768) return page - 2 * root - 2;
  const main = Math.min(page - sidebar, 80 * root) - 2 * 2 * root;
  return (window >= 1280 ? main - 340 - 1.5 * root : main) - 2;
}
