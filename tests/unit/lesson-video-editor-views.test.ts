// The editor's views (plan task E2f-2, step 5): plain functions that draw frame E2 of the approved
// editor mock from E2c's frame, with no hook and no word of their own, so a test reads every
// handler from the tree they return. Frames come from E2c's real modules, on E2c's own fixture of
// the mock's edit (12:41, the trim at 0:04 and 12:31, 14 pauses, Cut 1 from the live version and
// Cut 2 new). Fixed words come from E2c's and E2e's words modules, never typed copies, and each
// state's whole visible text is compared, in order, so a word typed in or dropped shows. Since plan
// task PTd-2 the right column ends with the Pauses group, its states drawn from PTa's and PTd-w's
// real modules (pausesView, the frame's makeHeld and cutAtLimit) as the approved pauses states mock
// draws them, the mock's own found line written once. Since the save mock of 11 Dec (Open Design
// project requisor-feedback-1211, editor-save.html, its V1) the make box is gone: Save new version, Go
// back to the original and the day's limit sit in the save bar under the heading, held in view as the
// dialog scrolls, with the cards under it, and Cut this part says why when the marks are too close (S5).
// Its S3 took the two sliders away: two handles over the timeline and the Trim group's typed times, drawn
// by trim-controls.tsx, whose own test drives them; here they are checked in their places.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AlertCircle, Info, Loader2, Play, Scissors, X } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { ancestorsOf, nodesOf, parse } from "./fixtures/page-ast";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import type { TrimHandlers } from "@/components/tutor/trim-controls";
import { FullWindow } from "@/components/ui/full-window";
import { PAUSE_LEVEL_MAX } from "@/lib/media/editor-state";
import { VERSION_FAILED, VERSION_MAKING, versionLimitLines } from "@/lib/uploads/version-words";
import { cutMarked, markEnd, markStart, openEdit, setTrimStart, type Edit } from "@/lib/video/edit-cuts";
import { pausesCut, pausesView, withPauses, type PausesView } from "@/lib/video/edit-pauses";
import { editorFrame, type EditorFrame } from "@/lib/video/editor-frame";
import type { MakeBox } from "@/lib/video/editor-shell";
import { DOT, EDITOR_WORDS, PAUSE_WORDS, pausesFailedLine, titlePart } from "@/lib/video/editor-words";
import type { Span } from "@/lib/video/video-editing";
import { CAP_SECONDS, LESSON_TITLE, LIVE_KEPT, ORIGINAL_MS, PAUSES } from "./video/fixtures/editor-frames";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const VIEWS = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-video-editor-views.tsx");
const SHELL = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-video-editor.tsx");
const TRIM = join(__dirname, "..", "..", "src", "components", "tutor", "trim-controls.tsx");
/**
 * The dialog's root: over the whole window; !mt-0, since the wizard's space-y-4 gives a later child a margin a plain mt-0
 * loses to; and overscroll-contain, so the wheel at the dialog's end leaves the page behind it alone (ER1-F2).
 */
const ROOT = "fixed inset-0 z-[100] !mt-0 overflow-y-auto overscroll-contain bg-background text-zinc-900";
/**
 * The strip the save bar sits on (the save mock's V1 and S6): sticky at the top of the dialog's own scroll area, on
 * the page's grey, out over the column's padding, above the preview's own layers; its padding taken back out of the
 * column's gap, so at rest the bar sits where S1 draws it.
 */
const STRIP = "sticky top-0 z-20 -mx-4 -my-2 space-y-2 bg-background px-4 py-2 lg:-mx-6 lg:px-6";
/** The bar itself: the save mock's sbar. */
const BAR = "flex min-h-[58px] flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[14px] border border-border bg-white py-2 pl-4 pr-2 shadow-[0_1px_4px_rgba(0,0,0,0.06)]";
/** The bar's text: its line and the day's limit, which give way before the buttons do. */
const BAR_TEXT = "min-w-0 flex-[1_1_15rem]";
/** The bar's buttons, Go back then Save: the group that is busy while a call is out. */
const ACTIONS = "flex flex-none items-center gap-2";
/** The bar's line: the summary while Save is on, a reason while it is off (the mock's sbar-sum and sbar-sum off), and the saving line (S4). */
const LINE_ON = "text-sm font-medium text-zinc-900";
const LINE_OFF = "text-sm text-zinc-600";
const SAVING = "flex items-center gap-2 text-sm font-medium text-zinc-900";
/** The day's limit under the line (the mock's sbar-lim). */
const LIMIT_LINE = "mt-0.5 text-xs text-zinc-500";
/** Save new version, dimmed the same way whether it is off by aria-disabled or disabled outright. */
const SAVE_CLASS = "focus-ring inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
/** The make box, which the save mock took away. */
const MAKE_BOX = "space-y-3 rounded-2xl border border-border bg-white p-4 shadow-sm";

type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
const classOf = (element: ReactElement): string => String(propsOf(element).className ?? "");
/** The dialog, which the view draws through FullWindow into the page's body, out of the lesson list's transform (ER1-F1). */
function dialogOf(tree: ReactElement): ReactElement {
  const { children } = propsOf(tree);
  if (tree.type !== FullWindow || !isValidElement(children)) throw new Error("the view is not one element drawn through FullWindow");
  return children;
}

/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

/** Every element in the tree, the root included, in order. Components inside it aren't expanded. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}
/** The text an element holds directly or through its children. */
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const one = (found: readonly ReactElement[]): ReactElement => {
  if (found.length !== 1) throw new Error(`${found.length} elements, not one`);
  return found[0];
};
const buttons = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === "button");
const buttonNamed = (tree: ReactElement, name: string): ReactElement => one(buttons(tree).filter((element) => textIn(element) === name));
const withRole = (tree: ReactElement, role: string): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === role);
const ofType = (tree: ReactElement, type: string): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === type);
const press = (element: ReactElement): void => (propsOf(element).onClick as () => void)();

const opened = openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS);
/** Frame E1's moment: Cut 2's part marked, not yet cut. */
const MARKING = markEnd(markStart(opened, 520), 545);
/** Frame E2's edit: Cut 2 made. */
const E2_EDIT = cutMarked(MARKING);
// 47% of 12:41, where frame E2's playhead stands (E2c's frame test).
const E2_POSITION = 357.67;
const FRAME_E2 = editorFrame(E2_EDIT, PAUSES, E2_POSITION);
/** Frame E2's edit with its 14 pauses found at level 10 and cut, as its Pauses group draws them (editor.html:480-485). */
const E2P = withPauses(E2_EDIT, { on: true, level: 10, found: PAUSES });
const FRAME_E2P = editorFrame(E2P, pausesCut(E2P), E2_POSITION);
const PAUSES_E2P = pausesView(E2P);
/** The group with the box never ticked: PTd-w's six fields, off at level 10. */
const BEFORE: PausesView = Object.freeze({ on: false, level: 10, line: null, note: null, candidates: 0, long: false });
const NOW = new Date(2026, 11, 9, 12, 14).getTime();
const UNTIL = new Date(2026, 11, 10, 14, 14).getTime();

const PREVIEW = createElement("video", { "data-stand-in": "preview" });
const IDLE: MakeBox<unknown> = Object.freeze({ kind: "idle" });

type Handlers = Pick<EditorViewProps, "onClose" | "onPlayEdit" | "onPlayOriginal" | "onMake" | "onGoBack" | "onTryAgain" | "onTrim"
  | "onMarkStart" | "onMarkEnd" | "onCut" | "onBringBack" | "onUndo" | "onPausesOn" | "onPauseLevel">;
