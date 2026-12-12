// The phone bar's buttons on two rows (board row FBQ-MID: the owner's approved mock of 11 Dec,
// od-mocks-fbqmid-1211, M5 c, Q6's default): where the phone row at its longest would be cut, below
// about 318 px of player at the browser's default text size (a 320 px window) and about 384 px under
// the app's Larger text (phones narrower than 425 px), play, back and forward keep the first row, and
// captions, the speed, the quality and full screen go to a second row, at its right. Full screen goes
// there too, so the Tab order is the drawn order (Q6). The bar grows by a row (bar-room.ts), and the
// menus open from the second row, with the phone bar's closer rows: from the row's right edge, not
// from their own buttons, so each stays inside the frame (the review of the wrapped menus, fbqmid-fix;
// see "its menus"). The buttons stay in the same row element, in the same places, so React keeps each
// one, and the focus on it, as the bar wraps: nothing leaves, and noteLook runs for no wrap. Drawn at
// the row's longest, as M5 c draws it: 0.75x, with 1080p picked and a captions button. The look and
// the wrap come from barLayout (bar-width.ts), as the container reads them from the player's width.
// Since FB-LANGS D7 (U13 (a)) the one-row phone bar's menus open from its row's right edge as well
// (see "on the one-row phone bar"), and its cases sit here beside the wrapped ones.
import { isValidElement, type ReactNode } from "react";
import { barHeight } from "@/components/lesson/player-bar/bar-room";
import type { CaptionChoice } from "@/components/lesson/player-bar/captions-menu";
import type { BarMenu, BarReading, BarState, BarUpdate } from "@/lib/player/bar-state";
import { barLayout, type BarPage } from "@/lib/player/bar-width";
import {
  attr, barButtonsIn, barClassesIn, barControlsIn, barOf, classesOf, classNameOf, elementsOf, ENGLISH, hasPhoneTimes, lengthOf, markupOf, menuClassesIn,
  menuItemsIn, P2_READING, playedAt, quality, rowOf, slotsOf, tagsIn, textOf, treeOf, type AnyElement,
} from "./fixtures/bar-drawing";
import { LARGER_TEXT, playerWidthIn, ROOT } from "./fixtures/learn-layout";

const DEFAULT_SIZE: BarPage = { rootPx: ROOT, largerText: false, fullScreen: false };
const LARGER: BarPage = { rootPx: LARGER_TEXT, largerText: true, fullScreen: false };
/** M5 c's row at its longest: 0.75x, with 1080p picked, on a phone offered 1080p, 720p and 360p. */
const LONGEST = playedAt({ ...P2_READING, rate: 0.75 }, quality([1080, 720, 360], 1080, 1080));
const WRAPPED = { look: "phone", wrap: true } as const;
const ONE_ROW = { look: "phone", wrap: false } as const;
/** The break that ends the first row: a full-width item, alone on a line of its own, 0 px high. */
const BREAK = '<span class="basis-full"></span>';

