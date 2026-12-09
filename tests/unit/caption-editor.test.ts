// The caption editor's shell (plan task 5.2c, part 2): a thin component over 5.2b's reducer and
// view, the helpers of caption-editor-effects.ts and caption-preview.ts, and the views. Jest has no
// DOM here, so React's hooks are stand-ins that keep their values between the renders of one test,
// by the order the component asks for them, as uploaded-video.test.ts's do: useReducer runs the
// initializer once and its dispatch runs the reducer the component handed over, useState's setter
// keeps the value for the next render, useRef keeps its object, useMemo makes its value at every
// render and writes down its deps, and useEffect writes down each effect and its deps, which a
// test runs by hand. The views are a jest.fn, so each test reads the one props object the shell
// handed them; the player's container is a stand-in, so neither the loader nor hls.js loads.
// 5.2b's reducer, view and fixture are the real ones.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import type { DependencyList, EffectCallback, ReactElement } from "react";
import * as ts from "typescript";
import { parsePage } from "./fixtures/page-ast";
import { moduleReferences } from "./media/fixtures/module-references";
import { LENGTH_INPUT, MOCK_CUES, MOCK_VTT, NAMES, REVISION, rowsOf } from "./captions/fixtures/caption-editor";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { CaptionEditor, type CaptionEditorProps } from "@/components/tutor/caption-editor";
import { captionEditorTree, type CaptionEditorTreeProps } from "@/components/tutor/caption-editor-views";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { editorReducer, editorView, initialEditorState, type EditorAction, type EditorState } from "@/lib/captions/caption-editor";
import { closeOnEscape, focusField, followRow, runEditorRequest, type CaptionEditTarget } from "@/lib/captions/caption-editor-effects";
import { browserUrls, playFrom, startPreview, watchPlayhead } from "@/lib/captions/caption-preview";
import { captionVtt } from "@/lib/media/caption-cues";
import { PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { sessionHoldLimit } from "@/lib/session/session-holds";
import { warnWhile } from "@/lib/uploads/leave-warning";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Slot = { current: unknown; set?: (value: unknown) => void };
type EditorReducer = (state: EditorState, action: EditorAction) => EditorState;

// What React keeps for the one CaptionEditor on the page, kept here by the stand-in hooks: its
// slots (useState's and useRef's, by the order the component asks for them) and its state; and what
// it asked for and dispatched.
type Hooks = {
  slots: Slot[]; next: number; state: EditorState | undefined; reducer: EditorReducer | undefined;
  reducerCalls: (readonly unknown[])[]; effects: AskedEffect[]; memos: (DependencyList | undefined)[]; dispatched: EditorAction[];
};

const freshHooks = (): Hooks => ({ slots: [], next: 0, state: undefined, reducer: undefined, reducerCalls: [], effects: [], memos: [], dispatched: [] });
const mockHooks: Hooks = freshHooks();

/** React's dispatch: one function for the component's whole life, which runs the reducer the component handed useReducer. */
function mockDispatch(action: EditorAction): void {
  mockHooks.dispatched.push(action);
  if (mockHooks.state !== undefined && mockHooks.reducer !== undefined) mockHooks.state = mockHooks.reducer(mockHooks.state, action);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  const slot = (initial: unknown): Slot => {
    const at = mockHooks.next++;
    return (mockHooks.slots[at] ??= { current: initial });
  };
  return {
    ...actual,
    // Called with an initializer, it runs it on the first render only, as React does.
    useReducer: (reducer: EditorReducer, arg: unknown, init: (arg: unknown) => EditorState): [EditorState, typeof mockDispatch] => {
      mockHooks.reducerCalls.push([reducer, arg, init]);
      mockHooks.reducer = reducer;
      mockHooks.state ??= init(arg);
      return [mockHooks.state, mockDispatch];
    },
    // One setter for the slot's whole life, as React's is.
    useState: (initial: unknown): [unknown, (value: unknown) => void] => {
      const kept = slot(initial);
      kept.set ??= (value: unknown): void => { kept.current = value; };
      return [kept.current, kept.set];
    },
    useRef: (initial: unknown): Slot => slot(initial),
    useMemo: (make: () => unknown, deps?: DependencyList): unknown => {
      mockHooks.memos.push(deps);
      return make();
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
  };
});

jest.mock("@/components/lesson/uploaded-video/uploaded-video", () => ({ UploadedVideo: jest.fn(() => null) }));
jest.mock("@/components/tutor/caption-editor-views", () => ({ captionEditorTree: jest.fn(() => null) }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
jest.mock("@/lib/uploads/leave-warning", () => ({ warnWhile: jest.fn(() => jest.fn()) }));
// The helpers that touch the browser, each handing back a cleanup of its own; the rest stay real.
jest.mock("@/lib/captions/caption-editor-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/caption-editor-effects")>("@/lib/captions/caption-editor-effects");
  const cleanup = (): (() => void) => () => undefined;
  return { ...actual, runEditorRequest: jest.fn(cleanup), closeOnEscape: jest.fn(cleanup), focusField: jest.fn(), followRow: jest.fn() };
});
jest.mock("@/lib/captions/caption-preview", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/caption-preview")>("@/lib/captions/caption-preview");
  const cleanup = (): (() => void) => () => undefined;
  return {
    ...actual, startPreview: jest.fn(cleanup), watchPlayhead: jest.fn(cleanup), playFrom: jest.fn(),
    browserUrls: jest.fn(() => ({ make: jest.fn(), revoke: jest.fn() })),
  };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const SHELL = join(__dirname, "..", "..", "src", "components", "tutor", "caption-editor.tsx");
const LEAVE_MESSAGE = "Your 3 changes to the English captions aren't saved. They'll be lost.";
const LEAVE_OPTIONS = { title: "Leave without saving?", confirmLabel: "Leave", cancelLabel: "Keep editing", danger: true };

const TARGET: CaptionEditTarget = { language: "en", label: "English", languageName: "English", lengthMs: 2_538_347, lengthKnown: true };
/** A row whose name learners see is not the list's: the save's label and the sentences' name differ. */
const LATINO: CaptionEditTarget = { language: "es-419", label: "Latino", languageName: "Spanish (Latin America)", lengthMs: 2_538_347, lengthKnown: true };
const onClose = jest.fn();
const PROPS: CaptionEditorProps = { lessonId: "lesson-1", lessonTitle: "Supply chains basics", target: TARGET, onClose };

// The shell's effects, in the order it asks for them.
const OPEN = 0;
const REQUEST = 1;
const PREVIEW = 2;
const PLAYHEAD = 3;
const LEAVE = 4;
const ESCAPE = 5;
const FOLLOW = 6;
const FOCUS = 7;
const HOLD = 8;

type Rendered = { readonly tree: CaptionEditorTreeProps; readonly effects: readonly AskedEffect[]; readonly memos: readonly (DependencyList | undefined)[] };
type VideoProps = { readonly lessonId: string; readonly title: string; readonly media: object; readonly editor: { readonly handle: { current: unknown }; readonly preview: unknown } };

/** A new CaptionEditor on the page, with nothing kept from before. */
function mount(): void {
  Object.assign(mockHooks, freshHooks());
}

/** One render, as React calls the component: the props it handed the views, and the effects and memos it asked for. */
function render(props: CaptionEditorProps = PROPS): Rendered {
  mockHooks.next = 0;
  const before = mockHooks.effects.length;
  const memosBefore = mockHooks.memos.length;
  CaptionEditor(props);
  const calls = (captionEditorTree as jest.Mock).mock.calls;
  return { tree: calls[calls.length - 1][0] as CaptionEditorTreeProps, effects: mockHooks.effects.slice(before), memos: mockHooks.memos.slice(memosBefore) };
}

const send = (...actions: readonly EditorAction[]): void => actions.forEach((action) => mockDispatch(action));
const state = (): EditorState => {
  if (mockHooks.state === undefined) throw new Error("no state yet");
  return mockHooks.state;
};
const videoOf = (rendered: Rendered): VideoProps => (rendered.tree.video as ReactElement).props as VideoProps;
const loaded = (): void => send({ type: "loaded", request: 1, text: MOCK_VTT, revision: REVISION });
/** The mock's six captions loaded, and the words of three changed: three changes, none to fix. */
function changed(): void {
  loaded();
  send(
    { type: "edit", row: 1, field: "text", value: "Most stock sits between steps." },
    { type: "edit", row: 2, field: "text", value: "Each step keeps a buffer." },
    { type: "edit", row: 3, field: "text", value: "So every step keeps stock." },
  );
}

/** Whether React would run an effect again: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

type Page = {
  readonly win: { readonly setInterval: jest.Mock; readonly clearInterval: jest.Mock; readonly matchMedia: jest.Mock };
  readonly doc: { readonly nodeName: string };
};

// Runs something with a stand-in window and document on the global object, where the effects find
// them in a browser, then takes them away again: a server render has neither.
function onPage<T>(act: (page: Page) => T, wide = true): T {
  const page: Page = {
    win: { setInterval: jest.fn(), clearInterval: jest.fn(), matchMedia: jest.fn(() => ({ matches: wide })) },
    doc: { nodeName: "#document" },
  };
  const saved = (["window", "document"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  Object.defineProperties(globalThis, { window: { configurable: true, value: page.win }, document: { configurable: true, value: page.doc } });
  try {
    return act(page);
  } finally {
    saved.forEach(([name, descriptor]) => {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, descriptor);
    });
  }
}

/** Lets every promise that is ready run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const lastInput = (mock: unknown): Record<string, unknown> => {
  const { calls } = (mock as jest.Mock).mock;
  return calls[calls.length - 1][0] as Record<string, unknown>;
};
const STAND_IN_VIDEO = { currentTime: 0, readyState: 0, paused: false, play: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  (askConfirm as jest.Mock).mockImplementation(() => Promise.resolve(false));
  mount();
});

describe("the state, the request and the player", () => {
  it("E1 holds 5.2b's state, opened on the length Edit found", () => {
    const { tree } = render();
    expect(mockHooks.reducerCalls[0]).toEqual([editorReducer, { lengthMs: 2_538_347, lengthKnown: true }, initialEditorState]);
    expect(mockHooks.reducerCalls[0][1]).toStrictEqual({ lengthMs: 2_538_347, lengthKnown: true });
    expect(tree.view).toEqual(editorView(initialEditorState(LENGTH_INPUT), NAMES, null));
    expect([tree.lengthMs, tree.lengthKnown]).toEqual([2_538_347, true]);
    mount();
    const unknown = render({ ...PROPS, target: { ...TARGET, lengthMs: 14_401_500, lengthKnown: false } });
    expect([unknown.tree.lengthMs, unknown.tree.lengthKnown]).toEqual([14_401_500, false]);
  });

  it("E2 asks for eight effects, each with its own deps, and the session hold's ninth", () => {
    const { effects } = render();
    expect(effects.map(({ deps }) => deps)).toEqual([[], [state().request], ["WEBVTT\n"], [], [false], [], [null], [null], [null]]);
    expect(effects[REQUEST].deps?.[0]).toBe(state().request);
  });

  it("E3 the request effect makes the state's one request, with the language, the name and the browser's own fetch", () => {
    const first = render();
    const request = state().request;
    const returned = first.effects[REQUEST].effect();
    expect((runEditorRequest as jest.Mock).mock.calls).toEqual([[{
      request, lessonId: "lesson-1", language: "en", label: "English", fetchFn: fetch, now: Date.now, dispatch: mockDispatch,
    }]]);
    expect(returned).toBe((runEditorRequest as jest.Mock).mock.results[0].value);
    expect(first.effects[REQUEST].deps?.[0]).toBe(request);
    loaded();
    const next = render();
    expect(next.effects[REQUEST].deps).toEqual([null]);
    expect(rerunsFor(first.effects[REQUEST].deps, next.effects[REQUEST].deps)).toBe(true);

    // A name learners see that is not the list's goes out as the label; the sentences take the list's.
    mount();
    const latino = render({ ...PROPS, target: LATINO });
    latino.effects[REQUEST].effect();
    expect(lastInput(runEditorRequest)).toMatchObject({ language: "es-419", label: "Latino" });
    expect(latino.tree.view).toEqual(editorView(initialEditorState(LENGTH_INPUT), { languageName: "Spanish (Latin America)", lessonTitle: "Supply chains basics" }, null));
  });

  it("E4 plays the lesson's own video through the learner's container, with one media object and one handle for its whole life", () => {
    const first = render();
    expect((first.tree.video as ReactElement).type).toBe(UploadedVideo);
    const video = videoOf(first);
    expect(video).toStrictEqual({ lessonId: "lesson-1", title: "Supply chains basics", media: { status: "ready", hasCaptions: false }, editor: { handle: { current: null }, preview: null } });
    expect(Object.isFrozen(video.media)).toBe(true);
    const second = videoOf(render());
    expect([second.media, second.editor.handle]).toEqual([video.media, video.editor.handle]);
    expect(second.media).toBe(video.media);
    expect(second.editor.handle).toBe(video.editor.handle);
  });

  it("E5 the preview is the rows' file, made again only for new rows", () => {
    render();
    loaded();
    const { effects } = render();
    const vtt = captionVtt(MOCK_CUES);
    expect(effects[PREVIEW].deps).toEqual([vtt]);
    // One memo, the file's, on the rows alone: React makes it again when the rows are new, and only then.
    const memos = render().memos;
    expect(memos).toHaveLength(1);
    expect(memos[0]).toHaveLength(1);
    expect(memos[0]?.[0]).toBe(state().rows);
    const returned = effects[PREVIEW].effect();
    const input = lastInput(startPreview);
    expect(input).toEqual({ vtt, urls: (browserUrls as jest.Mock).mock.results[0].value, show: expect.any(Function) });
    expect(returned).toBe((startPreview as jest.Mock).mock.results[0].value);
    (input.show as (url: string) => void)("blob:one");
    const shown = render();
    expect(videoOf(shown).editor.preview).toStrictEqual({ language: "en", label: "English", src: "blob:one" });

    send({ type: "edit", row: 2, field: "text", value: "Each step keeps a buffer." });
    const edited = render();
    expect(rerunsFor(shown.effects[PREVIEW].deps, edited.effects[PREVIEW].deps)).toBe(true);
    expect(edited.memos[0]?.[0]).toBe(state().rows);
    expect(rerunsFor(shown.memos[0], edited.memos[0])).toBe(true);
    onPage(() => edited.effects[PLAYHEAD].effect());
    (lastInput(watchPlayhead).onTime as (seconds: number) => void)(358);
    const ticked = render();
    expect(ticked.tree.view.add.label).toBe("Add a caption at 5:58");
    expect(rerunsFor(edited.effects[PREVIEW].deps, ticked.effects[PREVIEW].deps)).toBe(false);
    expect(rerunsFor(edited.memos[0], ticked.memos[0])).toBe(false);

    // The track carries the name learners see, and the language's code.
    mount();
    render({ ...PROPS, target: LATINO });
    loaded();
    render({ ...PROPS, target: LATINO }).effects[PREVIEW].effect();
    (lastInput(startPreview).show as (url: string) => void)("blob:two");
    expect(videoOf(render({ ...PROPS, target: LATINO })).editor.preview).toStrictEqual({ language: "es-419", label: "Latino", src: "blob:two" });
  });

  it("E6 a row whose time doesn't read drops out of the preview, and nothing throws", () => {
    render();
    loaded();
    send({ type: "edit", row: 1, field: "start", value: "2:58.2o" });
    const vtt = String(render().effects[PREVIEW].deps?.[0]);
    expect(vtt).not.toContain(MOCK_CUES[0].text);
    expect(MOCK_CUES.slice(1).filter((cue) => !vtt.includes(cue.text))).toEqual([]);
  });

  it("E7 reads the playhead from its handle, and hands it to the view and to Add", () => {
    render();
    loaded();
    const first = render();
    videoOf(first).editor.handle.current = STAND_IN_VIDEO;
    const page = onPage((stand) => {
      first.effects[PLAYHEAD].effect();
      return stand;
    });
    const input = lastInput(watchPlayhead);
    expect((input.video as () => unknown)()).toBe(STAND_IN_VIDEO);
    expect((input.read as (video: unknown) => unknown)({ currentTime: 12, readyState: 4, paused: false, play: jest.fn() })).toBe(12);
    expect([input.every, input.stop]).toEqual([page.win.setInterval, page.win.clearInterval]);
    // One reader for the editor's life: a second run of the effect (Strict Mode runs it twice) keeps what it last
    // read, so a 0 straight after 12 is held once rather than shown.
    onPage(() => first.effects[PLAYHEAD].effect());
    const again = lastInput(watchPlayhead).read as (video: unknown) => unknown;
    expect(again({ currentTime: 0, readyState: 4, paused: false, play: jest.fn() })).toBeNull();
    (input.onTime as (seconds: number) => void)(358);
    const next = render();
    expect(next.tree.view.add.label).toBe("Add a caption at 5:58");
    expect(rowsOf(next.tree.view)[2].now).toBe(true);
    next.tree.on.add();
    expect(rowsOf(render().tree.view).map(({ row }) => row.start)).toContain("5:58.000");
  });

  it("E8 a row's actions are one object for the editor's whole life, and each does one thing", () => {
    render();
    loaded();
    const first = render();
    const row = first.tree.on.row;
    render();
    render();
    send({ type: "edit", row: 2, field: "text", value: "Each step keeps a buffer." });
    expect(render().tree.on.row).toBe(row);
    row.edit(1, "start", "5:49.8");
    expect(rowsOf(render().tree.view)[0].row.start).toBe("5:49.8");
    row.settle(1);
    expect(rowsOf(render().tree.view)[0].row.start).toBe("5:49.800");
    videoOf(first).editor.handle.current = STAND_IN_VIDEO;
    row.play(349.8);
    row.play(null);
    expect((playFrom as jest.Mock).mock.calls).toEqual([[STAND_IN_VIDEO, 349.8], [STAND_IN_VIDEO, null]]);
    row.remove(6);
    expect(rowsOf(render().tree.view)).toHaveLength(5);
  });

  it("E9 Save and the cards' buttons go to the reducer", () => {
    render();
    changed();
    render().tree.on.save();
    expect([state().phase, state().request?.kind]).toEqual(["saving", "save"]);

    mount();
    render();
    send({ type: "loadFailed", request: 1, why: "failed" });
    render().tree.on.does("retryLoad");
    expect(state().phase).toBe("loading");

    mount();
    render();
    changed();
    send({ type: "save" }, { type: "saveFailed", request: 2, why: "stale" });
    render().tree.on.does("reload");
    expect(state().phase).toBe("loading");

    mount();
    render();
    changed();
    send({ type: "save" }, { type: "saveFailed", request: 2, why: "failed" });
    render().tree.on.does("save");
    expect(state().phase).toBe("saving");
  });
});

describe("Close, Discard, Escape and the leave box", () => {
  it("E10 Close closes at once when nothing is unsaved", async () => {
    const first = render();
    first.effects[OPEN].effect();
    first.tree.on.close();
    await settle();
    expect([onClose.mock.calls.length, (askConfirm as jest.Mock).mock.calls.length]).toEqual([1, 0]);

    send({ type: "loadFailed", request: 1, why: "gone" });
    render().tree.on.does("close");
    await settle();
    expect([onClose.mock.calls.length, (askConfirm as jest.Mock).mock.calls.length]).toEqual([2, 0]);
  });

  it("E11 Close asks C7 l when changes aren't saved, and leaves only on Leave", async () => {
    render().effects[OPEN].effect();
    changed();
    (askConfirm as jest.Mock).mockResolvedValueOnce(false);
    render().tree.on.close();
    await settle();
    expect((askConfirm as jest.Mock).mock.calls).toEqual([[LEAVE_MESSAGE, LEAVE_OPTIONS]]);
    expect(onClose).not.toHaveBeenCalled();
    (askConfirm as jest.Mock).mockResolvedValueOnce(true);
    render().tree.on.close();
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("E11 Close asks C7 l too while a save is out and under the stale card", async () => {
    render().effects[OPEN].effect();
    changed();
    send({ type: "save" });
    render().tree.on.close();
    await settle();
    send({ type: "saveFailed", request: 2, why: "stale" });
    render().tree.on.close();
    await settle();
    expect((askConfirm as jest.Mock).mock.calls).toEqual([[LEAVE_MESSAGE, LEAVE_OPTIONS], [LEAVE_MESSAGE, LEAVE_OPTIONS]]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("E12 Discard changes asks C7 n, and puts everything back only on Discard changes", async () => {
    render().effects[OPEN].effect();
    changed();
    render().tree.on.discard();
    await settle();
    expect((askConfirm as jest.Mock).mock.calls).toEqual([[
      "The English captions go back to how they were last saved.",
      { title: "Discard your 3 changes?", confirmLabel: "Discard changes", cancelLabel: "Keep editing", danger: true },
    ]]);
    expect(render().tree.view.bar).toMatchObject({ changes: "3 changes not saved" });
    (askConfirm as jest.Mock).mockResolvedValueOnce(true);
    render().tree.on.discard();
    await settle();
    expect(render().tree.view.bar).toMatchObject({ changes: null });
    (askConfirm as jest.Mock).mockClear();
    render().tree.on.discard();
    await settle();
    expect(askConfirm).not.toHaveBeenCalled();
  });

  it("E13 Escape is Close, and one question is open at a time", async () => {
    const first = render();
    first.effects[OPEN].effect();
    const doc = onPage((page) => {
      first.effects[ESCAPE].effect();
      return page.doc;
    });
    const input = lastInput(closeOnEscape) as { readonly doc: unknown; readonly asking: { current: boolean }; readonly onClose: () => void };
    expect([input.doc, input.asking, typeof input.onClose]).toEqual([doc, { current: false }, "function"]);
    changed();
    const now = render();
    let answer: (ok: boolean) => void = () => undefined;
    (askConfirm as jest.Mock).mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    input.onClose();
    expect((askConfirm as jest.Mock).mock.calls).toEqual([[LEAVE_MESSAGE, LEAVE_OPTIONS]]);
    expect(input.asking.current).toBe(true);
    now.tree.on.close();
    now.tree.on.discard();
    input.onClose();
    await settle();
    expect(askConfirm).toHaveBeenCalledTimes(1);
    answer(false);
    await settle();
    expect([input.asking.current, onClose.mock.calls.length]).toEqual([false, 0]);
  });

  it("E14 the browser's own leave box is on only while something is unsaved", () => {
    const open = render();
    expect(open.effects[LEAVE].deps).toEqual([false]);
    expect(open.effects[LEAVE].effect()).toBeUndefined();
    expect(warnWhile).not.toHaveBeenCalled();
    changed();
    const edited = render();
    expect(edited.effects[LEAVE].deps).toEqual([true]);
    expect(rerunsFor(open.effects[LEAVE].deps, edited.effects[LEAVE].deps)).toBe(true);
    const { win, back } = onPage((page) => ({ win: page.win, back: edited.effects[LEAVE].effect() }));
    expect((warnWhile as jest.Mock).mock.calls).toEqual([[win]]);
    expect(back).toBe((warnWhile as jest.Mock).mock.results[0].value);
    send({ type: "edit", row: 4, field: "text", value: "and those buffers add up fast." });
    const again = render();
    expect(rerunsFor(edited.effects[LEAVE].deps, again.effects[LEAVE].deps)).toBe(false);
    // A save that is out, and a stale answer, leave the changes unsaved: the box stays on.
    send({ type: "save" });
    const saving = render();
    send({ type: "saveFailed", request: 2, why: "stale" });
    const stale = render();
    expect([saving.effects[LEAVE].deps, stale.effects[LEAVE].deps]).toEqual([[true], [true]]);
  });

  it("E15 moves to the field the reducer names, each time it names one", () => {
    render();
    loaded();
    render().tree.on.add();
    const added = render();
    const goTo = state().goTo;
    expect(added.effects[FOCUS].deps?.[0]).toBe(goTo);
    const doc = onPage((page) => {
      added.effects[FOCUS].effect();
      return page.doc;
    });
    expect((focusField as jest.Mock).mock.calls).toEqual([[{ doc, target: { row: 7, field: "text" } }]]);

    mount();
    render();
    loaded();
    send({ type: "edit", row: 1, field: "start", value: "2:58.2o" });
    render().tree.on.save();
    const once = render();
    once.tree.on.save();
    const twice = render();
    expect([once.effects[FOCUS].deps, twice.effects[FOCUS].deps]).toEqual([[{ row: 1, field: "start" }], [{ row: 1, field: "start" }]]);
    expect(rerunsFor(once.effects[FOCUS].deps, twice.effects[FOCUS].deps)).toBe(true);
  });

  it("E16 the list follows the video through the row the view names", () => {
    render();
    loaded();
    onPage(() => render().effects[PLAYHEAD].effect());
    (lastInput(watchPlayhead).onTime as (seconds: number) => void)(358);
    const ticked = render();
    expect(ticked.effects[FOLLOW].deps).toEqual([3]);
    videoOf(ticked).editor.handle.current = STAND_IN_VIDEO;
    const wide = onPage((page) => {
      ticked.effects[FOLLOW].effect();
      return page;
    });
    expect((followRow as jest.Mock).mock.calls).toEqual([[{ doc: wide.doc, row: 3, video: STAND_IN_VIDEO, wide: true }]]);
    expect(wide.win.matchMedia.mock.calls).toEqual([["(min-width: 1024px)"]]);
    onPage(() => ticked.effects[FOLLOW].effect(), false);
    expect(lastInput(followRow).wide).toBe(false);
  });

  it("E17 after the editor has gone nothing is closed or put back", async () => {
    const first = render();
    const stop = first.effects[OPEN].effect() as () => void;
    changed();
    stop();
    (askConfirm as jest.Mock).mockImplementation(() => Promise.resolve(true));
    const now = render();
    now.tree.on.close();
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    const before = mockHooks.dispatched.length;
    now.tree.on.discard();
    await settle();
    expect(mockHooks.dispatched.length).toBe(before);
    expect(render().tree.view.bar).toMatchObject({ changes: "3 changes not saved" });
  });

  it("E19 holds the session while something is unsaved, on the leave box's own flag (question 1's ruling)", () => {
    const open = render();
    expect(open.effects[HOLD].deps).toEqual([null]);
    expect(open.effects[HOLD].effect()).toBeUndefined();
    expect(sessionHoldLimit()).toBeNull();
    changed();
    const edited = render();
    expect(PAUSED_HOLD_MS).toBe(60 * 60 * 1000);
    expect(edited.effects[HOLD].deps).toEqual([PAUSED_HOLD_MS]);
    const release = edited.effects[HOLD].effect() as () => void;
    expect(sessionHoldLimit()).toBe(PAUSED_HOLD_MS);
    release();
    expect(sessionHoldLimit()).toBeNull();
    send({ type: "save" });
    expect(render().effects[HOLD].deps).toEqual([PAUSED_HOLD_MS]);
    send({ type: "saved", request: 2, revision: "fedcba9876543210", at: Date.UTC(2026, 11, 8, 10, 42) });
    expect(render().effects[HOLD].deps).toEqual([null]);
  });
});

describe("the file", () => {
  it("E18 is a Client Component that reaches the player only through the learner's container", () => {
    expect(readFileSync(SHELL, "utf8").split("\n")[0]).toBe('"use client";');
    const source = parsePage(SHELL);
    const references = moduleReferences(source);
    expect(references.filter((specifier) => specifier.startsWith("@/lib/player") || /hls-player/.test(specifier) || /^hls\.js(\/|$)/.test(specifier))).toEqual([]);
    const fromFolder = source.statements.filter(ts.isImportDeclaration).filter((statement) =>
      ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith("@/components/lesson/uploaded-video/"));
    expect(fromFolder.map((statement) => statement.getText(source))).toEqual(['import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";']);
    expect(references.filter((specifier) => specifier.includes("uploaded-video"))).toEqual(["@/components/lesson/uploaded-video/uploaded-video"]);
  });
});