// The sliders' onTrimStart and onTrimEnd went with them (the save mock's S3): the handles, the typed times, the nudges
// and Set ... here all call the shell through onTrim.
const trimHandlers = (): { readonly [K in keyof TrimHandlers]: jest.Mock } => ({
  move: jest.fn(), key: jest.fn(), nudge: jest.fn(), type: jest.fn(), leave: jest.fn(), here: jest.fn(), draft: jest.fn(), seek: jest.fn(),
});
const handlers = (): Handlers => ({
  onClose: jest.fn(), onPlayEdit: jest.fn(), onPlayOriginal: jest.fn(), onMake: jest.fn(), onGoBack: jest.fn(), onTryAgain: jest.fn(),
  onTrim: trimHandlers(), onMarkStart: jest.fn(), onMarkEnd: jest.fn(), onCut: jest.fn(), onBringBack: jest.fn(), onUndo: jest.fn(),
  onPausesOn: jest.fn(), onPauseLevel: jest.fn(),
});
let on = handlers();
beforeEach(() => {
  on = handlers();
});
const callsOf = (fn: unknown): readonly unknown[] => (fn as jest.Mock).mock.calls;

const viewOf = (changes: Partial<EditorViewProps> = {}): ReactElement => editorView({
  title: LESSON_TITLE, frame: FRAME_E2, make: IDLE, playing: false, now: NOW, preview: PREVIEW, pauses: BEFORE, analysing: false, failedLine: null,
  trimDraft: null, ...on, ...changes,
});
const visibleText = (tree: ReactElement): string => textOf(renderToStaticMarkup(tree));
const frameOf = (edit: Edit, position = 0): EditorFrame => editorFrame(edit, [], position);
const saveButton = (tree: ReactElement): ReactElement => one(buttons(tree).filter((button) => textIn(button) === EDITOR_WORDS.save));
const busyBox = (tree: ReactElement): ReactElement => one(elementsOf(tree).filter((element) => propsOf(element)["aria-busy"] !== undefined));
const classed = (tree: ReactElement, className: string): ReactElement => one(elementsOf(tree).filter((element) => classOf(element) === className));
/** The strip the save bar sits on, which holds the bar and any card under it. */
const stripOf = (tree: ReactElement): ReactElement => classed(tree, STRIP);
/** The save bar's line: the first paragraph of its text. */
const lineOf = (tree: ReactElement): ReactElement => ofType(classed(tree, BAR_TEXT), "p")[0];
/** The Cut out a section group. */
const cutsGroup = (tree: ReactElement): ReactElement =>
  one(ofType(tree, "fieldset").filter((fieldset) => textIn(one(ofType(fieldset, "legend"))) === EDITOR_WORDS.cutOut));

/**
 * Frame E2's visible text, in order: the heading, then the save bar (the save mock's V1: its line, the day's limit,
 * Go back and Save) with a card's lines under it, where the cards sit; then the banner, the left column and the right
 * one, ending with the Pauses group as the builder's props draw it, the box never ticked (editor.html:480-485, no
 * found line). The bar's line is frame E2's summary unless a test hands another.
 */
function frameE2Text(card: readonly string[] = [], line: string = FRAME_E2.saveLine): string {
  const [first, second] = FRAME_E2.rows;
  return [
    EDITOR_WORDS.heading, titlePart(LESSON_TITLE), EDITOR_WORDS.close,
    line, EDITOR_WORDS.limit, EDITOR_WORDS.goBack, EDITOR_WORDS.save, ...card,
    EDITOR_WORDS.banner,
    ...FRAME_E2.tags.map((tag) => tag.text), ...FRAME_E2.ruler.map((tick) => tick.text),
    EDITOR_WORDS.legendKept, EDITOR_WORDS.legendGap, EDITOR_WORDS.legendCut,
    FRAME_E2.lengthLine, EDITOR_WORDS.quality, EDITOR_WORDS.playEdit, EDITOR_WORDS.playOriginal,
    // The sliders' labels, "Start at 0:04" and "End at 12:31", went with them (S3): the help line, then each row's
    // label and its buttons; its time is the box's value, not text.
    EDITOR_WORDS.trim, EDITOR_WORDS.trimHelp, EDITOR_WORDS.startAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setStartHere,
    EDITOR_WORDS.endAt, EDITOR_WORDS.nudgeEarlier, EDITOR_WORDS.nudgeLater, EDITOR_WORDS.setEndHere,
    EDITOR_WORDS.cutOut, EDITOR_WORDS.cutHelp, FRAME_E2.markStart, FRAME_E2.markEnd, EDITOR_WORDS.cutThisPart,
    first.text, first.linkText, `${second.text}${DOT}${EDITOR_WORDS.cutNew}`, second.linkText,
    PAUSE_WORDS.legend, PAUSE_WORDS.remove, PAUSE_WORDS.sensitivity,
  ].join(" ").replace(/\s+/g, " ");
}

