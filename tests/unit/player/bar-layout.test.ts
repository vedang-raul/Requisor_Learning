// The learner's control bar's three looks and the phone bar's second row (board row FBQ-MID: the
// owner's approved mock of 11 Dec, od-mocks-fbqmid-1211, "go with defaults"), by the player's own
// width, as the container reads it from its frame (watchPlayerWidth), with the root's font size,
// whether the app's Larger text is on and whether the frame is in full screen (barLayout,
// bar-width.ts). Q1: the middle bar (M1) is P2's row without picture in picture, keeping Mute and the
// volume slider. Q2: the phone bar below 568 px of player, the middle bar from 568 px and the wide bar
// from 656 px at the browser's default text size, the starts following the text size: the middle
// bar's from its own row at its longest, with 0.5 rem to spare. Q3: the middle bar's quality button
// reads "Auto" or the size picked, so its row has no "Auto (1080p)". Q4: iPads held upright with the
// sidebar open keep the phone bar; there is no fourth look. Q5: the words' widths are Inter's.
// Q6 c: where the phone row at its longest would be cut, its buttons wrap onto a second row (M5 c),
// below about 318 px of player at the default size and about 384 px under Larger text. Each width
// is the player box's as the learn page lays it out (playerWidthIn), for a window the mock's W table
// or notes name. Arithmetic from the bar's classes and Inter's glyph widths, as W's notes are, not
// checked in a browser.
import {
  barLayout, controlsLeaving, lookDraws, middleBarMinWidth, MIDDLE_ROW, PHONE_ROW, phoneWrapWidth, wideBarMinWidth, type BarLook, type BarPage,
} from "@/lib/player/bar-width";
import { LARGER_TEXT, ROOT, SCROLLBAR, SIDEBAR_COLLAPSED, playerWidthIn } from "./fixtures/learn-layout";

/** The page as the rules read it with each width: the root's font size, Larger text, full screen. */
const page = (rootPx: number, largerText = false, fullScreen = false): BarPage => ({ rootPx, largerText, fullScreen });
const DEFAULT = page(ROOT);
const LARGER = page(LARGER_TEXT, true);
/** A browser whose own default text size is 20 px: the root and the boxes grow, the 13 px words don't. */
const BROWSER_20 = page(20);
const FULL = page(ROOT, false, true);
const FULL_LARGER = page(LARGER_TEXT, true, true);

const sum = (parts: ReadonlyArray<readonly [part: string, rems: number]>): number => parts.reduce((total, [, rems]) => total + rems, 0);

// The rows' boxes, from the bar's classes (bar-view.tsx, bar-look.ts, bar-sliders.tsx, menu-parts.tsx).
// The middle row (M1) is the wide row without picture in picture, its button and its gap.
const MIDDLE_ROW_REMS: ReadonlyArray<readonly [part: string, rems: number]> = [
  ["the bar's sides, px-2.5", 2 * 0.625],
  ["nine gaps between ten parts, gap-0.5", 9 * 0.125],
  ["play, back and forward, w-9", 3 * 2.25],
  ["mute, w-9, and the volume, ml-0.5 w-14 mr-2", 2.25 + 0.125 + 3.5 + 0.5],
  ["the clock's sides, px-2", 2 * 0.5],
  ["the room between, min-w-2", 0.5],
  ["captions, w-9", 2.25],
  ["the speed's and the quality's sides, px-2", 2 * 2 * 0.5],
  ["full screen, w-9", 2.25],
];
// The phone row (P7 a) on one line: no volume, clock or picture in picture.
const PHONE_ROW_REMS: ReadonlyArray<readonly [part: string, rems: number]> = [
  ["the bar's sides, px-2.5", 2 * 0.625],
  ["seven gaps between eight parts, gap-0.5", 7 * 0.125],
  ["play, back and forward, w-9", 3 * 2.25],
  ["the room between, min-w-2", 0.5],
  ["captions, w-9", 2.25],
  ["the speed's and the quality's sides, px-2", 2 * 2 * 0.5],
  ["full screen, w-9", 2.25],
];
// M5 c's second row, with full screen on it too, so the Tab order is the drawn order.
const SECOND_ROW_REMS: ReadonlyArray<readonly [part: string, rems: number]> = [
  ["the bar's sides, px-2.5", 2 * 0.625],
  ["three gaps between four parts, gap-0.5", 3 * 0.125],
  ["captions, w-9", 2.25],
  ["the speed's and the quality's sides, px-2", 2 * 2 * 0.5],
  ["full screen, w-9", 2.25],
];

