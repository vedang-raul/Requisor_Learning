// What each press in the tutor's Captions area does (plan task 5.1g): the thin component over 5.1e's rules. Jest runs
// in node with no DOM, and a server render runs no effect, so useRef, useReducer and useEffect are stand-ins that keep
// the refs between renders, as React does, count the redraws asked for and write down each effect; the tests call
// LessonCaptions, run its effects by hand and press its buttons through the elements it returns. The rules are the
// real ones, watched; the calls are stand-ins whose answers each test settles. lesson-captions.test.ts holds what
// each state draws. 5.3d adds Try again's call, the read's automatic captions, and the wait while a new version is made.
import { join } from "node:path";
import * as React from "react";
import { createElement, isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { ancestorsOf, functionNamed, mutated, nodesOf, ownerOf, parsePage } from "./fixtures/page-ast";
import { CAPTION_ACCEPT, LessonCaptions, type LessonCaptionsProps } from "@/components/tutor/lesson-captions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  captionBody, requestAutoCaptions, requestCaptionRemove, requestCaptionSave, type AutoCaptionsOutcome, type RemoveOutcome, type SaveOutcome,
} from "@/lib/captions/caption-requests";
import { stepCaptionsArea, type AreaEvent } from "@/lib/captions/captions-area";
import type { AutoCaptions, CaptionFile, LiveVideo } from "@/lib/uploads/types";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Ref = { current: unknown };

// What React keeps for the one LessonCaptions on the page, kept here by the stand-in hooks: its refs, by the order the
// component asks for them; how many redraws it asked for; and the effects it asked for.
type Count = (count: number) => number;
type Hooks = { refs: Ref[]; nextRef: number; redraws: number; effects: AskedEffect[]; reducer: Count };
const freshHooks = (): Hooks => ({ refs: [], nextRef: 0, redraws: 0, effects: [], reducer: (count) => count });
const mockHooks: Hooks = freshHooks();

