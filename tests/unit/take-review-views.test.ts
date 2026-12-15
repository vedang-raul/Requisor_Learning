// R1's take and its trim (board row TK; the trim mock of 11 Dec, Open Design project requisor-feedback-1211,
// recorder-trim.html, R1 at :376 and R2 at :396; the owner took every default that day), as the views draw them: the
// take's video, the timeline under it with its kept piece, playhead and two handles, and the ruler, on the left; the
// Trim before upload box, with the editor's typed times, Play the edit, Reset and the length line inside its
// fieldset, then the put box TakePanel hands in, on the right. The views call no hooks, so a test calls them and reads
// every handler from the tree they return. The mock draws a take of 12:41 (761 s), at 3:05 in R1, and trimmed to 0:04
// and 12:31 at 6:20 in R2: these tests take its numbers as drawn. Every word is take-words.ts's or editor-words.ts's.
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { takeReviewView, type TakeReviewViewProps } from "@/components/tutor/take-review-views";
import type { TrimHandlers } from "@/components/tutor/trim-controls";
import { Button } from "@/components/ui/button";
import { TAKE_TRIM } from "@/lib/uploads/take-words";
import type { Edit } from "@/lib/video/edit-cuts";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import { openTakeTrim, takeTrimFrame } from "@/lib/video/take-trim-frame";
import { moveTrim } from "@/lib/video/trim-input";
import { trimsAcross, widerThanRoom } from "./video/fixtures/held-room";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const URL = "blob:http://localhost:3000/5d1c7a2e-0f4b-4c8e-9a61-2b3c4d5e6f70";
/** The mock's take, 12:41, under the dev account's cap. */
const TAKE_SECONDS = 761;
const CAP = 1800;
/** R1's playhead, 3:05, and R2's, 6:20. */
const R1_AT = 185;
const R2_AT = 380;

/** The rv-grid: one column under 900 px (the design's section 5, item 5 a), the take beside the editor's 380 px column from there. */
const GRID = "grid items-start gap-4 min-[900px]:grid-cols-[minmax(0,1fr)_380px]";
/**
 * The left column has no gap of its own: the mock's stack-sm is overridden by its tbar's 6 px margins (the later rule),
 * which the timeline's box keeps above and below the track, so the handles stand up to the take's bottom edge as drawn.
 * The right column is the mock's stack.
 */
const RIGHT = "space-y-3";
/** The take's video, as today's R1 draws it. */
const VIDEO = "aspect-video w-full rounded-xl bg-black";
/** The timeline and the ruler, inset 7 px so the end handles stay inside the column (the mock's tbar margin). */
const INSET = "mx-[7px]";
/** The track: the editor's (28 px, zinc-200, rounded), with the kept part in the brand colour. */
const TRACK = "relative h-7 overflow-hidden rounded-lg border border-border bg-zinc-200";
const KEPT = "absolute inset-y-0 bg-primary/70";
/** The ruler under it: the mock's ruler at, 14 px of 11 px type, each tick placed as the editor's views place theirs. */
const RULER = "relative h-3.5 text-[11px] text-zinc-600";
const TICKS = ["absolute top-0", "absolute top-0 -translate-x-1/2", "absolute top-0 -translate-x-1/2", "absolute top-0 -translate-x-1/2", "absolute top-0 -translate-x-full"];
/** The Trim before upload box: the wizard's white box, 14 px by 16 px (the mock's box tbox). */
const BOX = "rounded-xl border border-border bg-white px-4 py-3.5";
/** Play the edit and Reset's row (the mock's row mt-12), and the length line under it (t-xs c-500 mt-8). */
const BUTTONS = "mt-3 flex flex-wrap items-center gap-2";
// Changed on purpose by TK's fix (the wiring review of 11 Dec): the length line's row is always drawn, so the first
// trim, a time typed and committed by the blur of a click on Use this take, changes only its text and never moves the
// button 24 px down under that click (D9). It was drawn only once trimmed. Changed on purpose again by the D9 fix of
// 14 Dec (board row TK-L7, check 7 of the browser checks that day): the row's one-line min-h-4 let a line that wraps
// under Larger text at phone widths add a line on the first trim, moving the button 19 px. The row now holds the room
// of the take's widest length line instead (heldLine): one grid cell, as tall as that line is at the window's width
// and text size, the line over the room once there is one. Changed on purpose by TKFIX-5 (15 Dec): the row sets the
// tabular digits for both cells; they were on the room alone.
const LENGTH = "grid tabular-nums mt-2 text-xs text-zinc-500";
/** A held row's room: invisible, hidden from screen readers, in the row's one cell, its digits the row's. */
const ROOM = "invisible col-start-1 row-start-1";
/** The line over its room, in the same cell. */
const OVER_ROOM = "col-start-1 row-start-1";
/** The mock's take's length line's room: both times its length, the widest a trim of it can show. */
const ROOM_TEXT = "Edit runs 12:41 of the original 12:41";
/**
 * Play the edit, the mock's btn-sm btn-dark: the editor's dark button at the small size. Off by aria-disabled, as the
 * trim's nudges are (the review of 11 Dec), so a press that turns it off keeps its focus; disabled dims it too while
 * the fieldset waits.
 */
