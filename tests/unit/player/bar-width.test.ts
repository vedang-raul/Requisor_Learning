// When the learner's control bar is the compact one (the owner's approved mock of 11 Dec,
// player-controls.html, option B: P7 a's look, with the times under the seek bar and no volume or
// picture in picture), decided by the player's own width, which the container reads from its frame
// (watchPlayerWidth), never by the window's. The board's review of step 2 found that the wide row,
// wider by the quality button and with nothing in it that can shrink, ran past the frame's clipped
// edge in players the window's sm breakpoint (640 px) left wide: iPads held upright, phones held
// sideways, laptops zoomed in. There full screen and picture in picture could not be reached. Each
// width below is the player box's, as the learn page lays it out (playerWidthIn), for a case the
// review named or a frame of the mock draws. The verify of that fix found the number in the wrong
// units: the row's boxes are sized in rem and its words are 13 px, which the app's Larger text makes
// 0.875 rem, so what the row needs follows the root's font size; and the full-screen bar's sides
// are wider than the page bar's.
import { compactBar, FULL_SCREEN_SIDES, WIDE_BAR_MIN, wideBarMinWidth } from "@/lib/player/bar-width";

const SIDEBAR_OPEN = 256;
const SIDEBAR_COLLAPSED = 76;
/** Windows' classic scrollbar, which takes its width from the page; macOS, iOS and Android draw theirs over it. */
const SCROLLBAR = 17;
/** The root's font size: the browser's default, and under the app's Larger text, 118.75% of it (globals.css). */
const ROOT = 16;
const LARGER_TEXT = 19;

type Layout = { readonly sidebar?: number; readonly scrollbar?: number; readonly root?: number };

/**
 * The player box's width in a window of the width given, as the learn page lays it out: main
 * (app-shell.tsx) 1 rem in from each side below md (768 px) and 2 rem from it, at most 80 rem wide
 * (max-w-7xl); from md the sidebar beside it (sidebar.tsx: 256 px open, the default, and 76 px
 * collapsed); from xl (1280 px) the course contents beside the video (learn/page.tsx: 340 px, with
 * a 1.5 rem gap); and the frame's 1 px border at each side (uploaded-video.tsx). The breakpoints read
 * the window's width in px, whatever the root's font size, and the layout the page's, which a
 * classic scrollbar takes its width from.
 */
function playerWidthIn(window: number, { sidebar = SIDEBAR_OPEN, scrollbar = 0, root = ROOT }: Layout = {}): number {
  const page = window - scrollbar;
  if (window < 768) return page - 2 * root - 2;
  const main = Math.min(page - sidebar, 80 * root) - 2 * 2 * root;
  return (window >= 1280 ? main - 340 - 1.5 * root : main) - 2;
}

// The wide row at its longest, from the bar's classes (bar-view.tsx, bar-look.ts, bar-sliders.tsx,
// menu-parts.tsx): a lecture past the hour at 1.25x on "Auto (1080p)", with captions and picture in
// picture. Its boxes, sides, gaps and room are in rem; its words are 13 px, about 217 px in Inter
// (the clock "1:23:45 / 1:30:00" about 102, "1.25x" about 34 and "Auto (1080p)" about 81), and
// 0.875 rem under Larger text. In full screen the bar's sides are px-5, not px-2.5.
const ROW_REMS: ReadonlyArray<readonly [part: string, rems: number]> = [
  ["the bar's sides, px-2.5", 2 * 0.625],
  ["ten gaps between eleven parts, gap-0.5", 10 * 0.125],
  ["play, back and forward, w-9", 3 * 2.25],
  ["mute, w-9, and the volume, ml-0.5 w-14 mr-2", 2.25 + 0.125 + 3.5 + 0.5],
  ["the clock's sides, px-2", 2 * 0.5],
  ["the room between, min-w-2", 0.5],
  ["captions, w-9", 2.25],
  ["the speed's and the quality's sides, px-2", 2 * 2 * 0.5],
  ["picture in picture and full screen, w-9", 2 * 2.25],
];
const ROW_WORDS_AT_13PX = 102 + 34 + 81;

function longestRow(root: number, largerText: boolean, fullScreen: boolean): number {
  const rems = ROW_REMS.reduce((sum, [, part]) => sum + part, 0) + (fullScreen ? FULL_SCREEN_SIDES.rem : 0);
  return rems * root + ROW_WORDS_AT_13PX * (largerText ? (0.875 * root) / 13 : 1);
}

