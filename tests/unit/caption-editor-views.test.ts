// The caption editor's views (plan task 5.2c, part 2): plain functions that draw frames C6 and C7
// of the approved captions mock from 5.2b's view, with no hook and no word of their own, so a test
// reads every handler from the tree they return. States come from 5.2b's own fixture and reducer.
// Fixed sentences, and the forms the mock itself draws, are written out as the mock writes them,
// with its line; only CE6, the saved line, is taken from 5.2b's words (the frame draws "All changes
// saved at 10:42." with no am or pm, mock:1302, and CE6 awaits the product owner's word).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AlertCircle, CheckCircle2, Loader2, Lock, Play, Plus, RotateCw } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { nodesOf, parsePage } from "./fixtures/page-ast";
import { CaptionRow, captionEditorTree, captionRow, sameRow, type CaptionEditorActions, type CaptionRowProps } from "@/components/tutor/caption-editor-views";
import { FullWindow } from "@/components/ui/full-window";
import { editorView, initialEditorState, type EditorAction, type EditorNames, type EditorState, type RowEntry } from "@/lib/captions/caption-editor";
import { savedLine, type SaveFailure } from "@/lib/captions/caption-editor-words";
import { captionVtt, type CaptionCue } from "@/lib/media/caption-cues";
import { MOCK_CUES, MOCK_VTT, NAMES, NEXT_REVISION, REVISION, at, loaded, opened, step } from "./captions/fixtures/caption-editor";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
const EDITOR_DOT = ` ${DOT} `;
const SOURCE = join(__dirname, "..", "..", "src", "components", "tutor", "caption-editor-views.tsx");

type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
const classOf = (element: ReactElement): string => String(propsOf(element).className ?? "");

/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const markupOf = (node: ReactElement): string => renderToStaticMarkup(node);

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
const buttonNamed = (tree: ReactElement, name: string): ReactElement => {
  const found = elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function" && textIn(element).includes(name));
  if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
  return found[0];
};
const withClass = (tree: ReactElement, piece: string): readonly ReactElement[] => elementsOf(tree).filter((element) => classOf(element).includes(piece));
const one = (found: readonly ReactElement[]): ReactElement => {
  if (found.length !== 1) throw new Error(`${found.length} elements, not one`);
  return found[0];
};
const withRole = (tree: ReactElement, role: string): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === role);
const times = (text: string, piece: string): number => text.split(piece).length - 1;
/** The dialog's classes: over the whole window, and overscroll-contain, so the wheel at its end leaves the page alone (ER1-F2). */
const DIALOG_CLASS = "fixed inset-0 z-[100] !mt-0 overflow-y-auto overscroll-contain bg-background text-zinc-900";
/** The dialog, which the tree draws through FullWindow into the page's body, out of the lesson list's transform (ER1-F1). */
function dialogOf(tree: ReactElement): ReactElement {
  const { children } = propsOf(tree);
  if (tree.type !== FullWindow || !isValidElement(children)) throw new Error("the tree is not one element drawn through FullWindow");
  return children;
}

function actions(): CaptionEditorActions {
  return { close: jest.fn(), add: jest.fn(), save: jest.fn(), discard: jest.fn(), does: jest.fn(), row: { edit: jest.fn(), settle: jest.fn(), play: jest.fn(), remove: jest.fn() } };
}
let on = actions();
beforeEach(() => {
  on = actions();
});

const VIDEO = createElement("video", { "data-stand-in": "player" });
const treeOf = (state: EditorState, playhead: number | null = 358, names: EditorNames = NAMES): ReactElement =>
  captionEditorTree({ view: editorView(state, names, playhead), lengthMs: state.lengthMs, lengthKnown: state.lengthKnown, on, video: VIDEO });

/** The CaptionRow elements the list draws, in order. */
const rowElements = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === CaptionRow);
/** The li of the row with that number, drawn by captionRow from the props the list hands it. */
function rowOf(tree: ReactElement, number: number): ReactElement {
  const found = rowElements(tree).find((element) => (propsOf(element).entry as RowEntry).number === number);
  if (found === undefined) throw new Error(`no row ${number}`);
  return captionRow(found.props as CaptionRowProps);
}
const fieldsOf = (tree: ReactElement): readonly ReactElement[] =>
  rowElements(tree).flatMap((element) => elementsOf(captionRow(element.props as CaptionRowProps)).filter((part) => part.type === "input" || part.type === "textarea"));