/** React's dispatch for the area's counter: one function for the component's whole life, which counts with the reducer the component last handed in. */
function mockRedraw(): void {
  mockHooks.redraws = mockHooks.reducer(mockHooks.redraws);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useReducer: (reducer: Count): [number, () => void] => {
      mockHooks.reducer = reducer;
      return [mockHooks.redraws, mockRedraw];
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// The three calls answer with promises the tests settle; the rest of the module, captionBody with it, is real.
jest.mock("@/lib/captions/caption-requests", () => ({
  ...jest.requireActual<typeof import("@/lib/captions/caption-requests")>("@/lib/captions/caption-requests"),
  requestCaptionSave: jest.fn(),
  requestCaptionRemove: jest.fn(),
  requestAutoCaptions: jest.fn(),
}));

// The real rules, watched: which events reach them is these tests' point.
jest.mock("@/lib/captions/captions-area", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/captions-area")>("@/lib/captions/captions-area");
  return { ...actual, stepCaptionsArea: jest.fn(actual.stepCaptionsArea) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const SOURCE = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-captions.tsx");
const ELLIPSIS = String.fromCharCode(0x2026);
/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const OTHER_ASSET = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const LESSON_ID = "intro-course-lesson-1";
const ENGLISH: CaptionFile = {
  language: "en", label: "English", cueCount: 812, updatedAt: new Date(T).toISOString(), revision: "0123456789abcdef", source: "upload",
};
const SPANISH: CaptionFile = {
  language: "es-419", label: "Spanish (Latin America)", cueCount: 798, updatedAt: new Date(2026, 11, 3, 9, 0, 0).toISOString(), revision: "fedcba9876543210",
  source: "upload",
};
const LIVE: LiveVideo = {
  status: "ready", source: "file", fileName: "week-3-supply-chains.mp4", durationMs: 2_538_000, assetId: ASSET, newVersion: null, edited: false, canEdit: true,
  captions: [ENGLISH, SPANISH], captionLengthMs: 2_538_000, canChangeCaptions: true, autoCaptions: null,
};
/** The add form's cases list Spanish alone, so the browser's en-US gives English. */
const SPANISH_ONLY: LiveVideo = { ...LIVE, captions: [SPANISH] };
const SRT = "1\n00:00:01,000 --> 00:00:04,000\nHello and welcome.\n\n2\n00:00:04,500 --> 00:00:07,250\nSee you next week.\n";
const FILE = new File([SRT], "week-3-supply-chains.srt");
const QUESTION = "Learners who open the lesson from now on won't see them. To bring them back, upload the file again.";
// A failed automatic job with a try left, over the Spanish row alone (5.3b's part; the automatic-captions mock, A3 b).
const AUTO_FAILED: AutoCaptions = { state: "failed", language: "en", canTryAgain: true };
const MAKING: AutoCaptions = { state: "making", language: "en", canTryAgain: false };
const FAILED_LIVE: LiveVideo = { ...LIVE, captions: [SPANISH], autoCaptions: AUTO_FAILED };
const MAKING_LINE = "English captions are being made from the video's sound. This can take several minutes.";

function propsWith(over: Partial<LessonCaptionsProps> = {}): LessonCaptionsProps {
  return {
    lessonId: LESSON_ID, live: LIVE, readAt: T, now: T + 20_000, waiting: false, confirmRemove: jest.fn(async () => true), onReload: jest.fn(), onEdit: jest.fn(), ...over,
  };
}

type Deferred<T> = { readonly promise: Promise<T>; readonly resolve: (value: T) => void };
/** A promise and the function that settles it, for an answer the test hands in when it chooses. */
function deferred<T>(): Deferred<T> {
  const settle: { resolve: (value: T) => void } = { resolve: () => undefined };
  const promise = new Promise<T>((resolve) => { settle.resolve = resolve; });
  return { promise, resolve: (value) => settle.resolve(value) };
}

let saves: Deferred<SaveOutcome>[] = [];
let removes: Deferred<RemoveOutcome>[] = [];
let tries: Deferred<AutoCaptionsOutcome>[] = [];
let clock: { readonly mockRestore: () => void } | null = null;
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
/** A browser whose navigator is the one given. */
function stubNavigator(value: unknown): void {
  Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value });
}

beforeEach(() => {
  saves = [];
  removes = [];
  tries = [];
  jest.mocked(stepCaptionsArea).mockClear();
  jest.mocked(requestCaptionSave).mockReset().mockImplementation(() => {
    const answer = deferred<SaveOutcome>();
    saves.push(answer);
    return answer.promise;
  });
  jest.mocked(requestCaptionRemove).mockReset().mockImplementation(() => {
    const answer = deferred<RemoveOutcome>();
    removes.push(answer);
    return answer.promise;
  });
  jest.mocked(requestAutoCaptions).mockReset().mockImplementation(() => {
    const answer = deferred<AutoCaptionsOutcome>();
    tries.push(answer);
    return answer.promise;
  });
  stubNavigator({ language: "en-US" });
});
afterEach(() => {
  clock?.mockRestore();
  clock = null;
  if (realNavigator !== undefined) Object.defineProperty(globalThis, "navigator", realNavigator);
  else Reflect.deleteProperty(globalThis, "navigator");
});

/** A new LessonCaptions on the page, with nothing kept from before. */
function mount(): void {
  Object.assign(mockHooks, freshHooks());
}

type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
/** One render, as React calls the component: the elements it returns, and the effects it asked for. */
function renderOnce(props: LessonCaptionsProps): Rendered {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree = LessonCaptions(props) as ReactElement;
  return { tree, effects: mockHooks.effects.slice(before) };
}

type Opened = Rendered & { readonly close: () => void };
/** A new area: its first render, then its mount effect, as React runs it once the area is drawn. close is the area going. */
function opened(props: LessonCaptionsProps): Opened {
  mount();
  const rendered = renderOnce(props);
  const cleanup = rendered.effects[0].effect();
  return { ...rendered, close: () => { if (typeof cleanup === "function") cleanup(); } };
}

/** Every element in the tree, in order; the components inside it aren't expanded, so no handler is dropped. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}
type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const ofType = (node: ReactNode, type: unknown): readonly ReactElement[] => elementsOf(node).filter((element) => element.type === type);
function only(node: ReactNode, type: unknown): ReactElement {
  const found = ofType(node, type);
  if (found.length !== 1) throw new Error(`${found.length} elements of that type, not one`);
  return found[0];
}
const withRole = (node: ReactNode, role: string): readonly ReactElement[] => elementsOf(node).filter((element) => propsOf(element).role === role);
/** The ref React keeps beside an element's props. */
const refOf = (element: ReactElement): Ref => (element as unknown as { readonly ref: Ref }).ref;
/** The one Button whose text, or whose accessible name, is this. */
function buttonCalled(tree: ReactNode, name: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => textIn(button) === name || propsOf(button)["aria-label"] === name);
  if (found.length !== 1) throw new Error(`${found.length} buttons are called ${name}`);
  return found[0];
}
/** Presses a Button as a person can: one drawn off can't be pressed, so the check fails. */
function press(tree: ReactNode, name: string): void {
  const props = propsOf(buttonCalled(tree, name));
  if (props.disabled === true) throw new Error(`${name} is drawn off`);
  (props.onClick as () => void)();
}
/** Each Button's words and whether it is drawn off, in order. */
const buttonsIn = (tree: ReactNode): readonly (readonly [string, boolean])[] =>
  ofType(tree, Button).map((button) => [textIn(button), propsOf(button).disabled === true]);
/** Each card's bold first line. */
const cardTitles = (tree: ReactNode): readonly string[] => withRole(tree, "alert").map((card) => textIn(ofType(card, "p")[0]));
const changeOf = (element: ReactElement, target: unknown): void => (propsOf(element).onChange as (event: unknown) => void)({ target });

/** Puts a stand-in for the browser's input behind the hidden picker, and gives its click spy. */
function pickerOf(tree: ReactNode): jest.Mock {
  const click = jest.fn();
  refOf(only(tree, "input")).current = { click };
  return click;
}
type PickedTarget = { readonly files: readonly unknown[] | null; value: string };
/** Hands the hidden picker these files, as the browser does when the picker closes, and gives the event's target. */
function changeIn(tree: ReactNode, files: readonly unknown[] | null): PickedTarget {
  const target: PickedTarget = { files, value: "week-3-supply-chains.srt" };
  changeOf(only(tree, "input"), target);
  return target;
}
const pickIn = (tree: ReactNode, file: unknown): PickedTarget => changeIn(tree, [file]);
/** Lets a settled promise's callbacks run. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** The events that reached the rules, the reads left out. */
const sent = (): readonly AreaEvent[] => jest.mocked(stepCaptionsArea).mock.calls.map(([, event]) => event).filter((event) => event.type !== "read");
/** The reads that reached the rules. */
const reads = (): readonly AreaEvent[] => jest.mocked(stepCaptionsArea).mock.calls.map(([, event]) => event).filter((event) => event.type === "read");

/** The add form open over the props' list: Add another language, then FILE picked; its render, and the area's close. */
async function addForm(props: LessonCaptionsProps): Promise<Opened> {
  const area = opened(props);
  pickerOf(area.tree);
  press(area.tree, "Add another language");
  pickIn(area.tree, FILE);
  await flush();
  return { ...renderOnce(props), close: area.close };
}

/** Each hook call in the file: before or after LessonCaptions's first return, or the function it sits in otherwise. */
const isFunction = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);
const nearestFunction = (node: ts.Node): ts.Node | undefined => ancestorsOf(node).find(isFunction);
function statementsOfArea(source: ts.SourceFile): { readonly area: ts.Node; readonly statements: readonly ts.Statement[] } {
  const area = functionNamed(source, source, "LessonCaptions");
  return { area, statements: area.body !== undefined && ts.isBlock(area.body) ? area.body.statements : [] };
}
/** LessonCaptions's first statement that returns from it: a return inside a function it holds, an effect's cleanup, doesn't count. */
function firstReturnAt(source: ts.SourceFile): number {
  const { area, statements } = statementsOfArea(source);
  return statements.findIndex((statement) => nodesOf(statement).some((node) => ts.isReturnStatement(node) && nearestFunction(node) === area));
}
function hooksIn(source: ts.SourceFile): readonly string[] {
  const { area, statements } = statementsOfArea(source);
  const firstReturn = firstReturnAt(source);
  return nodesOf(source).filter(ts.isCallExpression).filter((call) => /^(React\.)?use[A-Z]/.test(call.expression.getText(source))).map((call) => {
    if (nearestFunction(call) !== area) return `in ${ownerOf(call, source)}`;
    const at = statements.findIndex((statement) => ancestorsOf(call).includes(statement));
    return `${firstReturn < 0 || at < firstReturn ? "before" : "after"} the first return: ${statements[at].getText(source).split("\n")[0]}`;
  });
}
const RETURN_NONE = '  if (view.kind === "none") return null;\n';
const FOCUS_EFFECT = "  useEffect(() => {\n    if (focus > 0) nameRef.current?.focus();\n  }, [focus]);\n";
const TREE_SWITCH = "  switch (view.kind) {\n";