describe("the player's width, as the learn page lays it out", () => {
  // The arithmetic the cases below rest on, against the frames: P7's video is 358 px wide on a
  // 390 px phone, and P5's 852 px on a 1920 x 1080 screen, each with the frame's border.
  it("gives P7's phone a 356 px player and P5's screen an 850 px one; the review's iPads and laptops theirs", () => {
    expect([playerWidthIn(390), playerWidthIn(1920, { scrollbar: SCROLLBAR }), playerWidthIn(1920)]).toEqual([356, 850, 850]);
    expect([810, 820, 834, 878, 910].map((window) => playerWidthIn(window))).toEqual([488, 498, 512, 556, 588]);
    expect([playerWidthIn(1366), playerWidthIn(1366, { scrollbar: SCROLLBAR }), playerWidthIn(1280), playerWidthIn(1280, { scrollbar: SCROLLBAR })])
      .toEqual([680, 663, 594, 577]);
  });

  // The verify's numbers: main's sides and the grid's gap are rem, so Larger text narrows the player too.
  it("gives P2's laptop a 646.5 px player under Larger text, 663.5 px without a classic scrollbar, and 641 px at a 20 px default", () => {
    expect([
      playerWidthIn(1366, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), playerWidthIn(1366, { root: LARGER_TEXT }), playerWidthIn(1366, { scrollbar: SCROLLBAR, root: 20 }),
    ]).toEqual([646.5, 663.5, 641]);
  });
});

describe("the wide row's width, from the bar's classes", () => {
  it("is 25.875 rem and about 217 px of 13 px words at its longest: 631 px at a 16 px root, about 769 px under Larger text", () => {
    expect(ROW_REMS.reduce((sum, [, part]) => sum + part, 0)).toBe(25.875);
    expect(longestRow(ROOT, false, false)).toBe(631);
    expect(Math.round(longestRow(LARGER_TEXT, true, false))).toBe(769);
    expect([longestRow(ROOT, false, true), Math.round(longestRow(LARGER_TEXT, true, true))]).toEqual([651, 793]);
  });

  // The threshold must cover the row whatever the root, Larger text on or off, in the page and in
  // full screen: rem alone falls short at small roots, where the 13 px words don't shrink, and px
  // alone falls short at large ones, where the boxes and Larger text's words grow.
  it("is covered by wideBarMinWidth at every root from 8 to 32 px, with Larger text or without, in the page and in full screen", () => {
    const roots = Array.from({ length: 97 }, (_, index) => 8 + index / 4);
    const short = roots.flatMap((root) => [false, true].flatMap((largerText) => [false, true].flatMap((fullScreen) => {
      const needs = longestRow(root, largerText, fullScreen);
      return wideBarMinWidth(root, fullScreen) >= needs ? [] : [{ root, largerText, fullScreen, needs }];
    })));
    expect(short).toEqual([]);
  });

  // 40.5 rem would leave under half a pixel under Larger text for estimates of the words' widths.
  it("leaves room for the font's rendering: 25 px at a 16 px root, and about 10 px under Larger text", () => {
    expect(wideBarMinWidth(ROOT, false) - longestRow(ROOT, false, false)).toBe(25);
    expect(wideBarMinWidth(LARGER_TEXT, false) - longestRow(LARGER_TEXT, true, false)).toBeGreaterThan(9);
    expect(wideBarMinWidth(LARGER_TEXT, true) - longestRow(LARGER_TEXT, true, true)).toBeGreaterThan(9);
  });
});

