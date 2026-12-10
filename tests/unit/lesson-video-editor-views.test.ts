// The editor's views (plan task E2f-2, step 5): plain functions that draw frame E2 of the approved
// editor mock from E2c's frame, with no hook and no word of their own, so a test reads every
// handler from the tree they return. Frames come from E2c's real modules, on E2c's own fixture of
// the mock's edit (12:41, the trim at 0:04 and 12:31, 14 pauses, Cut 1 from the live version and
// Cut 2 new). Fixed words come from E2c's and E2e's words modules, never typed copies, and each
// state's whole visible text is compared, in order, so a word typed in or dropped shows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AlertCircle, Info, Play, Scissors, X } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { ancestorsOf, nodesOf, parse } from "./fixtures/page-ast";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import { VERSION_FAILED, versionLimitLines } from "@/lib/uploads/version-words";
import { cutMarked, markEnd, markStart, openEdit, type Edit } from "@/lib/video/edit-cuts";
import { editorFrame, type EditorFrame } from "@/lib/video/editor-frame";
import type { MakeBox } from "@/lib/video/editor-shell";
import { DOT, EDITOR_WORDS, titlePart } from "@/lib/video/editor-words";
import { CAP_SECONDS, LESSON_TITLE, LIVE_KEPT, ORIGINAL_MS, PAUSES } from "./video/fixtures/editor-frames";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const VIEWS = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-video-editor-views.tsx");
const SHELL = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-video-editor.tsx");
/** The dialog's root: over the whole window, and !mt-0, since the wizard's space-y-4 gives a later child a margin a plain mt-0 loses to. */
const ROOT = "fixed inset-0 z-[100] !mt-0 overflow-y-auto bg-background text-zinc-900";

type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
const classOf = (element: ReactElement): string => String(propsOf(element).className ?? "");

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
const NOW = new Date(2026, 11, 9, 12, 14).getTime();
const UNTIL = new Date(2026, 11, 10, 14, 14).getTime();

const PREVIEW = createElement("video", { "data-stand-in": "preview" });
const IDLE: MakeBox<unknown> = Object.freeze({ kind: "idle" });

type Handlers = Pick<EditorViewProps, "onClose" | "onPlayEdit" | "onPlayOriginal" | "onMake" | "onGoBack" | "onTryAgain" | "onTrimStart" | "onTrimEnd"
  | "onMarkStart" | "onMarkEnd" | "onCut" | "onBringBack" | "onUndo">;
const handlers = (): Handlers => ({
  onClose: jest.fn(), onPlayEdit: jest.fn(), onPlayOriginal: jest.fn(), onMake: jest.fn(), onGoBack: jest.fn(), onTryAgain: jest.fn(),
  onTrimStart: jest.fn(), onTrimEnd: jest.fn(), onMarkStart: jest.fn(), onMarkEnd: jest.fn(), onCut: jest.fn(), onBringBack: jest.fn(), onUndo: jest.fn(),
});
let on = handlers();
beforeEach(() => {
  on = handlers();
});
const callsOf = (fn: unknown): readonly unknown[] => (fn as jest.Mock).mock.calls;

const viewOf = (changes: Partial<EditorViewProps> = {}): ReactElement =>
  editorView({ title: LESSON_TITLE, frame: FRAME_E2, make: IDLE, playing: false, now: NOW, preview: PREVIEW, ...on, ...changes });
const visibleText = (tree: ReactElement): string => textOf(renderToStaticMarkup(tree));
const frameOf = (edit: Edit, position = 0): EditorFrame => editorFrame(edit, [], position);
const makeButton = (tree: ReactElement): ReactElement => one(buttons(tree).filter((button) => textIn(button) === EDITOR_WORDS.make));
const busyBox = (tree: ReactElement): ReactElement => one(elementsOf(tree).filter((element) => propsOf(element)["aria-busy"] !== undefined));

