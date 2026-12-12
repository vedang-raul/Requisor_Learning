// When the learner's control bar is the wide one (the owner's approved mock of 11 Dec,
// player-controls.html, option B: P2's look), decided by the player's own width, which the container
// reads from its frame (watchPlayerWidth), never by the window's. The board's review of step 2 found
// that the wide row, wider by the quality button and with nothing in it that can shrink, ran past the
// frame's clipped edge in players the window's sm breakpoint (640 px) left wide: iPads held upright,
// phones held sideways, laptops zoomed in. There full screen and picture in picture could not be
// reached. Each width below is the player box's, as the learn page lays it out (playerWidthIn), for a
// case the review named or a frame of the mock draws. The verify of that fix found the number in the
// wrong units: the row's boxes are sized in rem and its words are 13 px, which the app's Larger text
// makes 0.875 rem, so what the row needs follows the root's font size; and the full-screen bar's sides
// are wider than the page bar's. Board row FBQ-MID (the owner's approved mock of 11 Dec,
// od-mocks-fbqmid-1211) adds the middle bar between it and the phone bar, P7 a's (bar-layout.test.ts),
// keeps the wide bar's start, and measures the words from Inter's own glyph widths (W's notes).
import { barLayout, FULL_SCREEN_SIDES, WIDE_BAR_MIN, wideBarMinWidth, type BarLook, type BarPage } from "@/lib/player/bar-width";
import { LARGER_TEXT, ROOT, SCROLLBAR, SIDEBAR_COLLAPSED, playerWidthIn } from "./fixtures/learn-layout";

/** The page as the rules read it with each width (changed on purpose for FBQ-MID: Larger text is read from the page, not from the root's size). */
const page = (rootPx: number, largerText = false, fullScreen = false): BarPage => ({ rootPx, largerText, fullScreen });

// The layout's arithmetic (playerWidthIn and its constants) moved to fixtures/learn-layout.ts for
// FBQ-MID, unchanged, so bar-layout.test.ts lays the page out alike. These pins stay here.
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

// The wide row at its longest, from the bar's classes (bar-view.tsx, bar-look.ts, bar-sliders.tsx,
// menu-parts.tsx): a lecture past the hour at 0.75x on "Auto (1080p)", with captions and picture in
// picture. Its boxes, sides, gaps and room are in rem; its words are 13 px, and 0.875 rem under
// Larger text. In full screen the bar's sides are px-5, not px-2.5.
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
// Changed on purpose for FBQ-MID (the mock's W notes, from Inter 4.001's own glyph widths): the clock
// "1:23:45 / 1:30:00" is about 110 px in Inter's tabular figures, about 8 px more than the quality
// round's estimate of 102, and the longest speed is "0.75x", about 35.6 px, 1.7 px wider than "1.25x";
// "Auto (1080p)" stays about 81. So about 226.6 px, where the estimate said 217.
const ROW_WORDS_AT_13PX = 110 + 35.6 + 81;

function longestRow(root: number, largerText: boolean, fullScreen: boolean): number {
  const rems = ROW_REMS.reduce((sum, [, part]) => sum + part, 0) + (fullScreen ? FULL_SCREEN_SIDES.rem : 0);
  return rems * root + ROW_WORDS_AT_13PX * (largerText ? (0.875 * root) / 13 : 1);
}

/** The bar's right side, which a row may run into without being cut: px-2.5 in the page, px-5 in full screen. */
const rightSide = (root: number, fullScreen: boolean): number => (fullScreen ? 1.25 : 0.625) * root;

