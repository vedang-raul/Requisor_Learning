// The trim's controls (the save mock of 11 Dec, Open Design project requisor-feedback-1211, editor-save.html, frame
// S3, "A better trim", lines 818-935; the owner took every default that day): two handles over the timeline and the
// Trim group's typed times with their nudges, Set start here and Set end here, which replace the two sliders. Plain
// functions with no hook, as the editor's views are, so a test reads every handler from the tree they return and
// calls it with a small fake event: the shell's part (what each input does to the edit and the video) is in
// lesson-video-editor-trim.test.ts. Frames come from the real modules, S3's own on its 2:26 video trimmed to 0:05
// and 2:20 with the playhead at 1:02, and every word from editor-words.ts.
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { trimGroupOf, trimTimelineOf, type TrimControlsProps, type TrimHandlers } from "@/components/tutor/trim-controls";
import { openEdit, setTrimEnd, setTrimStart, type Edit } from "@/lib/video/edit-cuts";
import { editorFrame, type TrimFrame } from "@/lib/video/editor-frame";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import { handleMove } from "@/lib/video/trim-input";
import { CAP_SECONDS, LIVE_KEPT, ORIGINAL_MS } from "./video/fixtures/editor-frames";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

/** S3's video: 2:26, trimmed with the handles to 0:05 and 2:20, the playhead at 1:02 (editor-save.html:821). */
const S3_VIDEO = openEdit({ originalMs: 146_000, kept: null }, CAP_SECONDS);
const S3_EDIT = setTrimEnd(setTrimStart(S3_VIDEO, 5), 140);
const S3_FRAME = editorFrame(S3_EDIT, [], 62.4);
/** The timeline's box on the page: 500 px wide from 100 px. */
const BOX = Object.freeze({ left: 100, width: 500 });
const TRACK = createElement("div", { role: "img", "aria-label": "the views' track" });

/** The mock's tl-wrap: the track with 6 px above and below it, which a click moves the video along. */
const WRAP = "relative cursor-pointer select-none py-1.5";
/** The mock's tl-play: over the track, its knob above it, never in a click's way. */
const PLAYHEAD = "pointer-events-none absolute bottom-0 top-0.5 -ml-px w-0.5 bg-zinc-900 before:absolute before:-left-1 before:-top-0.5 before:h-2.5 before:w-2.5 before:rounded-full before:bg-zinc-900";
/**
 * A handle: 24 px wide over the box's 40 px, the WCAG 2.5.8 target, with a visible focus ring and no page pan under a
 * finger. Since the review of 11 Dec the one with the keyboard's focus is drawn over the other (focus-visible:z-[2]),
 * which HANDLE held for both until its verify, the same day: now LIFT, on a handle that can move away from the other
 * alone (the start earlier, the end later), and LIFTED a handle with it.
 */
const HANDLE = "focus-ring absolute inset-y-0 -ml-3 w-6 cursor-ew-resize touch-none rounded-md aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
const LIFT = "focus-visible:z-[2]";
const LIFTED = `${HANDLE} ${LIFT}`;
/** The start's handle in the timeline's right half, drawn over the end's (the review of 11 Dec). */
const ON_TOP = "z-[1]";
/** The mock's tl-handle, drawn inside the hit area: 14 px of the brand colour with a white edge and two grip lines. */
const BAR = "absolute inset-y-0 left-[5px] w-3.5 rounded-md border-2 border-white bg-primary shadow-[0_0_0_1px_rgba(17,24,39,0.3),0_1px_3px_rgba(17,24,39,0.3)] before:absolute before:inset-y-2.5 before:left-0.5 before:w-0.5 before:rounded-[1px] before:bg-white/85 after:absolute after:inset-y-2.5 after:right-0.5 after:w-0.5 after:rounded-[1px] after:bg-white/85";
/** The mock's tfield, wide enough for 1:02:41.0 in any font and at the large-text setting: 9 of the font's digits and its padding. */
const TIME_BOX = "focus-ring h-8 w-[calc(9ch_+_22px)] rounded-lg border border-border bg-white px-2.5 text-[13px] tabular-nums text-zinc-900 disabled:opacity-50";
/**
 * A nudge (the mock's btn-sm btn-outline nudge). Since the review of 11 Dec one that can't move is off by
 * aria-disabled, dimmed with no hover (NUDGE_OFF), never disabled, which dropped a focused button's focus to the page;
 * disabled: still dims every nudge while the fieldset waits.
 */