/** Frame E2's visible text, in order, with a card's lines where the cards sit: under the two buttons, above line 456. */
function frameE2Text(card: readonly string[] = []): string {
  const [first, second] = FRAME_E2.rows;
  return [
    EDITOR_WORDS.heading, titlePart(LESSON_TITLE), EDITOR_WORDS.close, EDITOR_WORDS.banner,
    ...FRAME_E2.tags.map((tag) => tag.text), ...FRAME_E2.ruler.map((tick) => tick.text),
    EDITOR_WORDS.legendKept, EDITOR_WORDS.legendGap, EDITOR_WORDS.legendCut,
    FRAME_E2.lengthLine, EDITOR_WORDS.quality, EDITOR_WORDS.playEdit, EDITOR_WORDS.playOriginal,
    EDITOR_WORDS.makeHeading, EDITOR_WORDS.makeText, EDITOR_WORDS.make, EDITOR_WORDS.goBack, ...card, EDITOR_WORDS.limit,
    EDITOR_WORDS.trim, FRAME_E2.trim.start.label, FRAME_E2.trim.end.label,
    EDITOR_WORDS.cutOut, EDITOR_WORDS.cutHelp, FRAME_E2.markStart, FRAME_E2.markEnd, EDITOR_WORDS.cutThisPart,
    first.text, first.linkText, `${second.text}${DOT}${EDITOR_WORDS.cutNew}`, second.linkText,
  ].join(" ").replace(/\s+/g, " ");
}