describe("M5 c: where the phone row would be cut", () => {
  it("a 320 px window's 286 px player at the default size, and a 390 px phone's 350 px under Larger text, wrap", () => {
    const players = [playerWidthIn(320), playerWidthIn(390, { root: LARGER_TEXT })];
    expect(players).toEqual([286, 350]);
    expect([barLayout(players[0], DEFAULT_SIZE), barLayout(players[1], LARGER)]).toEqual([WRAPPED, WRAPPED]);
  });

  const html = markupOf(LONGEST, WRAPPED);

  it("keeps play, back and forward on the first row, and puts captions, the speed, the quality and full screen on the second", () => {
    const [first, second] = html.split(BREAK);
    expect(html.split(BREAK)).toHaveLength(2);
    expect(barButtonsIn(first)).toEqual(["Pause", "Back 10 seconds", "Forward 10 seconds"]);
    expect(barButtonsIn(second)).toEqual(["Captions", "Speed: 0.75x", "Quality: 1080p", "Full screen"]);
    expect(textOf(html)).toBe("3:12 41:05 10 10 0.75x 1080p");
  });

  // Changed on purpose (fbqmid-fix): the row is relative now, the box its menus open from while its
  // menu anchors are static (see "its menus"); it was not positioned before.
  it("lays the two rows out in one row element, 40 px each (h-20 in all), the buttons in the middle of each, the second at its right", () => {
    const row = tagsIn(html, "div").find((attrs) => classesOf(attrs).includes("flex-wrap")) ?? "";
    expect(classesOf(row)).toEqual(["relative", "flex", "h-20", "flex-wrap", "content-evenly", "items-center", "justify-end", "gap-x-0.5"]);
    expect(tagsIn(html, "div").filter((attrs) => classesOf(attrs).includes("h-10"))).toEqual([]);
  });

  it("is still the phone bar: the times under the seek bar, and no Mute, volume or picture in picture", () => {
    expect(hasPhoneTimes(html)).toBe(true);
    expect(html).not.toMatch(/aria-label="(Mute|Volume|Picture in picture)"/);
  });

  // Q6: Tab takes the controls in the markup's order, which is the drawn order only while nothing
  // reorders them and full screen sits on the second row with the buttons after the break.
  it("is the drawn order to Tab: the seek bar, the first row left to right, then the second", () => {
    expect(barControlsIn(html)).toEqual(["Video position", "Pause", "Back 10 seconds", "Forward 10 seconds", "Captions", "Speed: 0.75x", "Quality: 1080p", "Full screen"]);
    const classes = [...html.matchAll(/ class="([^"]*)"/g)].flatMap(([, list]) => list.split(" "));
    expect(classes.filter((cls) => /^(order-|flex-row-reverse|flex-col-reverse|flex-wrap-reverse)/.test(cls))).toEqual([]);
    expect(tagsIn(html, "(?:button|input|div)").map((attrs) => attr(attrs, "tabindex")).filter((index) => index !== null && Number(index) > 0)).toEqual([]);
  });

  it("is a row higher: 116 px at the default size, following the text, about 135 px under Larger text", () => {
    expect(barClassesIn(html)).toContain(barHeight("phone", true));
    expect(barClassesIn(html).filter((cls) => cls.startsWith("h-"))).toEqual(["h-[calc(6.375rem+14px)]"]);
  });

  it("draws the same rows under Larger text: only the page's text size differs", () => {
    expect(markupOf(LONGEST, barLayout(playerWidthIn(390, { root: LARGER_TEXT }), LARGER) ?? ONE_ROW)).toBe(html);
  });
});

describe("the buttons stay where they are as the bar wraps", () => {
  /** Each slot of the row: what React matches a child by, its type and key, or null for a hole. */
  const slotKinds = (tree: ReactNode): readonly unknown[] => {
    const row = rowOf(tree);
    return row === undefined ? [] : slotsOf(row).map((slot) => (isValidElement(slot) ? [slot.type, slot.key] : slot ?? null));
  };

  it("keeps the same row element, and each button in the same slot, so React keeps it and the focus on it; only the break comes and goes", () => {
    const [one, two] = [ONE_ROW, WRAPPED].map((drawn) => slotKinds(treeOf(LONGEST, drawn)));
    expect(one).toHaveLength(two.length);
    const differ = one.map((slot, index) => (JSON.stringify(slot) === JSON.stringify(two[index]) ? null : index)).filter((index) => index !== null);
    expect(differ).toHaveLength(1);
    const [at] = differ as number[];
    expect([one[at], two[at]]).toEqual([null, ["span", null]]);
    expect([rowOf(treeOf(LONGEST, ONE_ROW))?.type, rowOf(treeOf(LONGEST, WRAPPED))?.type]).toEqual(["div", "div"]);
  });

  // Changed on purpose for FB-LANGS D7 (U13 (a)): this drew the one-row phone bar exactly as before
  // FBQ-MID's wrap, its row not positioned and its menu anchors relative. Now its row is relative and
  // its anchors static, as the wrapped bar's, so its menus open from the row's right end too (see "on
  // the one-row phone bar").
  it("draws the one-row phone bar where its row fits: no break, one h-10 row, relative, 76 px high", () => {
    const html = markupOf(LONGEST, ONE_ROW);
    expect(html).not.toContain("basis-full");
    expect(tagsIn(html, "div").filter((attrs) => classesOf(attrs).includes("h-10")).map((attrs) => attr(attrs, "class"))).toEqual(["relative flex h-10 items-center gap-0.5"]);
    expect(barClassesIn(html)).toContain("h-[76px]");
    // Changed on purpose (fbqmid-fix): the wrapped bar's three menu anchors are static, so its menus
    // open from the row's right edge, and its row is relative (see "its menus"); the one-row bar's
    // anchors stayed relative then, each menu on its own button. Changed on purpose again for FB-LANGS
    // D7: the one-row bar's are static too. Past the break, the row's height and wrap and the bar's
    // height, the two draw the same.
    const wrapped = markupOf(LONGEST, WRAPPED);
    expect([wrapped, html].map((drawn) => drawn.match(/ class="static inline-flex flex-none"/g)?.length)).toEqual([3, 3]);
    expect(wrapped.replace(BREAK, "").replace(/ class="relative flex h-20[^"]*"/, ' class="relative flex h-10 items-center gap-0.5"')
      .replace("h-[calc(6.375rem+14px)]", "h-[76px]")).toBe(html);
  });
});