describe("frame E2", () => {
  it("F1 frame E2's words and controls, from the frame module alone", () => {
    const tree = viewOf();
    expect(visibleText(tree)).toBe(frameE2Text());
    const dialog = dialogOf(tree);
    expect([classOf(dialog), propsOf(dialog).role, propsOf(dialog)["aria-label"]]).toEqual([ROOT, "dialog", EDITOR_WORDS.heading]);
    const h1 = one(ofType(tree, "h1"));
    expect([classOf(h1), textIn(h1)]).toEqual(["text-xl font-semibold", `${EDITOR_WORDS.heading} ${titlePart(LESSON_TITLE)}`]);
    expect(classOf(one(elementsOf(h1).filter((element) => element.type === "span")))).toBe("text-sm font-normal text-zinc-500");
    expect(propsOf(one(withRole(tree, "img")))["aria-label"]).toBe(FRAME_E2.label);
    expect(classOf(one(withRole(tree, "status")))).toBe("flex items-start gap-2 rounded-[14px] border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs text-zinc-800");
    // The two sliders went on purpose (the save mock's S3): the trim's two typed times, in tenths, each labelled; then
    // the Pauses group's box and its sensitivity slider, at the level it is given. The trim's handles are sliders by
    // role, over the timeline, valued as the trim stands, each within its own bounds since the review of 11 Dec.
    const inputs = ofType(tree, "input");
    expect(inputs.map((input) => [propsOf(input).type, propsOf(input).min, propsOf(input).max, propsOf(input).step, propsOf(input).value]))
      .toEqual([
        ["text", undefined, undefined, undefined, "0:04.0"], ["text", undefined, undefined, undefined, "12:31.0"],
        ["checkbox", undefined, undefined, undefined, undefined], ["range", 0, 20, 1, 10],
      ]);
    expect(ofType(tree, "label").map((label) => textIn(label)))
      .toEqual([EDITOR_WORDS.startAt, EDITOR_WORDS.endAt, PAUSE_WORDS.remove, PAUSE_WORDS.sensitivity]);
    expect(withRole(tree, "slider").map((handle) => ["aria-label", "aria-valuemin", "aria-valuenow", "aria-valuemax"].map((name) => propsOf(handle)[name])))
      .toEqual([[EDITOR_WORDS.startAt, 0, 4, 750.5], [EDITOR_WORDS.endAt, 4.5, 751, 761]]);
    // The rows' links with their accessible names; only the new cut says "new", in a class that reads 4.5:1 on white.
    // Until the save mock's S3 they were the only buttons named apart from their text: the trim's nudges are too now.
    const links = ofType(tree, "li").flatMap((row) => buttons(row));
    expect(links.map((link) => [textIn(link), propsOf(link)["aria-label"]])).toEqual(FRAME_E2.rows.map((row) => [row.linkText, row.linkLabel]));
    expect(FRAME_E2.rows.map((row) => row.isNew)).toEqual([false, true]);
    expect(ofType(tree, "li").map(classOf)).toEqual([
      "flex items-center justify-between gap-2 rounded-[10px] border border-border bg-white px-2.5 py-2 text-[13px]",
      "flex items-center justify-between gap-2 rounded-[10px] border border-primary/40 bg-primary/[0.04] px-2.5 py-2 text-[13px]",
    ]);
    expect(elementsOf(tree).filter((element) => element.type === "span" && textIn(element) === EDITOR_WORDS.cutNew).map(classOf))
      .toEqual(["font-medium text-emerald-800"]);
    // Every button is a plain button, and the icons are the mock's, hidden from screen readers.
    expect(buttons(tree).map((button) => propsOf(button).type)).toEqual(buttons(tree).map(() => "button"));
    const icons = elementsOf(tree).filter((element) => [X, Info, Play, Scissors, AlertCircle].includes(element.type as typeof X));
    expect(icons.map((icon) => [icon.type, propsOf(icon)["aria-hidden"]])).toEqual([[X, "true"], [Info, "true"], [Play, "true"], [Scissors, "true"]]);
    expect(propsOf(buttonNamed(tree, EDITOR_WORDS.cutThisPart)).disabled).toBe(true);
  });

  it("F1b the save bar sits under the heading on its sticky strip, above the banner and the grid that holds Trim (the save mock's V1)", () => {
    const tree = viewOf();
    const [head, strip, banner, grid] = kidsOf(one(kidsOf(dialogOf(tree))));
    expect([kidsOf(one(kidsOf(dialogOf(tree)))).length, classOf(strip), strip]).toEqual([4, STRIP, stripOf(tree)]);
    expect([elementsOf(head).includes(one(ofType(tree, "h1"))), banner, ofType(grid, "legend").map((legend) => textIn(legend))])
      .toEqual([true, one(withRole(tree, "status")), [EDITOR_WORDS.trim, EDITOR_WORDS.cutOut, PAUSE_WORDS.legend]]);
    // In the markup too: the strip, then Save, then the banner, then Trim's legend.
    const markup = renderToStaticMarkup(tree);
    const places = [`<div class="${STRIP}">`, `>${EDITOR_WORDS.save}</button>`, 'class="flex items-start gap-2 rounded-[14px] border border-primary/20', `>${EDITOR_WORDS.trim}</legend>`]
      .map((piece) => markup.indexOf(piece));
    expect([places.every((place) => place > 0), [...places].sort((a, b) => a - b)]).toEqual([true, places]);
    // The bar: its text, the line over the day's limit, then Go back and Save, as S1 draws them.
    const [bar] = kidsOf(strip);
    const [text, actions] = kidsOf(bar);
    expect([kidsOf(strip).length, classOf(bar), classOf(text), classOf(actions)]).toEqual([1, BAR, BAR_TEXT, ACTIONS]);
    const [line, limit] = kidsOf(text);
    expect([line.type, classOf(line), textIn(line), propsOf(line).role, limit.type, classOf(limit), textIn(limit)])
      .toEqual(["p", LINE_ON, FRAME_E2.saveLine, undefined, "p", LIMIT_LINE, EDITOR_WORDS.limit]);
    // On frame E2 both buttons are on, and Save, named as before it was moved, has its handler and no reason.
    const save = saveButton(tree);
    expect(kidsOf(actions)).toEqual([buttonNamed(tree, EDITOR_WORDS.goBack), save]);
    expect([classOf(save), propsOf(save).disabled, propsOf(save)["aria-disabled"], propsOf(save)["aria-describedby"], propsOf(save).onClick])
      .toEqual([SAVE_CLASS, false, undefined, undefined, on.onMake]);
  });

  it("F2 the Daily limit card shows under the save bar when the server says ten", () => {
    const lines = versionLimitLines(UNTIL, NOW);
    const tree = viewOf({ make: { kind: "limit", until: UNTIL } });
    expect(visibleText(tree)).toBe(frameE2Text(lines));
    const alert = one(withRole(tree, "alert"));
    // Just under the bar, on its strip, so it stays in view with Save (the save mock's S1 notes).
    expect(kidsOf(stripOf(tree))).toEqual([classed(tree, BAR), alert]);
    expect(classOf(alert)).toBe("flex items-start gap-2 rounded-[14px] border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800");
    expect(ofType(alert, "p").map((p) => [classOf(p), textIn(p)])).toEqual([["mb-0.5 text-sm font-semibold", lines[0]], ["", lines[1]]]);
    expect(elementsOf(alert).filter((element) => element.type === AlertCircle).map((icon) => propsOf(icon)["aria-hidden"])).toEqual(["true"]);
    expect(withRole(viewOf(), "alert")).toEqual([]);
    // The card names when the next one can be made, from the time the view is drawn.
    const later = UNTIL - 30 * 60_000;
    expect(versionLimitLines(UNTIL, later)).not.toEqual(lines);
    expect(visibleText(viewOf({ make: { kind: "limit", until: UNTIL }, now: later }))).toBe(frameE2Text(versionLimitLines(UNTIL, later)));
    // Once that time has come the card is gone, as E2e's box draws it (standingLimitLines), and line 456 stays.
    for (const now of [UNTIL, UNTIL + 60_000]) {
      const over = viewOf({ make: { kind: "limit", until: UNTIL }, now });
      expect([visibleText(over), withRole(over, "alert")]).toEqual([frameE2Text(), []]);
    }
  });

  it("F3 a call that failed shows E4's Failed card under the save bar, whose Try again calls back", () => {
    const tree = viewOf({ make: { kind: "failed", body: "sent" } });
    expect(visibleText(tree)).toBe(frameE2Text([VERSION_FAILED.title, VERSION_FAILED.body, VERSION_FAILED.tryAgain]));
    const alert = one(withRole(tree, "alert"));
    expect(kidsOf(stripOf(tree))).toEqual([classed(tree, BAR), alert]);
    expect(classOf(alert)).toBe("flex items-start gap-2 rounded-[14px] border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700");
    expect(ofType(alert, "p").map((p) => [classOf(p), textIn(p)])).toEqual([["mb-0.5 text-sm font-semibold", VERSION_FAILED.title], ["", VERSION_FAILED.body]]);
    const tryAgain = buttonNamed(alert, VERSION_FAILED.tryAgain);
    expect(classOf(tryAgain)).toBe("focus-ring mt-2 inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-semibold text-white");
    press(tryAgain);
    expect([callsOf(on.onTryAgain), callsOf(on.onMake)]).toEqual([[[]], []]);
  });

  it("F4 while a call is out the bar says the version is being made, both buttons are off, the buttons are busy and no card shows (the save mock's S4)", () => {
    const tree = viewOf({ make: { kind: "sending", body: "sent" } });
    expect(visibleText(tree)).toBe(frameE2Text([], VERSION_MAKING.step));
    // Both off outright while the call is out, as S4 draws them, and Save names no reason then.
    const save = saveButton(tree);
    expect([propsOf(save).disabled, propsOf(save)["aria-disabled"], propsOf(save)["aria-describedby"], propsOf(buttonNamed(tree, EDITOR_WORDS.goBack)).disabled, withRole(tree, "alert")])
      .toEqual([true, undefined, undefined, true, []]);
    // In the summary's place, the bar's one announcement: a status, with a spinner hidden from screen readers.
    const status = lineOf(tree);
    expect([status.type, propsOf(status).role, classOf(status), textIn(status)]).toEqual(["p", "status", SAVING, VERSION_MAKING.step]);
    const icons = kidsOf(status);
    expect(icons.map((icon) => [icon.type, classOf(icon), propsOf(icon)["aria-hidden"]])).toEqual([[Loader2, "h-4 w-4 flex-none animate-spin text-primary", "true"]]);
    expect(withRole(stripOf(tree), "status")).toEqual([status]);
    // The buttons' group is busy, not the line's: a screen reader that holds a busy region's news still reads the line.
    expect([propsOf(busyBox(tree))["aria-busy"], classOf(busyBox(tree)), elementsOf(busyBox(tree)).includes(status)]).toEqual([true, ACTIONS, false]);
    // The trim, the cuts and the pauses wait too, as today's editor's do, so no change made during the wait is dropped unseen.
    expect(ofType(tree, "fieldset").map((fieldset) => propsOf(fieldset).disabled)).toEqual([true, true, true]);
    const idle = viewOf();
    expect(ofType(idle, "fieldset").map((fieldset) => propsOf(fieldset).disabled)).toEqual([false, false, false]);
    expect([propsOf(busyBox(idle))["aria-busy"], propsOf(saveButton(idle)).disabled, propsOf(buttonNamed(idle, EDITOR_WORDS.goBack)).disabled])
      .toEqual([false, false, false]);
    // Idle, the bar announces nothing: its summary is plain text, so a drag never reads out.
    expect([withRole(stripOf(idle), "status"), propsOf(lineOf(idle)).role]).toEqual([[], undefined]);
    // A call goes out while Save is off too: Go back to the original, and Try again after a failed Go back, send with
    // the edit unchanged (the shell's onGoBack and onTryAgain). The states above all draw frame E2, whose Save is on.
    // Then too the bar says the version is being made, and Save is disabled outright, naming no reason: S4 draws no
    // reason line for it to name.
    expect([frameOf(opened).canMake, frameOf(opened).canGoBack]).toEqual([false, true]);
    const back = viewOf({ frame: frameOf(opened), make: { kind: "sending", body: "sent" } });
    expect([propsOf(lineOf(back)).role, textIn(lineOf(back))]).toEqual(["status", VERSION_MAKING.step]);
    const backSave = saveButton(back);
    expect([propsOf(backSave).disabled, propsOf(backSave)["aria-disabled"], propsOf(backSave)["aria-describedby"]]).toEqual([true, undefined, undefined]);
  });

  it("F5 before the first session it draws the heading, Close, the banner and the preview, and nothing else", () => {
    const tree = viewOf({ frame: null });
    expect(visibleText(tree)).toBe([EDITOR_WORDS.heading, titlePart(LESSON_TITLE), EDITOR_WORDS.close, EDITOR_WORDS.banner].join(" "));
    expect(classOf(dialogOf(tree))).toBe(ROOT);
    expect(buttons(tree).map((button) => textIn(button))).toEqual([EDITOR_WORDS.close]);
    expect([withRole(tree, "img"), ofType(tree, "fieldset"), ofType(tree, "input"), withRole(tree, "alert")]).toEqual([[], [], [], []]);
    // The preview sits in its own box, as it does with a frame.
    const boxOf = (shown: ReactElement): ReactElement =>
      one(elementsOf(shown).filter((element) => classOf(element) === "overflow-hidden rounded-2xl border border-border bg-white p-3 shadow-sm"));
    expect([propsOf(boxOf(tree)).children, propsOf(boxOf(viewOf())).children]).toEqual([PREVIEW, PREVIEW]);
  });

  // The lesson list around the wizard is a framer-motion layout list, whose transform, while it re-lays out, held the
  // fixed dialog inside the list (browser pass ER1-F1). In node there is no body, so FullWindow draws it in place.
  it("F13 the dialog is drawn through FullWindow, into the page's body, with a frame and before the first session", () => {
    for (const tree of [viewOf(), viewOf({ frame: null })]) {
      const dialog = dialogOf(tree);
      expect([tree.type, dialog.type, propsOf(dialog).role, propsOf(dialog)["aria-label"], classOf(dialog)])
        .toEqual([FullWindow, "div", "dialog", EDITOR_WORDS.heading, ROOT]);
      expect(renderToStaticMarkup(tree)).toBe(renderToStaticMarkup(dialog));
    }
  });
});