describe("the wide row's width, from the bar's classes", () => {
  // Changed on purpose for FBQ-MID: 641 px at a 16 px root, not 631, and about 781 px under Larger
  // text, not 769, as W's table has them, from the words measured in Inter.
  it("is 25.875 rem and about 227 px of 13 px words at its longest: 641 px at a 16 px root, about 781 px under Larger text", () => {
    expect(ROW_REMS.reduce((sum, [, part]) => sum + part, 0)).toBe(25.875);
    expect(longestRow(ROOT, false, false)).toBeCloseTo(640.6, 9);
    expect([Math.round(longestRow(ROOT, false, false)), Math.round(longestRow(LARGER_TEXT, true, false))]).toEqual([641, 781]);
    expect([Math.round(longestRow(ROOT, false, true)), Math.round(longestRow(LARGER_TEXT, true, true))]).toEqual([661, 805]);
  });

  // The threshold must cover the row whatever the root, Larger text on or off, in the page and in
  // full screen: rem alone falls short at small roots, where the 13 px words don't shrink, and px
  // alone falls short at large ones, where the boxes and Larger text's words grow. Changed on purpose
  // for FBQ-MID: from Inter's own widths the longest row under Larger text is about 2 px wider than
  // the verify's start, 41 rem, so its buttons run that far into the bar's right side, 0.625 rem,
  // about 12 px there, and nothing is cut, as P7 a's row does on a 360 px phone today. The owner kept
  // the number (Q2's default), so the envelope allows the bar's right side, and no more.
  it("is covered by wideBarMinWidth at every root from 8 to 32 px, up to the bar's right side under Larger text, in the page and in full screen", () => {
    const roots = Array.from({ length: 97 }, (_, index) => 8 + index / 4);
    const all = roots.flatMap((root) => [false, true].flatMap((largerText) => [false, true].map((fullScreen) => ({
      root, largerText, fullScreen, past: longestRow(root, largerText, fullScreen) - wideBarMinWidth(root, fullScreen),
    }))));
    expect(all.filter(({ root, fullScreen, past }) => past > rightSide(root, fullScreen))).toEqual([]);
    // Without Larger text the row needs none of the side; with it, under 0.13 rem of it.
    expect(all.filter(({ largerText, past }) => !largerText && past > 0)).toEqual([]);
    expect(all.filter(({ root, largerText, past }) => largerText && past / root >= 0.13)).toEqual([]);
  });

  // Changed on purpose for FBQ-MID (Q2's default: keep the number, correct the comment and this test):
  // 15 px to spare at a 16 px root, not 25; under Larger text no room is left, and at its longest the
  // row runs about 2 px into the bar's right side, not 10 px short of it.
  it("leaves 15 px at a 16 px root, and under Larger text runs about 2 px into the bar's right side, about 12 px there", () => {
    expect(wideBarMinWidth(ROOT, false) - longestRow(ROOT, false, false)).toBeCloseTo(15.4, 9);
    const intoSide = [false, true].map((fullScreen) => longestRow(LARGER_TEXT, true, fullScreen) - wideBarMinWidth(LARGER_TEXT, fullScreen));
    intoSide.forEach((past) => expect(past).toBeCloseTo(2.41, 2));
    expect(intoSide[0]).toBeLessThan(rightSide(LARGER_TEXT, false));
    expect(rightSide(LARGER_TEXT, false)).toBe(11.875);
  });
});