/** M5 c's row at its longest with the menu given open. */
const longestWith = (menu: BarMenu): BarState => playedAt({ ...P2_READING, rate: 0.75 }, quality([1080, 720, 360], 1080, 1080), { type: "menu", menu });

/** The elements an element holds, holes and words left out. */
const partsOf = (element: AnyElement): readonly AnyElement[] => slotsOf(element).filter((slot): slot is AnyElement => isValidElement(slot));
const isMenu = (element: AnyElement): boolean => element.props.role === "menu";

/** The row, and the open menu's anchor, the row's part that holds it, and the menu itself. */
function openIn(tree: ReactNode): { readonly row?: AnyElement; readonly anchor?: AnyElement; readonly menu?: AnyElement } {
  const row = rowOf(tree);
  const anchor = row === undefined ? undefined : partsOf(row).find((part) => elementsOf(part).some(isMenu));
  return { row, anchor, menu: anchor === undefined ? undefined : elementsOf(anchor).find(isMenu) };
}

/** An element's position classes, which decide the box its absolute children sit in: none is static. */
const positionOf = (element: AnyElement | undefined): readonly string[] =>
  (element === undefined ? [] : classNameOf(element).filter((cls) => ["static", "relative", "absolute", "fixed", "sticky"].includes(cls)));

/** A length class's value in CSS px at the root given, found by its prefix ("px-" finds px-2.5); NaN where the element sets none. */
function lengthBy(element: AnyElement, prefix: string, rootPx: number): number {
  const found = classNameOf(element).find((cls) => cls.startsWith(prefix));
  return found === undefined ? Number.NaN : lengthOf(found.slice(prefix.length), rootPx);
}

describe("its menus", () => {
  // Changed on purpose (fbqmid-fix): this pinned the wrapped bar's menus right on their own buttons,
  // each anchor relative and its menu right-0 bottom-full, as on the one-row phone bar then. Captions is
  // the second row's first button, so its 150 px menu, ending at the button's right edge, began up to
  // 22 px left of the player in a 320 px window at the default size, and up to 64 px under Larger
  // text, where the frame cut off its padding, its ticks and the first letters of each choice. Now
  // each menu opens from the second row's right edge: the row relative, the anchors static, and the
  // menu right-0 and bottom-[2.375rem], the second row's top, so it still sits right on the row.
  it("open from the second row's right edge, right on the row, with the phone bar's closer rows", () => {
    for (const menu of ["speed", "captions", "quality"] as const) {
      const html = markupOf(longestWith(menu), WRAPPED);
      expect(html.indexOf('role="menu"')).toBeGreaterThan(html.indexOf(BREAK));
      expect(menuClassesIn(html)).toEqual(expect.arrayContaining(["absolute", "right-0", "bottom-[2.375rem]"]));
      expect(menuClassesIn(html)).not.toContain("bottom-full");
      const { row, anchor } = openIn(treeOf(longestWith(menu), WRAPPED));
      expect([positionOf(row), positionOf(anchor)]).toEqual([["relative"], ["static"]]);
      expect(menuItemsIn(html).every(({ attrs }) => classesOf(attrs).includes("py-1"))).toBe(true);
    }
  });

  // The row is h-20. Its lines are the first row, the break, 0 px high, and the second row, each row
  // as high as its h-9 buttons, and content-evenly shares what is left in four equal spaces: above,
  // between and below them. So the second row's top is a space and a button above the row's bottom.
  it("sit right on the second row: their bottom is its top, worked out from the row's classes", () => {
    const { row, anchor } = openIn(treeOf(longestWith("speed"), WRAPPED));
    const button = anchor === undefined ? undefined : elementsOf(anchor).find((element) => element.type === "button");
    expect(row === undefined ? [] : classNameOf(row)).toEqual(expect.arrayContaining(["h-20", "flex-wrap", "content-evenly", "items-center"]));
    const [rowRem, buttonRem] = [row, button].map((element) => (element === undefined ? Number.NaN : lengthBy(element, "h-", 1)));
    const space = (rowRem - 2 * buttonRem) / 4;
    expect([rowRem, buttonRem, space]).toEqual([5, 2.25, 0.125]);
    expect(menuClassesIn(markupOf(longestWith("speed"), WRAPPED))).toContain(`bottom-[${space + buttonRem}rem]`);
  });
});