const NUDGE = "focus-ring inline-flex h-8 items-center rounded-lg border border-border px-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 enabled:hover:bg-zinc-100";
const NUDGE_OFF = "focus-ring inline-flex h-8 items-center rounded-lg border border-border px-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
const HERE = "focus-ring inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs font-medium enabled:hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50";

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
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const one = (found: readonly ReactElement[]): ReactElement => {
  if (found.length !== 1) throw new Error(`${found.length} elements, not one`);
  return found[0];
};
const ofType = (tree: ReactElement, type: string): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === type);
const withRole = (tree: ReactElement, role: string): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === role);
const visibleText = (tree: ReactElement): string => renderToStaticMarkup(tree).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** Calls an element's handler as React would, with the event given. */
const fire = (element: ReactElement, handler: string, event?: unknown): void => (propsOf(element)[handler] as Fn)(event);

// leave, a box's time committed by leaving it, joined with the review of 11 Dec: every count below has one more place.
const trimHandlers = (): { readonly [K in keyof TrimHandlers]: jest.Mock } => ({
  move: jest.fn(), key: jest.fn(), nudge: jest.fn(), type: jest.fn(), leave: jest.fn(), here: jest.fn(), draft: jest.fn(), seek: jest.fn(),
});
let on = trimHandlers();
beforeEach(() => {
  on = trimHandlers();
});
const callsOf = (): readonly unknown[] => Object.values(on).map((fn) => fn.mock.calls.length);
const NONE = [0, 0, 0, 0, 0, 0, 0, 0];

const controls = (changes: Partial<TrimControlsProps> = {}): TrimControlsProps =>
  ({ trim: S3_FRAME.trim, playhead: S3_FRAME.playhead, draft: null, waiting: false, on, ...changes });
const timeline = (changes: Partial<TrimControlsProps> = {}): ReactElement => trimTimelineOf(controls(changes), TRACK);
const group = (changes: Partial<TrimControlsProps> = {}): ReactElement => trimGroupOf(controls(changes));
const trimOf = (edit: Edit): TrimFrame => editorFrame(edit, [], 0).trim;
const handles = (tree: ReactElement = timeline()): readonly ReactElement[] => withRole(tree, "slider");
/** The time box a row's label names. */
function boxOf(tree: ReactElement, word: string): ReactElement {
  const label = one(ofType(tree, "label").filter((each) => textIn(each) === word));
  return one(ofType(tree, "input").filter((input) => propsOf(input).id === propsOf(label).htmlFor));
}
const buttonNamed = (tree: ReactElement, name: string): ReactElement =>
  one(ofType(tree, "button").filter((button) => propsOf(button)["aria-label"] === name || textIn(button) === name));

type KeyEvent = {
  readonly key: string; readonly shiftKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean; readonly metaKey: boolean;
  readonly preventDefault: jest.Mock; readonly stopPropagation: jest.Mock;
};
const keyEvent = (key: string, held: Partial<Pick<KeyEvent, "shiftKey" | "ctrlKey" | "altKey" | "metaKey">> = {}): KeyEvent =>
  ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...held, preventDefault: jest.fn(), stopPropagation: jest.fn() });

/** A timeline's box on the page, as getBoundingClientRect gives it. */
type Box = { readonly left: number; readonly width: number };
/** A handle's element as the browser gives it: its wrap's box, and the pointer capture it holds. */
type FakeHandle = {
  readonly parentElement: { readonly getBoundingClientRect: () => Box } | null;
  readonly setPointerCapture: jest.Mock; readonly hasPointerCapture: jest.Mock; readonly releasePointerCapture: jest.Mock;
};
function fakeHandle(wrap: boolean = true, box: Box = BOX): FakeHandle {
  const held = new Set<unknown>();
  return {
    parentElement: wrap ? { getBoundingClientRect: () => box } : null,
    setPointerCapture: jest.fn((id: unknown) => { held.add(id); }),
    hasPointerCapture: jest.fn((id: unknown) => held.has(id)),
    releasePointerCapture: jest.fn((id: unknown) => { held.delete(id); }),
  };
}
const pointer = (handle: FakeHandle, clientX: number, more: Readonly<Record<string, unknown>> = {}) =>
  ({ currentTarget: handle, pointerId: 7, button: 0, clientX, ...more });