describe("the controls", () => {
  it("F6 every control calls back with what it names", () => {
    const marking = frameOf(MARKING, 530);
    const tree = viewOf({ frame: marking });
    [EDITOR_WORDS.close, EDITOR_WORDS.playEdit, EDITOR_WORDS.playOriginal, EDITOR_WORDS.goBack, marking.markStart, marking.markEnd, EDITOR_WORDS.cutThisPart]
      .forEach((name) => press(buttonNamed(tree, name)));
    // Marks alone change nothing, so Save is off there, with no handler at all: it is pressed where it is on.
    expect(propsOf(saveButton(tree)).onClick).toBeUndefined();
    press(saveButton(viewOf()));
    expect([on.onClose, on.onPlayEdit, on.onPlayOriginal, on.onGoBack, on.onMarkStart, on.onMarkEnd, on.onCut, on.onMake].map(callsOf))
      .toEqual([[[]], [[]], [[]], [[]], [[]], [[]], [[]], [[]]]);
    // The sliders' onChange went with them (S3): the trim's controls call the shell's onTrim, as trim-controls.test.ts
    // shows control by control. Here, that the views hand them the shell's own.
    press(buttonNamed(tree, EDITOR_WORDS.setStartHere));
    (propsOf(one(withRole(tree, "slider").filter((handle) => propsOf(handle)["aria-label"] === EDITOR_WORDS.endAt))).onKeyDown as (event: object) => void)(
      { key: "ArrowLeft", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => undefined },
    );
    expect([callsOf(on.onTrim.here), (on.onTrim.key as jest.Mock).mock.calls.map(([side]) => side)]).toEqual([[["start"]], ["end"]]);

    const rows = viewOf();
    press(buttonNamed(rows, EDITOR_WORDS.bringBack));
    press(buttonNamed(rows, EDITOR_WORDS.undo));
    expect([callsOf(on.onBringBack), callsOf(on.onUndo)]).toEqual([[[FRAME_E2.rows[0].id]], [[FRAME_E2.rows[1].id]]]);
    expect(FRAME_E2.rows.map((row) => row.id)).toEqual([1, 2]);
  });

  it("F7 Cut this part, Save new version, Go back to the original and Play the edit are off exactly when the frame or the play says so", () => {
    // Save stays reachable with Tab while it is off, with the bar's line read as its reason (the save mock's S1 notes),
    // so it is off by aria-disabled, with no handler, and never disabled outside a call (F4).
    const offOf = (tree: ReactElement): readonly unknown[] => {
      const save = propsOf(saveButton(tree));
      expect([save.disabled, save.onClick === undefined]).toEqual([false, save["aria-disabled"] === true]);
      return [
        ...[EDITOR_WORDS.cutThisPart, EDITOR_WORDS.goBack, EDITOR_WORDS.playEdit, EDITOR_WORDS.playOriginal].map((name) => propsOf(buttonNamed(tree, name)).disabled ?? false),
        save["aria-disabled"] ?? false,
      ];
    };
    // Opened: nothing changed, so Make is off; the live version has a cut, so Go back is on.
    expect(offOf(viewOf({ frame: frameOf(opened) }))).toEqual([true, false, false, false, true]);
    expect(offOf(viewOf({ frame: frameOf(MARKING) }))).toEqual([false, false, false, false, true]);
    expect(offOf(viewOf())).toEqual([true, false, false, false, false]);
    expect(offOf(viewOf({ frame: frameOf(openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS)) }))).toEqual([true, true, false, false, true]);
    // Everything cut: nothing to play and nothing to make.
    const nothing = frameOf(cutMarked(markEnd(markStart(opened, 4), 751)));
    expect(nothing.keepsAnything).toBe(false);
    expect(offOf(viewOf({ frame: nothing }))).toEqual([true, false, true, false, true]);
    // While the edit plays, Play the edit is off; Play the original never is.
    expect(offOf(viewOf({ playing: true }))).toEqual([true, false, true, false, false]);
  });

  it("F8 the timeline draws each piece, the playhead, the tags and the ruler at the frame's percentages", () => {
    const frame = frameOf(MARKING, 545);
    const tree = viewOf({ frame });
    const timeline = one(withRole(tree, "img"));
    expect(classOf(timeline)).toBe("relative h-7 overflow-hidden rounded-lg border border-border bg-zinc-200");
    const PIECE = {
      kept: "absolute inset-y-0 bg-primary/70",
      cut: "absolute inset-y-0 bg-[repeating-linear-gradient(135deg,theme(colors.zinc.600)_0_4px,theme(colors.zinc.500)_4px_8px)]",
      selected: "absolute inset-y-0 rounded border-2 border-amber-500 bg-amber-500/[0.28]",
    };
    expect(ofType(timeline, "span").map((span) => [classOf(span), propsOf(span).style]))
      .toEqual(frame.pieces.map((piece) => [PIECE[piece.kind], { left: `${piece.left}%`, width: `${piece.width}%` }]));
    // The playhead was a line inside the track until the save mock's S3, which draws it over the track with a knob above
    // it (its tl-play), beside the two handles, in the box a click moves the video along.
    const [track, playhead, ...handles] = kidsOf(one(elementsOf(tree).filter((element) => kidsOf(element).includes(timeline))));
    expect([track, propsOf(playhead)["aria-hidden"], propsOf(playhead).style, handles.map((handle) => propsOf(handle).role)])
      .toEqual([timeline, "true", { left: `${frame.playhead}%` }, ["slider", "slider"]]);
    expect(new Set(frame.pieces.map((piece) => piece.kind))).toEqual(new Set(["kept", "cut", "selected"]));
    const [tags, ruler] = elementsOf(tree).filter((element) => propsOf(element)["aria-hidden"] === "true" && ofType(element, "span").length > 1);
    expect([classOf(tags), classOf(ruler)]).toEqual(["relative h-4 text-[10.5px] text-zinc-600", "relative mt-0.5 h-3.5 text-[11px] text-zinc-600"]);
    expect(ofType(tags, "span").map((span) => [textIn(span), classOf(span), propsOf(span).style])).toEqual(frame.tags.map((tag) => [
      tag.text,
      tag.selected ? "absolute top-0.5 -translate-x-1/2 whitespace-nowrap font-semibold text-amber-700" : "absolute top-0.5 -translate-x-1/2 whitespace-nowrap",
      { left: `${tag.left}%` },
    ]));
    expect(frame.tags.map((tag) => tag.selected)).toEqual([false, true]);
    expect(ofType(ruler, "span").map((span) => [textIn(span), classOf(span), propsOf(span).style])).toEqual(frame.ruler.map((tick, index) => [
      tick.text,
      index === 0 ? "absolute top-0" : index === frame.ruler.length - 1 ? "absolute top-0 -translate-x-full" : "absolute top-0 -translate-x-1/2",
      { left: `${tick.left}%` },
    ]));
    // The legend's three swatches, the cut's hatch at half the timeline's step.
    const swatches = elementsOf(tree).filter((element) => classOf(element).startsWith("mr-1 inline-block"));
    expect(swatches.map((swatch) => [classOf(swatch), propsOf(swatch)["aria-hidden"]])).toEqual([
      ["mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px] bg-primary/70", "true"],
      ["mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px] bg-zinc-200 shadow-[inset_0_0_0_1px_theme(colors.zinc.300)]", "true"],
      ["mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px] bg-[repeating-linear-gradient(135deg,theme(colors.zinc.600)_0_3px,theme(colors.zinc.500)_3px_6px)]", "true"],
    ]);
  });

  it("F9 a blank title leaves the heading alone", () => {
    for (const title of ["", "   "]) {
      const h1 = one(ofType(viewOf({ title }), "h1"));
      expect([textIn(h1), elementsOf(h1).filter((element) => element.type === "span")]).toEqual([EDITOR_WORDS.heading, []]);
    }
  });

  it("F10 draws no Stop, no text controls and no export", () => {
    const BANNED = ["Stop", "Auto-edit", "Template", "On-screen text", "Export", "Save raw take", "Play raw take"];
    // Each of the Pauses group's own words shows once, the found line with them.
    const timesIn = (text: string, phrase: string): number => text.split(phrase).length - 1;
    const boxes: readonly MakeBox<unknown>[] = [IDLE, { kind: "failed", body: "sent" }, { kind: "limit", until: UNTIL }, { kind: "sending", body: "sent" }];
    for (const make of boxes) {
      const text = visibleText(viewOf({ make, frame: FRAME_E2P, pauses: PAUSES_E2P }));
      expect(BANNED.filter((phrase) => text.includes(phrase))).toEqual([]);
      expect([PAUSE_WORDS.remove, PAUSE_WORDS.sensitivity, "pauses found"].map((phrase) => timesIn(text, phrase))).toEqual([1, 1, 1]);
    }
    // No text control, the take editor's on-screen text: until the save mock's S3 the one input that was not a slider
    // was the Pauses group's box; since then the trim's two typed times, labelled Start at and End at, come before it.
    const notRanges = ofType(viewOf(), "input").filter((input) => propsOf(input).type !== "range");
    expect(notRanges.map((input) => propsOf(input).type)).toEqual(["text", "text", "checkbox"]);
    expect(ofType(viewOf(), "label").slice(0, 2).map((label) => [textIn(label), propsOf(label).htmlFor])).toEqual(notRanges.slice(0, 2).map((box, index) => [
      [EDITOR_WORDS.startAt, EDITOR_WORDS.endAt][index], propsOf(box).id,
    ]));
  });

  it("F12 the end handle's top is the original's end itself, on its 0.1 s steps or off them; the start's, half a second before the end", () => {
    // Until the save mock's S3 the sliders' tops were rounded up to their 0.1 s steps (761.3 for 761.234 s), since a
    // browser holds a range input to its steps (HTML's step rule). The handles have no steps: the top is the end. Until
    // the review of 11 Dec the start's was too; it is as far as the start can go now, as screen readers are told.
    const offTheSteps = frameOf(openEdit({ originalMs: 761_234, kept: null }, CAP_SECONDS));
    expect(offTheSteps.trim.max).toBe(761.234);
    const tops = (frame: EditorFrame): readonly unknown[] => withRole(viewOf({ frame }), "slider").map((handle) => propsOf(handle)["aria-valuemax"]);
    expect([tops(offTheSteps), tops(FRAME_E2)]).toEqual([[760.734, 761.234], [750.5, 761]]);
    // The Pauses group's box has no top, and its slider tops at level 20 whatever the video; the typed times have none.
    expect(ofType(viewOf({ frame: offTheSteps }), "input").map((input) => propsOf(input).max)).toEqual([undefined, undefined, undefined, 20]);
  });
});