// Where a phone-bar menu opens across the player, worked out from the drawn classes as
// bar-layout.test.ts works out the rows: arithmetic, not checked in a browser. The bar spans the
// player, whose edges the frame cuts (uploaded-video.tsx: overflow-hidden), and the second row sits at
// the bar's right side (justify-end). A menu's box is its anchor while the anchor is relative, else the
// row while the row is, else the bar; the menu sits at the box's right edge (right-0), or at its left
// (left-0). The anchor's right edge is the bar's side and the row's parts after it, a gap before each,
// in from the player's right edge. Where the one row's parts need more than its width, as at its
// longest from 318 to 328 px of player at the default size (it may run into the bar's right side:
// bar-width.ts), a flex row lays them out from its left edge, the span that grows at its least, so
// each part sits that much further right (added for FB-LANGS D7, whose one-row cases read where the
// menus opened before as well as after). A menu is its minimum width, or its padding and its widest
// item: the item's sides, its tick, the gap and its words; its heading, in 11 px capitals, stays
// within the 150 px minimum here, so it never sets the width.

// The words' widths in CSS px at the bar's 13 px, in Inter. "0.75x" (1.7 px wider than "1.25x"),
// "1080p" and "Auto (1080p)" are W's, as bar-layout.test.ts reads them: the buttons' semibold, a
// little wider than the menus' items. The rest are estimates from Inter's usual widths, not measured,
// but for the name FB-LANGS gives a machine-translated track (P6): 122.9 px, as FBQ-MID's verify
// measured it in Inter (changed on purpose for FB-LANGS D7 from the estimated 120). None of the others
// comes near moving a menu off its 150 px minimum (about 96 px of words at the default size, 67 under
// Larger text) or a speed button off its 36 px (18.5 px of words); the translated name does, which is
// that case's point.
const TRANSLATED = "Espa\u00f1ol (translated)";
const WORDS_13PX: Readonly<Record<string, number>> = {
  "0.75x": 35.6, "1x": 13.4, "1.25x": 33.9, "1.5x": 26.6, "2x": 15.6, "3x": 15.6,
  Auto: 28.4, "Auto (720p)": 74.5, "Auto (1080p)": 81, "1080p": 38.4, "720p": 31.9, "360p": 31.9,
  Off: 22.7, English: 46.2, [TRANSLATED]: 122.9,
};

/** Words' width in CSS px on the bar: their width at 13 px, which the app's Larger text makes 0.875 rem; NaN for words the table lacks, which fails the check. */
function wordsPx(words: unknown, { rootPx, largerText }: BarPage): number {
  const at13 = typeof words === "string" && Object.hasOwn(WORDS_13PX, words) ? WORDS_13PX[words] : Number.NaN;
  return largerText ? (at13 * 0.875 * rootPx) / 13 : at13;
}

/** A part of the row's width: its button's w-9 for an icon; for words its min-w-9, or the words with px-2 at each side. */
function partWidth(part: AnyElement, page: BarPage): number {
  const button = elementsOf(part).find((element) => element.type === "button");
  if (button === undefined) return Number.NaN;
  const fixed = lengthBy(button, "w-", page.rootPx);
  if (!Number.isNaN(fixed)) return fixed;
  return Math.max(lengthBy(button, "min-w-", page.rootPx), 2 * lengthBy(button, "px-", page.rootPx) + wordsPx(button.props.children, page));
}