/** Where a handle's middle stands on BOX, for a time on S3's 146 s video. */
const middleOf = (seconds: number): number => BOX.left + (BOX.width * seconds) / 146;

describe("the handles over the timeline (S3)", () => {
  it("S3's frame: the track, the playhead at 1:02 over it, then a slider for each end, named and valued as the trim stands", () => {
    const tree = timeline();
    expect([tree.type, classOf(tree)]).toEqual(["div", WRAP]);
    const [track, playhead, start, end] = kidsOf(tree);
    expect([kidsOf(tree).length, track, handles(tree)]).toEqual([4, TRACK, [start, end]]);
    // The mock's tl-play at 42.74% (editor-save.html:860), hidden from screen readers: the track's label names it.
    expect([playhead.type, classOf(playhead), propsOf(playhead)["aria-hidden"], propsOf(playhead).style, kidsOf(playhead)])
      .toEqual(["span", PLAYHEAD, "true", { left: "42.74%" }, []]);
    const aria = ["aria-label", "tabIndex", "aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext", "aria-disabled", "style"];
    // Each handle's bounds follow the other's value, as the ARIA multi-thumb slider has them: the start up to half a
    // second before the end, the end down to half a second after the start. The mock drew 0 and 146 on both
    // (editor-save.html:861, :862), which the review of 11 Dec found told a screen reader the wrong bounds.
    expect(handles(tree).map((handle) => aria.map((name) => propsOf(handle)[name]))).toEqual([
      [EDITOR_WORDS.startAt, 0, 0, 139.5, 5, "0:05.0", undefined, { left: "3.42%" }],
      [EDITOR_WORDS.endAt, 0, 5.5, 146, 140, "2:20.0", undefined, { left: "95.89%" }],
    ]);
    // In the markup, in the mock's order (editor-save.html:861).
    expect(renderToStaticMarkup(tree)).toContain('role="slider" tabindex="0" aria-label="Start at" aria-valuemin="0" aria-valuemax="139.5" aria-valuenow="5" aria-valuetext="0:05.0"');
    // Each 24 px wide over the box's 40 px, the mock's 14 px handle drawn inside it, so it looks as drawn. LIFTED, not
    // HANDLE, since the verify of 11 Dec: in S3's frame each can move away from the other, so either is lifted with the
    // keyboard's focus, as both were before.
    expect(handles(tree).map((handle) => [classOf(handle), kidsOf(handle).map((bar) => [bar.type, classOf(bar), kidsOf(bar)])]))
      .toEqual([[LIFTED, [["span", BAR, []]]], [LIFTED, [["span", BAR, []]]]]);
  });

  it("the handles follow the trim: off the tenths, on a lecture of an hour, and frame E2's re-edit", () => {
    const off = trimOf(setTrimStart(S3_VIDEO, 4.031));
    const lecture = trimOf(setTrimStart(openEdit({ originalMs: 7_200_000, kept: null }, 14_400), 3761));
    const e2 = trimOf(openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS));
    // Each with its own bounds, in whole milliseconds, since the review of 11 Dec (both read 0 and the length before).
    const read = (trim: TrimFrame): readonly unknown[] => handles(timeline({ trim }))
      .map((handle) => ["aria-valuenow", "aria-valuetext", "aria-valuemin", "aria-valuemax", "style"].map((name) => propsOf(handle)[name]));
    expect(read(off)).toEqual([[4.031, "0:04.0", 0, 145.5, { left: "2.76%" }], [146, "2:26.0", 4.531, 146, { left: "100%" }]]);
    expect(read(lecture)[0]).toEqual([3761, "1:02:41.0", 0, 7199.5, { left: "52.24%" }]);
    expect(read(e2)).toEqual([[4, "0:04.0", 0, 750.5, { left: "0.53%" }], [751, "12:31.0", 4.5, 761, { left: "98.69%" }]]);
  });

  it("ArrowRight goes to the shell as it is, a tenth or with Shift a second, and the page doesn't scroll; other keys stay the browser's", () => {
    const [start, end] = handles();
    const right = keyEvent("ArrowRight");
    const shifted = keyEvent("ArrowRight", { shiftKey: true });
    fire(start, "onKeyDown", right);
    fire(end, "onKeyDown", shifted);
    expect(on.key.mock.calls).toEqual([["start", right], ["end", shifted]]);
    expect([right.preventDefault.mock.calls.length, shifted.preventDefault.mock.calls.length, handleMove(right), handleMove(shifted)]).toEqual([1, 1, 0.1, 1]);
    // Home and End too (the ARIA slider pattern); Tab, Escape (the editor's Close), a letter and Ctrl with an arrow are not the handle's.
    const theirs = [keyEvent("Home"), keyEvent("End"), keyEvent("ArrowLeft"), keyEvent("ArrowDown", { shiftKey: true })];
    theirs.forEach((event) => fire(start, "onKeyDown", event));
    const others = [keyEvent("Tab"), keyEvent("Escape"), keyEvent("a"), keyEvent("ArrowLeft", { ctrlKey: true })];
    others.forEach((event) => fire(start, "onKeyDown", event));
    expect([on.key.mock.calls.length, theirs.map((event) => event.preventDefault.mock.calls.length), others.map((event) => event.preventDefault.mock.calls.length)])
      .toEqual([6, [1, 1, 1, 1], [0, 0, 0, 0]]);
  });

  it("a drag: pointerdown takes the pointer, each move takes the handle as far as the pointer went, and pointerup lets go", () => {
    const [start] = handles();
    const handle = fakeHandle();
    // Taken 3 px right of the handle's middle: nothing moves yet, so a press alone never shifts the trim.
    fire(start, "onPointerDown", pointer(handle, middleOf(5) + 3));
    expect([handle.setPointerCapture.mock.calls, on.move.mock.calls]).toEqual([[[7]], []]);
    // 100 px of the box's 500 is 29.2 s of 146: the start goes from 0:05 to 0:34.2, never to where the pointer itself is.
    fire(start, "onPointerMove", pointer(handle, middleOf(5) + 103));
    expect(on.move.mock.calls).toEqual([["start", 34.2]]);
    // Past the right edge it reads the video's end, which the shell then holds half a second before the end.
    fire(start, "onPointerMove", pointer(handle, 2000));
    fire(start, "onPointerUp", pointer(handle, 2000));
    expect([on.move.mock.calls[1], handle.releasePointerCapture.mock.calls]).toEqual([["start", 146], [[7]]]);
    // Once let go, a move is a hover and moves nothing.
    fire(start, "onPointerMove", pointer(handle, 300));
    expect(on.move).toHaveBeenCalledTimes(2);
  });

  it("a drag starts once the pointer is 3 px from the press: a pen's pressure or a finger's contact sends moves on the spot", () => {
    // The review of 11 Dec: such a move read the handle's own spot, rounded to the tenth, so a start Set start here put
    // at 62.437 s became 62.4 s on a press alone (lesson-video-editor-trim.test.ts, TR14).
    const [start] = handles();
    const handle = fakeHandle();
    const from = middleOf(5) + 3;
    fire(start, "onPointerDown", pointer(handle, from));
    [from, from + 2, from - 2].forEach((x) => fire(start, "onPointerMove", pointer(handle, x)));
    expect(on.move.mock.calls).toEqual([]);
    // 4 px: the drag is on, and the handle goes the whole way the pointer went, 4 px of 500 for 146 s, from 0:05.
    fire(start, "onPointerMove", pointer(handle, from + 4));
    // From then on every move counts, back on the spot too.
    fire(start, "onPointerMove", pointer(handle, from));
    expect(on.move.mock.calls).toEqual([["start", 6.2], ["start", 5]]);
    // A new press starts afresh.
    fire(start, "onPointerUp", pointer(handle, from));
    fire(start, "onPointerDown", pointer(handle, from));
    fire(start, "onPointerMove", pointer(handle, from + 2));
    expect(on.move).toHaveBeenCalledTimes(2);
  });

  it("the start's handle is drawn over the end's in the timeline's right half, so the one on top can always move away", () => {
    // In S3's frame the start is at 3.42%: the end, the later of the two in the page, is over it as ever.
    expect(handles().map(classOf)).toEqual([LIFTED, LIFTED]);
    // The review of 11 Dec: with the start held half a second before an end at the video's end, which can move neither
    // way, the end's hit area covered the start's bar, so no drag moved either. On top there, the start moves away.
    // Each start here can move earlier, so it is LIFTED too. The ends read HANDLE, LIFTED and HANDLE since the verify
    // of 11 Dec, which found the two at the video's end lifted with the focus over a start that can move: only the
    // end at 2:20 can move later.
    const raised = [setTrimStart(S3_EDIT, 139.5), setTrimStart(S3_VIDEO, 146), setTrimStart(S3_VIDEO, 73.1)];
    expect(raised.map((edit) => handles(timeline({ trim: trimOf(edit) })).map(classOf)))
      .toEqual([[`${LIFTED} ${ON_TOP}`, LIFTED], [`${LIFTED} ${ON_TOP}`, HANDLE], [`${LIFTED} ${ON_TOP}`, HANDLE]]);
    // In the left half the end stays on top: held half a second after a start at 0, the end is the one that can move.
    // At 50% exactly (1:13 of 2:26) the start is not yet in the right half. Since the verify of 11 Dec the start at 0,
    // which can't move, and the end at the video's end are not lifted with the focus (both were): the other two are.
    const lower = [setTrimEnd(S3_VIDEO, 0), setTrimStart(S3_VIDEO, 73)];
    expect(lower.map((edit) => handles(timeline({ trim: trimOf(edit) })).map(classOf))).toEqual([[HANDLE, LIFTED], [LIFTED, HANDLE]]);
  });

  it("the handle with the keyboard's focus is drawn over the other only where it can move away from it", () => {
    // The verify of 11 Dec: every focused handle was lifted. A start at 0 with the end held half a second after it, as
    // the End handle's Home leaves them, can move neither way, yet with the focus it was drawn over that end, 2.7 px
    // away on an 800 px timeline, which can move later: every press took the start, and no drag moved either. The
    // mirror: an end at the video's end over a start held half a second before it, which can move earlier. Now the
    // start is lifted where it can move earlier, and the end where it can move later.
    const lifted = (edit: Edit): readonly boolean[] =>
      handles(timeline({ trim: trimOf(edit) })).map((handle) => classOf(handle).split(" ").includes(LIFT));
    expect(lifted(setTrimEnd(S3_VIDEO, 0))).toEqual([false, true]);
    expect(lifted(setTrimStart(S3_VIDEO, 146))).toEqual([true, false]);
    // In S3's frame each can move away from the other, and either is lifted with the focus.
    expect(lifted(S3_EDIT)).toEqual([true, true]);
  });

  it("only the main button takes a handle, a move with no pointer held does nothing, and a cancel lets go", () => {
    const [, end] = handles();
    const handle = fakeHandle();
    fire(end, "onPointerMove", pointer(handle, 300));
    fire(end, "onPointerDown", pointer(handle, middleOf(140), { button: 2 }));
    fire(end, "onPointerMove", pointer(handle, 300));
    expect([handle.setPointerCapture.mock.calls, on.move.mock.calls]).toEqual([[], []]);
    fire(end, "onPointerDown", pointer(handle, middleOf(140)));
    fire(end, "onPointerMove", pointer(handle, BOX.left));
    fire(end, "onPointerCancel", pointer(handle, BOX.left));
    fire(end, "onPointerMove", pointer(handle, 300));
    expect([on.move.mock.calls, handle.releasePointerCapture.mock.calls]).toEqual([[["end", 0]], [[7]]]);
    // Letting go of a pointer it never held releases nothing; a handle outside a timeline box moves nothing, and nor
    // does one on a timeline with no width, which reads no time; nor one the browser let go of without a pointerup.
    fire(end, "onPointerUp", pointer(handle, 300));
    const loose = fakeHandle(false);
    fire(end, "onPointerDown", pointer(loose, 300));
    fire(end, "onPointerMove", pointer(loose, 320));
    const flat = fakeHandle(true, { left: 100, width: 0 });
    fire(end, "onPointerDown", pointer(flat, 100));
    fire(end, "onPointerMove", pointer(flat, 120));
    const dropped = fakeHandle();
    fire(end, "onPointerDown", pointer(dropped, middleOf(140)));
    dropped.releasePointerCapture(7);
    fire(end, "onPointerMove", pointer(dropped, 300));
    expect([handle.releasePointerCapture.mock.calls.length, loose.setPointerCapture.mock.calls, flat.setPointerCapture.mock.calls, on.move.mock.calls.length])
      .toEqual([1, [], [[7]], 1]);
  });

  it("a click on the timeline moves the video there and leaves the trim alone; a handle's own click stops at the handle", () => {
    const tree = timeline();
    // S3: the click at 42.74%, which moved the video to 1:02.
    fire(tree, "onClick", { clientX: BOX.left + BOX.width * 0.4274, currentTarget: { getBoundingClientRect: () => BOX } });
    expect([on.seek.mock.calls, callsOf()]).toEqual([[[62.4]], [0, 0, 0, 0, 0, 0, 0, 1]]);
    // The click that ends a drag lands on the handle, so it never moves the video to the pointer.
    const stopPropagation = jest.fn();
    handles(tree).forEach((handle) => fire(handle, "onClick", { stopPropagation }));
    expect(stopPropagation).toHaveBeenCalledTimes(2);
    // A box with no width reads no time.
    fire(tree, "onClick", { clientX: 300, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 0 }) } });
    expect(on.seek).toHaveBeenCalledTimes(1);
  });

  it("while a version call is out the handles wait: named as off, and nothing on them moves the trim", () => {
    const waiting = handles(timeline({ waiting: true }));
    // LIFTED, not HANDLE, since the verify of 11 Dec: the lift reads the trim, where in S3's frame each can move away
    // from the other, as both were lifted before; while it waits no press moves either, so which is on top is moot.
    expect(waiting.map((handle) => [propsOf(handle)["aria-disabled"], propsOf(handle).tabIndex, classOf(handle)])).toEqual([[true, 0, LIFTED], [true, 0, LIFTED]]);
    const moving = ["onPointerDown", "onPointerMove", "onPointerUp", "onPointerCancel", "onKeyDown"];
    expect(waiting.map((handle) => moving.map((name) => propsOf(handle)[name]))).toEqual([moving.map(() => undefined), moving.map(() => undefined)]);
    expect(handles().map((handle) => moving.map((name) => typeof propsOf(handle)[name]))).toEqual([moving.map(() => "function"), moving.map(() => "function")]);
  });
});