/** 99 cuts fill the 100 parts, so a marked cut that would split a part is refused for the limit alone (PV12). */
function atLimit(): EditorFrame {
  const full = Array.from({ length: 99 }, (_, i) => i)
    .reduce((edit, i) => cutMarked(markEnd(markStart(edit, 5 * i + 2), 5 * i + 2.6)), openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS));
  return frameOf(markEnd(markStart(full, 600), 601));
}

describe("the save bar and the lines that say why (the save mock)", () => {
  it("F14 off, Save names the bar's line as its reason: what turns it on, or that the edit keeps nothing (S1 and its notes)", () => {
    const nothing = frameOf(cutMarked(markEnd(markStart(opened, 4), 751)));
    expect([nothing.keepsAnything, frameOf(opened).keepsAnything]).toEqual([false, true]);
    const cases: readonly (readonly [EditorFrame, string])[] = [[frameOf(opened), EDITOR_WORDS.saveWhy], [nothing, EDITOR_WORDS.keepsNothing]];
    for (const [frame, words] of cases) {
      const tree = viewOf({ frame });
      const line = lineOf(tree);
      const save = saveButton(tree);
      expect([textIn(line), classOf(line), propsOf(line).role]).toEqual([words, LINE_OFF, undefined]);
      expect([propsOf(save)["aria-disabled"], propsOf(save)["aria-describedby"], propsOf(save).disabled, propsOf(save).onClick])
        .toEqual([true, propsOf(line).id, false, undefined]);
      // A real id, the page's only one.
      const id = String(propsOf(line).id);
      expect([id.length > 0, renderToStaticMarkup(tree).split(`id="${id}"`).length - 1]).toEqual([true, 1]);
      // Go back and the day's limit stay beside it.
      expect(visibleText(stripOf(tree))).toBe([words, EDITOR_WORDS.limit, EDITOR_WORDS.goBack, EDITOR_WORDS.save].join(" "));
    }
    // On, the line is the summary, which names no reason: Save is linked to nothing (S2).
    const shown = viewOf();
    expect([propsOf(saveButton(shown))["aria-describedby"], classOf(lineOf(shown)), textIn(lineOf(shown))]).toEqual([undefined, LINE_ON, FRAME_E2.saveLine]);
  });

  it("F15 Cut this part off for the half-second rule alone says why under it, and names that line (S5)", () => {
    // S5: the preview opens paused at 0:00, so two presses mark 0:00 twice.
    const atZero = frameOf(markEnd(markStart(openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS), 0), 0));
    expect([atZero.cutTooShort, atZero.canCut, atZero.cutAtLimit]).toEqual([true, false, false]);
    const tree = viewOf({ frame: atZero });
    const cuts = cutsGroup(tree);
    const line = one(withRole(cuts, "status"));
    expect([line.type, classOf(line), textIn(line)]).toEqual(["p", "text-xs text-amber-700", EDITOR_WORDS.cutTooShort]);
    const button = buttonNamed(tree, EDITOR_WORDS.cutThisPart);
    expect([propsOf(button).disabled, propsOf(button)["aria-describedby"], typeof propsOf(line).id]).toEqual([true, propsOf(line).id, "string"]);
    // Straight after Cut this part's row, where the limit line sits (PV12). This video has no cut, so no row follows it.
    const kids = kidsOf(cuts);
    const row = one(kids.filter((kid) => elementsOf(kid).includes(button)));
    expect([kids.indexOf(line) - kids.indexOf(row), kids.indexOf(line)]).toEqual([1, kids.length - 1]);
    // And before any cut's row: with Cut 1's row drawn and the marks too close, the line comes before the rows' list,
    // as PV12's does. Save is off there too, so the bar's line carries its own id beside this one: this line's id is
    // the page's only one, and Save names the bar's line, never this one.
    const nearFrame = frameOf(markEnd(markStart(opened, 520), 520));
    expect([nearFrame.cutTooShort, nearFrame.rows.length, nearFrame.canMake]).toEqual([true, 1, false]);
    const near = viewOf({ frame: nearFrame });
    const nearCuts = cutsGroup(near);
    const nearLine = one(withRole(nearCuts, "status"));
    const nearKids = kidsOf(nearCuts);
    const nearRow = one(nearKids.filter((kid) => elementsOf(kid).includes(buttonNamed(near, EDITOR_WORDS.cutThisPart))));
    expect([textIn(nearLine), nearKids.indexOf(nearLine) - nearKids.indexOf(nearRow), nearKids[nearKids.indexOf(nearLine) + 1]?.type])
      .toEqual([EDITOR_WORDS.cutTooShort, 1, "ul"]);
    const nearId = String(propsOf(nearLine).id);
    expect([propsOf(buttonNamed(near, EDITOR_WORDS.cutThisPart))["aria-describedby"], renderToStaticMarkup(near).split(`id="${nearId}"`).length - 1])
      .toEqual([nearId, 1]);
    const saveNames = propsOf(saveButton(near))["aria-describedby"];
    expect([typeof saveNames, saveNames, saveNames === nearId]).toEqual(["string", propsOf(lineOf(near)).id, false]);
    // Only for that reason: not with one mark, not for marks that cut, not at the limit, and not on frame E2.
    for (const frame of [frameOf(markStart(opened, 520)), frameOf(MARKING, 530), atLimit(), FRAME_E2]) {
      const shown = viewOf({ frame });
      expect([visibleText(shown).includes(EDITOR_WORDS.cutTooShort), propsOf(buttonNamed(shown, EDITOR_WORDS.cutThisPart))["aria-describedby"]])
        .toEqual([false, undefined]);
    }
  });

  it("F16 the make box is gone, its heading and its sentence with it; Save, Go back and the day's limit show once each, in the bar (S1's Words line)", () => {
    const boxes: readonly MakeBox<unknown>[] = [IDLE, { kind: "failed", body: "sent" }, { kind: "limit", until: UNTIL }, { kind: "sending", body: "sent" }];
    for (const make of boxes) {
      const tree = viewOf({ make, frame: FRAME_E2P, pauses: PAUSES_E2P });
      const text = visibleText(tree);
      // The old words, typed here on purpose: no words module holds them any more.
      expect(["Make the new version", "The new version is made from your original video"].filter((phrase) => text.includes(phrase))).toEqual([]);
      expect([ofType(tree, "h2"), elementsOf(tree).filter((element) => classOf(element) === MAKE_BOX)]).toEqual([[], []]);
      const inBar = visibleText(stripOf(tree));
      expect([EDITOR_WORDS.save, EDITOR_WORDS.goBack, EDITOR_WORDS.limit].map((word) => [text.split(word).length - 1, inBar.includes(word)]))
        .toEqual([[1, true], [1, true], [1, true]]);
    }
  });
});

