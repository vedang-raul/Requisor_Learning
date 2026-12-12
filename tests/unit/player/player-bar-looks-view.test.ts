// Which look the learner's control bar draws in a player of a given width (board row FBQ-MID: the
// owner's approved mock of 11 Dec, od-mocks-fbqmid-1211, W and Q2): the phone bar below 568 px of
// player at the browser's default text size, the middle bar from 568 px and the wide bar from 656 px,
// the phone bar's buttons wrapping below 318 px; under the app's Larger text each start moves out with
// the text (about 384, 691 and 779 px), and in full screen each comes 1.25 rem later. The numbers are
// barLayout's (bar-width.ts), whose own tests pin them; here each player is drawn with the look and
// the wrap barLayout gives, through barFacts and playerBox, and the drawing is read back for the look
// it draws, as W's table describes the looks: P2's wide bar, M1's middle bar or P7 a's phone bar, on
// one row or two (M5 c). The room the frame keeps under the picture is the bar's height in every look.
import { barHeight, barRoom } from "@/components/lesson/player-bar/bar-room";
import { barFacts } from "@/lib/player/bar-state";
import { barLayout, type BarLook, type BarPage } from "@/lib/player/bar-width";
import { barClassesIn, controlNamed, hasPhoneTimes, lengthOf, markupOf, partsHeight, played, quality, treeOf } from "./fixtures/bar-drawing";
import { LARGER_TEXT, playerWidthIn, ROOT, SCROLLBAR, SIDEBAR_COLLAPSED, type Layout } from "./fixtures/learn-layout";

const PAGE: BarPage = { rootPx: ROOT, largerText: false, fullScreen: false };
const LARGER: BarPage = { rootPx: LARGER_TEXT, largerText: true, fullScreen: false };
const FULL_SCREEN: BarPage = { ...PAGE, fullScreen: true };
/** Playing on Auto, which plays 720p, with every size offered, the browser offering picture in picture. */
const STATE = played(quality([1080, 720, 360], "auto", 720));

type Drawn = { readonly look: BarLook; readonly rows: 1 | 2 };

/** The look a drawing shows, read from the markup alone: picture in picture is the wide bar's, Mute the middle bar's too, and a break makes two rows. */
function drawnLook(html: string): Drawn {
  const rows = html.includes('<span class="basis-full"></span>') ? 2 : 1;
  if (html.includes('aria-label="Picture in picture"')) return { look: "wide", rows };
  return { look: html.includes('aria-label="Mute"') ? "middle" : "phone", rows };
}

/** The look drawn in a player of the width given, with the page as given. */
function drawnAt(width: number, page: BarPage): Drawn {
  const layout = barLayout(width, page);
  return layout === null ? { look: "wide", rows: 1 } : drawnLook(markupOf(STATE, { ...layout, fullScreen: page.fullScreen }));
}

const WIDE: Drawn = { look: "wide", rows: 1 };
const MIDDLE: Drawn = { look: "middle", rows: 1 };
const PHONE: Drawn = { look: "phone", rows: 1 };
const WRAPPED: Drawn = { look: "phone", rows: 2 };

describe("each look as drawn", () => {
  it("is the look's own row: P2's with picture in picture, M1's with Mute but none, P7 a's with neither, the times under its seek bar", () => {
    const [wide, middle, phone] = (["wide", "middle", "phone"] as const).map((look) => markupOf(STATE, { look }));
    expect([drawnLook(wide), drawnLook(middle), drawnLook(phone)]).toEqual([WIDE, MIDDLE, PHONE]);
    expect([wide, middle, phone].map(hasPhoneTimes)).toEqual([false, false, true]);
    expect([wide, middle, phone].map((html) => ["Quality: Auto (720p)", "Quality: Auto"].map((name) => controlNamed(html, name) !== undefined)))
      .toEqual([[true, false], [false, true], [false, true]]);
    expect(drawnLook(markupOf(STATE, { look: "phone", wrap: true }))).toEqual(WRAPPED);
  });
});

describe("the look switches at Q2's widths", () => {
  it("at the browser's default text size: the wrap below 318 px, the middle bar from 568 px, the wide bar from 656 px", () => {
    expect([317.99, 318, 567.99, 568, 655.99, 656].map((width) => drawnAt(width, PAGE))).toEqual([WRAPPED, PHONE, PHONE, MIDDLE, MIDDLE, WIDE]);
  });

  it("under Larger text, each start moved out with the text: about 384, 691 and 779 px", () => {
    expect([384.37, 384.39, 691.3, 691.32, 778.99, 779].map((width) => drawnAt(width, LARGER))).toEqual([WRAPPED, PHONE, PHONE, MIDDLE, MIDDLE, WIDE]);
  });

  it("in full screen, 1.25 rem later for the bar's wider sides: 328, 588 and 676 px", () => {
    expect([327.99, 328, 587.99, 588, 675.99, 676].map((width) => drawnAt(width, FULL_SCREEN))).toEqual([WRAPPED, PHONE, PHONE, MIDDLE, MIDDLE, WIDE]);
  });
});