describe("compactBar", () => {
  // Changed on purpose for the verify of the board's fix: compactBar takes the root's font size and
  // whether the player is in full screen, as the frame's watch reads them with each width. These
  // cases are at the browser's default 16 px root.
  const cases: ReadonlyArray<readonly [what: string, width: number, compact: boolean]> = [
    // P7 a: a phone held upright, as the window's breakpoint had it too.
    ["a phone held upright, 390 px", playerWidthIn(390), true],
    ["a small phone held upright, 360 px", playerWidthIn(360), true],
    // The review: from about 815 to 910 px the row with the quality button overflows where step
    // 1's fit, and step 1's own overflowed from 768 px on.
    ["an iPad held upright, 810 px", playerWidthIn(810), true],
    ["an iPad Air held upright, 820 px", playerWidthIn(820), true],
    ["an 11-inch iPad Pro held upright, 834 px", playerWidthIn(834), true],
    ["a 1536 px screen at 175% zoom, 878 px", playerWidthIn(878), true],
    ["a 910 px window", playerWidthIn(910), true],
    ["a 768 px window", playerWidthIn(768), true],
    // Phones held sideways are wider than md, so the sidebar shows beside the lesson.
    ["an iPhone 14 held sideways, 844 px", playerWidthIn(844), true],
    ["a Pixel 7 held sideways, 915 px", playerWidthIn(915), true],
    ["an iPhone 14 Plus held sideways, 926 px", playerWidthIn(926), true],
    ["an iPhone 15 Pro Max held sideways, 932 px", playerWidthIn(932), true],
    // From xl the course contents sit beside the video: a 1920 x 1080 laptop at 150% is 1280 px wide.
    ["a 1920 x 1080 laptop at 150%, with a classic scrollbar", playerWidthIn(1280, { scrollbar: SCROLLBAR }), true],
    ["a 1280 px window with no scrollbar to take room", playerWidthIn(1280), true],
    // Where the mock draws the wide bar.
    ["P2 and P4: a 1366 x 768 laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR }), false],
    ["P2 and P4: a 1366 x 768 laptop, with none", playerWidthIn(1366), false],
    ["P5: a 1920 x 1080 screen", playerWidthIn(1920, { scrollbar: SCROLLBAR }), false],
    ["P5's note: a 1920 x 1080 laptop at 125%, 1536 px", playerWidthIn(1536, { scrollbar: SCROLLBAR }), false],
    ["an iPad held sideways, 1024 px", playerWidthIn(1024), false],
    ["an 834 px window with the sidebar collapsed", playerWidthIn(834, { sidebar: SIDEBAR_COLLAPSED }), false],
  ];

  it.each(cases)("%s: a %p px player is compact: %p", (_what, width, compact) => {
    expect(compactBar(width, ROOT, false)).toBe(compact);
  });

  // The verify: with the root's font size grown, P2's own laptop overflowed the row by up to 63 px.
  const scaled: ReadonlyArray<readonly [what: string, width: number, root: number, fullScreen: boolean, compact: boolean]> = [
    ["Larger text on P2's 1366 x 768 laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), LARGER_TEXT, false, true],
    ["Larger text on P2's laptop, with none", playerWidthIn(1366, { root: LARGER_TEXT }), LARGER_TEXT, false, true],
    ["a browser's own 20 px default on P2's laptop", playerWidthIn(1366, { scrollbar: SCROLLBAR, root: 20 }), 20, false, true],
    ["Larger text on P5's 1920 x 1080 screen", playerWidthIn(1920, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), LARGER_TEXT, false, false],
    // P8: in full screen the player is the whole screen, and the bar's sides are 1.25 rem more.
    ["P8: a 1366 x 768 laptop in full screen", 1366, ROOT, true, false],
    ["an Android phone held sideways in full screen, 844 px", 844, ROOT, true, false],
    ["an Android phone held upright in full screen, 390 px", 390, ROOT, true, true],
    ["a 360 x 640 Android phone held sideways in full screen", 640, ROOT, true, true],
    ["a 660 px screen in full screen", 660, ROOT, true, true],
    ["an iPhone SE held sideways in full screen, 667 px", 667, ROOT, true, true],
    ["Larger text in full screen on an iPhone 14 held sideways, 844 px", 844, LARGER_TEXT, true, false],
    ["Larger text in full screen on a 790 px screen", 790, LARGER_TEXT, true, true],
  ];

  it.each(scaled)("%s: a %p px player at a %p px root, in full screen %p, is compact: %p", (_what, width, root, fullScreen, compact) => {
    expect(compactBar(width, root, fullScreen)).toBe(compact);
  });

  // Changed on purpose for the verify of the board's fix: 640 px held for a 16 px root alone.
  it("asks 41 rem of the player in the page and at least 640 px, and 1.25 rem and 20 px more in full screen", () => {
    expect([WIDE_BAR_MIN, FULL_SCREEN_SIDES]).toEqual([{ px: 640, rem: 41 }, { px: 20, rem: 1.25 }]);
    const asked: ReadonlyArray<readonly [root: number, fullScreen: boolean]> = [[16, false], [19, false], [20, false], [12, false], [16, true], [19, true], [12, true]];
    expect(asked.map(([root, fullScreen]) => wideBarMinWidth(root, fullScreen))).toEqual([656, 779, 820, 640, 676, 802.75, 660]);
    expect([655, 655.5, 656, 656.5].map((width) => compactBar(width, ROOT, false))).toEqual([true, true, false, false]);
    expect([675.5, 676].map((width) => compactBar(width, ROOT, true))).toEqual([true, false]);
    expect([778.5, 779].map((width) => compactBar(width, LARGER_TEXT, false))).toEqual([true, false]);
  });

  // A root's font size that isn't one, as an unreadable style gives (NaN), stands for CSS's default 16 px.
  it("reads a root's font size that isn't one as 16 px", () => {
    expect([Number.NaN, 0, -16, Number.POSITIVE_INFINITY].map((root) => wideBarMinWidth(root, false))).toEqual([656, 656, 656, 656]);
    expect(compactBar(650, Number.NaN, false)).toBe(true);
  });

  // A frame that isn't laid out, as one hidden with display: none, measures 0 px wide.
  it("says nothing for a width that isn't one: 0, below 0, or not a finite number", () => {
    expect([0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((width) => compactBar(width, ROOT, false))).toEqual([null, null, null, null]);
  });
});