const PLAY = "focus-ring inline-flex h-8 items-center gap-2 rounded-lg bg-zinc-900 px-3 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
/** Reset, the mock's btn-sm btn-ghost, as the app's ghost Button; off by aria-disabled, with no hover. */
const RESET = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-zinc-700";

type Props = Readonly<Record<string, unknown>>;
type Fn = (event?: unknown) => void;
const propsOf = (element: ReactElement): Props => element.props as Props;
const classOf = (element: ReactElement): string => String(propsOf(element).className ?? "");
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  return [node, ...elementsOf((node.props as { readonly children?: ReactNode }).children)];
}
const kidsOf = (element: ReactElement): readonly ReactElement[] =>
  [propsOf(element).children].flat(Infinity).filter((child): child is ReactElement => isValidElement(child));
/** An element's children, with a fragment's own children in its place, as the page gets them. */
const flatKids = (element: ReactElement): readonly ReactElement[] => kidsOf(element).flatMap((kid) => (kid.type === React.Fragment ? flatKids(kid) : [kid]));
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const one = (found: readonly ReactElement[]): ReactElement => {
  if (found.length !== 1) throw new Error(`${found.length} elements, not one`);
  return found[0];
};
const ofType = (tree: ReactElement, type: unknown): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === type);
const withRole = (tree: ReactElement, role: string): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === role);
/** A held row's room in the markup, which shows nothing (it is invisible) and says nothing (it is aria-hidden). */
const HIDDEN_ROOM = /<span aria-hidden="true" class="invisible [^"]*">[^<]*<\/span>/g;
/**
 * The markup's text, tags left out, so lines split across elements read as they show. Changed on purpose by the D9 fix
 * of 14 Dec: a held row's room is left out, as it neither shows nor reads.
 */
const visibleText = (tree: ReactElement): string =>
  renderToStaticMarkup(tree).replace(HIDDEN_ROOM, " ").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** A held row's cells: its room, then the line over it once there is one; each its tag, class, aria-hidden, text. */
const cellsOf = (row: ReactElement): readonly unknown[] => kidsOf(row).map((cell) => [cell.type, classOf(cell), propsOf(cell)["aria-hidden"], textIn(cell)]);
/** The fieldset's last row: the length line's. */
const lengthRowIn = (tree: ReactElement): ReactElement => {
  const kids = flatKids(one(ofType(tree, "fieldset")));
  return kids[kids.length - 1];
};
/** The one element whose own text is exactly this, a button or a line: the innermost that reads it. */
function reading(tree: ReactElement, text: string): ReactElement {
  const found = elementsOf(tree).filter((element) => textIn(element) === text)
    .filter((element, _index, all) => !all.some((other) => other !== element && elementsOf(element).includes(other)));
  return one(found);
}
/** The time box a row's label names. */
function boxOf(tree: ReactElement, word: string): ReactElement {
  const label = one(ofType(tree, "label").filter((each) => textIn(each) === word));
  return one(ofType(tree, "input").filter((input) => propsOf(input).id === propsOf(label).htmlFor));
}