describe("what each press in the Captions area does (plan task 5.1g)", () => {
  it("draws the area behind its own top border, with a hidden picker for .vtt and .srt files", () => {
    mount();
    const markup = renderToStaticMarkup(createElement(LessonCaptions, propsWith()));
    expect(markup.startsWith('<div class="mt-4 border-t border-border pt-3.5"><input type="file" accept=".vtt,.srt,text/vtt" class="hidden"/>')).toBe(true);
    expect(CAPTION_ACCEPT).toBe(".vtt,.srt,text/vtt");
  });

  it("each render hands the rules the provider's last read, and nothing before one has answered", () => {
    const props = propsWith();
    mount();
    renderOnce(props);
    expect(reads()).toEqual([{
      type: "read",
      read: {
        assetId: ASSET, captions: LIVE.captions, canChangeCaptions: true, autoCaptions: null, captionLengthMs: 2_538_000, durationMs: 2_538_000, versionBeingMade: false,
        sentAt: T,
      },
    }]);
    const [first] = reads();
    expect(first.type === "read" ? first.read.captions : null).toBe(LIVE.captions);
    // A second render with the same props: the rules hand back the very state they were given.
    renderOnce(props);
    const { calls, results } = jest.mocked(stepCaptionsArea).mock;
    expect(results[1].value.state).toBe(calls[1][0]);
    jest.mocked(stepCaptionsArea).mockClear();
    mount();
    renderOnce(propsWith({ live: null }));
    expect(reads()).toEqual([{
      type: "read",
      read: { assetId: null, captions: null, canChangeCaptions: null, autoCaptions: null, captionLengthMs: null, durationMs: null, versionBeingMade: false, sentAt: T },
    }]);
    jest.mocked(stepCaptionsArea).mockClear();
    mount();
    renderOnce(propsWith({ readAt: null }));
    expect(stepCaptionsArea).not.toHaveBeenCalled();
  });

  it("Add captions and Add another language open the picker for a new language, and a row's Replace for that language", async () => {
    const empty = opened(propsWith({ live: { ...LIVE, captions: [] } }));
    // Outside a browser there is no input behind the ref, and a press throws nothing.
    expect(() => press(empty.tree, "Add captions")).not.toThrow();
    const first = pickerOf(empty.tree);
    press(empty.tree, "Add captions");
    expect(first).toHaveBeenCalledTimes(1);
    // A Replace, then Add another language: each pick is for the button pressed last.
    const list = opened(propsWith());
    const click = pickerOf(list.tree);
    press(list.tree, "Replace the Spanish (Latin America) captions");
    pickIn(list.tree, FILE);
    await flush();
    press(list.tree, "Add another language");
    pickIn(list.tree, FILE);
    await flush();
    expect(click).toHaveBeenCalledTimes(2);
    expect(sent().map((event) => (event.type === "picked" ? event.target : event.type))).toEqual([{ mode: "replace", language: "es-419" }, { mode: "add" }]);
  });

  it("a chosen file is read and reaches the rules with the browser's language, and the picker is emptied", async () => {
    const props = propsWith({ live: SPANISH_ONLY });
    const { tree } = opened(props);
    pickerOf(tree);
    press(tree, "Add another language");
    const target = pickIn(tree, FILE);
    await flush();
    expect(sent()).toEqual([{ type: "picked", target: { mode: "add" }, file: { name: "week-3-supply-chains.srt", sizeBytes: FILE.size, text: SRT }, browserLanguage: "en-US" }]);
    expect([target.value, mockHooks.redraws]).toEqual(["", 1]);
    const next = renderOnce(props).tree;
    expect(withRole(next, "group").map((group) => propsOf(group)["aria-label"])).toEqual(["Add captions"]);
    expect([propsOf(only(next, "select")).value, propsOf(only(next, Input)).value]).toEqual(["en", "English"]);
  });

  it("a picker closed with no file changes nothing", async () => {
    const { tree } = opened(propsWith());
    changeIn(tree, []);
    changeIn(tree, null);
    await flush();
    expect([sent(), mockHooks.redraws]).toEqual([[], 0]);
  });

  it("a file over 2 MB is refused unread, and one the browser can't read is refused too", async () => {
    const props = propsWith();
    const big = opened(props);
    const text = jest.fn(async () => SRT);
    pickIn(big.tree, { name: "lecture-full.srt", size: 2_097_153, text });
    await flush();
    expect(sent()).toEqual([{ type: "pick_refused", target: { mode: "add" }, reason: "too_big" }]);
    expect(text).not.toHaveBeenCalled();
    expect(cardTitles(renderOnce(props).tree)).toEqual(["This file is too big for captions."]);
    jest.mocked(stepCaptionsArea).mockClear();
    const moved = opened(props);
    pickIn(moved.tree, { name: "week-3-supply-chains.srt", size: 65_536, text: jest.fn(async () => { throw new Error("the file was moved"); }) });
    await flush();
    expect(sent()).toEqual([{ type: "pick_refused", target: { mode: "add" }, reason: "unreadable" }]);
    expect(cardTitles(renderOnce(props).tree)).toEqual(["That file has no captions in it."]);
  });

  it("hands the rules no browser language where the browser gives none", async () => {
    Reflect.deleteProperty(globalThis, "navigator");
    pickIn(opened(propsWith({ live: SPANISH_ONLY })).tree, FILE);
    await flush();
    stubNavigator({ language: 7 });
    pickIn(opened(propsWith({ live: SPANISH_ONLY })).tree, FILE);
    await flush();
    expect(sent().map((event) => (event.type === "picked" ? event.browserLanguage : event.type))).toEqual([null, null]);
  });

  it("the Language and Name fields tell the rules what was picked and typed", async () => {
    const { tree } = await addForm(propsWith({ live: SPANISH_ONLY }));
    changeOf(only(tree, "select"), { value: "es" });
    changeOf(only(tree, Input), { value: "Subtitles" });
    expect(sent().slice(1)).toEqual([{ type: "language", code: "es" }, { type: "name", value: "Subtitles" }]);
  });

  it("Upload captions with a name that can't be used sends nothing, and the field takes focus", async () => {
    const props = propsWith({ live: SPANISH_ONLY });
    const form = await addForm(props);
    changeOf(only(form.tree, Input), { value: "" });
    const emptied = renderOnce(props);
    const ref = refOf(only(emptied.tree, Input));
    const focus = jest.fn();
    ref.current = { focus };
    expect(emptied.effects[1].deps).toEqual([0]);
    emptied.effects[1].effect();
    expect(focus).not.toHaveBeenCalled();
    press(emptied.tree, "Upload captions");
    expect(sent().slice(-1)).toEqual([{ type: "submit" }]);
    expect(requestCaptionSave).not.toHaveBeenCalled();
    const pressed = renderOnce(props);
    expect(pressed.effects[1].deps).toEqual([1]);
    // Outside a browser there is no field behind the ref, and the effect throws nothing.
    ref.current = null;
    expect(() => pressed.effects[1].effect()).not.toThrow();
    ref.current = { focus };
    pressed.effects[1].effect();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("Upload captions makes the one call the rules hand back: the save, with its body, under the save's time limit", async () => {
    const props = propsWith({ live: SPANISH_ONLY });
    const form = await addForm(props);
    changeOf(only(form.tree, Input), { value: "  English  " });
    press(renderOnce(props).tree, "Upload captions");
    const { calls } = jest.mocked(requestCaptionSave).mock;
    expect(calls).toEqual([[LESSON_ID, "en", captionBody("English", SRT), expect.any(AbortSignal), fetch, 60_000]]);
    expect([calls[0][3].aborted, calls[0][4]]).toEqual([false, fetch]);
    const sending = renderOnce(props).tree;
    expect(buttonsIn(sending)).toEqual([[`Uploading${ELLIPSIS}`, true]]);
    expect(withRole(sending, "status").map((line) => textIn(line))).toEqual(["Checking the file and saving it."]);
  });

  it("a second press while the call is out sends nothing more", async () => {
    const { tree } = await addForm(propsWith({ live: SPANISH_ONLY }));
    press(tree, "Upload captions");
    press(tree, "Upload captions");
    expect(requestCaptionSave).toHaveBeenCalledTimes(1);
  });

  it("the answer reaches the rules with the call's id and the time it came, and Try again sends the same body again", async () => {
    const props = propsWith({ live: SPANISH_ONLY });
    const { tree } = await addForm(props);
    press(tree, "Upload captions");
    clock = jest.spyOn(Date, "now").mockReturnValue(T + 30_000);
    saves[0].resolve({ kind: "failed" });
    await flush();
    expect(sent().slice(-1)).toEqual([{ type: "save_answered", id: 1, outcome: { kind: "failed" }, at: T + 30_000 }]);
    const failed = renderOnce(props).tree;
    expect(cardTitles(failed)).toEqual(["Couldn't save the captions."]);
    const picker = pickerOf(failed);
    press(failed, "Try again");
    const { calls } = jest.mocked(requestCaptionSave).mock;
    expect([calls.length, calls[1][1], calls[1][2]]).toEqual([2, "en", calls[0][2]]);
    expect(picker).not.toHaveBeenCalled();
  });

  it("Choose another file picks for the form's own target, and the next send holds the new file's text; a refused file's card picks for it too", async () => {
    const props = propsWith();
    const { tree } = opened(props);
    pickerOf(tree);
    press(tree, "Replace the Spanish (Latin America) captions");
    pickIn(tree, FILE);
    await flush();
    const form = renderOnce(props).tree;
    const picker = pickerOf(form);
    press(form, "Choose another file");
    expect(picker).toHaveBeenCalledTimes(1);
    const fixed = SRT.replace("Hello and welcome.", "Hello, and welcome.");
    pickIn(form, new File([fixed], "week-3-supply-chains-fixed.srt"));
    await flush();
    expect(sent().slice(-1)).toEqual([expect.objectContaining({ type: "picked", target: { mode: "replace", language: "es-419" } })]);
    press(renderOnce(props).tree, "Replace captions");
    expect(jest.mocked(requestCaptionSave).mock.calls).toEqual([
      [LESSON_ID, "es-419", captionBody("Spanish (Latin America)", fixed), expect.any(AbortSignal), fetch, 60_000],
    ]);
    // The server finds no captions in it: the card over the list has its own Choose another file, for the same replace.
    saves[0].resolve({ kind: "refused", reason: "caption_no_cues" });
    await flush();
    const card = renderOnce(props).tree;
    expect(cardTitles(card)).toEqual(["That file has no captions in it."]);
    const again = pickerOf(card);
    press(card, "Choose another file");
    expect(again).toHaveBeenCalledTimes(1);
    pickIn(card, FILE);
    await flush();
    expect(sent().slice(-1)).toEqual([expect.objectContaining({ type: "picked", target: { mode: "replace", language: "es-419" } })]);
  });

  it("Cancel closes the form", async () => {
    const props = propsWith({ live: SPANISH_ONLY });
    const { tree } = await addForm(props);
    press(tree, "Cancel");
    expect(sent().slice(-1)).toEqual([{ type: "cancel" }]);
    const list = renderOnce(props).tree;
    expect([ofType(list, "ul").length, withRole(list, "group").length]).toEqual([1, 0]);
    expect([jest.mocked(requestCaptionSave).mock.calls.length, jest.mocked(requestCaptionRemove).mock.calls.length]).toEqual([0, 0]);
  });

  it("Remove asks the wizard's question first, and removes only on Remove captions", async () => {
    const answers: Deferred<boolean>[] = [];
    const confirmRemove = jest.fn(() => {
      const answer = deferred<boolean>();
      answers.push(answer);
      return answer.promise;
    });
    const props = propsWith({ confirmRemove });
    const { tree } = opened(props);
    press(tree, "Remove the English captions");
    expect(confirmRemove.mock.calls).toEqual([[{ title: "Remove the English captions?", message: QUESTION, confirm: "Remove captions", cancel: "Keep the captions", danger: true }]]);
    await flush();
    expect(sent()).toEqual([]);
    answers[0].resolve(false);
    await flush();
    expect([sent(), jest.mocked(requestCaptionRemove).mock.calls]).toEqual([[], []]);
    press(tree, "Remove the English captions");
    answers[1].resolve(true);
    await flush();
    expect(sent()).toEqual([{ type: "remove", language: "en" }]);
    expect(jest.mocked(requestCaptionRemove).mock.calls).toEqual([[LESSON_ID, "en", expect.any(AbortSignal), fetch, 20_000]]);
    clock = jest.spyOn(Date, "now").mockReturnValue(T + 40_000);
    removes[0].resolve({ kind: "removed" });
    await flush();
    expect(sent().slice(-1)).toEqual([{ type: "remove_answered", id: 1, outcome: { kind: "removed" }, at: T + 40_000 }]);
    const removed = renderOnce(props).tree;
    expect(withRole(removed, "status").map((note) => textIn(note))).toEqual(["English captions removed."]);
    // The Spanish row's Remove asks its own question, and removes its own language.
    press(removed, "Remove the Spanish (Latin America) captions");
    expect(confirmRemove).toHaveBeenLastCalledWith({
      title: "Remove the Spanish (Latin America) captions?", message: QUESTION, confirm: "Remove captions", cancel: "Keep the captions", danger: true,
    });
    answers[2].resolve(true);
    await flush();
    expect(sent().slice(-1)).toEqual([{ type: "remove", language: "es-419" }]);
  });

  it("every button that starts something waits while the page saves or a call is out; Cancel and Reload course stay on", async () => {
    expect(buttonsIn(opened(propsWith({ waiting: true })).tree)).toEqual([
      ["Edit", true], ["Replace", true], ["Remove", true], ["Edit", true], ["Replace", true], ["Remove", true], ["Add another language", true],
    ]);
    const props = propsWith({ live: SPANISH_ONLY });
    const waiting = { ...props, waiting: true };
    const form = await addForm(props);
    const formWaiting = renderOnce(waiting).tree;
    expect(buttonsIn(formWaiting)).toEqual([["Choose another file", true], ["Upload captions", true], ["Cancel", false]]);
    expect([propsOf(only(formWaiting, "select")).disabled, propsOf(only(formWaiting, Input)).disabled]).toEqual([false, false]);
    press(form.tree, "Upload captions");
    saves[0].resolve({ kind: "failed" });
    await flush();
    expect(buttonsIn(withRole(renderOnce(waiting).tree, "alert"))).toEqual([["Try again", true], ["Choose another file", true]]);
    const gone = await addForm(props);
    press(gone.tree, "Upload captions");
    saves[1].resolve({ kind: "refused", reason: "lesson_gone" });
    await flush();
    expect(buttonsIn(withRole(renderOnce(waiting).tree, "alert"))).toEqual([["Reload course", false]]);
    // While a remove is out, and the page isn't saving, every button of the list waits.
    const list = opened(propsWith());
    press(list.tree, "Remove the English captions");
    await flush();
    expect(buttonsIn(renderOnce(propsWith()).tree).map(([, off]) => off)).toEqual([true, true, true, true, true, true, true]);
    // The empty area's Add captions waits too: while the page saves, and while a remove is out that a newer read
    // already shows done, as another tab's removal would.
    expect(buttonsIn(opened(propsWith({ live: { ...LIVE, captions: [] }, waiting: true })).tree)).toEqual([["Add captions", true]]);
    const last = opened(propsWith({ live: SPANISH_ONLY }));
    press(last.tree, "Remove the Spanish (Latin America) captions");
    await flush();
    expect(buttonsIn(renderOnce(propsWith({ live: { ...SPANISH_ONLY, captions: [] }, readAt: T + 5_000 })).tree)).toEqual([["Add captions", true]]);
  });

  it("Reload course calls the wizard's reload", async () => {
    const onReload = jest.fn();
    const props = propsWith({ live: SPANISH_ONLY, onReload });
    const { tree } = await addForm(props);
    press(tree, "Upload captions");
    saves[0].resolve({ kind: "refused", reason: "lesson_gone" });
    await flush();
    press(renderOnce(props).tree, "Reload course");
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  // The caption editor's entry (plan task 5.2c): Edit makes no call of its own and hands the wizard what to open.
  const OPENS_ENGLISH = { language: "en", label: "English", languageName: "English", lengthMs: 2_538_000, lengthKnown: true };
  it("Edit hands the wizard what to open the editor on: the language, both names and the video's length", () => {
    const pressed = (live: LiveVideo, name: string): readonly unknown[][] => {
      const onEdit = jest.fn();
      press(opened(propsWith({ live, onEdit })).tree, name);
      return onEdit.mock.calls;
    };
    expect(pressed(LIVE, "Edit the English captions")).toEqual([[OPENS_ENGLISH]]);
    // The video's own length unknown: its ends are checked against the length the server cuts captions at.
    expect(pressed({ ...LIVE, durationMs: null }, "Edit the English captions")).toEqual([[{ ...OPENS_ENGLISH, lengthKnown: false }]]);
    // A name learners see that isn't the list's: each save sends it again, and the editor's sentences use the list's.
    expect(pressed({ ...LIVE, captions: [ENGLISH, { ...SPANISH, label: "Latino" }] }, "Edit the Spanish (Latin America) captions"))
      .toEqual([[{ language: "es-419", label: "Latino", languageName: "Spanish (Latin America)", lengthMs: 2_538_000, lengthKnown: true }]]);
    expect([requestCaptionSave, requestCaptionRemove].map((call) => jest.mocked(call).mock.calls.length)).toEqual([0, 0]);
  });

  it("after a good read, a read whose list failed still draws the rows, and Edit opens on the kept length", () => {
    const onEdit = jest.fn();
    const noList = { captions: null, captionLengthMs: null, canChangeCaptions: null };
    opened(propsWith({ onEdit }));
    const { tree } = renderOnce(propsWith({ onEdit, live: { ...LIVE, ...noList }, readAt: T + 5_000 }));
    expect(ofType(tree, "li").length).toBe(2);
    press(tree, "Edit the English captions");
    expect(onEdit.mock.calls).toEqual([[OPENS_ENGLISH]]);
    // Another video's read with no list keeps no length: a press on the last tree, before the redraw, opens nothing.
    renderOnce(propsWith({ onEdit, live: { ...LIVE, ...noList, assetId: OTHER_ASSET }, readAt: T + 10_000 }));
    press(tree, "Edit the English captions");
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("an area that has gone drops its answer and aborts its call", async () => {
    const saving = await addForm(propsWith({ live: SPANISH_ONLY }));
    press(saving.tree, "Upload captions");
    saving.close();
    expect(jest.mocked(requestCaptionSave).mock.calls[0][3].aborted).toBe(true);
    jest.mocked(stepCaptionsArea).mockClear();
    saves[0].resolve({ kind: "saved", language: "en", label: "English", cueCount: 2, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: "0123456789abcdef" });
    await flush();
    expect(sent()).toEqual([]);
    // The same for a remove.
    const removing = opened(propsWith());
    press(removing.tree, "Remove the English captions");
    await flush();
    removing.close();
    expect(jest.mocked(requestCaptionRemove).mock.calls[0][2].aborted).toBe(true);
    jest.mocked(stepCaptionsArea).mockClear();
    removes[0].resolve({ kind: "removed" });
    await flush();
    expect(sent()).toEqual([]);
    // A confirm box answered yes after the area went sends no remove.
    const answer = deferred<boolean>();
    const asking = opened(propsWith({ confirmRemove: jest.fn(() => answer.promise) }));
    press(asking.tree, "Remove the English captions");
    asking.close();
    answer.resolve(true);
    await flush();
    // A file whose read ends after the area went sends no pick.
    const reading = deferred<string>();
    const picking = opened(propsWith());
    pickIn(picking.tree, { name: "week-3-supply-chains.srt", size: 65_536, text: () => reading.promise });
    picking.close();
    reading.resolve(SRT);
    await flush();
    expect([sent(), jest.mocked(requestCaptionRemove).mock.calls.length]).toEqual([[], 1]);
  });

  it("keeps the area on the page through Strict Mode's second mount: a pick still reaches the rules", async () => {
    mount();
    const { tree, effects } = renderOnce(propsWith({ live: SPANISH_ONLY }));
    // Once per mount: run after every render, its cleanup would abort each call at the redraw its own step asks for.
    expect(effects[0].deps).toEqual([]);
    const cleanup = effects[0].effect();
    if (typeof cleanup === "function") cleanup();
    effects[0].effect();
    pickIn(tree, FILE);
    await flush();
    expect(sent().map((event) => event.type)).toEqual(["picked"]);
  });

  it("an answer for a call that is no longer out changes nothing, and leaves the newer call to be aborted", async () => {
    const props = propsWith({ live: SPANISH_ONLY });
    const first = await addForm(props);
    press(first.tree, "Upload captions");
    // Another video's read starts the rules afresh, so a second save can go out before the first is answered.
    const other = propsWith({ live: { ...SPANISH_ONLY, assetId: OTHER_ASSET }, readAt: T + 5_000 });
    const fresh = renderOnce(other).tree;
    press(fresh, "Add another language");
    pickIn(fresh, FILE);
    await flush();
    press(renderOnce(other).tree, "Upload captions");
    const { calls } = jest.mocked(requestCaptionSave).mock;
    expect(calls.length).toBe(2);
    const redraws = mockHooks.redraws;
    saves[0].resolve({ kind: "saved", language: "en", label: "English", cueCount: 2, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: "0123456789abcdef" });
    await flush();
    expect(mockHooks.redraws).toBe(redraws);
    first.close();
    expect([calls[0][3].aborted, calls[1][3].aborted]).toEqual([false, true]);
  });

  it("calls its hooks on every render, before it returns nothing", () => {
    const source = parsePage(SOURCE);
    const { statements } = statementsOfArea(source);
    expect(statements[firstReturnAt(source)].getText(source)).toBe(RETURN_NONE.trim());
    const hooks = [
      "before the first return: const area = useRef<AreaState>(emptyCaptionsArea());",
      "before the first return: const [, redraw] = useReducer((count: number) => count + 1, 0);",
      "before the first return: const inputRef = useRef<HTMLInputElement>(null);",
      "before the first return: const nameRef = useRef<HTMLInputElement>(null);",
      "before the first return: const pickRef = useRef<PickTarget>(ADD);",
      "before the first return: const callRef = useRef<AbortController | null>(null);",
      "before the first return: const openRef = useRef(false);",
      "before the first return: useEffect(() => {",
      "before the first return: useEffect(() => {",
    ];
    expect(hooksIn(source)).toEqual(hooks);
    // A hook after the return would run only while the area shows something.
    expect(hooksIn(mutated(SOURCE, [[FOCUS_EFFECT, ""], [RETURN_NONE, `${RETURN_NONE}${FOCUS_EFFECT}`]])))
      .toEqual([...hooks.slice(0, -1), "after the first return: useEffect(() => {"]);
    // A hook in the tree's parts would run only for the views that draw them.
    expect(hooksIn(mutated(SOURCE, [[TREE_SWITCH, `  useRef(null);\n${TREE_SWITCH}`]]))).toEqual(["in captionsAreaTree", ...hooks]);
  });

  // Try again's call (plan task 5.3d; the automatic-captions mock, A3): the failed card's button, over the Spanish row.
  it("Try again makes the one call the rules hand back: requestAutoCaptions under the 20-second limit, once, and the buttons wait", () => {
    const props = propsWith({ live: FAILED_LIVE });
    const { tree } = opened(props);
    press(tree, "Try again");
    const { calls } = jest.mocked(requestAutoCaptions).mock;
    expect(calls).toEqual([[LESSON_ID, expect.any(AbortSignal), fetch, 20_000]]);
    expect([calls[0][1].aborted, jest.mocked(requestCaptionSave).mock.calls.length, jest.mocked(requestCaptionRemove).mock.calls.length]).toEqual([false, 0, 0]);
    // The tree drawn before the press still holds Try again on: a second press sends nothing more.
    press(tree, "Try again");
    expect(requestAutoCaptions).toHaveBeenCalledTimes(1);
    expect(buttonsIn(renderOnce(props).tree)).toEqual([["Try again", true], ["Edit", true], ["Replace", true], ["Remove", true], ["Add another language", true]]);
    expect(buttonsIn(withRole(opened(propsWith({ live: FAILED_LIVE, waiting: true })).tree, "alert"))).toEqual([["Try again", true]]);
  });

  it("Try again's answer reaches the rules with the call's id and the time it came, and started brings the making line back", async () => {
    const props = propsWith({ live: FAILED_LIVE });
    const { tree } = opened(props);
    press(tree, "Try again");
    clock = jest.spyOn(Date, "now").mockReturnValue(T + 30_000);
    tries[0].resolve({ kind: "started", autoCaptions: MAKING });
    await flush();
    expect(sent().slice(-1)).toEqual([{ type: "try_again_answered", id: 1, outcome: { kind: "started", autoCaptions: MAKING }, at: T + 30_000 }]);
    const next = renderOnce(props).tree;
    expect([cardTitles(next), withRole(next, "status").map((line) => textIn(line))]).toEqual([[], [MAKING_LINE]]);
  });

  it("an area that has gone drops Try again's answer and aborts its call", async () => {
    const trying = opened(propsWith({ live: FAILED_LIVE }));
    press(trying.tree, "Try again");
    trying.close();
    expect(jest.mocked(requestAutoCaptions).mock.calls[0][1].aborted).toBe(true);
    jest.mocked(stepCaptionsArea).mockClear();
    tries[0].resolve({ kind: "started", autoCaptions: MAKING });
    await flush();
    expect(sent()).toEqual([]);
  });

  it("each render hands the rules the read's automatic captions, and whether a new version is being made", () => {
    mount();
    renderOnce(propsWith({ live: FAILED_LIVE }));
    expect(reads()).toEqual([{
      type: "read",
      read: {
        assetId: ASSET, captions: FAILED_LIVE.captions, canChangeCaptions: true, autoCaptions: AUTO_FAILED, captionLengthMs: 2_538_000, durationMs: 2_538_000,
        versionBeingMade: false, sentAt: T,
      },
    }]);
    // By the uploads store's own rule: queued and submitted are being made; an error or a cancel is a version that failed (E4).
    const madeFor = (renderStatus: "queued" | "submitted" | "error" | "canceled"): unknown => {
      jest.mocked(stepCaptionsArea).mockClear();
      mount();
      renderOnce(propsWith({ live: { ...LIVE, newVersion: { renderStatus, keptMs: 2_400_000, createdAt: new Date(T).toISOString() } } }));
      return reads().map((event) => (event.type === "read" ? event.read.versionBeingMade : null));
    };
    expect((["queued", "submitted", "error", "canceled"] as const).map(madeFor)).toEqual([[true], [true], [false], [false]]);
  });

  it("while a new version is being made nothing can be pressed, until a read shows it live", () => {
    const making: LiveVideo = { ...FAILED_LIVE, newVersion: { renderStatus: "queued", keptMs: 2_400_000, createdAt: new Date(T).toISOString() } };
    const { tree } = opened(propsWith({ live: making }));
    expect(buttonsIn(tree)).toEqual([["Try again", true], ["Edit", true], ["Replace", true], ["Remove", true], ["Add another language", true]]);
    // A handler reached anyway, as a stale tree's could be: the rules send nothing.
    (propsOf(buttonCalled(tree, "Try again")).onClick as () => void)();
    expect([requestAutoCaptions, requestCaptionSave, requestCaptionRemove].map((call) => jest.mocked(call).mock.calls.length)).toEqual([0, 0, 0]);
    expect(buttonsIn(renderOnce(propsWith({ live: FAILED_LIVE, readAt: T + 5_000 })).tree).map(([, off]) => off)).toEqual([false, false, false, false, false]);
    // A version that failed is not being made, and the Upload tab draws no E3 for it: every button stays on.
    const failedVersion: LiveVideo = { ...FAILED_LIVE, newVersion: { renderStatus: "error", keptMs: 2_400_000, createdAt: new Date(T).toISOString() } };
    expect(buttonsIn(opened(propsWith({ live: failedVersion })).tree).map(([, off]) => off)).toEqual([false, false, false, false, false]);
  });

  it("Remove on an edited video asks the row's own question, with C5 a's first sentence only (R2), and removes on yes", async () => {
    const confirmRemove = jest.fn(async () => true);
    press(opened(propsWith({ live: { ...LIVE, captionLengthMs: null }, confirmRemove })).tree, "Remove the English captions");
    await flush();
    expect(confirmRemove.mock.calls).toEqual([[{
      title: "Remove the English captions?", message: "Learners who open the lesson from now on won't see them.", confirm: "Remove captions", cancel: "Keep the captions",
      danger: true,
    }]]);
    expect(jest.mocked(requestCaptionRemove).mock.calls).toEqual([[LESSON_ID, "en", expect.any(AbortSignal), fetch, 20_000]]);
  });
});