/** A menu's width: its minimum, or its padding at each side and its widest item's sides, tick, gap and words. */
function menuWidth(menu: AnyElement, page: BarPage): number {
  const items = elementsOf(menu).filter((element) => element.props.role === "menuitemradio").map((item) => {
    const [tick] = partsOf(item);
    const words = slotsOf(item).find((slot) => typeof slot === "string");
    const tickWidth = tick === undefined ? Number.NaN : lengthBy(tick, "w-", page.rootPx);
    return 2 * lengthBy(item, "px-", page.rootPx) + tickWidth + lengthBy(item, "gap-", page.rootPx) + wordsPx(words, page);
  });
  return Math.max(lengthBy(menu, "min-w-", page.rootPx), 2 * lengthBy(menu, "p-", page.rootPx) + Math.max(...items));
}

/** The row's gap between its parts: gap-x-0.5 on the wrapped row, gap-0.5 on the one row. */
function gapOf(row: AnyElement, rootPx: number): number {
  const across = lengthBy(row, "gap-x-", rootPx);
  return Number.isNaN(across) ? lengthBy(row, "gap-", rootPx) : across;
}

/** A part's least width in the row: its button's, or, for the span that grows, which holds none, its min-w-2. */
function leastWidth(part: AnyElement, page: BarPage): number {
  const holdsButton = elementsOf(part).some((element) => element.type === "button");
  return holdsButton ? partWidth(part, page) : lengthBy(part, "min-w-", page.rootPx);
}

/** How far the one row's parts run past its right end, in CSS px, at their least, given the row's width: 0 where they fit, and on the wrapped row. */
function overflowOf(row: AnyElement, room: number, gap: number, page: BarPage): number {
  if (classNameOf(row).includes("flex-wrap")) return 0;
  const parts = partsOf(row);
  return Math.max(0, parts.reduce((sum, part) => sum + leastWidth(part, page), gap * (parts.length - 1)) - room);
}

/** Where the open menu sits across a player of the width given: its left and right edges, in CSS px from the player's left edge. */
function menuEdges(tree: ReactNode, width: number, page: BarPage): { readonly left: number; readonly right: number } {
  const bar = barOf(tree);
  const { row, anchor, menu } = openIn(tree);
  if (bar === undefined || row === undefined || anchor === undefined || menu === undefined) return { left: Number.NaN, right: Number.NaN };
  const parts = partsOf(row);
  const side = lengthBy(bar, "px-", page.rootPx);
  const gap = gapOf(row, page.rootPx);
  const after = parts.slice(parts.indexOf(anchor) + 1).reduce((sum, part) => sum + gap + partWidth(part, page), 0);
  const anchorRight = width - side + overflowOf(row, width - 2 * side, gap, page) - after;
  const byAnchor = positionOf(anchor).includes("relative");
  const byRow = !byAnchor && positionOf(row).includes("relative");
  const box = byAnchor ? { left: anchorRight - partWidth(anchor, page), right: anchorRight } : { left: byRow ? side : 0, right: byRow ? width - side : width };
  const across = menuWidth(menu, page);
  return classNameOf(menu).includes("left-0") ? { left: box.left, right: box.left + across } : { left: box.right - across, right: box.right };
}

/** A player a menu opens in: what it is, its width in CSS px, and the page as it reads it. */
type Place = readonly [where: string, width: number, page: BarPage];

// The rows each window draws: at their longest, as usual, and with no quality button, as on an
// iPhone below iOS 17.1, where Safari's own player picks the size (P7 b), or for a video with one
// size (P4's note).
const ROWS: ReadonlyArray<readonly [what: string, reading: BarReading, updates: readonly BarUpdate[], menus: readonly BarMenu[]]> = [
  ["at its longest", { ...P2_READING, rate: 0.75 }, [quality([1080, 720, 360], 1080, 1080)], ["captions", "speed", "quality"]],
  ["as usual, 1x on Auto", P2_READING, [quality([1080, 720, 360], "auto", 720)], ["captions", "speed", "quality"]],
  ["with no quality button, at 1x", P2_READING, [], ["captions", "speed"]],
];
/** The automatic English track and the machine-translated one FB-LANGS adds (P6). */
const WITH_TRANSLATED: readonly CaptionChoice[] = [...ENGLISH, { language: "es", label: TRANSLATED }];
type Case = { readonly what: string; readonly width: number; readonly page: BarPage; readonly state: BarState; readonly tracks: readonly CaptionChoice[] };