/** The right column, by its class. */
const COLUMN = "space-y-5 rounded-2xl border border-border bg-white p-4 shadow-sm";
/** The classes of the group's found line and of the note under it (the mock's t-xs c-500 mt-4). */
const PAUSE_LINE = "mt-1 text-xs text-zinc-500";
/** The slider's label: the mock's lbl mt-12 (editor.html:484). */
const SENSITIVITY = "mt-3 block text-xs text-zinc-500";

/** What an element draws as its own children, in order, without the parts that draw nothing. */
const kidsOf = (element: ReactElement): readonly ReactElement[] =>
  [propsOf(element).children].flat(Infinity).filter((child): child is ReactElement => isValidElement(child));
const withClass = (tree: ReactElement, className: string): ReactElement => one(elementsOf(tree).filter((element) => classOf(element) === className));
/** The Pauses group: the right column's last child. */
function groupOf(tree: ReactElement): ReactElement {
  const kids = kidsOf(withClass(tree, COLUMN));
  return kids[kids.length - 1];
}
const inputOf = (tree: ReactElement, type: string): ReactElement => one(ofType(tree, "input").filter((input) => propsOf(input).type === type));
/** The label an input sits in. */
const labelOf = (tree: ReactElement, input: ReactElement): ReactElement => one(ofType(tree, "label").filter((label) => elementsOf(label).includes(input)));
const change = (input: ReactElement, target: Readonly<Record<string, unknown>>): void =>
  (propsOf(input).onChange as (event: { readonly target: Readonly<Record<string, unknown>> }) => void)({ target });

/** PTd-w's budget case (edit-pauses.test.ts): a 25-minute video never edited and 150 pauses, of which the 99 longest fit beside its one part. */
function budgetView(): PausesView {
  const video = openEdit({ originalMs: 1_500_000, kept: null }, 14_400);
  const found: readonly Span[] = Array.from({ length: 150 }, (_, i) => ({ start: 10 * i + 2, end: 10 * i + 2 + 0.5 + (i % 50) * 0.01 }));
  return pausesView(withPauses(video, { on: true, level: 10, found }));
}