// W's table, M0 to M5: the window's width, as the learn page lays the player out in it
// (fixtures/learn-layout.ts), the sidebar open unless named.
describe("W's windows", () => {
  const WINDOWS: ReadonlyArray<readonly [name: string, window: number, layout: Layout, page: BarPage, drawn: Drawn]> = [
    ["M0 and M1: the 1280 x 720 laptop window with Windows' classic scrollbar (577 px)", 1280, { scrollbar: SCROLLBAR }, PAGE, MIDDLE],
    ["the 1280 px window without one, as on a Mac (594 px)", 1280, {}, PAGE, MIDDLE],
    ["M2: an iPad Air held upright, 820 px, sidebar open (498 px)", 820, {}, PAGE, PHONE],
    ["the same iPad with the sidebar collapsed (678 px)", 820, { sidebar: SIDEBAR_COLLAPSED }, PAGE, WIDE],
    ["M3: a Pixel 7 held sideways, 915 px (593 px)", 915, {}, PAGE, MIDDLE],
    ["an iPhone 14 held sideways, 844 px (522 px)", 844, {}, PAGE, PHONE],
    ["an iPhone SE held sideways, 667 px, with no sidebar (633 px)", 667, {}, PAGE, MIDDLE],
    ["a 797 px window, sidebar collapsed (655 px)", 797, { sidebar: SIDEBAR_COLLAPSED }, PAGE, MIDDLE],
    ["a 798 px window, sidebar collapsed (656 px)", 798, { sidebar: SIDEBAR_COLLAPSED }, PAGE, WIDE],
    ["M4 a: P2's 1366 x 768 laptop (680 px)", 1366, {}, PAGE, WIDE],
    ["M4 b: P7 a's 390 px phone (356 px)", 390, {}, PAGE, PHONE],
    ["a 360 px phone (326 px), whose row at its longest runs 2 px into the bar's side", 360, {}, PAGE, PHONE],
    ["M5: a 320 px window (286 px)", 320, {}, PAGE, WRAPPED],
    ["M5 c: a 390 px phone under Larger text (350 px)", 390, { root: LARGER_TEXT }, LARGER, WRAPPED],
    ["a 360 px phone under Larger text (320 px)", 360, { root: LARGER_TEXT }, LARGER, WRAPPED],
    ["a 430 px phone under Larger text (390 px)", 430, { root: LARGER_TEXT }, LARGER, PHONE],
    ["a 320 px window under Larger text (280 px)", 320, { root: LARGER_TEXT }, LARGER, WRAPPED],
    ["the 1280 laptop under Larger text (560.5 px)", 1280, { scrollbar: SCROLLBAR, root: LARGER_TEXT }, LARGER, PHONE],
    ["the 1366 laptop under Larger text (646.5 px)", 1366, { scrollbar: SCROLLBAR, root: LARGER_TEXT }, LARGER, PHONE],
    ["a 1440 laptop under Larger text (720.5 px)", 1440, { scrollbar: SCROLLBAR, root: LARGER_TEXT }, LARGER, MIDDLE],
  ];

  it.each(WINDOWS)("%s", (_name, window, layout, page, drawn) => {
    expect(drawnAt(playerWidthIn(window, layout), page)).toEqual(drawn);
  });
});

// The frame keeps the bar's height under the picture (bar-room.ts), so the bar neither covers the
// frame's edge nor leaves a gap; the bar's parts, the seek bar, the times under it on the phone bar
// and its rows of buttons, fill that height to the pixel.
describe("the room under the picture", () => {
  const LAYOUTS: ReadonlyArray<readonly [look: BarLook, wrap: boolean]> = [["wide", false], ["middle", false], ["phone", false], ["phone", true]];

  it.each(LAYOUTS)("%s, wrapped %s: the bar is barHeight's height, the frame's room the same, and its parts fill it", (look, wrap) => {
    const tree = treeOf(STATE, { look, wrap });
    const heights = barClassesIn(markupOf(STATE, { look, wrap })).filter((cls) => cls.startsWith("h-"));
    expect(heights).toEqual([barHeight(look, wrap)]);
    expect(barRoom(look, wrap)).toBe(barHeight(look, wrap).replace(/^h-/, "pb-"));
    expect(partsHeight(tree, ROOT)).toBeCloseTo(lengthOf(barHeight(look, wrap).slice(2), ROOT), 9);
  });

  // Under Larger text the rows' rem grow: the wide and middle bars' 4 rem and the wrapped bar's
  // calc follow; the one-row phone bar keeps its fixed 76 px, which its parts' 88 px overrun by the
  // row's spare height and most of its bottom side, with nothing cut (as built; M5's note).
  it("follows the text under Larger text on the wide, middle and wrapped bars; the one-row phone bar keeps its 76 px", () => {
    const off = LAYOUTS.map(([look, wrap]) => partsHeight(treeOf(STATE, { look, wrap }), LARGER_TEXT) - lengthOf(barHeight(look, wrap).slice(2), LARGER_TEXT));
    expect(off.map((each) => Number(each.toFixed(3)))).toEqual([0, 0, 11.625, 0]);
  });
});

describe("barFacts", () => {
  it("is told the look and the wrap, the wide bar on one row unless told", () => {
    expect([barFacts(STATE, false).look, barFacts(STATE, false).wrap]).toEqual(["wide", false]);
    expect([barFacts(STATE, false, false, "phone", true).look, barFacts(STATE, false, false, "phone", true).wrap]).toEqual(["phone", true]);
  });

  // Only the phone bar's buttons wrap (barLayout, the container's state): any other look draws one row.
  it("wraps the phone bar alone", () => {
    expect((["wide", "middle"] as const).map((look) => barFacts(STATE, false, false, look, true).wrap)).toEqual([false, false]);
  });

  // Q3: the middle bar's quality button reads just "Auto", as the phone bar's does; the wide bar's says what Auto plays.
  it("gives the quality button its short words on the middle and phone bars", () => {
    expect((["wide", "middle", "phone"] as const).map((look) => barFacts(STATE, false, false, look).quality?.text)).toEqual(["Auto (720p)", "Auto", "Auto"]);
  });
});