const inputNamed = (li: ReactElement, id: string): ReactElement => one(elementsOf(li).filter((element) => propsOf(element).id === id));
/** A row's lines: each p's text, its class and the type of its icon. */
const linesOf = (li: ReactElement): readonly { readonly text: string; readonly className: string; readonly icon: unknown }[] =>
  elementsOf(li).filter((element) => element.type === "p").map((p) => {
    const [icon] = elementsOf((propsOf(p) as { readonly children?: ReactNode }).children);
    return { text: textIn(p), className: classOf(p), icon: icon.type };
  });

const filler = (from: number, count: number, word: string): CaptionCue[] =>
  Array.from({ length: count }, (_unused, index) => ({ start: from + index, end: from + index + 1, text: `${word} ${index + 1}.` }));
/** 812 captions with the mock's six at numbers 212 to 217 (mock:1140-1145, :1147). */
const LONG = loaded(captionVtt([...filler(0, 211, "early line"), ...MOCK_CUES, ...filler(400, 595, "late line")]));
/** The frame's own state: 216's end typed before its start (mock:1144), and the words of 213 and 217 changed. */
const EDITED = step(
  LONG,
  { type: "edit", row: 216, field: "end", value: "6:03.900" },
  { type: "edit", row: 213, field: "text", value: "Each step keeps a buffer of its own, too." },
  { type: "edit", row: 217, field: "text", value: "Nobody planned it. It simply grew." },
);
/** The six captions with three changed and none to fix: the state a save can go out from. */
const CHANGED = step(
  loaded(),
  { type: "edit", row: 1, field: "text", value: "Most stock sits between steps." },
  { type: "edit", row: 2, field: "text", value: "Each step keeps a buffer." },
  { type: "edit", row: 3, field: "text", value: "So every step keeps stock." },
);
const STALE = step(CHANGED, { type: "save" }, { type: "saveFailed", request: 2, why: "stale" });
const SAVING = step(CHANGED, { type: "save" });
const barOf = (tree: ReactElement): ReactElement => one(withClass(tree, "sticky bottom-0"));

