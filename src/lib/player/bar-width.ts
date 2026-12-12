// Which of the learner's control bar's three looks a player gets, and whether the phone bar's buttons
// wrap onto a second row (board row FBQ-MID: the owner's approved mock of 11 Dec,
// od-mocks-fbqmid-1211, approved with every default, Q1 to Q6). P2's wide bar, with picture in picture
// and the quality button saying what Auto plays, "Auto (720p)"; M1's middle bar, P2's row without
// picture in picture (Q1), its quality button reading just "Auto" or the size picked (Q3); and P7 a's
// phone bar, with the times under the seek bar and no volume or picture in picture. Decided by the
// player's own width, which the container reads from its frame (watchPlayerWidth, player-effects.ts),
// never by the window's, with the root's font size, whether the app's Larger text is on, and whether
// the frame is in full screen. The board's review of option B's step 2 found that the window's sm
// breakpoint (640 px) left the wide row to players far narrower than it, past the frame's clipped
// edge, where full screen could no longer be reached. The verify of that fix found the number in the
// wrong units: the rows' boxes are rem and their words 13 px, which Larger text makes 0.875 rem
// (globals.css), so what a row needs follows the root's font size. A browser's own bigger default
// grows the root but leaves the words at 13 px, so Larger text is read on its own.
// What each row needs, from the bar's classes (bar-view.tsx, bar-look.ts, bar-sliders.tsx,
// menu-parts.tsx), at its longest: a lecture past the hour at 0.75x, the longest speed, with captions,
// on "Auto (1080p)" on the wide bar and with 1080p picked on the others. The words are measured from
// Inter's own glyph widths at 13 px, with its tabular figures for the time (the mock's W notes): the
// clock "1:23:45 / 1:30:00" about 110 px, "0.75x" about 35.6, "1080p" about 38.4 and "Auto (1080p)"
// about 81. The bar's sides are 0.625 rem each in the page (px-2.5), and 1.25 rem each in full screen.
// - The wide row: the sides; ten gaps of 0.125 rem; play, back and forward, 2.25 rem each; mute, 2.25
//   rem, and the volume, 4.125 rem with its margins; the clock's sides, 1 rem; at least 0.5 rem of
//   room; captions, 2.25 rem; the speed's and the quality's sides, 1 rem each; picture in picture and
//   full screen, 2.25 rem each. 25.875 rem and about 226.6 px of words: 641 px at a 16 px root, and
//   about 781 px under Larger text, a 19 px root, where the words are 16.6 px. The wide bar keeps the
//   verify's start, 41 rem and at least 640 px, for roots under about 15.6 px, where the 13 px words
//   don't shrink with the root: 656 px at a 16 px root, 15 px to spare, 779 px under Larger text and
//   820 px at a 20 px default; in full screen 42.25 rem and at least 660 px. Under Larger text nothing
//   is to spare: at its longest the row runs about 2 px into the bar's right side, about 12 px there,
//   and nothing is cut. The owner kept the number (Q2's default).
// - The middle row (M1): the wide row without picture in picture and its gap, with "1080p" in place
//   of "Auto (1080p)": 23.5 rem and about 184 px of words, 560 px at a 16 px root. The middle bar
//   starts 0.5 rem past it (Q2): 568 px at a 16 px root, about 691 px under Larger text, 664 px at a
//   20 px default, and in full screen 1.25 rem later, 588 px at a 16 px root.
// - The phone row (P7 a): the sides; seven gaps; play, back and forward; the room; captions; the
//   speed's and the quality's sides; full screen: 15.875 rem and about 74 px of words, 328 px at a 16
//   px root. It may run into the bar's right side, as it does on a 360 px phone today; past that the
//   frame would cut the full-screen button off, so there its buttons wrap (M5 c, Q6 c): captions, the
//   speed, the quality and full screen go to a second row, which needs 204 px at a 16 px root and about
//   249 px under Larger text. That is below 318 px of player at a 16 px root (a 320 px window), about
//   384 px under Larger text (phones narrower than 425 px) and 379 px at a 20 px default; in full
//   screen, whose right side is 1.25 rem, 0.625 rem later, 328 px at a 16 px root.
// iPads held upright with the sidebar open (488 to 512 px) keep the phone bar: there is no fourth look
// (Q4). A university's own font can be wider than Inter: of the theme's fonts Montserrat and Lora run a
// little wider, still within the middle bar's 568 px and the wide bar's 656 (Q5); the browser check
// settles the numbers. Nothing here touches the page.

/** The bar's three looks: P2's wide bar, M1's middle bar and P7 a's phone bar. */
export type BarLook = "wide" | "middle" | "phone";

/** A player's look, and whether the phone bar's buttons wrap onto a second row (M5 c): only the phone bar's do. */
export type BarLayout = { readonly look: BarLook; readonly wrap: boolean };

/** What the rules read of the page with each width (watchPlayerWidth). */
export type BarPage = {
  /** The root element's font size in CSS px, which the bar's rem sizes follow; one that isn't a size counts as 16 px. */
  readonly rootPx: number;
  /** Whether the app's Larger text is on, which makes the bar's 13 px words 0.875 rem. */
  readonly largerText: boolean;
  /** Whether the frame is the element in full screen, where the bar's sides are px-5, not px-2.5. */
  readonly fullScreen: boolean;
};

/** The controls some looks leave out of the row: Mute, the volume slider and picture in picture. */
export type LookControl = "mute" | "volume" | "pictureInPicture";

/** The narrowest player the wide bar fits in, in the page: 41 rem of the root's font size, and at least 640 CSS px. */
export const WIDE_BAR_MIN = Object.freeze({ px: 640, rem: 41 });

