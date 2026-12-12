// When the learner's control bar is the compact one (the owner's approved mock of 11 Dec,
// player-controls.html, option B, P7 a's look: the times under the seek bar, no volume and no
// picture in picture, the menus right on their buttons, and the quality button reading just
// "Auto"): decided by the player's own width, which the container reads from its frame
// (watchPlayerWidth, player-effects.ts), never by the window's. The board's review of step 2 found
// that the window's sm breakpoint (640 px), at which the bar switched in CSS before, left the wide
// row to players far narrower than it: the learn page gives the player the window less about 322
// px from md (768 px) on, with the sidebar open, and less about 686 px from xl (1280 px), with the
// course contents beside it. With the quality button the wide row overflowed iPads held upright,
// phones held sideways and laptops zoomed in, past the frame's clipped edge, where full screen and
// picture in picture could no longer be reached.
// The verify of that fix found the number in the wrong units. The row's boxes are sized in rem and
// its words are 13 px, which the app's Larger text makes 0.875 rem (globals.css), so what the row
// needs follows the root's font size: Larger text's 118.75%, or a browser's own default. From the
// bar's classes (bar-view.tsx, bar-look.ts, bar-sliders.tsx, menu-parts.tsx), at its longest, a
// lecture past the hour at 1.25x on "Auto (1080p)" with captions and picture in picture, the row
// takes 25.875 rem: the bar's sides, 0.625 rem each; ten gaps of 0.125 rem; play, back and forward,
// 2.25 rem each; mute, 2.25 rem, and the volume, 4.125 rem with its margins; the sides of the clock,
// the speed and the quality, 1 rem each; at least 0.5 rem of room; and captions, picture in picture
// and full screen, 2.25 rem each. Its words take about 217 px more at 13 px in Inter, the app's
// font: the clock "1:23:45 / 1:30:00" about 102, "1.25x" about 34 and "Auto (1080p)" about 81. That
// is about 631 px at a 16 px root, and about 769 px under Larger text, a 19 px root, where the words
// are 16.6 px and the whole row follows the root, 40.5 rem. (Under the hour at 1x, with the speed at
// its least, 2.25 rem, about 595 and 721 px.) So the wide bar needs 41 rem of the player, 656 px at a
// 16 px root, which keeps P2's 1366 x 768 laptop, whose player is 663 px wide beside a classic
// scrollbar, on the wide bar, and leaves about 10 px for the font's rendering under Larger text; and
// at least 640 px, for roots under about 14.4 px, where the 13 px words don't shrink with the root.
// In full screen the bar's sides are 1.25 rem each (px-5), 1.25 rem more in all, so there it needs
// 42.25 rem and at least 660 px. A university's own font can be wider than Inter: the browser check
// settles the numbers. Nothing here touches the page.

/** The narrowest player the wide bar fits in, in the page: 41 rem of the root's font size, and at least 640 CSS px. */
export const WIDE_BAR_MIN = Object.freeze({ px: 640, rem: 41 });

/** What the full-screen bar's sides take beyond the page bar's (bar-view.tsx: px-5 against px-2.5): 1.25 rem, 20 px at a 16 px root. */
export const FULL_SCREEN_SIDES = Object.freeze({ px: 20, rem: 1.25 });

/** CSS's default root font size, which stands in for one that isn't a size. */
const DEFAULT_ROOT_PX = 16;

const NO_SIDES = Object.freeze({ px: 0, rem: 0 });

/**
 * The narrowest player, in CSS pixels, the wide bar fits in, at the root's font size given in CSS
 * pixels, in the page or in full screen. A root size that isn't one, 0, below 0 or not a finite
 * number, counts as 16 px.
 */
export function wideBarMinWidth(rootPx: number, fullScreen: boolean): number {
  const root = Number.isFinite(rootPx) && rootPx > 0 ? rootPx : DEFAULT_ROOT_PX;
  const sides = fullScreen ? FULL_SCREEN_SIDES : NO_SIDES;
  return Math.max(WIDE_BAR_MIN.px + sides.px, (WIDE_BAR_MIN.rem + sides.rem) * root);
}

/**
 * Whether the bar in a player of the width given, in CSS pixels, is the compact one, at the root's
 * font size given and in the page or in full screen; or null for a width that isn't one: 0, as a
 * frame hidden with display: none reads, below 0, or not a finite number.
 */
export function compactBar(width: number, rootPx: number, fullScreen: boolean): boolean | null {
  if (!Number.isFinite(width) || width <= 0) return null;
  return width < wideBarMinWidth(rootPx, fullScreen);
}