// The words at their longest, in CSS px at the bar's 13 px in Inter (W's notes: Inter 4.001's glyph
// widths, its tabular figures for the clock): a lecture past the hour, at 0.75x, the longest speed,
// 1.7 px wider than 1.25x, and with 1080p picked, since the middle and phone bars show no "Auto (1080p)".
const CLOCK = 110; // "1:23:45 / 1:30:00"
const SLOWEST = 35.6; // "0.75x"
const PICKED = 38.4; // "1080p"
/** The words' scale against 13 px: the app's Larger text makes them 0.875 rem (globals.css); a browser's own default leaves them. */
const scale = ({ rootPx, largerText }: BarPage): number => (largerText ? (0.875 * rootPx) / 13 : 1);
/** The bar's sides beyond the page bar's in full screen (px-5 against px-2.5), and the right side the row may run into. */
const extraSides = ({ fullScreen }: BarPage): number => (fullScreen ? 1.25 : 0);
const rightSide = ({ fullScreen }: BarPage): number => (fullScreen ? 1.25 : 0.625);

const middleRowNeeds = (at: BarPage): number => (sum(MIDDLE_ROW_REMS) + extraSides(at)) * at.rootPx + (CLOCK + SLOWEST + PICKED) * scale(at);
const phoneRowNeeds = (at: BarPage): number => (sum(PHONE_ROW_REMS) + extraSides(at)) * at.rootPx + (SLOWEST + PICKED) * scale(at);

/** Every root from 8 to 32 px by quarters, with Larger text and without, in the page and in full screen. */
const EVERY_PAGE: readonly BarPage[] = Array.from({ length: 97 }, (_, index) => 8 + index / 4)
  .flatMap((rootPx) => [false, true].flatMap((largerText) => [false, true].map((fullScreen) => page(rootPx, largerText, fullScreen))));

describe("the middle and phone rows, from the bar's classes", () => {
  it("are 23.5 rem and 15.875 rem of boxes, the bar's sides included, and about 184 px and 74 px of 13 px words at their longest", () => {
    expect([sum(MIDDLE_ROW_REMS), sum(PHONE_ROW_REMS)]).toEqual([23.5, 15.875]);
    expect([MIDDLE_ROW.rem, PHONE_ROW.rem]).toEqual([23.5, 15.875]);
    expect(MIDDLE_ROW.words).toBeCloseTo(CLOCK + SLOWEST + PICKED, 9);
    expect(PHONE_ROW.words).toBeCloseTo(SLOWEST + PICKED, 9);
    expect([MIDDLE_ROW.words, PHONE_ROW.words]).toEqual([184, 74]);
    expect([Object.isFrozen(MIDDLE_ROW), Object.isFrozen(PHONE_ROW)]).toEqual([true, true]);
  });

  // W's table: 560 px and 328 px at their longest at the default size, and 682 px and 396 px under Larger text.
  it("need 560 px and 328 px at the default size, about 682 px and 396 px under Larger text", () => {
    expect(middleRowNeeds(DEFAULT)).toBeCloseTo(560, 9);
    expect(phoneRowNeeds(DEFAULT)).toBeCloseTo(328, 9);
    expect([Math.round(middleRowNeeds(LARGER)), Math.round(phoneRowNeeds(LARGER))]).toEqual([682, 396]);
  });
});

