// The learner's control bar's height, and the room the video's frame keeps for it under the picture
// (bar-room.ts), for each of the bar's three looks and the phone bar's second row (board row FBQ-MID:
// the owner's approved mock of 11 Dec, od-mocks-fbqmid-1211, Q6 c and "Also, unless you say
// otherwise"): the middle bar is 64 px high, as the wide one; the phone bar keeps its fixed 76 px where
// its row fits; and where its buttons wrap it grows by a row, 116 px at the browser's default text
// size, its height following the text under Larger text, about 135 px, in place of a fixed 76 px. The
// room is the bar's height to the pixel, so the bar neither covers the frame's edge nor leaves a gap.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { barHeight, barRoom } from "@/components/lesson/player-bar/bar-room";
import type { BarLook } from "@/lib/player/bar-width";

const LAYOUTS: ReadonlyArray<readonly [look: BarLook, wrap: boolean]> = [["wide", false], ["middle", false], ["phone", false], ["phone", true]];
const ROOTS = Array.from({ length: 97 }, (_, index) => 8 + index / 4);

/** A length class's value in CSS px at a root font size: Tailwind's spacing scale (h-16 is 4 rem), a px value, or a calc of rem and px. */
function lengthOf(cls: string, rootPx: number): number {
  const value = cls.replace(/^(?:h|pb)-/, "");
  if (/^\d+$/.test(value)) return (Number(value) / 4) * rootPx;
  const px = /^\[(\d+(?:\.\d+)?)px\]$/.exec(value);
  if (px !== null) return Number(px[1]);
  const calc = /^\[calc\((\d+(?:\.\d+)?)rem\+(\d+(?:\.\d+)?)px\)\]$/.exec(value);
  if (calc !== null) return Number(calc[1]) * rootPx + Number(calc[2]);
  return Number.NaN;
}

// The phone bar's parts from top to bottom, from its classes (bar-view.tsx, bar-sliders.tsx): the
// bar's pt-0.5 and pb-1.5, the seek bar's h-4, the times under it, -mt-0.5 with a 14 px line
// (leading-[14px]), and each row of buttons, h-10. In rem, but for the times' line.
const phoneBarParts = (rootPx: number, rows: number): number => (0.125 + 1 - 0.125 + rows * 2.5 + 0.375) * rootPx + 14;

describe("the bar's height for each look", () => {
  it("is 64 px on the wide and middle bars, 76 px on the phone bar, and 116 px wrapped, at the browser's default text size", () => {
    expect(LAYOUTS.map(([look, wrap]) => barHeight(look, wrap))).toEqual(["h-16", "h-16", "h-[76px]", "h-[calc(6.375rem+14px)]"]);
    expect(LAYOUTS.map(([look, wrap]) => lengthOf(barHeight(look, wrap), 16))).toEqual([64, 64, 76, 116]);
  });

  // M5's note and Q6 c: under Larger text a row is 47.5 px, so a fixed px height would cut into the
  // second row; the wrapped bar's height follows the text. The phone bar where its row fits keeps its
  // fixed 76 px: its parts' 88 px give up the row's spare height and most of its bottom side, and
  // nothing is cut (as built).
  it("follows the text on the wrapped phone bar, about 135 px under Larger text; the phone bar where its row fits keeps its fixed 76 px", () => {
    expect(LAYOUTS.map(([look, wrap]) => lengthOf(barHeight(look, wrap), 19))).toEqual([76, 76, 76, 135.125]);
    expect(Math.round(phoneBarParts(19, 1))).toBe(88);
  });

  it("is the wrapped bar's parts, two rows of buttons, at every root; and the phone bar's fixed 76 px is its one row's at the default size", () => {
    const off = ROOTS.filter((rootPx) => Math.abs(lengthOf(barHeight("phone", true), rootPx) - phoneBarParts(rootPx, 2)) > 1e-9);
    expect(off).toEqual([]);
    expect([phoneBarParts(16, 1), phoneBarParts(16, 2)]).toEqual([lengthOf(barHeight("phone", false), 16), 116]);
  });
});

describe("the room under the picture", () => {
  it("is exactly the bar's height for each look and the wrap, at every root", () => {
    expect(LAYOUTS.map(([look, wrap]) => barRoom(look, wrap))).toEqual(["pb-16", "pb-16", "pb-[76px]", "pb-[calc(6.375rem+14px)]"]);
    const off = LAYOUTS.flatMap(([look, wrap]) => ROOTS.filter((rootPx) => lengthOf(barRoom(look, wrap), rootPx) !== lengthOf(barHeight(look, wrap), rootPx)));
    expect(off).toEqual([]);
  });

  // Before the frame's width is first read: a server's render, or a frame hidden with display: none.
  // The guess is unchanged: 76 px below Tailwind's sm breakpoint and 64 px from it.
  it("keeps the window's guess until the frame's width is read, whatever the wrap", () => {
    expect([barRoom(null, false), barRoom(null, true)]).toEqual(["pb-[76px] sm:pb-16", "pb-[76px] sm:pb-16"]);
  });

  // Tailwind finds a class only where it is written out whole, as in any file under src.
  it("writes every class it gives out whole in bar-room.ts, where Tailwind reads it", () => {
    const source = readFileSync(join(__dirname, "..", "..", "..", "src", "components", "lesson", "player-bar", "bar-room.ts"), "utf8");
    const given = [...LAYOUTS.flatMap(([look, wrap]) => [barHeight(look, wrap), barRoom(look, wrap)]), barRoom(null, false)].flatMap((classes) => classes.split(" "));
    expect(given.filter((cls) => !source.includes(`"${cls}"`) && !source.includes(`"${cls} `) && !source.includes(` ${cls}"`))).toEqual([]);
  });
});