/** Each row's menus open in each window, with English alone, and the captions menu with the translated track too. */
const casesIn = (windows: readonly Place[]): readonly Case[] => windows.flatMap(([where, width, page]) => ROWS.flatMap(([what, reading, updates, menus]) => [
  ...menus.map((menu) => ({ what: `${where}, ${what}: ${menu}`, width, page, state: playedAt(reading, ...updates, { type: "menu", menu }), tracks: ENGLISH })),
  { what: `${where}, ${what}: captions, with a translated track`, width, page, state: playedAt(reading, ...updates, { type: "menu", menu: "captions" }), tracks: WITH_TRANSLATED },
]));

/** The cases, drawn as given, whose open menu runs past either edge of the player, each with where it sits. */
const outsideIn = (cases: readonly Case[], drawn: { readonly look: "phone"; readonly wrap: boolean }): readonly string[] => cases
  .map(({ what, width, page, state, tracks }) => ({ what, width, ...menuEdges(treeOf(state, { ...drawn, fullScreen: page.fullScreen, tracks }), width, page) }))
  .filter(({ width, left, right }) => !(left >= 0 && right <= width))
  .map(({ what, width, left, right }) => `${what}: ${left.toFixed(1)} to ${right.toFixed(1)} of ${width}`);

describe("its menus stay inside the frame", () => {
  // The review's case: the second row at its longest in a 320 px window, 286 px of player at the
  // default size and 280 px under Larger text. The 150 px captions menu, on its button, began 22 and
  // 64 px left of the player; from the row's right edge it begins 126 and about 118 px in from it.
  it("opens the captions menu inside the frame at 286 px (the default size, 0.75x and 1080p) and at 280 px (Larger text)", () => {
    const captions = treeOf(longestWith("captions"), WRAPPED);
    const atDefault = menuEdges(captions, playerWidthIn(320), DEFAULT_SIZE);
    const underLarger = menuEdges(captions, playerWidthIn(320, { root: LARGER_TEXT }), LARGER);
    expect(atDefault.left).toBeGreaterThanOrEqual(0);
    expect(underLarger.left).toBeGreaterThanOrEqual(0);
    expect([atDefault.left, atDefault.right]).toEqual([126, 276]);
    expect([underLarger.left, underLarger.right]).toEqual([118.125, 268.125]);
  });

  // Every menu in each window where the row wraps, in the page and in full screen, with the row at its
  // longest, as usual, and with no quality button (ROWS). The second row is then captions, the speed
  // and full screen, so a menu opening rightward from the captions button's left edge would run past
  // the player's right edge, by 28 px at 1x at the default size. And the captions menu with the
  // machine-translated track FB-LANGS adds (P6), about 177 px wide, 221 under Larger text.
  const WINDOWS: readonly Place[] = [
    ["a 320 px window", playerWidthIn(320), DEFAULT_SIZE],
    ["a 320 px window under Larger text", playerWidthIn(320, { root: LARGER_TEXT }), LARGER],
    ["a 360 px phone under Larger text", playerWidthIn(360, { root: LARGER_TEXT }), LARGER],
    ["a 390 px phone under Larger text", playerWidthIn(390, { root: LARGER_TEXT }), LARGER],
    ["a 320 px screen in full screen", 320, { ...DEFAULT_SIZE, fullScreen: true }],
    ["a 320 px screen in full screen under Larger text", 320, { ...LARGER, fullScreen: true }],
    ["a 390 px phone in full screen under Larger text", 390, { ...LARGER, fullScreen: true }],
  ];
  const CASES = casesIn(WINDOWS);

  it("opens every menu inside the frame wherever the row wraps, in the page and in full screen", () => {
    expect(WINDOWS.map(([, width, page]) => barLayout(width, page))).toEqual(WINDOWS.map(() => WRAPPED));
    expect(CASES).toHaveLength(WINDOWS.length * (3 + 3 + 2 + 3));
    expect(outsideIn(CASES, WRAPPED)).toEqual([]);
  });
});