describe("where each look starts", () => {
  // Q2: the middle bar's start is its own row at its longest, with 0.5 rem to spare, at the bar's
  // own text size. One rem number can't keep the spare at both sizes: 35.5 rem is 568 px at the
  // default size but 674.5 px under Larger text, where the row needs about 682.
  it("Q2: the middle bar from 568 px at the default size, about 691 px under Larger text, 664 px at a 20 px default, 588 px in full screen", () => {
    expect([middleBarMinWidth(DEFAULT), middleBarMinWidth(BROWSER_20), middleBarMinWidth(FULL)]).toEqual([568, 664, 588]);
    expect(middleBarMinWidth(LARGER)).toBeCloseTo(691.31, 2);
    expect(middleBarMinWidth(FULL_LARGER)).toBeCloseTo(715.06, 2);
    expect(35.5 * LARGER_TEXT).toBeLessThan(middleRowNeeds(LARGER));
  });

  it("keeps the middle bar 0.5 rem clear of its longest row at every root, with Larger text or without, in the page and in full screen", () => {
    const off = EVERY_PAGE.filter((at) => Math.abs(middleBarMinWidth(at) - middleRowNeeds(at) - 0.5 * at.rootPx) > 1e-9);
    expect(off).toEqual([]);
  });

  // Q6 c and M5: the wrap starts where the phone row at its longest would start to be cut: it may run
  // into the bar's right side, 0.625 rem, as P7 a's row does on a 360 px phone today, and no further.
  it("Q6: the phone bar wraps below about 318 px of player at the default size, about 384 px under Larger text, 379 px at a 20 px default, 328 px in full screen", () => {
    expect([phoneWrapWidth(DEFAULT), phoneWrapWidth(BROWSER_20), phoneWrapWidth(FULL)]).toEqual([318, 379, 328]);
    expect(phoneWrapWidth(LARGER)).toBeCloseTo(384.38, 2);
    expect(phoneWrapWidth(FULL_LARGER)).toBeCloseTo(396.26, 2);
  });

  it("starts the wrap where the phone row at its longest runs exactly the bar's right side past the player, at every root, in the page and in full screen", () => {
    const off = EVERY_PAGE.filter((at) => Math.abs(phoneRowNeeds(at) - phoneWrapWidth(at) - rightSide(at) * at.rootPx) > 1e-9);
    expect(off).toEqual([]);
  });

  it("keeps the looks in order at every root: the wrap below the middle bar's start, the middle bar's below the wide bar's", () => {
    const disordered = EVERY_PAGE.filter((at) => !(phoneWrapWidth(at) < middleBarMinWidth(at) && middleBarMinWidth(at) < wideBarMinWidth(at.rootPx, at.fullScreen)));
    expect(disordered).toEqual([]);
  });

  // The second row, with full screen on it too (204 px at the default size, about 249 under Larger
  // text), and the first, play, back and forward, fit every player the mock asks about where it wraps.
  it("leaves both wrapped rows inside a 320 px window's player, at the default size and under Larger text", () => {
    const secondNeeds = (at: BarPage): number => sum(SECOND_ROW_REMS) * at.rootPx + (SLOWEST + PICKED) * scale(at);
    expect(secondNeeds(DEFAULT)).toBeCloseTo(204, 9);
    expect(Math.round(secondNeeds(LARGER))).toBe(249);
    expect(secondNeeds(DEFAULT)).toBeLessThanOrEqual(playerWidthIn(320));
    expect(secondNeeds(LARGER)).toBeLessThanOrEqual(playerWidthIn(320, { root: LARGER_TEXT }));
    expect([playerWidthIn(320), playerWidthIn(320, { root: LARGER_TEXT })]).toEqual([286, 280]);
  });
});

type Case = readonly [what: string, width: number, look: BarLook, wrap: boolean];