describe("the Pauses group", () => {
  it("PV1 frame E2's Pauses group, as drawn (editor.html:480-485)", () => {
    const tree = viewOf({ frame: FRAME_E2P, pauses: PAUSES_E2P });
    // The right column's last child, straight after Cut out a section.
    const column = kidsOf(withClass(tree, COLUMN));
    const [, cuts, group] = column;
    expect([column.map((kid) => kid.type), textIn(one(ofType(cuts, "legend"))), groupOf(tree)]).toEqual([["fieldset", "fieldset", "fieldset"], EDITOR_WORDS.cutOut, group]);
    // No space-y class, whose margins would outweigh the lines' own, and no busy mark at all while nothing is read.
    expect([propsOf(group).className, propsOf(group)["aria-busy"], renderToStaticMarkup(group).includes("aria-busy")]).toEqual([undefined, undefined, false]);
    const legend = one(ofType(group, "legend"));
    expect([classOf(legend), textIn(legend)]).toEqual(["text-sm font-semibold", PAUSE_WORDS.legend]);
    const box = inputOf(group, "checkbox");
    const boxLabel = labelOf(group, box);
    expect([propsOf(box).checked, classOf(box), classOf(boxLabel), textIn(boxLabel)]).toEqual([true, "accent-primary", "mt-2 flex items-center gap-2 text-sm", PAUSE_WORDS.remove]);
    // The mock's own found line, from the real module.
    const found = one(ofType(group, "p"));
    expect(PAUSES_E2P.line).toBe("14 pauses found, 1:32 in all.");
    expect([classOf(found), textIn(found)]).toEqual([PAUSE_LINE, PAUSES_E2P.line]);
    const range = inputOf(group, "range");
    const rangeLabel = labelOf(group, range);
    expect([propsOf(range).min, propsOf(range).max, propsOf(range).step, propsOf(range).value, propsOf(range).disabled, classOf(range)])
      .toEqual([0, 20, 1, 10, false, "mt-1 block w-full accent-primary"]);
    expect([PAUSE_LEVEL_MAX, classOf(rangeLabel), textIn(rangeLabel)]).toEqual([20, SENSITIVITY, PAUSE_WORDS.sensitivity]);
    // In the mock's order: the legend, the box, the found line, the slider.
    expect(kidsOf(group)).toEqual([legend, boxLabel, found, rangeLabel]);
    expect(FRAME_E2P.lengthLine).toBe(`New version runs 9:37 of the original 12:41${DOT}14 pauses cut${DOT}2 sections cut`);
    expect(elementsOf(tree).filter((element) => element.type === "p" && textIn(element) === FRAME_E2P.lengthLine)).toHaveLength(1);
  });

  it("PV2 the box off: unticked, the slider off and dimmed, no found line", () => {
    const group = groupOf(viewOf({ pauses: { ...BEFORE, level: 7 } }));
    const range = inputOf(group, "range");
    expect([propsOf(inputOf(group, "checkbox")).checked, propsOf(range).disabled, propsOf(range).value]).toEqual([false, true, 7]);
    expect([classOf(labelOf(group, range)), ofType(group, "p")]).toEqual([`${SENSITIVITY} opacity-50`, []]);
  });

  it("PV3 ticked with no line", () => {
    const group = groupOf(viewOf({ pauses: { ...BEFORE, on: true } }));
    const range = inputOf(group, "range");
    expect([propsOf(inputOf(group, "checkbox")).checked, propsOf(range).disabled, classOf(labelOf(group, range))]).toEqual([true, false, SENSITIVITY]);
    expect([ofType(group, "p"), propsOf(group)["aria-busy"]]).toEqual([[], undefined]);
  });

  it("PV4 listening only while ticked", () => {
    const ticked: PausesView = { ...BEFORE, on: true };
    const quiet = viewOf({ pauses: ticked });
    const tree = viewOf({ pauses: ticked, analysing: true });
    const group = groupOf(tree);
    const status = one(withRole(group, "status"));
    expect([status.type, classOf(status), propsOf(group)["aria-busy"]]).toEqual(["p", "mt-1 flex items-start gap-1.5 text-xs text-zinc-500", true]);
    const [icon, words] = kidsOf(status);
    expect([kidsOf(status).length, icon.type, classOf(icon), propsOf(icon)["aria-hidden"]]).toEqual([2, Loader2, "mt-0.5 h-3.5 w-3.5 flex-none animate-spin", "true"]);
    expect([words.type, textIn(words)]).toEqual(["span", PAUSE_WORDS.listening]);
    // That line and that attribute, and nothing else, differ from the same group not reading.
    const markup = renderToStaticMarkup(tree);
    expect(markup.replace(renderToStaticMarkup(status), "").replace('<fieldset aria-busy="true">', "<fieldset>")).toBe(renderToStaticMarkup(quiet));
    // In the mock's order: under the box and above the slider (P2).
    expect(kidsOf(group)).toEqual([one(ofType(group, "legend")), labelOf(group, inputOf(group, "checkbox")), status, labelOf(group, inputOf(group, "range"))]);
    // P6: a reopened version reading for a new level keeps its found line and the note, and listens under them, busy.
    const view = budgetView();
    const reading = groupOf(viewOf({ pauses: view, analysing: true }));
    const kids = kidsOf(reading);
    expect([kids.map((kid) => kid.type), textIn(kids[2]), textIn(kids[3]), kids.indexOf(one(withRole(reading, "status"))), propsOf(reading)["aria-busy"]])
      .toEqual([["legend", "label", "p", "p", "p", "label"], view.line, view.note, 4, true]);
    // Unticked while the audio is read, the group looks as it does off (P1); the save bar's buttons have their own mark
    // (it was the make box's before the save mock).
    const off = viewOf({ analysing: true });
    expect([renderToStaticMarkup(off), withRole(groupOf(off), "status")]).toEqual([renderToStaticMarkup(viewOf()), []]);
    expect([tree, off, quiet].map((shown) => propsOf(withClass(shown, ACTIONS))["aria-busy"])).toEqual([false, false, false]);
  });

  it("PV5 the box hands back a boolean and the slider a whole number", () => {
    const group = groupOf(viewOf());
    change(inputOf(group, "checkbox"), { checked: true });
    change(inputOf(group, "checkbox"), { checked: false });
    change(inputOf(group, "range"), { value: "13" });
    change(inputOf(group, "range"), { value: "0" });
    // A number, never the slider's text.
    expect([callsOf(on.onPausesOn), callsOf(on.onPauseLevel)]).toStrictEqual([[[true], [false]], [[13], [0]]]);
  });

  it("PV6 the slider shows the level it is given", () => {
    const valueAt = (level: number): unknown => propsOf(inputOf(groupOf(viewOf({ pauses: { ...BEFORE, on: true, level } })), "range")).value;
    expect([valueAt(0), valueAt(20)]).toEqual([0, 20]);
  });

  it("PV7 before the first session there is no Pauses group", () => {
    const tree = viewOf({ frame: null, pauses: PAUSES_E2P, analysing: true, failedLine: pausesFailedLine("retry", false) });
    const text = visibleText(tree);
    expect([PAUSE_WORDS.legend, PAUSE_WORDS.remove, PAUSE_WORDS.sensitivity, PAUSE_WORDS.listening].filter((word) => text.includes(word))).toEqual([]);
    expect([ofType(tree, "input"), ofType(tree, "fieldset"), withRole(tree, "alert")]).toEqual([[], [], []]);
  });

  it("PV8 the long-video sentence", () => {
    const long: PausesView = { ...BEFORE, on: true, long: true };
    const status = one(withRole(groupOf(viewOf({ pauses: long, analysing: true })), "status"));
    expect(textIn(status)).toBe(`${PAUSE_WORDS.listening} ${PAUSE_WORDS.longVideo}`);
    const idle = viewOf({ pauses: long });
    const text = visibleText(idle);
    expect([withRole(groupOf(idle), "status"), [PAUSE_WORDS.listening, PAUSE_WORDS.longVideo].filter((line) => text.includes(line))]).toEqual([[], []]);
  });

  it("PV9 the note", () => {
    const view = budgetView();
    expect([view.line === null, view.note]).toEqual([false, PAUSE_WORDS.shortestStay]);
    const group = groupOf(viewOf({ pauses: view }));
    expect(ofType(group, "p").map((p) => [classOf(p), textIn(p)])).toEqual([[PAUSE_LINE, view.line], [PAUSE_LINE, view.note]]);
  });

  it("PV10 the failure line", () => {
    const view = budgetView();
    const lines = [pausesFailedLine("retry", false), pausesFailedLine("retry", true), pausesFailedLine("noRetry", false), pausesFailedLine("noRetry", true)];
    expect(new Set(lines).size).toBe(4);
    for (const line of lines) {
      const tree = viewOf({ pauses: view, failedLine: line });
      const alert = one(withRole(tree, "alert"));
      expect([alert.type, classOf(alert), textIn(alert)]).toEqual(["p", "mt-1 text-xs text-amber-700", line]);
      // After the found line and the note, before the slider's label.
      const kids = kidsOf(groupOf(tree));
      expect([kids.map((kid) => kid.type), kids.indexOf(alert), textIn(kids[3])]).toEqual([["legend", "label", "p", "p", "p", "label"], 4, view.note]);
    }
    expect(withRole(viewOf({ pauses: view }), "alert")).toEqual([]);
  });

  it("PV11 Save held: the bar's line is the Pauses group's, which Save names as its reason, with the card under the bar", () => {
    // The box ticked with nothing found, on an edit whose trim changed, so Save would be on without the hold.
    const held = editorFrame(withPauses(setTrimStart(opened, 10), { on: true, level: 10, found: null }), [], 0);
    expect([held.makeHeld, held.canMake, FRAME_E2.makeHeld]).toEqual([true, false, false]);
    const tree = viewOf({ frame: held, pauses: { ...BEFORE, on: true }, make: { kind: "failed", body: "sent" } });
    // Before the save mock it sat under the make box's buttons; now it is the bar's line, in a reason's colours.
    const line = lineOf(tree);
    const save = saveButton(tree);
    expect([line.type, classOf(line), textIn(line)]).toEqual(["p", LINE_OFF, PAUSE_WORDS.makeHeld]);
    expect([propsOf(save)["aria-disabled"], propsOf(save)["aria-describedby"], propsOf(save).onClick]).toEqual([true, propsOf(line).id, undefined]);
    // Once, in the bar, with the Failed card under it.
    expect([visibleText(tree).split(PAUSE_WORDS.makeHeld).length - 1, propsOf(kidsOf(stripOf(tree))[1]).role]).toEqual([1, "alert"]);
    expect(visibleText(viewOf()).includes(PAUSE_WORDS.makeHeld)).toBe(false);
  });

  it("PV12 the limit line", () => {
    const limit = atLimit();
    expect([limit.cutAtLimit, limit.canCut, FRAME_E2.cutAtLimit]).toEqual([true, false, false]);
    const tree = viewOf({ frame: limit });
    const cuts = cutsGroup(tree);
    const line = one(withRole(cuts, "status"));
    expect([line.type, classOf(line), textIn(line)]).toEqual(["p", "text-xs text-amber-700", EDITOR_WORDS.cutAtLimit]);
    // Straight after Cut this part's row, before the rows' list.
    const kids = kidsOf(cuts);
    const row = one(kids.filter((kid) => elementsOf(kid).includes(buttonNamed(tree, EDITOR_WORDS.cutThisPart))));
    expect([kids.indexOf(line) - kids.indexOf(row), kids[kids.indexOf(line) + 1].type]).toEqual([1, "ul"]);
    expect(withRole(viewOf(), "status").map((status) => textIn(status))).toEqual([EDITOR_WORDS.banner]);
  });

  it("PV13 the group waits while a version call is out", () => {
    const sending = groupOf(viewOf({ make: { kind: "sending", body: "sent" }, frame: FRAME_E2P, pauses: PAUSES_E2P }));
    expect([textIn(one(ofType(sending, "legend"))), propsOf(sending).disabled, propsOf(groupOf(viewOf())).disabled]).toEqual([PAUSE_WORDS.legend, true, false]);
  });
});