// FB-LANGS D7 (U13 (a), the owner's answer of 12 Dec): on the one-row phone bar every menu opens at
// the row's right end too, as the wrapped bar's do, the menu's one rule on the phone bar. Each menu
// opened on its own button before, so the captions menu, ending at its button's right edge, began
// past the player's left edge with the machine-translated track's name at its longest row: by up to
// about 7 px from 318 to 334 px of player at the default size, about 19.5 px under Larger text from
// 385 to 415 px, and about 7.6 px in full screen under Larger text. The widths: where the row stops
// wrapping (bar-width.ts), where the row at its longest fits, and past it where that menu still ran
// over. From where the row stops wrapping to where it fits, the row at its longest runs into the
// bar's right side, so there these cases say only whether a menu is inside, not where.
describe("on the one-row phone bar, its menus stay inside the frame", () => {
  const WINDOWS: readonly Place[] = [
    ["318 px of player, where the row stops wrapping", 318, DEFAULT_SIZE],
    ["328 px, where the row at its longest fits", 328, DEFAULT_SIZE],
    ["334 px", 334, DEFAULT_SIZE],
    ["385 px under Larger text, where the row stops wrapping", 385, LARGER],
    ["396 px under Larger text, where the row at its longest about fits", 396, LARGER],
    ["415 px under Larger text", 415, LARGER],
    ["a 328 px screen in full screen, where the row stops wrapping", 328, { ...DEFAULT_SIZE, fullScreen: true }],
    ["a 397 px screen in full screen under Larger text, where the row stops wrapping", 397, { ...LARGER, fullScreen: true }],
    ["a 420 px screen in full screen under Larger text, where the row at its longest fits", 420, { ...LARGER, fullScreen: true }],
  ];
  const CASES = casesIn(WINDOWS);

  it("opens every menu inside the frame wherever the row doesn't wrap, in the page and in full screen, the translated track's captions menu too", () => {
    expect(WINDOWS.map(([, width, page]) => barLayout(width, page))).toEqual(WINDOWS.map(() => ONE_ROW));
    expect(CASES).toHaveLength(WINDOWS.length * (3 + 3 + 2 + 3));
    expect(outsideIn(CASES, ONE_ROW)).toEqual([]);
  });

  it("opens each menu from the row's right edge, right on the row, with the phone bar's closer rows", () => {
    for (const menu of ["speed", "captions", "quality"] as const) {
      const html = markupOf(longestWith(menu), ONE_ROW);
      expect(menuClassesIn(html)).toEqual(expect.arrayContaining(["absolute", "right-0", "bottom-[2.375rem]"]));
      expect(menuClassesIn(html)).not.toContain("bottom-full");
      const { row, anchor } = openIn(treeOf(longestWith(menu), ONE_ROW));
      expect([positionOf(row), positionOf(anchor)]).toEqual([["relative"], ["static"]]);
      expect(menuItemsIn(html).every(({ attrs }) => classesOf(attrs).includes("py-1"))).toBe(true);
    }
  });

  // The row is h-10 and its h-9 buttons sit in the middle of it (items-center), so their top, where
  // bottom-full set a menu on its own button, is half the difference and a button above the row's
  // bottom: the menu opens as high as before.
  it("sits as high as on its button: its bottom is the buttons' top, worked out from the row's classes", () => {
    const { row, anchor } = openIn(treeOf(longestWith("speed"), ONE_ROW));
    const button = anchor === undefined ? undefined : elementsOf(anchor).find((element) => element.type === "button");
    expect(row === undefined ? [] : classNameOf(row)).toEqual(expect.arrayContaining(["h-10", "items-center"]));
    const [rowRem, buttonRem] = [row, button].map((element) => (element === undefined ? Number.NaN : lengthBy(element, "h-", 1)));
    expect([rowRem, buttonRem]).toEqual([2.5, 2.25]);
    expect(menuClassesIn(markupOf(longestWith("speed"), ONE_ROW))).toContain(`bottom-[${(rowRem - buttonRem) / 2 + buttonRem}rem]`);
  });
});

// Full screen on an Android phone held upright under Larger text (P8, P7's note): the player is the
// screen, and the bar over the picture has no fixed height, so the second row simply grows it.
describe("in full screen", () => {
  it("wraps over the picture where the screen's row would be cut, the bar growing with its rows", () => {
    const page: BarPage = { ...LARGER, fullScreen: true };
    expect(barLayout(390, page)).toEqual(WRAPPED);
    const html = markupOf(LONGEST, { ...WRAPPED, fullScreen: true });
    expect(html.split(BREAK)).toHaveLength(2);
    const [, second] = html.split(BREAK);
    expect(barButtonsIn(second)).toEqual(["Captions", "Speed: 0.75x", "Quality: 1080p", "Exit full screen"]);
    expect(barClassesIn(html).filter((cls) => cls.startsWith("h-"))).toEqual([]);
    expect(tagsIn(html, "div").some((attrs) => classesOf(attrs).includes("h-20"))).toBe(true);
  });
});