describe("barLayout", () => {
  // W, at the browser's default text size, sidebar open unless a case says otherwise.
  const atDefault: readonly Case[] = [
    ["a phone held upright, 360 px", playerWidthIn(360), "phone", false],
    ["P7 a: a phone held upright, 390 px", playerWidthIn(390), "phone", false],
    ["a phone held upright, 430 px", playerWidthIn(430), "phone", false],
    ["M5: a 320 px window, iPad Slide Over or a desktop at 400%", playerWidthIn(320), "phone", true],
    ["M2 and Q4: an iPad Air held upright, 820 px", playerWidthIn(820), "phone", false],
    ["Q4: an iPad held upright, 810 px", playerWidthIn(810), "phone", false],
    ["Q4: an 11-inch iPad Pro held upright, 834 px", playerWidthIn(834), "phone", false],
    ["an iPhone 14 held sideways, 844 px", playerWidthIn(844), "phone", false],
    ["an iPhone held sideways, 874 px", playerWidthIn(874), "phone", false],
    ["M0 and M1: a 1280 x 720 laptop window, with a classic scrollbar", playerWidthIn(1280, { scrollbar: SCROLLBAR }), "middle", false],
    ["M1's note: the same window with no scrollbar to take room, as on a Mac", playerWidthIn(1280), "middle", false],
    ["an iPhone 11 held sideways, 896 px", playerWidthIn(896), "middle", false],
    ["M3: a Pixel 7 held sideways, 915 px", playerWidthIn(915), "middle", false],
    ["an iPhone 16 Pro Max held sideways, 956 px", playerWidthIn(956), "middle", false],
    ["an iPhone SE held sideways, 667 px, with no sidebar", playerWidthIn(667), "middle", false],
    ["a 768 px window with the sidebar collapsed", playerWidthIn(768, { sidebar: SIDEBAR_COLLAPSED }), "middle", false],
    ["a 797 px window with the sidebar collapsed", playerWidthIn(797, { sidebar: SIDEBAR_COLLAPSED }), "middle", false],
    ["P2: a 1366 x 768 laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR }), "wide", false],
    ["P2: a 1366 x 768 laptop, with none", playerWidthIn(1366), "wide", false],
    ["a 1440 px laptop", playerWidthIn(1440, { scrollbar: SCROLLBAR }), "wide", false],
    ["P5: a 1920 x 1080 screen", playerWidthIn(1920, { scrollbar: SCROLLBAR }), "wide", false],
    ["an iPad held sideways, 1024 px", playerWidthIn(1024), "wide", false],
    ["an iPad mini held upright, 744 px, with no sidebar", playerWidthIn(744), "wide", false],
    ["M2's note: the iPad Air held upright with the sidebar collapsed", playerWidthIn(820, { sidebar: SIDEBAR_COLLAPSED }), "wide", false],
    ["an iPhone 14 held sideways with the sidebar collapsed", playerWidthIn(844, { sidebar: SIDEBAR_COLLAPSED }), "wide", false],
    ["a 798 px window with the sidebar collapsed", playerWidthIn(798, { sidebar: SIDEBAR_COLLAPSED }), "wide", false],
  ];

  it.each(atDefault)("%s: a %p px player gets the %s bar, wrapped: %p", (_what, width, look, wrap) => {
    expect(barLayout(width, DEFAULT)).toStrictEqual({ look, wrap });
  });

  // W's notes and M5: under Larger text every row needs more, and the starts follow.
  const underLargerText: readonly Case[] = [
    ["P2's 1366 x 768 laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), "phone", false],
    ["P2's laptop with none", playerWidthIn(1366, { root: LARGER_TEXT }), "phone", false],
    ["the 1280 x 720 laptop window", playerWidthIn(1280, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), "phone", false],
    ["a 1440 px laptop, with a classic scrollbar", playerWidthIn(1440, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), "middle", false],
    ["a 1440 px laptop, with none", playerWidthIn(1440, { root: LARGER_TEXT }), "middle", false],
    ["P5's 1920 x 1080 screen", playerWidthIn(1920, { scrollbar: SCROLLBAR, root: LARGER_TEXT }), "wide", false],
    ["M5: a 390 px phone", playerWidthIn(390, { root: LARGER_TEXT }), "phone", true],
    ["M5: a 360 px phone", playerWidthIn(360, { root: LARGER_TEXT }), "phone", true],
    ["M5: a 320 px window", playerWidthIn(320, { root: LARGER_TEXT }), "phone", true],
    ["M5: a 424 px phone, just narrower than 425", playerWidthIn(424, { root: LARGER_TEXT }), "phone", true],
    ["M5: a 425 px phone", playerWidthIn(425, { root: LARGER_TEXT }), "phone", false],
    ["M5: a 430 px phone", playerWidthIn(430, { root: LARGER_TEXT }), "phone", false],
  ];

  it.each(underLargerText)("under Larger text, %s: a %p px player gets the %s bar, wrapped: %p", (_what, width, look, wrap) => {
    expect(barLayout(width, LARGER)).toStrictEqual({ look, wrap });
  });

  // Q2: a browser's own bigger default grows the root and the boxes, but leaves the words at 13 px.
  const atBrowser20: readonly Case[] = [
    ["P2's laptop, with a classic scrollbar", playerWidthIn(1366, { scrollbar: SCROLLBAR, root: 20 }), "phone", false],
    ["a 1440 px laptop", playerWidthIn(1440, { root: 20 }), "middle", false],
    ["P5's 1920 x 1080 screen", playerWidthIn(1920, { root: 20 }), "wide", false],
    ["a 390 px phone", playerWidthIn(390, { root: 20 }), "phone", true],
    ["a 430 px phone", playerWidthIn(430, { root: 20 }), "phone", false],
  ];

  it.each(atBrowser20)("at a 20 px browser default, %s: a %p px player gets the %s bar, wrapped: %p", (_what, width, look, wrap) => {
    expect(barLayout(width, BROWSER_20)).toStrictEqual({ look, wrap });
  });

  // In full screen the player is the whole screen and the bar's sides are 1.25 rem more: the middle bar
  // from 588 px, the wide bar from 676 px ("Also, unless you say otherwise"), the wrap from 328 px.
  const inFullScreen: ReadonlyArray<readonly [what: string, width: number, look: BarLook, wrap: boolean, at: BarPage]> = [
    ["P8: a 1366 x 768 laptop", 1366, "wide", false, FULL],
    ["an Android phone held sideways, 844 px", 844, "wide", false, FULL],
    ["a 360 x 640 Android phone held sideways", 640, "middle", false, FULL],
    ["an iPhone SE's width held sideways, 667 px", 667, "middle", false, FULL],
    ["an Android phone held upright, 390 px", 390, "phone", false, FULL],
    ["a 320 px screen", 320, "phone", true, FULL],
    ["Larger text on an iPhone 14's width held sideways, 844 px", 844, "wide", false, FULL_LARGER],
    ["Larger text on a 790 px screen", 790, "middle", false, FULL_LARGER],
    ["M5's note: Larger text on a 390 px phone held upright", 390, "phone", true, FULL_LARGER],
    ["M5's note: Larger text on a 412 px phone held upright", 412, "phone", false, FULL_LARGER],
  ];

  it.each(inFullScreen)("in full screen, %s: a %p px player gets the %s bar, wrapped: %p", (_what, width, look, wrap, at) => {
    expect(barLayout(width, at)).toStrictEqual({ look, wrap });
  });

  it("switches at each start exactly: the phone bar below 568 px, the middle bar from it, the wide bar from 656 px, the wrap below 318 px", () => {
    const looks = [317.5, 318, 567.5, 568, 655.5, 656].map((width) => barLayout(width, DEFAULT));
    expect(looks).toStrictEqual([
      { look: "phone", wrap: true }, { look: "phone", wrap: false }, { look: "phone", wrap: false },
      { look: "middle", wrap: false }, { look: "middle", wrap: false }, { look: "wide", wrap: false },
    ]);
    expect([587.5, 588, 675.5, 676].map((width) => barLayout(width, FULL)?.look)).toEqual(["phone", "middle", "middle", "wide"]);
  });

  // The middle and wide bars never wrap: the wrap is the phone bar's alone (M5 c).
  it("wraps only the phone bar, and gives back one frozen answer for each look", () => {
    const answers = [200, 286, 400, 600, 900].map((width) => barLayout(width, DEFAULT));
    expect(answers.filter((answer) => answer?.wrap === true).map((answer) => answer?.look)).toEqual(["phone", "phone"]);
    expect(answers.every((answer) => answer !== null && Object.isFrozen(answer))).toBe(true);
    expect(barLayout(900, DEFAULT)).toBe(barLayout(1366, LARGER));
  });

  // An unreadable root font size, as a window that can't compute the root's style gives (NaN), counts as CSS's default 16 px.
  it("reads a root's font size that isn't one as 16 px", () => {
    const unreadable = [Number.NaN, 0, -16, Number.POSITIVE_INFINITY].map((rootPx) => page(rootPx));
    expect(unreadable.map((at) => [middleBarMinWidth(at), phoneWrapWidth(at)])).toEqual(unreadable.map(() => [568, 318]));
    expect(barLayout(600, page(Number.NaN))).toStrictEqual({ look: "middle", wrap: false });
  });

  // A frame that isn't laid out, as one hidden with display: none, measures 0 px wide, or less once its border is taken off.
  it("says nothing for a width that isn't one: 0, below 0, or not a finite number", () => {
    expect([0, -2, Number.NaN, Number.POSITIVE_INFINITY].map((width) => barLayout(width, DEFAULT))).toEqual([null, null, null, null]);
  });
});

// D16 for each change of look (the focus rule): a look change that takes a control away from the
// row moves a keyboard focus that fell to the page with it to the video. Which controls each look
// draws, of those some looks leave out: Mute and the volume on the wide and middle bars (Q1), picture
// in picture on the wide bar alone (M1), none of the three on the phone bar (P7 a).
describe("the controls each look draws, and those a change of look takes away", () => {
  const LOOKS: readonly BarLook[] = ["wide", "middle", "phone"];

  it("draws Mute and the volume on the wide and middle bars, and picture in picture on the wide bar alone", () => {
    const drawn = LOOKS.map((look) => (["mute", "volume", "pictureInPicture"] as const).filter((control) => lookDraws(look, control)));
    expect(drawn).toEqual([["mute", "volume", "pictureInPicture"], ["mute", "volume"], []]);
  });

  it("takes picture in picture away from wide to middle, Mute and the volume from middle to phone, all three from wide to phone, and nothing as the bar widens or keeps its look", () => {
    const leaving = LOOKS.flatMap((from) => LOOKS.map((to) => [from, to, controlsLeaving(from, to)] as const));
    expect(leaving).toEqual([
      ["wide", "wide", []], ["wide", "middle", ["pictureInPicture"]], ["wide", "phone", ["mute", "volume", "pictureInPicture"]],
      ["middle", "wide", []], ["middle", "middle", []], ["middle", "phone", ["mute", "volume"]],
      ["phone", "wide", []], ["phone", "middle", []], ["phone", "phone", []],
    ]);
  });
});