describe("barLayout's wide bar", () => {
  // Changed on purpose for FBQ-MID: compactBar gave way to barLayout, which gives one of three looks
  // (M1, W). The players the quality round sent to the phone bar from 568 px of player now get the
  // middle bar: the review's 910 px window, phones held sideways from 896 px and the 1280 px window
  // with the course contents beside the video. The rest keep their look. These cases are at the
  // browser's default 16 px root.
  const cases: ReadonlyArray<readonly [what: string, width: number, look: BarLook]> = [
    // P7 a: a phone held upright, as the window's breakpoint had it too.
    ["a phone held upright, 390 px", playerWidthIn(390), "phone"],
    ["a small phone held upright, 360 px", playerWidthIn(360), "phone"],
    // The review: from about 815 to 910 px the row with the quality button overflows where step
    // 1's fit, and step 1's own overflowed from 768 px on.
    ["an iPad held upright, 810 px", playerWidthIn(810), "phone"],
    ["an iPad Air held upright, 820 px", playerWidthIn(820), "phone"],
    ["an 11-inch iPad Pro held upright, 834 px", playerWidthIn(834), "phone"],
    ["a 1536 px screen at 175% zoom, 878 px", playerWidthIn(878), "phone"],
    ["a 910 px window", playerWidthIn(910), "middle"],
    ["a 768 px window", playerWidthIn(768), "phone"],
    // Phones held sideways are wider than md, so the sidebar shows beside the lesson.
    ["an iPhone 14 held sideways, 844 px", playerWidthIn(844), "phone"],
    ["a Pixel 7 held sideways, 915 px", playerWidthIn(915), "middle"],
    ["an iPhone 14 Plus held sideways, 926 px", playerWidthIn(926), "middle"],
    ["an iPhone 15 Pro Max held sideways, 932 px", playerWidthIn(932), "middle"],
    // From xl the course contents sit beside the video: a 1920 x 1080 laptop at 150% is 1280 px wide.
    ["a 1920 x 1080 laptop at 150%, with a classic scrollbar", playerWidthIn(1280, { scrollbar: SCROLLBAR }), "middle"],
    ["a 1280 px window with no scrollbar to take room", playerWidthIn(1280), "middle"],
    // Where the mock draws the wide bar.
    ["P2 and P4: a 1366 x 768 laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR }), "wide"],
    ["P2 and P4: a 1366 x 768 laptop, with none", playerWidthIn(1366), "wide"],
    ["P5: a 1920 x 1080 screen", playerWidthIn(1920, { scrollbar: SCROLLBAR }), "wide"],
    ["P5's note: a 1920 x 1080 laptop at 125%, 1536 px", playerWidthIn(1536, { scrollbar: SCROLLBAR }), "wide"],
    ["an iPad held sideways, 1024 px", playerWidthIn(1024), "wide"],
    ["an 834 px window with the sidebar collapsed", playerWidthIn(834, { sidebar: SIDEBAR_COLLAPSED }), "wide"],
  ];

  it.each(cases)("%s: a %p px player gets the %s bar", (_what, width, look) => {
    expect(barLayout(width, page(ROOT))?.look).toBe(look);
  });

  // The verify: with the root's font size grown, P2's own laptop overflowed the row by up to 63 px.
  // Changed on purpose for FBQ-MID: Larger text is told apart from a browser's own bigger default.
  const scaled: ReadonlyArray<readonly [what: string, width: number, look: BarLook, at: BarPage]> = [
    ["Larger text on P2's 1366 x 768 laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), "phone", page(LARGER_TEXT, true)],
    ["Larger text on P2's laptop, with none", playerWidthIn(1366, { root: LARGER_TEXT }), "phone", page(LARGER_TEXT, true)],
    ["a browser's own 20 px default on P2's laptop", playerWidthIn(1366, { scrollbar: SCROLLBAR, root: 20 }), "phone", page(20)],
    ["Larger text on P5's 1920 x 1080 screen", playerWidthIn(1920, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), "wide", page(LARGER_TEXT, true)],
    // P8: in full screen the player is the whole screen, and the bar's sides are 1.25 rem more.
    ["P8: a 1366 x 768 laptop in full screen", 1366, "wide", page(ROOT, false, true)],
    ["an Android phone held sideways in full screen, 844 px", 844, "wide", page(ROOT, false, true)],
    ["an Android phone held upright in full screen, 390 px", 390, "phone", page(ROOT, false, true)],
    ["a 360 x 640 Android phone held sideways in full screen", 640, "middle", page(ROOT, false, true)],
    ["a 660 px screen in full screen", 660, "middle", page(ROOT, false, true)],
    ["an iPhone SE held sideways in full screen, 667 px", 667, "middle", page(ROOT, false, true)],
    ["Larger text in full screen on an iPhone 14 held sideways, 844 px", 844, "wide", page(LARGER_TEXT, true, true)],
    ["Larger text in full screen on a 790 px screen", 790, "middle", page(LARGER_TEXT, true, true)],
  ];

  it.each(scaled)("%s: a %p px player gets the %s bar", (_what, width, look, at) => {
    expect(barLayout(width, at)?.look).toBe(look);
  });

  // Changed on purpose for the verify of the board's fix: 640 px held for a 16 px root alone. Changed
  // on purpose for FBQ-MID: below the wide bar's start these players now get the middle bar.
  it("asks 41 rem of the player in the page and at least 640 px, and 1.25 rem and 20 px more in full screen", () => {
    expect([WIDE_BAR_MIN, FULL_SCREEN_SIDES]).toEqual([{ px: 640, rem: 41 }, { px: 20, rem: 1.25 }]);
    const asked: ReadonlyArray<readonly [root: number, fullScreen: boolean]> = [[16, false], [19, false], [20, false], [12, false], [16, true], [19, true], [12, true]];
    expect(asked.map(([root, fullScreen]) => wideBarMinWidth(root, fullScreen))).toEqual([656, 779, 820, 640, 676, 802.75, 660]);
    expect([655, 655.5, 656, 656.5].map((width) => barLayout(width, page(ROOT))?.look)).toEqual(["middle", "middle", "wide", "wide"]);
    expect([675.5, 676].map((width) => barLayout(width, page(ROOT, false, true))?.look)).toEqual(["middle", "wide"]);
    expect([778.5, 779].map((width) => barLayout(width, page(LARGER_TEXT, true))?.look)).toEqual(["middle", "wide"]);
  });

  // A root's font size that isn't one, as an unreadable style gives (NaN), stands for CSS's default 16 px.
  it("reads a root's font size that isn't one as 16 px", () => {
    expect([Number.NaN, 0, -16, Number.POSITIVE_INFINITY].map((root) => wideBarMinWidth(root, false))).toEqual([656, 656, 656, 656]);
    expect(barLayout(650, page(Number.NaN))?.look).toBe("middle");
  });

  // A frame that isn't laid out, as one hidden with display: none, measures 0 px wide.
  it("says nothing for a width that isn't one: 0, below 0, or not a finite number", () => {
    expect([0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((width) => barLayout(width, page(ROOT)))).toEqual([null, null, null, null]);
  });
});