/** Attributes that name no words, whose string values the scan leaves alone. */
const NO_WORDS = new Set(["className", "role", "type", "key", "aria-hidden", "aria-busy"]);
/** Attributes whose value is read out or shown: never a string literal, with a letter or not. */
const READ_OUT = new Set(["aria-label", "title", "alt", "placeholder"]);
const isLiteral = (node: ts.Node): node is ts.LiteralLikeNode => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
  || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);

/** The words a file holds of its own in its JSX: text with a letter, a literal with a letter outside the attributes that name none, and a read-out attribute's literal. */
function ownWords(path: string, text: string): readonly string[] {
  const source = parse(path, text);
  const nodes = nodesOf(source);
  const jsxText = nodes.filter(ts.isJsxText).map((node) => node.getText(source)).filter((piece) => /[A-Za-z]/.test(piece));
  const literals = nodes.filter(isLiteral).flatMap((node): string[] => {
    const above = ancestorsOf(node);
    if (!above.some((parent) => ts.isJsxExpression(parent) || ts.isJsxAttribute(parent))) return [];
    const attribute = above.find(ts.isJsxAttribute);
    const named = attribute === undefined ? null : attribute.name.getText(source);
    if (named !== null && READ_OUT.has(named) && attribute?.initializer === node) return [node.text];
    return (named === null || !NO_WORDS.has(named)) && /[A-Za-z]/.test(node.text) ? [node.text] : [];
  });
  return [...jsxText, ...literals];
}

describe("the files", () => {
  it("F11 the editor's two files, and the trim's controls (the save mock's S3), hold no word of their own", () => {
    const views = readFileSync(VIEWS, "utf8");
    const shell = readFileSync(SHELL, "utf8");
    const trim = readFileSync(TRIM, "utf8");
    expect([ownWords(VIEWS, views), ownWords(SHELL, shell), ownWords(TRIM, trim)]).toEqual([[], [], []]);
    // The views and the trim's controls are plain functions: no hook and no directive.
    for (const [path, text] of [[VIEWS, views], [TRIM, trim]]) {
      const source = parse(path, text);
      expect(nodesOf(source).filter(ts.isCallExpression).map((call) => call.expression.getText(source)).filter((name) => /^(React\.)?use[A-Z]/.test(name))).toEqual([]);
      expect(text.startsWith('"use client"')).toBe(false);
    }
    // Shown to fail on a copy with one word typed in, in each form a word can take.
    const close = "{EDITOR_WORDS.close}";
    expect(views.split(close)).toHaveLength(2);
    const typedIn = (to: string): readonly string[] => ownWords(VIEWS, views.replace(close, to));
    expect(typedIn("Close")).toEqual(["Close"]);
    expect(typedIn('{"Close"}')).toEqual(["Close"]);
    expect(typedIn("{`Close`}")).toEqual(["Close"]);
    expect(typedIn('{props.title === "" ? "Close" : EDITOR_WORDS.close}')).toEqual(["Close"]);
    const button = '<button type="button" onClick={props.onClose}';
    expect(views.split(button)).toHaveLength(2);
    const attributed = (attribute: string): readonly string[] => ownWords(VIEWS, views.replace(button, `${button} ${attribute}`));
    expect(attributed('aria-valuetext="Close"')).toEqual(["Close"]);
    expect(attributed("title={`Close ${props.title}`}")).toEqual(["Close "]);
    expect(attributed('aria-label="..."')).toEqual(["..."]);
    expect(attributed('className="flex"')).toEqual([]);
  });
});