describe("C6: the dialog", () => {
  it("C1 C6: the dialog's own words read as the frame does", () => {
    const tree = treeOf(EDITED);
    const dialog = dialogOf(tree);
    expect([propsOf(dialog).role, propsOf(dialog)["aria-label"], classOf(dialog)]).toEqual(["dialog", "Edit captions", DIALOG_CLASS]);
    const h1 = one(elementsOf(tree).filter((element) => element.type === "h1"));
    expect(textIn(h1)).toBe(`Edit captions ${DOT} English ${DOT} Supply chains basics`);
    const text = textOf(markupOf(tree));
    const once = [
      "Close", "Nothing changes for learners until you save.", "The video shows your changes as you type, before you save.", "Add a caption at 5:58",
      "812 captions", "Times are minutes, seconds and thousandths.",
    ];
    expect(once.map((piece) => [piece, times(text, piece)])).toEqual(once.map((piece) => [piece, 1]));
    const heads = one(elementsOf(tree).filter((element) => propsOf(element)["aria-hidden"] === "true" && classOf(element).includes("sm:grid")));
    const spans = elementsOf(propsOf(heads).children as ReactNode);
    expect(spans.map((span) => [textIn(span), propsOf(span).id])).toEqual([
      ["#", undefined], ["Start", "caption-head-start"], ["End", "caption-head-end"], ["Caption", "caption-head-text"], ["", undefined],
    ]);
    expect(textOf(markupOf(barOf(tree)))).toBe("3 changes not saved 1 caption needs fixing Discard changes Save captions");
    expect(propsOf(one(withClass(tree, "rounded-2xl border border-border bg-white p-3 shadow-sm"))).children).toBe(VIDEO);
    // With no names the title has no second part, and no dot.
    const bare = one(elementsOf(treeOf(EDITED, 358, { languageName: "", lessonTitle: "" })).filter((element) => element.type === "h1"));
    expect([textIn(bare), elementsOf(propsOf(bare).children as ReactNode).length]).toEqual(["Edit captions", 0]);
  });

  it("C2 C6: a row is its number, two time fields and its words, each named from its column and its number", () => {
    const li = rowOf(treeOf(EDITED), 212);
    expect(propsOf(li).id).toBe("caption-row-212");
    expect(textIn(inputNamed(li, "caption-row-212-number"))).toBe("212");
    const start = inputNamed(li, "caption-row-212-start");
    expect([start.type, propsOf(start).value, propsOf(start)["aria-labelledby"]]).toEqual(["input", "5:49.800", "caption-head-start caption-row-212-number"]);
    const end = inputNamed(li, "caption-row-212-end");
    expect([end.type, propsOf(end).value, propsOf(end)["aria-labelledby"]]).toEqual(["input", "5:53.100", "caption-head-end caption-row-212-number"]);
    const words = inputNamed(li, "caption-row-212-text");
    expect([words.type, propsOf(words).value, propsOf(words).dir, propsOf(words)["aria-labelledby"]]).toEqual([
      "textarea", "Most stock sits between the steps, not inside them.", "auto", "caption-head-text caption-row-212-number",
    ]);
    const sizer = one(elementsOf(li).filter((element) => element.type === "span" && classOf(element).includes("invisible")));
    expect([propsOf(sizer)["aria-hidden"], propsOf(sizer).children]).toEqual(["true", "Most stock sits between the steps, not inside them. "]);
    const buttons = elementsOf(li).filter((element) => element.type === "button");
    expect(buttons.map((button) => [propsOf(button).type, propsOf(button)["aria-label"]])).toEqual([
      ["button", "Play from 5:49.800"], ["button", "Delete caption 212"],
    ]);
  });

  it("C3 C6: the row showing now, the overlap and the end before its start are marked as drawn", () => {
    const tree = treeOf(EDITED);
    const now = rowOf(tree, 214);
    expect(linesOf(now)).toEqual([{ text: "Showing now", className: "flex items-start gap-1.5 text-xs font-medium text-secondary", icon: Play }]);
    expect(classOf(now)).toContain("border-l-primary");
    expect(classOf(now)).toContain("bg-primary/[0.07]");
    const overlap = rowOf(tree, 215);
    expect(linesOf(overlap)).toEqual([{ text: "Starts before the caption above ends, so both show at once.", className: "flex items-start gap-1.5 text-xs text-amber-800", icon: AlertCircle }]);
    expect(classOf(overlap)).toContain("bg-amber-50/80");
    const endFirst = rowOf(tree, 216);
    expect(linesOf(endFirst)).toEqual([{ text: "The end must be after the start.", className: "flex items-start gap-1.5 text-xs text-red-700", icon: AlertCircle }]);
    expect(classOf(endFirst)).toContain("bg-red-50/55");
    const end = inputNamed(endFirst, "caption-row-216-end");
    const start = inputNamed(endFirst, "caption-row-216-start");
    expect([classOf(end).includes("border-red-600"), propsOf(end)["aria-invalid"]]).toEqual([true, true]);
    expect([classOf(start).includes("border-red-600"), propsOf(start)["aria-invalid"]]).toEqual([false, false]);
    const plain = rowOf(tree, 212);
    expect(linesOf(plain)).toEqual([]);
    expect(classOf(plain)).toContain("border-l-transparent");
    expect(classOf(plain)).not.toMatch(/(^| )bg-/);
    // The line between rows is each row's own top border, so no divider's colour wins over the showing-now bar
    // on a row that is not the first; the headings carry a transparent bar of the same width, so the columns line up.
    expect(propsOf(one(elementsOf(tree).filter((element) => element.type === "ol"))).className).toBeUndefined();
    expect(rowElements(tree).slice(0, 3).map((element) => classOf(captionRow(element.props as CaptionRowProps)))).toEqual(
      Array(3).fill(expect.stringContaining("border-l-[3px] border-t border-t-border first:border-t-0")),
    );
    expect(classOf(one(withClass(tree, "sm:grid")))).toContain("border-l-[3px] border-l-transparent");
    // A row in two looks at once takes the first that applies: a problem, then an overlap, then showing now.
    const long = rowOf(treeOf(step(EDITED, { type: "edit", row: 214, field: "text", value: "y".repeat(512) })), 214);
    expect([classOf(long).includes("bg-red-50/55"), classOf(long).includes("bg-primary/[0.07]"), classOf(long).includes("border-l-primary")]).toEqual([true, false, true]);
    const both = rowOf(treeOf(EDITED, 360.7), 215);
    expect([classOf(both).includes("bg-amber-50/80"), classOf(both).includes("bg-primary/[0.07]"), classOf(both).includes("border-l-primary")]).toEqual([true, false, true]);
  });

  const LONG_WORDS = "x".repeat(512);
  const UNKNOWN_LENGTH = step(initialEditorState({ lengthMs: 14_401_500, lengthKnown: false }), { type: "loaded", request: 1, text: MOCK_VTT, revision: REVISION });
  it.each<[string, EditorState, EditorAction, number, string, string]>([
    ["a start that doesn't read", loaded(), { type: "edit", row: 1, field: "start", value: "2:58.2o" }, 1, "Use a time like 2:58.200.", "start"],
    ["words of 512 characters", loaded(), { type: "edit", row: 1, field: "text", value: LONG_WORDS }, 1, "Captions can be up to 500 characters. This one has 512.", "text"],
    ["no words", loaded(), { type: "edit", row: 1, field: "text", value: "" }, 1, "Type the caption, or delete it.", "text"],
    ["an end after the video", loaded(), { type: "edit", row: 6, field: "end", value: "42:21.000" }, 6, "The video ends at 42:18.347. End this caption by then.", "end"],
    ["an end after an unknown length", UNKNOWN_LENGTH, { type: "edit", row: 6, field: "end", value: "4:00:02.000" }, 6, "This caption ends after the video.", "end"],
  ])("C4 C6 b: each check shows its line on its own row: %s", (_name, state, action, number, line, field) => {
    const li = rowOf(treeOf(step(state, action), 0), number);
    expect(linesOf(li).map(({ text }) => text)).toEqual([line]);
    const fields = ["start", "end", "text"].map((name) => [name, classOf(inputNamed(li, `caption-row-${number}-${name}`)).includes("border-red-600")]);
    expect(fields).toEqual(["start", "end", "text"].map((name) => [name, name === field]));
    if (field === "start") expect(propsOf(elementsOf(li).filter((element) => element.type === "button")[0])["aria-label"]).toBe("Play from 2:58.2o");
  });

  it("C5 C6 c: Add puts a new row at the playhead, with its own line, and the rows after it move down one", () => {
    const tree = treeOf(step(loaded(), { type: "add", at: 368 }), 368);
    const added = rowOf(tree, 6);
    expect(["start", "end", "text"].map((name) => propsOf(inputNamed(added, `${String(propsOf(added).id)}-${name}`)).value)).toEqual(["6:08.000", "6:11.000", ""]);
    expect(linesOf(added)).toEqual([{ text: "New caption, starting at the playhead.", className: "flex items-start gap-1.5 text-xs font-medium text-secondary", icon: Plus }]);
    expect(classOf(added)).toContain("bg-primary/[0.04]");
    const moved = rowOf(tree, 7);
    expect(propsOf(inputNamed(moved, `${String(propsOf(moved).id)}-start`)).value).toBe("6:11.400");
  });

  it("C6 C6 d: at phone width the three lines and the headings are not drawn, the subtitle has no dot before it, and the rows stack", () => {
    const tree = treeOf(EDITED);
    const has = (element: ReactElement, ...pieces: string[]): boolean => pieces.every((piece) => classOf(element).split(" ").includes(piece));
    expect(has(one(withClass(tree, "bg-primary/5")), "hidden", "sm:flex")).toBe(true);
    const lines = withClass(tree, "sm:block");
    expect(lines.map((element) => [textIn(element), has(element, "hidden", "sm:block")])).toEqual([
      ["The video shows your changes as you type, before you save.", true], ["Times are minutes, seconds and thousandths.", true],
    ]);
    expect(has(one(withClass(tree, "sm:grid")), "hidden", "sm:grid")).toBe(true);
    const dot = one(elementsOf(tree).filter((element) => textIn(element) === EDITOR_DOT));
    expect(classOf(dot)).toBe("hidden sm:inline");
    expect(has(one(withClass(tree, "font-normal text-zinc-500")), "block", "sm:inline")).toBe(true);
    const li = rowOf(tree, 212);
    expect(has(li, "grid-cols-[34px_minmax(0,1fr)_minmax(0,1fr)_68px]", "sm:grid-cols-[40px_100px_100px_minmax(0,1fr)_68px]")).toBe(true);
    expect(has(one(elementsOf(li).filter((element) => classOf(element).includes("col-span-4 row-start-2"))), "sm:col-start-4", "sm:row-start-1")).toBe(true);
    expect(has(buttonNamed(tree, "Add a caption"), "h-8", "sm:h-10")).toBe(true);
  });

  // The lesson list around the wizard is a framer-motion layout list, whose transform, while it re-lays out, held a
  // fixed dialog inside the list (browser pass ER1-F1). In node there is no body, so FullWindow draws it in place.
  it("C17 the dialog is drawn through FullWindow, into the page's body, while it loads and once it has its rows", () => {
    for (const tree of [treeOf(opened(), null), treeOf(EDITED)]) {
      const dialog = dialogOf(tree);
      expect([tree.type, dialog.type, propsOf(dialog).role, propsOf(dialog)["aria-label"], classOf(dialog)])
        .toEqual([FullWindow, "div", "dialog", "Edit captions", DIALOG_CLASS]);
      expect(markupOf(tree)).toBe(markupOf(dialog));
    }
  });
});