const trimHandlers = (): { readonly [K in keyof TrimHandlers]: jest.Mock } => ({
  move: jest.fn(), key: jest.fn(), nudge: jest.fn(), type: jest.fn(), leave: jest.fn(), here: jest.fn(), draft: jest.fn(), seek: jest.fn(),
});
type Calls = { readonly metadata: jest.Mock; readonly playEdit: jest.Mock; readonly reset: jest.Mock; readonly trim: ReturnType<typeof trimHandlers> };
let calls: Calls;
beforeEach(() => {
  calls = { metadata: jest.fn(), playEdit: jest.fn(), reset: jest.fn(), trim: trimHandlers() };
});

function opened(): Edit {
  const edit = openTakeTrim(TAKE_SECONDS, CAP);
  if (edit === null) throw new Error("no trim for the mock's take");
  return edit;
}
/** R2's moment: the handles moved to 0:04 and 12:31. */
const trimmed = (): Edit => moveTrim(moveTrim(opened(), "start", 4), "end", 751);

/** The shell's ref on the take's video, which the views hand to the element. */
const REF = { current: null };
/** The put box TakePanel hands in: a stand-in, drawn as it is. */
const PUT = createElement("div", { id: "put-box" }, "Put it in your lesson");

const view = (edit: Edit = opened(), at: number = R1_AT, changes: Partial<TakeReviewViewProps> = {}): ReactElement => takeReviewView({
  url: URL, video: REF, frame: takeTrimFrame(edit, at), draft: null, waiting: false, playing: false, put: PUT,
  onMetadata: calls.metadata, onTrim: calls.trim, onPlayEdit: calls.playEdit, onReset: calls.reset, ...changes,
});

/** The two buttons under the rows, each as it is drawn: its type, whether it is off, and whether it has a handler. */
const buttonsOf = (tree: ReactElement): readonly unknown[] => [EDITOR_WORDS.playEdit, TAKE_TRIM.reset].map((word) => {
  const button = reading(tree, word);
  return [button.type === Button ? "Button" : button.type, propsOf(button)["aria-disabled"], typeof propsOf(button).onClick];
});