/** What the full-screen bar's sides take beyond the page bar's (bar-view.tsx: px-5 against px-2.5): 1.25 rem, 20 px at a 16 px root. */
export const FULL_SCREEN_SIDES = Object.freeze({ px: 20, rem: 1.25 });

/** The middle row at its longest (M1): its boxes in rem, the bar's sides included, and its words in CSS px at 13 px. */
export const MIDDLE_ROW = Object.freeze({ rem: 23.5, words: 184 });

/** The phone row at its longest (P7 a), on one line: its boxes in rem, the bar's sides included, and its words in CSS px at 13 px. */
export const PHONE_ROW = Object.freeze({ rem: 15.875, words: 74 });

/** CSS's default root font size, which stands in for one that isn't a size. */
const DEFAULT_ROOT_PX = 16;
// The bar's words: 13 px, which the app's Larger text makes 0.875 rem (globals.css).
const WORDS_PX = 13;
const LARGER_WORDS_REM = 0.875;
// What the middle bar keeps clear past its longest row (Q2).
const MIDDLE_SPARE_REM = 0.5;
// The bar's right side, which the phone row may run into before the frame cuts it: px-2.5 in the page, px-5 in full screen.
const RIGHT_SIDE_REM = Object.freeze({ page: 0.625, fullScreen: 1.25 });

const NO_SIDES = Object.freeze({ px: 0, rem: 0 });

// One frozen answer for each look, so the same news is the very same object.
const WIDE: BarLayout = Object.freeze({ look: "wide", wrap: false });
const MIDDLE: BarLayout = Object.freeze({ look: "middle", wrap: false });
const PHONE: BarLayout = Object.freeze({ look: "phone", wrap: false });
const PHONE_WRAPPED: BarLayout = Object.freeze({ look: "phone", wrap: true });

// The controls each look draws of those some looks leave out (Q1, M1, P7 a); every look draws the rest.
const DRAWN: Readonly<Record<BarLook, readonly LookControl[]>> = Object.freeze({
  wide: Object.freeze(["mute", "volume", "pictureInPicture"] as const),
  middle: Object.freeze(["mute", "volume"] as const),
  phone: Object.freeze([] as const),
});

/** The root's font size in CSS px, or CSS's default 16 px for one that isn't a size: 0, below 0 or not a finite number. */
const rootOf = (rootPx: number): number => (Number.isFinite(rootPx) && rootPx > 0 ? rootPx : DEFAULT_ROOT_PX);

/** How much wider the bar's words are than at 13 px: 0.875 rem under Larger text; a browser's own default leaves them at 13 px. */
const wordScale = (root: number, largerText: boolean): number => (largerText ? (LARGER_WORDS_REM * root) / WORDS_PX : 1);

/**
 * The narrowest player, in CSS pixels, the wide bar fits in, at the root's font size given in CSS
 * pixels, in the page or in full screen. A root size that isn't one, 0, below 0 or not a finite
 * number, counts as 16 px.
 */
export function wideBarMinWidth(rootPx: number, fullScreen: boolean): number {
  const root = rootOf(rootPx);
  const sides = fullScreen ? FULL_SCREEN_SIDES : NO_SIDES;
  return Math.max(WIDE_BAR_MIN.px + sides.px, (WIDE_BAR_MIN.rem + sides.rem) * root);
}

/** The narrowest player, in CSS pixels, the middle bar fits in: its longest row at the bar's own text size, and 0.5 rem to spare (Q2). */
export function middleBarMinWidth({ rootPx, largerText, fullScreen }: BarPage): number {
  const root = rootOf(rootPx);
  const sides = fullScreen ? FULL_SCREEN_SIDES.rem : 0;
  return (MIDDLE_ROW.rem + MIDDLE_SPARE_REM + sides) * root + MIDDLE_ROW.words * wordScale(root, largerText);
}

/**
 * The player's width, in CSS pixels, below which the phone row at its longest would be cut, so its
 * buttons wrap onto a second row (M5 c): the row less the bar's right side, which it may run into.
 */
export function phoneWrapWidth({ rootPx, largerText, fullScreen }: BarPage): number {
  const root = rootOf(rootPx);
  const rem = fullScreen ? PHONE_ROW.rem + FULL_SCREEN_SIDES.rem - RIGHT_SIDE_REM.fullScreen : PHONE_ROW.rem - RIGHT_SIDE_REM.page;
  return rem * root + PHONE_ROW.words * wordScale(root, largerText);
}

/**
 * The look the bar takes in a player of the width given, in CSS pixels, with the page as it reads
 * now, and whether the phone bar's buttons wrap; or null for a width that isn't one: 0, as a frame
 * hidden with display: none reads, below 0, or not a finite number. The same look is the very same
 * frozen object.
 */
export function barLayout(width: number, page: BarPage): BarLayout | null {
  if (!Number.isFinite(width) || width <= 0) return null;
  if (width >= wideBarMinWidth(page.rootPx, page.fullScreen)) return WIDE;
  if (width >= middleBarMinWidth(page)) return MIDDLE;
  return width < phoneWrapWidth(page) ? PHONE_WRAPPED : PHONE;
}

/** Whether a look draws a control some looks leave out: Mute and the volume on the wide and middle bars, picture in picture on the wide bar alone. */
export const lookDraws = (look: BarLook, control: LookControl): boolean => DRAWN[look].includes(control);

/** The controls a change of look takes away from the row, in its order: none as the bar widens or keeps its look (D16, noteLook). */
export const controlsLeaving = (from: BarLook, to: BarLook): readonly LookControl[] => DRAWN[from].filter((control) => !lookDraws(to, control));