describe("C6 e and f: opening, and a load that failed", () => {
  it("C7 C6 e: opening shows the loading line, with Add and both of the bar's buttons off", () => {
    const tree = treeOf(opened(), null);
    const panel = one(withClass(tree, "rounded-2xl border border-border bg-white shadow-sm"));
    const loading = one(elementsOf(panel).filter((element) => element.type === "p" && propsOf(element).role === "status"));
    expect(textIn(loading)).toBe(`Loading the English captions${ELLIPSIS}`);
    expect(["Add a caption", "Discard changes", "Save captions"].map((name) => propsOf(buttonNamed(tree, name)).disabled)).toEqual([true, true, true]);
    const messages = one(withClass(tree, "gap-x-3.5"));
    expect([propsOf(messages).role, textIn(messages), elementsOf(propsOf(messages).children as ReactNode).length]).toEqual(["status", "", 0]);
    expect(elementsOf(tree).filter((element) => element.type === "ol")).toEqual([]);
  });

  it.each<["failed" | "limited" | "gone", string, "red" | "amber"]>([
    ["failed", "Couldn't load the captions. Check your connection and try again. Try again Close", "red"],
    ["limited", "Couldn't load the captions. Try again in a minute. Try again Close", "red"],
    ["gone", "These captions are no longer there. Someone may have removed them, or replaced the video. Close the editor to see the lesson as it is now. Close", "amber"],
  ])("C8 C6 f and C7 o: a load that failed shows its card in the list's place, and no bar: %s", (why, text, tone) => {
    const tree = treeOf(step(opened(), { type: "loadFailed", request: 1, why }), null);
    const panel = one(withClass(tree, "rounded-2xl border border-border bg-white shadow-sm"));
    expect(textOf(markupOf(panel))).toBe(text);
    const card = one(withRole(panel, "alert"));
    expect(classOf(card)).toContain(tone === "red" ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-800");
    const buttons = elementsOf(card).filter((element) => typeof propsOf(element).onClick === "function");
    buttons.forEach((button) => (propsOf(button).onClick as () => void)());
    expect(buttons.map((button) => [textIn(button), classOf(button).includes("bg-primary"), classOf(button).includes("border border-border bg-white")])).toEqual(
      why === "gone" ? [["Close", false, true]] : [["Try again", true, false], ["Close", false, true]],
    );
    expect((on.does as jest.Mock).mock.calls).toEqual(why === "gone" ? [["close"]] : [["retryLoad"], ["close"]]);
    expect(withClass(tree, "sticky bottom-0")).toEqual([]);
  });
});

describe("C7: saving, and when a save is refused", () => {
  it("C9 C7 a: a stale save leaves its card alone in the bar, and every field read only", () => {
    const tree = treeOf(STALE);
    const bar = barOf(tree);
    expect(textOf(markupOf(bar))).toBe("These captions were changed somewhere else. Reload them, then make your changes again. Reload captions");
    const card = one(withRole(bar, "alert"));
    expect(classOf(card)).toContain("border-amber-200 bg-amber-50 text-amber-800");
    expect(classOf(card).split(" ")).toContain("w-full");
    const buttons = elementsOf(bar).filter((element) => element.type === "button");
    expect(buttons).toHaveLength(1);
    expect(elementsOf(buttons[0]).some((element) => element.type === RotateCw)).toBe(true);
    (propsOf(buttons[0]).onClick as () => void)();
    expect((on.does as jest.Mock).mock.calls).toEqual([["reload"]]);
    const fields = fieldsOf(tree);
    expect(fields).toHaveLength(18);
    expect(fields.every((field) => propsOf(field).readOnly === true)).toBe(true);
  });

  it("C10 C7 b, c and d: reloaded, saving and saved", () => {
    const reloaded = treeOf(step(STALE, { type: "reload" }, { type: "loaded", request: 3, text: MOCK_VTT, revision: NEXT_REVISION }));
    expect(textOf(markupOf(barOf(reloaded)))).toBe("Reloaded. These are the latest captions. Discard changes Save captions");
    const note = one(withClass(reloaded, "text-emerald-800"));
    expect([textIn(note), elementsOf(propsOf(note).children as ReactNode).some((element) => element.type === CheckCircle2)]).toEqual([
      "Reloaded. These are the latest captions.", true,
    ]);
    expect(["Discard changes", "Save captions"].map((name) => propsOf(buttonNamed(reloaded, name)).disabled)).toEqual([true, true]);

    const saving = treeOf(SAVING);
    expect(textOf(markupOf(barOf(saving)))).toBe(`3 changes not saved Discard changes Saving${ELLIPSIS}`);
    const save = buttonNamed(saving, `Saving${ELLIPSIS}`);
    expect([propsOf(buttonNamed(saving, "Discard changes")).disabled, propsOf(save).disabled]).toEqual([true, true]);
    expect(elementsOf(save).some((element) => element.type === Loader2)).toBe(true);
    expect(fieldsOf(saving).every((field) => propsOf(field).readOnly === true)).toBe(true);

    // CE6, 5.2b's composed form of mock:1302's "All changes saved at 10:42.", for the product owner's word.
    const saved = treeOf(step(SAVING, { type: "saved", request: 2, revision: NEXT_REVISION, at: at(10, 42) }));
    expect(textOf(markupOf(barOf(saved)))).toBe(`${savedLine(at(10, 42))} Discard changes Save captions`);
    expect(["Discard changes", "Save captions"].map((name) => propsOf(buttonNamed(saved, name)).disabled)).toEqual([true, true]);
  });

  it.each<[SaveFailure, string, "red" | "amber", boolean]>([
    ["not_allowed", "Only the video's uploader or a university admin can change its captions. Your changes weren't saved.", "red", true],
    ["lesson_gone", "This lesson is gone, or you can no longer change it. Your changes weren't saved. Close the editor, then reload the course.", "red", false],
    ["video_changed", "The lesson's video changed, so your changes weren't saved. Close the editor to see the video as it is now.", "amber", false],
    ["captions_off", "Captions are switched off right now. Your changes weren't saved. Try again later.", "amber", false],
    ["limited", "You've tried to change captions 10 times in the last minute. That's the most for one minute. Try again in a minute.", "amber", false],
    ["failed", "Couldn't save the captions. Check your connection and try again. Your changes are still here. Try again", "red", false],
    ["signed_out", "You were signed out, so your changes weren't saved. Copy out any changes you want to keep now: leaving this tab, or opening the app in another one, ends this page, and your changes with it. Then sign in again and make them again.", "amber", false],
  ])("C11 C7 e to j and m: each refusal is its card over the counts, and the two buttons stay: %s", (why, words, tone, lock) => {
    const tree = treeOf(step(SAVING, { type: "saveFailed", request: 2, why }));
    const bar = barOf(tree);
    const card = one(withRole(bar, "alert"));
    expect(textOf(markupOf(card))).toBe(words);
    expect(classOf(card)).toContain(tone === "red" ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-800");
    expect(classOf(card).split(" ")).toContain("w-full");
    const [icon] = elementsOf(propsOf(card).children as ReactNode);
    expect(icon.type).toBe(lock ? Lock : AlertCircle);
    const cardButtons = elementsOf(card).filter((element) => element.type === "button");
    cardButtons.forEach((button) => (propsOf(button).onClick as () => void)());
    expect(cardButtons.map((button) => textIn(button))).toEqual(why === "failed" ? ["Try again"] : []);
    expect((on.does as jest.Mock).mock.calls).toEqual(why === "failed" ? [["save"]] : []);
    const roles = elementsOf(bar).map((element) => propsOf(element).role).filter((role) => role !== undefined);
    expect(roles).toEqual(["alert", "status"]);
    expect(textOf(markupOf(bar)).endsWith("3 changes not saved Discard changes Save captions")).toBe(true);
    expect(["Discard changes", "Save captions"].map((name) => propsOf(buttonNamed(tree, name)).disabled)).toEqual([false, false]);
    expect(fieldsOf(tree).every((field) => propsOf(field).readOnly === false)).toBe(true);
  });

  it("C12 C7 k: a whole-list problem shows in the counts' place", () => {
    const deleted = step(loaded(), ...[1, 2, 3, 4, 5, 6].map((row): EditorAction => ({ type: "delete", row })), { type: "save" });
    const bar = barOf(treeOf(deleted));
    const list = one(withRole(bar, "alert"));
    expect(list.type).toBe("ul");
    expect(elementsOf(propsOf(list).children as ReactNode).map((item) => [item.type, textIn(item)])).toEqual([
      ["li", "There must be at least one caption. To take them all away, close the editor and use Remove."],
    ]);
    expect(withRole(bar, "status")).toEqual([]);
    expect(elementsOf(bar).filter((element) => element.type === "button").map((button) => textIn(button))).toEqual(["Discard changes", "Save captions"]);
  });
});

describe("what a caption's words can do, and what each button does", () => {
  it("C13 markup in a caption, or in a name, adds no element (the security review's note N4)", () => {
    const raw = "<img src=x onerror=alert(1)><b>bold</b>";
    const file = captionVtt([{ ...MOCK_CUES[0], text: raw }, ...MOCK_CUES.slice(1)]);
    expect(file).toContain("&lt;img src=x onerror=alert(1)&gt;&lt;b&gt;bold&lt;/b&gt;");
    const tree = treeOf(loaded(file), 0, { languageName: "<i>English</i>", lessonTitle: "<script>alert(1)</script>" });
    const markup = markupOf(tree);
    expect(["<img", "<b>", "<i>", "<script"].filter((piece) => markup.includes(piece))).toEqual([]);
    const first = rowOf(tree, 1);
    const sizer = one(elementsOf(first).filter((element) => element.type === "span" && classOf(element).includes("invisible")));
    expect([propsOf(sizer).children, propsOf(inputNamed(first, "caption-row-1-text")).value]).toEqual([`${raw} `, raw]);
    const plain = markupOf(treeOf(loaded(captionVtt([{ ...MOCK_CUES[0], text: "plain words" }, ...MOCK_CUES.slice(1)])), 0, { languageName: "English", lessonTitle: "Plain title" }));
    expect(times(markup, "<")).toBe(times(plain, "<"));
    expect(times(markup, "&lt;img src=x onerror=alert(1)&gt;&lt;b&gt;bold&lt;/b&gt;")).toBe(2);
    const source = readFileSync(SOURCE, "utf8");
    expect([source.includes("dangerouslySetInnerHTML"), source.includes("innerHTML")]).toEqual([false, false]);
  });

  it("C14 every field and button goes to its action", () => {
    const tree = treeOf(EDITED);
    (propsOf(buttonNamed(tree, "Close")).onClick as () => void)();
    (propsOf(buttonNamed(tree, "Add a caption")).onClick as () => void)();
    (propsOf(buttonNamed(tree, "Save captions")).onClick as () => void)();
    (propsOf(buttonNamed(tree, "Discard changes")).onClick as () => void)();
    expect([on.close, on.add, on.save, on.discard].map((fn) => (fn as jest.Mock).mock.calls.length)).toEqual([1, 1, 1, 1]);

    const li = rowOf(treeOf(loaded(), 0), 1);
    const change = (id: string, value: string): void => (propsOf(inputNamed(li, id)).onChange as (event: unknown) => void)({ target: { value } });
    change("caption-row-1-start", "5:49.9");
    change("caption-row-1-end", "5:53.2");
    change("caption-row-1-text", "Most stock sits between steps.");
    expect((on.row.edit as jest.Mock).mock.calls).toEqual([[1, "start", "5:49.9"], [1, "end", "5:53.2"], [1, "text", "Most stock sits between steps."]]);
    (propsOf(inputNamed(li, "caption-row-1-start")).onBlur as () => void)();
    (propsOf(inputNamed(li, "caption-row-1-end")).onBlur as () => void)();
    expect((on.row.settle as jest.Mock).mock.calls).toEqual([[1], [1]]);
    expect(propsOf(inputNamed(li, "caption-row-1-text")).onBlur).toBeUndefined();
    const [play, remove] = elementsOf(li).filter((element) => element.type === "button");
    (propsOf(play).onClick as () => void)();
    (propsOf(remove).onClick as () => void)();
    expect([(on.row.play as jest.Mock).mock.calls, (on.row.remove as jest.Mock).mock.calls]).toEqual([[[349.8]], [[1]]]);

    const typo = rowOf(treeOf(step(loaded(), { type: "edit", row: 1, field: "start", value: "2:58.2o" }), 0), 1);
    (propsOf(elementsOf(typo).filter((element) => element.type === "button")[0]).onClick as () => void)();
    expect((on.row.play as jest.Mock).mock.calls[1]).toEqual([null]);

    // A row is named by its id, not its place: after an Add the old sixth caption is number 7 and keeps id 6.
    const moved = rowOf(treeOf(step(loaded(), { type: "add", at: 368 }), 368), 7);
    (propsOf(elementsOf(moved).filter((element) => element.type === "button")[1]).onClick as () => void)();
    expect((on.row.remove as jest.Mock).mock.calls[1]).toEqual([6]);
  });

  it("C15 a row is drawn again only when what it shows changed", () => {
    const [entry] = (editorView(loaded(), NAMES, 0).list as { readonly rows: readonly RowEntry[] }).rows;
    const base: CaptionRowProps = { entry, lengthMs: 2_538_347, lengthKnown: true, frozen: false, on: on.row };
    expect(sameRow(base, { ...base, entry: { ...entry } })).toBe(true);
    const others: readonly [string, Partial<CaptionRowProps>][] = [
      ["the row object", { entry: { ...entry, row: { ...entry.row } } }],
      ["the number", { entry: { ...entry, number: 2 } }],
      ["now", { entry: { ...entry, now: true } }],
      ["overlaps", { entry: { ...entry, overlaps: true } }],
      ["isNew", { entry: { ...entry, isNew: true } }],
      ["lengthMs", { lengthMs: 1_000 }],
      ["lengthKnown", { lengthKnown: false }],
      ["frozen", { frozen: true }],
      ["on", { on: actions().row }],
    ];
    expect(others.map(([name, over]) => [name, sameRow(base, { ...base, ...over })])).toEqual(others.map(([name]) => [name, false]));
    const memo = CaptionRow as unknown as { readonly type: unknown; readonly compare: unknown };
    expect([memo.type, memo.compare]).toEqual([captionRow, sameRow]);

    const rowsAt = (state: EditorState): readonly RowEntry[] => (editorView(state, NAMES, 358).list as { readonly rows: readonly RowEntry[] }).rows;
    const start = loaded();
    const before = rowsAt(start);
    const after = rowsAt(step(start, { type: "edit", row: 4, field: "text", value: "and those buffers add up fast." }));
    const props = (item: RowEntry): CaptionRowProps => ({ ...base, entry: item });
    expect(after.map((item, index) => sameRow(props(before[index]), props(item)))).toEqual([true, true, true, false, true, true]);
  });

  it("C16 the file holds no hook, no directive and no word of its own", () => {
    const source = parsePage(SOURCE);
    const nodes = nodesOf(source);
    expect(nodes.filter(ts.isCallExpression).map((call) => call.expression.getText(source)).filter((name) => /^(React\.)?use[A-Z]/.test(name))).toEqual([]);
    const first = source.statements[0];
    expect(ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client").toBe(false);
    expect(nodes.filter(ts.isJsxText).map((node) => node.getText(source)).filter((text) => text.trim() !== "")).toEqual([]);
    const imports = source.statements.filter(ts.isImportDeclaration);
    const outsideImports = (node: ts.Node): boolean => !imports.some((statement) => node.pos >= statement.pos && node.end <= statement.end);
    const pieces = nodes.filter(outsideImports).flatMap((node): string[] => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
      return ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? [node.text] : [];
    });
    expect(pieces.length).toBeGreaterThan(0);
    expect(pieces.filter((piece) => /[A-Z]/.test(piece))).toEqual([]);
  });
});