describe("R1's take and its trim, drawn", () => {
  it("R1 as the mock draws it: the take, its timeline and the ruler on the left; Trim before upload, then the put box, on the right", () => {
    const tree = view();
    expect([tree.type, classOf(tree)]).toEqual(["div", GRID]);
    const [left, right] = kidsOf(tree);
    expect([kidsOf(tree).length, propsOf(left).className, classOf(right)]).toEqual([2, undefined, RIGHT]);
    // The left column: the take's video with the shell's ref, which tells the shell when the take's length is read; then
    // the timeline and the ruler in their inset.
    const [video, inset] = kidsOf(left);
    const { src, controls, preload, onLoadedMetadata } = propsOf(video);
    expect([video.type, src, controls, preload, onLoadedMetadata, (video as unknown as { readonly ref: unknown }).ref, classOf(video)])
      .toEqual(["video", URL, true, "metadata", calls.metadata, REF, VIDEO]);
    expect([kidsOf(left).length, classOf(inset), kidsOf(inset).length]).toEqual([2, INSET, 2]);
    // The track: its text alternative in a take's words, and one kept piece, the whole take; the playhead and the two
    // handles over it are the editor's (trim-controls.tsx), at 3:05 and at the take's two ends.
    const track = one(withRole(tree, "img"));
    expect([classOf(track), propsOf(track)["aria-label"]]).toEqual([TRACK, "Timeline, 12:41 in all: playhead at 3:05. Edited length 12:41."]);
    expect(kidsOf(track).map((piece) => [piece.type, classOf(piece), propsOf(piece).style])).toEqual([["span", KEPT, { left: "0%", width: "100%" }]]);
    const handles = withRole(tree, "slider").map((handle) => [propsOf(handle)["aria-label"], propsOf(handle).style, propsOf(handle)["aria-valuetext"]]);
    expect(handles).toEqual([[EDITOR_WORDS.startAt, { left: "0%" }, "0:00.0"], [EDITOR_WORDS.endAt, { left: "100%" }, "12:41.0"]]);
    // The playhead: the one span hidden from screen readers, which the track's label reads out instead.
    const playheads = elementsOf(tree).filter((element) => element.type === "span" && propsOf(element)["aria-hidden"] === "true");
    expect(playheads.map((playhead) => propsOf(playhead).style)).toEqual([{ left: "24.31%" }]);
    // The ruler: the editor's steps for 12:41, read out by the track's label, so hidden from screen readers.
    const ruler = kidsOf(inset)[1];
    expect([classOf(ruler), propsOf(ruler)["aria-hidden"]]).toEqual([RULER, "true"]);
    expect(kidsOf(ruler).map((tick) => [textIn(tick), propsOf(tick).style, classOf(tick)])).toEqual([
      ["0:00", { left: "0%" }, TICKS[0]], ["3:00", { left: "23.65%" }, TICKS[1]], ["6:00", { left: "47.31%" }, TICKS[2]], ["9:00", { left: "70.96%" }, TICKS[3]],
      ["12:41", { left: "100%" }, TICKS[4]],
    ]);
    // The right column: the Trim before upload box, then the put box as it was handed in.
    const [box, put] = kidsOf(right);
    expect([kidsOf(right).length, classOf(box), put]).toEqual([2, BOX, PUT]);
    const group = one(kidsOf(box));
    expect([group.type, propsOf(group).disabled]).toEqual(["fieldset", false]);
    // Every word in the order the mock draws it: the ruler's, the group's, then Play the edit and Reset, then the put box's.
    expect(visibleText(tree)).toBe([
      "0:00 3:00 6:00 9:00 12:41", TAKE_TRIM.legend, EDITOR_WORDS.trimHelp,
      EDITOR_WORDS.startAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setStartHere,
      EDITOR_WORDS.endAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setEndHere,
      EDITOR_WORDS.playEdit, TAKE_TRIM.reset, "Put it in your lesson",
    ].join(" "));
    // The time boxes in tenths. Each id is on the page once, tied to its row's label: the recorder's tab has no editor.
    expect([propsOf(boxOf(tree, EDITOR_WORDS.startAt)).value, propsOf(boxOf(tree, EDITOR_WORDS.endAt)).value]).toEqual(["0:00.0", "12:41.0"]);
    const markup = renderToStaticMarkup(tree);
    const ids = ofType(tree, "input").map((input) => String(propsOf(input).id));
    expect([ids.length, new Set(ids).size, ids.map((id) => markup.split(`id="${id}"`).length - 1)]).toEqual([2, 2, [1, 1]]);
    // Nothing trimmed: Play the edit on, which plays the whole take; Reset off, with no handler; no length line.
    // Changed on purpose by the D9 fix of 14 Dec: the markup holds the line's room, which neither shows nor reads, so
    // no line is read from what shows (it was read from the markup).
    expect(buttonsOf(tree)).toEqual([["button", undefined, "function"], ["Button", true, "undefined"]]);
    expect(visibleText(tree)).not.toContain("Edit runs");
  });

  it("R2 as the mock draws it: trimmed to 0:04 and 12:31, the kept piece between the handles, Reset on and the length line", () => {
    const tree = view(trimmed(), R2_AT);
    const track = one(withRole(tree, "img"));
    expect(propsOf(track)["aria-label"]).toBe("Timeline, 12:41 in all: playhead at 6:20. Edited length 12:27.");
    expect(kidsOf(track).map((piece) => propsOf(piece).style)).toEqual([{ left: "0.53%", width: "98.16%" }]);
    expect(withRole(tree, "slider").map((handle) => propsOf(handle).style)).toEqual([{ left: "0.53%" }, { left: "98.69%" }]);
    expect([propsOf(boxOf(tree, EDITOR_WORDS.startAt)).value, propsOf(boxOf(tree, EDITOR_WORDS.endAt)).value]).toEqual(["0:04.0", "12:31.0"]);
    expect(buttonsOf(tree)).toEqual([["button", undefined, "function"], ["Button", undefined, "function"]]);
    // Inside the fieldset, after the two rows: Play the edit and Reset, then "Edit runs 12:27 of the original 12:41".
    // Changed on purpose by the D9 fix of 14 Dec: the line is the row's second cell, over the row's room.
    const group = one(ofType(tree, "fieldset"));
    const [buttons, length] = flatKids(group).slice(-2);
    expect([flatKids(group).length, classOf(buttons), kidsOf(buttons).map(textIn), length.type, classOf(length), cellsOf(length)[1]])
      .toEqual([6, BUTTONS, [EDITOR_WORDS.playEdit, TAKE_TRIM.reset], "p", LENGTH, ["span", OVER_ROOM, undefined, "Edit runs 12:27 of the original 12:41"]]);
    // Changed on purpose by TK's fix: R1, with nothing trimmed, has the length line's row too, so it ends the fieldset
    // as R2's line does (it was the buttons' row, the line added under it once trimmed). Changed on purpose again by
    // the D9 fix of 14 Dec: that row holds its room alone (it was empty).
    const r1Group = one(ofType(view(), "fieldset"));
    expect(flatKids(r1Group).map((kid) => classOf(kid)).slice(-2)).toEqual([BUTTONS, LENGTH]);
    expect(cellsOf(flatKids(r1Group)[5])).toEqual([["span", ROOM, "true", ROOM_TEXT]]);
    expect(visibleText(tree)).toContain(`${EDITOR_WORDS.setEndHere} ${EDITOR_WORDS.playEdit} ${TAKE_TRIM.reset} Edit runs 12:27 of the original 12:41 Put it in your lesson`);
  });

  // TK's fix (the wiring review of 11 Dec): the mousedown of a click on Use this take blurs a typed time, which commits
  // the first trim before the mouseup (D9). Had that added a row above the put box, the button would move 24 px down
  // under the pointer and the click would press nothing; the row is held, so only its text changes.
  // Changed on purpose by the D9 fix of 14 Dec: the row holds the same room whole and trimmed, the line over it once
  // trimmed (the row was empty while whole, and held the line alone once trimmed).
  it("the length line's row has the same element, class and place in the fieldset whether the trim is whole or touched", () => {
    const rowOf = (edit: Edit) => {
      const kids = flatKids(one(ofType(view(edit, R2_AT), "fieldset")));
      const last = kids[kids.length - 1];
      return { count: kids.length, type: last.type, className: classOf(last), cells: cellsOf(last) };
    };
    const started = moveTrim(opened(), "start", 4);
    const room = ["span", ROOM, "true", ROOM_TEXT];
    expect([rowOf(opened()), rowOf(started), rowOf(trimmed())]).toEqual([
      { count: 6, type: "p", className: LENGTH, cells: [room] },
      { count: 6, type: "p", className: LENGTH, cells: [room, ["span", OVER_ROOM, undefined, "Edit runs 12:37 of the original 12:41"]] },
      { count: 6, type: "p", className: LENGTH, cells: [room, ["span", OVER_ROOM, undefined, "Edit runs 12:27 of the original 12:41"]] },
    ]);
    // Whole, it holds its room alone, which reads as nothing, to the eye and to a screen reader: the row itself is
    // aria-hidden while it holds no line (review TKFIX-3 of 14 Dec).
    expect(renderToStaticMarkup(view())).toContain(`<p aria-hidden="true" class="${LENGTH}"><span aria-hidden="true" class="${ROOM}">${ROOM_TEXT}</span></p></fieldset>`);
  });

  // The D9 fix of 14 Dec (board row TK-L7; check 7 of the browser checks that day): a one-line reserve, min-h-4, held
  // the row for a line that fits on one line. Under Larger text at 360 px, the line of a take over an hour ("Edit runs
  // 1:02:27 of the original 1:02:41") needs two, and at 320 px so does a short take's; the first trim then added a
  // line, and Use this take moved 19 px. The row now holds the take's widest length line itself, so it is as tall as
  // that line is at any width and text size, before the first trim as after it.
  it("the length row holds the room of the take's widest length line, not a fixed height, from before the first trim; the room neither shows nor reads", () => {
    const hourLong = openTakeTrim(3761, 14_400);
    const tenSeconds = openTakeTrim(10, CAP);
    if (hourLong === null || tenSeconds === null) throw new Error("no trim for the takes");
    const rooms = [
      [opened(), ROOM_TEXT], [hourLong, "Edit runs 1:02:41 of the original 1:02:41"], [tenSeconds, "Edit runs 0:10 of the original 0:10"],
    ] as const;
    for (const [edit, room] of rooms) {
      const row = lengthRowIn(view(edit, 0));
      // No height of its own, which would hold one line, or two, whatever the line needs here: the room is the reserve.
      expect(classOf(row).split(" ").filter((name) => /^(min-|max-)?h-/.test(name))).toEqual([]);
      // Before the first trim: the room alone, invisible (visibility: hidden) and aria-hidden, its digits the row's.
      expect(cellsOf(row)).toEqual([["span", ROOM, "true", room]]);
      // Holding only its room, the row itself is hidden from screen readers too: no empty paragraph (review TKFIX-3).
      expect(propsOf(row)["aria-hidden"]).toBe("true");
    }
    // After the first trim: the same room, the line over it in the same cell, so the cell is as tall as the taller.
    const trimmedRow = lengthRowIn(view(moveTrim(hourLong, "start", 4), 0));
    expect(cellsOf(trimmedRow)).toEqual([
      ["span", ROOM, "true", "Edit runs 1:02:41 of the original 1:02:41"], ["span", OVER_ROOM, undefined, "Edit runs 1:02:37 of the original 1:02:41"],
    ]);
    // Once the line shows, the row reads as the line.
    expect(propsOf(trimmedRow)["aria-hidden"]).toBeUndefined();
    expect(visibleText(view(hourLong, 0))).not.toContain("Edit runs");
  });

  // TKFIX-5, measured in Chrome and Edge on 15 Dec: in Inter, tabular figures change more than the digits, so a room
  // set in them alone wrapped later than the plain line over it at some phone widths (the trim mock's R2 line, 360 px
  // with Larger text), and the first trim grew its row by a line. Set on the row, the same digits reach both cells.
  it("sets the room and the line it holds in the same digits: tabular on the row, on neither cell alone", () => {
    const numsOf = (element: ReactElement): readonly string[] => classOf(element).split(" ").filter((name) => name.endsWith("-nums"));
    const whole = lengthRowIn(view(opened(), 0));
    const trimmedRow = lengthRowIn(view(trimmed(), R2_AT));
    expect([numsOf(whole), numsOf(trimmedRow)]).toEqual([["tabular-nums"], ["tabular-nums"]]);
    expect([kidsOf(whole).length, kidsOf(trimmedRow).length]).toEqual([1, 2]);
    expect([...kidsOf(whole), ...kidsOf(trimmedRow)].flatMap(numsOf)).toEqual([]);
  });

  // The room never needs fewer lines than the line it holds: every trim's line has the room's words, and none of its
  // times has a digit or a colon the room's lacks (held-room.ts), while both cells take the row's tabular digits, all
  // one width. Wherever the line breaks, so the room breaks no later, at every width and text size.
  it.each([1800, 14_400])("under a cap of %i s, the length row's room is the same for every trim of a take and holds each line it shows", (cap) => {
    const wrong: string[] = [];
    let lines = 0;
    for (const seconds of [1, 12, 599.6, 761, 3761, cap + 0.5].filter((length) => length <= cap + 0.5)) {
      const whole = openTakeTrim(seconds, cap);
      if (whole === null) throw new Error(`no trim for a take of ${seconds} s`);
      const [held] = kidsOf(lengthRowIn(view(whole, 0)));
      if (held === undefined || propsOf(held)["aria-hidden"] !== "true") {
        wrong.push(`${seconds} s: no room in the length row`);
        continue;
      }
      const room = textIn(held);
      for (const edit of trimsAcross(whole)) {
        const [kept, line, ...more] = kidsOf(lengthRowIn(view(edit, 0)));
        if (kept === undefined || more.length > 0 || textIn(kept) !== room || classOf(kept) !== ROOM) {
          wrong.push(`${seconds} s, ${edit.trimStart} to ${edit.trimEnd}: the room changed`);
        }
        if (line === undefined) continue;
        lines += 1;
        wrong.push(...widerThanRoom(textIn(line), room));
      }
    }
    expect(wrong).toEqual([]);
    // The property can't pass on nothing: most of the moves trim.
    expect(lines).toBeGreaterThan(1000);
    // And it can fail: a kept length with a digit the room's lacks, and a line whose words aren't the room's.
    const underTen = "Edit runs 9:59 of the original 9:59";
    expect([widerThanRoom("Edit runs 10:00 of the original 9:59", underTen), widerThanRoom("Edit runs 9:59", underTen)].map((found) => found.length))
      .toEqual([1, 1]);
  });

  it("Play the edit and Reset are the mock's small dark and ghost buttons, each handing its press to the shell", () => {
    const tree = view(trimmed(), R2_AT);
    const play = reading(tree, EDITOR_WORDS.playEdit);
    const reset = reading(tree, TAKE_TRIM.reset);
    expect([propsOf(play).type, classOf(play), kidsOf(play).map((icon) => classOf(icon))]).toEqual(["button", PLAY, ["h-3.5 w-3.5"]]);
    expect([propsOf(reset).type, propsOf(reset).size, propsOf(reset).variant, classOf(reset)]).toEqual(["button", "sm", "ghost", RESET]);
    (propsOf(play).onClick as Fn)();
    (propsOf(reset).onClick as Fn)();
    expect([calls.playEdit.mock.calls, calls.reset.mock.calls]).toEqual([[[]], [[]]]);
  });

  it("Play the edit is off while it plays and when the trim keeps nothing; Reset until something is trimmed; off, each has no handler", () => {
    // While the edit plays: off, as the editor's is, but by aria-disabled, so a press that turns it off keeps its focus.
    expect(buttonsOf(view(trimmed(), R2_AT, { playing: true }))).toEqual([["button", true, "undefined"], ["Button", undefined, "function"]]);
    // A take over the cap trimmed to keep nothing within it (take-trim-frame.ts): nothing to play, no piece on the track.
    const over = openTakeTrim(CAP + 0.5, CAP);
    if (over === null) throw new Error("no trim for a take over the cap");
    const nothing = view(moveTrim(over, "start", CAP), 0);
    expect([buttonsOf(nothing)[0], kidsOf(one(withRole(nothing, "img")))]).toEqual([["button", true, "undefined"], []]);
    expect(calls.playEdit).not.toHaveBeenCalled();
  });

  it("while the trim waits (a press out, or the lesson not found) the fieldset and the handles are off; the take, the ruler and the put box stay", () => {
    const tree = view(trimmed(), R2_AT, { waiting: true });
    expect(propsOf(one(ofType(tree, "fieldset"))).disabled).toBe(true);
    const moving = ["onPointerDown", "onPointerMove", "onPointerUp", "onPointerCancel", "onKeyDown"];
    expect(withRole(tree, "slider").map((handle) => [propsOf(handle)["aria-disabled"], moving.map((name) => propsOf(handle)[name])]))
      .toEqual([[true, moving.map(() => undefined)], [true, moving.map(() => undefined)]]);
    expect([ofType(tree, "video").length, kidsOf(kidsOf(tree)[1])[1], visibleText(tree).startsWith("0:00 3:00 6:00 9:00 12:41")]).toEqual([1, PUT, true]);
    // Play the edit and Reset are inside the fieldset, so its disabled turns them off with it.
    expect(renderToStaticMarkup(tree)).toMatch(/<fieldset disabled="">.*Play the edit.*Reset.*<\/fieldset>/);
  });
});