describe("frame E2", () => {
  it("F1 frame E2's words and controls, from the frame module alone", () => {
    const tree = viewOf();
    expect(visibleText(tree)).toBe(frameE2Text());
    expect([classOf(tree), propsOf(tree).role, propsOf(tree)["aria-label"]]).toEqual([ROOT, "dialog", EDITOR_WORDS.heading]);
    const h1 = one(ofType(tree, "h1"));
    expect([classOf(h1), textIn(h1)]).toEqual(["text-xl font-semibold", `${EDITOR_WORDS.heading} ${titlePart(LESSON_TITLE)}`]);
    expect(classOf(one(elementsOf(h1).filter((element) => element.type === "span")))).toBe("text-sm font-normal text-zinc-500");
    expect(propsOf(one(withRole(tree, "img")))["aria-label"]).toBe(FRAME_E2.label);
    expect(classOf(one(withRole(tree, "status")))).toBe("flex items-start gap-2 rounded-[14px] border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs text-zinc-800");
    // Two sliders over the original, at the trim's two points, each named by its label.
    const sliders = ofType(tree, "input");
    expect(sliders.map((input) => [propsOf(input).type, propsOf(input).min, propsOf(input).max, propsOf(input).step, propsOf(input).value]))
      .toEqual([["range", 0, FRAME_E2.trim.max, 0.1, FRAME_E2.trim.start.value], ["range", 0, FRAME_E2.trim.max, 0.1, FRAME_E2.trim.end.value]]);
    expect(ofType(tree, "label").map((label) => textIn(label))).toEqual([FRAME_E2.trim.start.label, FRAME_E2.trim.end.label]);
    // The rows' links with their accessible names; only the new cut says "new", in a class that reads 4.5:1 on white.
    const links = buttons(tree).filter((button) => propsOf(button)["aria-label"] !== undefined);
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

  it("F2 the Daily limit card shows when the server says ten", () => {
    const lines = versionLimitLines(UNTIL, NOW);
    const tree = viewOf({ make: { kind: "limit", until: UNTIL } });
    expect(visibleText(tree)).toBe(frameE2Text(lines));
    const alert = one(withRole(tree, "alert"));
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

  it("F3 a call that failed shows E4's Failed card, whose Try again calls back", () => {
    const tree = viewOf({ make: { kind: "failed", body: "sent" } });
    expect(visibleText(tree)).toBe(frameE2Text([VERSION_FAILED.title, VERSION_FAILED.body, VERSION_FAILED.tryAgain]));
    const alert = one(withRole(tree, "alert"));
    expect(classOf(alert)).toBe("flex items-start gap-2 rounded-[14px] border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700");
    expect(ofType(alert, "p").map((p) => [classOf(p), textIn(p)])).toEqual([["mb-0.5 text-sm font-semibold", VERSION_FAILED.title], ["", VERSION_FAILED.body]]);
    const tryAgain = buttonNamed(alert, VERSION_FAILED.tryAgain);
    expect(classOf(tryAgain)).toBe("focus-ring mt-2 inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-semibold text-white");
    press(tryAgain);
    expect([callsOf(on.onTryAgain), callsOf(on.onMake)]).toEqual([[[]], []]);
  });

  it("F4 while a call is out both make buttons are off, the box is busy and no card shows", () => {
    const tree = viewOf({ make: { kind: "sending", body: "sent" } });
    expect(visibleText(tree)).toBe(frameE2Text());
    expect([propsOf(makeButton(tree)).disabled, propsOf(buttonNamed(tree, EDITOR_WORDS.goBack)).disabled, withRole(tree, "alert")]).toEqual([true, true, []]);
    expect([propsOf(busyBox(tree))["aria-busy"], classOf(busyBox(tree))]).toEqual([true, "space-y-3 rounded-2xl border border-border bg-white p-4 shadow-sm"]);
    // The trim and the cuts wait too, as today's editor's do, so no cut made during the wait is dropped unseen.
    expect(ofType(tree, "fieldset").map((fieldset) => propsOf(fieldset).disabled)).toEqual([true, true]);
    const idle = viewOf();
    expect(ofType(idle, "fieldset").map((fieldset) => propsOf(fieldset).disabled)).toEqual([false, false]);
    expect([propsOf(busyBox(idle))["aria-busy"], propsOf(makeButton(idle)).disabled, propsOf(buttonNamed(idle, EDITOR_WORDS.goBack)).disabled])
      .toEqual([false, false, false]);
  });

  it("F5 before the first session it draws the heading, Close, the banner and the preview, and nothing else", () => {
    const tree = viewOf({ frame: null });
    expect(visibleText(tree)).toBe([EDITOR_WORDS.heading, titlePart(LESSON_TITLE), EDITOR_WORDS.close, EDITOR_WORDS.banner].join(" "));
    expect(classOf(tree)).toBe(ROOT);
    expect(buttons(tree).map((button) => textIn(button))).toEqual([EDITOR_WORDS.close]);
    expect([withRole(tree, "img"), ofType(tree, "fieldset"), ofType(tree, "input"), withRole(tree, "alert")]).toEqual([[], [], [], []]);
    // The preview sits in its own box, as it does with a frame.
    const boxOf = (shown: ReactElement): ReactElement =>
      one(elementsOf(shown).filter((element) => classOf(element) === "overflow-hidden rounded-2xl border border-border bg-white p-3 shadow-sm"));
    expect([propsOf(boxOf(tree)).children, propsOf(boxOf(viewOf())).children]).toEqual([PREVIEW, PREVIEW]);
  });
});

describe("the controls", () => {
  it("F6 every control calls back with what it names", () => {
    const marking = frameOf(MARKING, 530);
    const tree = viewOf({ frame: marking });
    [EDITOR_WORDS.close, EDITOR_WORDS.playEdit, EDITOR_WORDS.playOriginal, EDITOR_WORDS.goBack, marking.markStart, marking.markEnd, EDITOR_WORDS.cutThisPart]
      .forEach((name) => press(buttonNamed(tree, name)));
    press(makeButton(tree));
    const [startSlider, endSlider] = ofType(tree, "input");
    (propsOf(startSlider).onChange as (event: { target: { value: string } }) => void)({ target: { value: "12.5" } });
    (propsOf(endSlider).onChange as (event: { target: { value: string } }) => void)({ target: { value: "700.1" } });
    expect([on.onClose, on.onPlayEdit, on.onPlayOriginal, on.onGoBack, on.onMarkStart, on.onMarkEnd, on.onCut, on.onMake].map(callsOf))
      .toEqual([[[]], [[]], [[]], [[]], [[]], [[]], [[]], [[]]]);
    // A number of seconds, never the slider's text.
    expect([callsOf(on.onTrimStart), callsOf(on.onTrimEnd)]).toStrictEqual([[[12.5]], [[700.1]]]);

    const rows = viewOf();
    press(buttonNamed(rows, EDITOR_WORDS.bringBack));
    press(buttonNamed(rows, EDITOR_WORDS.undo));
    expect([callsOf(on.onBringBack), callsOf(on.onUndo)]).toEqual([[[FRAME_E2.rows[0].id]], [[FRAME_E2.rows[1].id]]]);
    expect(FRAME_E2.rows.map((row) => row.id)).toEqual([1, 2]);
  });

  it("F7 Cut this part, Make the new version, Go back to the original and Play the edit are off exactly when the frame or the play says so", () => {
    const offOf = (tree: ReactElement): readonly unknown[] => [
      ...[EDITOR_WORDS.cutThisPart, EDITOR_WORDS.goBack, EDITOR_WORDS.playEdit, EDITOR_WORDS.playOriginal].map((name) => propsOf(buttonNamed(tree, name)).disabled ?? false),
      propsOf(makeButton(tree)).disabled,
    ];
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
    expect(ofType(timeline, "span").map((span) => [classOf(span), propsOf(span).style])).toEqual([
      ...frame.pieces.map((piece) => [PIECE[piece.kind], { left: `${piece.left}%`, width: `${piece.width}%` }]),
      ["absolute inset-y-0 w-0.5 bg-zinc-900", { left: `${frame.playhead}%` }],
    ]);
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

  it("F10 draws no Pauses group, no Stop, no text controls and no export", () => {
    const BANNED = [
      "Remove pauses and dead air", "Pause sensitivity", "pauses found", "Stop", "Auto-edit", "Template", "On-screen text", "Export", "Save raw take", "Play raw take",
    ];
    const boxes: readonly MakeBox<unknown>[] = [IDLE, { kind: "failed", body: "sent" }, { kind: "limit", until: UNTIL }, { kind: "sending", body: "sent" }];
    for (const make of boxes) {
      const text = visibleText(viewOf({ make }));
      expect(BANNED.filter((phrase) => text.includes(phrase))).toEqual([]);
    }
    expect(ofType(viewOf(), "input").filter((input) => propsOf(input).type !== "range")).toEqual([]);
  });

  it("F12 each slider's top is on its 0.1 s steps, at the original's end or less than a step past it", () => {
    // A browser holds a range input's value to its steps at or below max (HTML's step rule), so a top off the steps
    // can't be reached: the end slider dragged back to its end would trim the last few milliseconds off.
    const offTheSteps = frameOf(openEdit({ originalMs: 761_234, kept: null }, CAP_SECONDS));
    expect(offTheSteps.trim.max).toBe(761.234);
    expect(ofType(viewOf({ frame: offTheSteps }), "input").map((input) => propsOf(input).max)).toEqual([761.3, 761.3]);
    // On the steps already, the top is the original's end itself.
    expect(ofType(viewOf(), "input").map((input) => propsOf(input).max)).toEqual([FRAME_E2.trim.max, FRAME_E2.trim.max]);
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
  it("F11 the editor's two files hold no word of their own", () => {
    const views = readFileSync(VIEWS, "utf8");
    const shell = readFileSync(SHELL, "utf8");
    expect([ownWords(VIEWS, views), ownWords(SHELL, shell)]).toEqual([[], []]);
    // The views are plain functions: no hook and no directive.
    const source = parse(VIEWS, views);
    expect(nodesOf(source).filter(ts.isCallExpression).map((call) => call.expression.getText(source)).filter((name) => /^(React\.)?use[A-Z]/.test(name))).toEqual([]);
    expect(views.startsWith('"use client"')).toBe(false);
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