describe("the Trim group (S3)", () => {
  it("the help line, then Start at and End at, each a row of its nudges round its time and Set ... here, in the mock's words; no slider", () => {
    const tree = group();
    expect(visibleText(tree)).toBe([
      EDITOR_WORDS.trim, EDITOR_WORDS.trimHelp,
      EDITOR_WORDS.startAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setStartHere,
      EDITOR_WORDS.endAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setEndHere,
    ].join(" "));
    expect([tree.type, propsOf(tree).disabled, withRole(tree, "slider"), ofType(tree, "input").map((input) => propsOf(input).type)])
      .toEqual(["fieldset", false, [], ["text", "text"]]);
    const [legend, help, startRow, endRow] = kidsOf(tree);
    expect([kidsOf(tree).length, legend.type, classOf(legend), help.type, classOf(help), textIn(help)])
      .toEqual([4, "legend", "text-sm font-semibold", "p", "mt-2 text-xs text-zinc-600", EDITOR_WORDS.trimHelp]);
    // Each row: its label over the row, tied to its own box; then -0.1 s, the box, +0.1 s and Set ... here (editor-save.html:881-898).
    const rowOf = (row: ReactElement): readonly unknown[] => {
      const [label, controls] = kidsOf(row);
      return [classOf(row), label.type, classOf(label), classOf(controls), kidsOf(controls).map((kid) => [kid.type, classOf(kid)])];
    };
    const ROW = ["mt-3", "label", "mb-1.5 block text-xs text-zinc-500", "flex flex-wrap items-center gap-1.5", [["button", NUDGE], ["input", TIME_BOX], ["button", NUDGE], ["button", HERE]]];
    expect([rowOf(startRow), rowOf(endRow)]).toEqual([ROW, ROW]);
    const ids = [boxOf(tree, EDITOR_WORDS.startAt), boxOf(tree, EDITOR_WORDS.endAt)].map((box) => String(propsOf(box).id));
    expect([new Set(ids).size, ids.every((id) => renderToStaticMarkup(tree).split(`id="${id}"`).length === 2)]).toEqual([2, true]);
    expect(ofType(tree, "button").map((button) => propsOf(button).type)).toEqual(["button", "button", "button", "button", "button", "button"]);
  });

  it("the time boxes show the trim in tenths, an hour's in hours, wide enough for 1:02:41.0", () => {
    const boxes = (trim: TrimFrame): readonly unknown[] =>
      [EDITOR_WORDS.startAt, EDITOR_WORDS.endAt].map((word) => propsOf(boxOf(group({ trim }), word)).value);
    expect(boxes(S3_FRAME.trim)).toEqual(["0:05.0", "2:20.0"]);
    expect(boxes(trimOf(setTrimStart(S3_VIDEO, 4.031)))).toEqual(["0:04.0", "2:26.0"]);
    expect(boxes(trimOf(setTrimStart(openEdit({ originalMs: 7_200_000, kept: null }, 14_400), 3761)))).toEqual(["1:02:41.0", "2:00:00.0"]);
    expect(boxes(trimOf(openEdit({ originalMs: 146_370, kept: null }, CAP_SECONDS)))).toEqual(["0:00.0", "2:26.4"]);
    const box = boxOf(group(), EDITOR_WORDS.startAt);
    expect([classOf(box), propsOf(box).spellCheck]).toEqual([TIME_BOX, false]);
  });

  it("typing edits a draft, which shows in its own box alone", () => {
    fire(boxOf(group(), EDITOR_WORDS.startAt), "onChange", { target: { value: "1:0" } });
    fire(boxOf(group(), EDITOR_WORDS.endAt), "onChange", { target: { value: "" } });
    expect([on.draft.mock.calls, on.type.mock.calls]).toEqual([[[{ side: "start", text: "1:0" }], [{ side: "end", text: "" }]], []]);
    const typing = group({ draft: { side: "start", text: "1:0" } });
    expect([propsOf(boxOf(typing, EDITOR_WORDS.startAt)).value, propsOf(boxOf(typing, EDITOR_WORDS.endAt)).value]).toEqual(["1:0", "2:20.0"]);
  });

  it("Enter commits the draft through type, and leaving the box through leave; with nothing typed in that box neither does anything", () => {
    const typing = group({ draft: { side: "start", text: "0:07.5" } });
    const enter = keyEvent("Enter");
    fire(boxOf(typing, EDITOR_WORDS.startAt), "onKeyDown", enter);
    fire(boxOf(typing, EDITOR_WORDS.startAt), "onBlur");
    // Leaving went through type, which also moves the video, until the review of 11 Dec: the click that leaves a box
    // may be Set ... here or a mark, which then read the typed time. leave moves no video (the shell's TR15).
    expect([on.type.mock.calls, on.leave.mock.calls, enter.preventDefault.mock.calls.length, enter.stopPropagation.mock.calls.length])
      .toEqual([[["start", "0:07.5"]], [["start", "0:07.5"]], 1, 0]);
    // The end box has no draft of its own, and with no draft at all neither box sends anything.
    for (const tree of [typing, group()]) {
      const quiet = keyEvent("Enter");
      fire(boxOf(tree, EDITOR_WORDS.endAt), "onKeyDown", quiet);
      fire(boxOf(tree, EDITOR_WORDS.endAt), "onBlur");
      expect(quiet.preventDefault).not.toHaveBeenCalled();
    }
    fire(boxOf(group(), EDITOR_WORDS.startAt), "onBlur");
    expect([on.type.mock.calls.length, on.leave.mock.calls.length, on.draft.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("Escape drops the draft, so the last good time shows, and keeps the editor open; with nothing typed it is the editor's Close", () => {
    const escape = keyEvent("Escape");
    fire(boxOf(group({ draft: { side: "end", text: "abc" } }), EDITOR_WORDS.endAt), "onKeyDown", escape);
    expect([on.draft.mock.calls, on.type.mock.calls, escape.preventDefault.mock.calls.length, escape.stopPropagation.mock.calls.length])
      .toEqual([[[null]], [], 1, 1]);
    expect(propsOf(boxOf(group({ draft: null }), EDITOR_WORDS.endAt)).value).toBe("2:20.0");
    // Nothing typed: the key goes on to the editor's Escape, which closes it (or asks first).
    const close = keyEvent("Escape");
    fire(boxOf(group(), EDITOR_WORDS.endAt), "onKeyDown", close);
    // Any other key while typing is the box's own.
    const letter = keyEvent("a");
    fire(boxOf(group({ draft: { side: "end", text: "abc" } }), EDITOR_WORDS.endAt), "onKeyDown", letter);
    expect([close.preventDefault, close.stopPropagation, letter.preventDefault, letter.stopPropagation].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0, 0]);
    expect(callsOf()).toEqual([0, 0, 0, 0, 0, 0, 1, 0]);
  });

  it("the nudges carry their names, move a tenth either way, and are off where they can't move", () => {
    const tree = group();
    const names = [EDITOR_WORDS.startEarlier, EDITOR_WORDS.startLater, EDITOR_WORDS.endEarlier, EDITOR_WORDS.endLater];
    const nudges = names.map((name) => buttonNamed(tree, name));
    expect(nudges.map(textIn)).toEqual([EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater]);
    nudges.forEach((nudge) => fire(nudge, "onClick"));
    expect(on.nudge.mock.calls).toEqual([["start", -0.1], ["start", 0.1], ["end", -0.1], ["end", 0.1]]);
    // Each nudge's aria-disabled, disabled and class. Off by aria-disabled since the review of 11 Dec, never disabled:
    // the press that reached a limit disabled the button it was on, and the browser then dropped the focus to the page.
    const stateOf = (trim: TrimFrame): readonly unknown[] => names.map((name) => buttonNamed(group({ trim }), name))
      .map((nudge) => [propsOf(nudge)["aria-disabled"], propsOf(nudge).disabled, classOf(nudge)]);
    const ON = [undefined, undefined, NUDGE];
    const OFF = [true, undefined, NUDGE_OFF];
    expect(stateOf(S3_FRAME.trim)).toEqual([ON, ON, ON, ON]);
    // A whole video: the start at 0 and the end at the video's end. Half a second apart: neither moves toward the other.
    expect(stateOf(trimOf(S3_VIDEO))).toEqual([OFF, ON, ON, OFF]);
    expect(stateOf(trimOf(setTrimStart(S3_EDIT, 139.5)))).toEqual([ON, OFF, OFF, ON]);
    // An off nudge still hands its press on, as the browser still clicks it: the shell's nudgeTrim gives the very same
    // edit there, so nothing moves (lesson-video-editor-trim.test.ts, TR5).
    fire(buttonNamed(group({ trim: trimOf(S3_VIDEO) }), EDITOR_WORDS.startEarlier), "onClick");
    expect(on.nudge.mock.calls[4]).toEqual(["start", -0.1]);
  });

  it("Set start here and Set end here hand on their side; the shell reads where the video stands", () => {
    const tree = group();
    [EDITOR_WORDS.setStartHere, EDITOR_WORDS.setEndHere].forEach((name) => fire(buttonNamed(tree, name), "onClick"));
    expect([on.here.mock.calls, ofType(tree, "button").filter((button) => propsOf(button).disabled === true)]).toEqual([[["start"], ["end"]], []]);
  });

  it("while a version call is out the group waits, as the sliders did", () => {
    expect([propsOf(group({ waiting: true })).disabled, callsOf()]).toEqual([true, NONE]);
  });

  it("the recorder's trim (board row TK) names its own legend and draws its own part after the rows, inside the fieldset; the editor's group is unchanged", () => {
    // The defaults are the editor's group as it was: the same markup with no parts, with none named, and with its own legend.
    const editors = renderToStaticMarkup(trimGroupOf(controls()));
    expect([renderToStaticMarkup(trimGroupOf(controls(), {})), renderToStaticMarkup(trimGroupOf(controls(), { legend: EDITOR_WORDS.trim }))]).toEqual([editors, editors]);
    expect(kidsOf(trimGroupOf(controls(), {})).map((kid) => kid.type)).toEqual(["legend", "p", "div", "div"]);
    // The recorder's (recorder-trim.html R1): "Trim before upload", then its own part (Play the edit, Reset and the length
    // line) after the two rows, inside the fieldset, so it waits with them.
    const after = createElement("p", { id: "after-the-rows" }, "after the rows");
    const tree = trimGroupOf(controls({ waiting: true }), { legend: "Trim before upload", after });
    const kids = kidsOf(tree);
    expect([tree.type, propsOf(tree).disabled, kids.length, textIn(kids[0]), kids[3] === after]).toEqual(["fieldset", true, 5, "Trim before upload", false]);
    expect([kids[4], textIn(kids[1]), visibleText(tree).startsWith(`Trim before upload ${EDITOR_WORDS.trimHelp} ${EDITOR_WORDS.startAt}`)]).toEqual([after, EDITOR_WORDS.trimHelp, true]);
    expect(renderToStaticMarkup(tree)).toMatch(/<\/div><\/div><p id="after-the-rows">after the rows<\/p><\/fieldset>$/);
  });
});
