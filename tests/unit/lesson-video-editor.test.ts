// The lesson video editor's shell (plan task E2f-2, step 6): a thin component over editor-shell.ts's
// rules, E2c's edit, frame and body, and the views. Jest has no DOM here, so React's hooks are
// stand-ins that keep their values between the renders of one test, by the order the component asks
// for them, as caption-editor.test.ts's do: useReducer runs the initializer once and its dispatch runs
// the reducer the component handed over, useRef keeps its object, useState keeps its value by the same
// order (since PTd-2), its setter keeping each value for the next render and recording it, and
// useEffect writes down each effect and its deps, which a test runs by hand. The editing preview is
// a stand-in, so neither next/dynamic nor hls.js loads, and the play engine is a jest.fn that hands
// back a stop. The views, editor-shell.ts and E2c's other modules are the real ones, so a test reads
// the tree the shell returns and presses what it draws.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parsePage } from "./fixtures/page-ast";
import { moduleReferences } from "./media/fixtures/module-references";
import { CAP_SECONDS, LESSON_TITLE, LIVE_KEPT, ORIGINAL_MS } from "./video/fixtures/editor-frames";
import { browserLeaveTarget } from "@/components/layout/uploads-provider";
import { EditorVideo, type EditorVideoHandle } from "@/components/lesson/uploaded-video/editor-video";
import { LessonVideoEditor, type LessonVideoEditorProps } from "@/components/tutor/lesson-video-editor";
import { editorView } from "@/components/tutor/lesson-video-editor-views";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { closeOnEscape } from "@/lib/captions/caption-editor-effects";
import { leaveQuestion } from "@/lib/captions/caption-editor-words";
import { editBody, wholeBody } from "@/lib/media/edit-request";
import type { EditorState } from "@/lib/media/editor-state";
import type { RenderOutcome } from "@/lib/media/render-request";
import { PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { sessionHoldLimit } from "@/lib/session/session-holds";
import { warnWhile } from "@/lib/uploads/leave-warning";
import { VERSION_FAILED, VERSION_MAKING, versionLimitLines } from "@/lib/uploads/version-words";
import { bringBack, keptOf, OFF_PAUSES, openEdit, undoCut, type Edit, type EditSource } from "@/lib/video/edit-cuts";
import { pausesCut, reopenEdit, storedStateOf, type PausesView } from "@/lib/video/edit-pauses";
import { editorFrame, type EditorFrame } from "@/lib/video/editor-frame";
import { initialShellState, type MakeBox, type ShellAction, type ShellState } from "@/lib/video/editor-shell";
import { EDITOR_WORDS, titlePart } from "@/lib/video/editor-words";
import { playEdit } from "@/lib/video/play-edit";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Slot = { current: unknown };
type State = ShellState<Edit, unknown>;
type Action = ShellAction<Edit, unknown>;
type Reducer = (state: State, action: Action) => State;

/** One useState's value, and its setter, which keeps each value it is handed for the next render and records it. */
type StateSlot = { value: unknown; readonly set: jest.Mock };

// What React keeps for the one editor on the page, kept here by the stand-in hooks: its refs and its
// useState values, each by the order the component asks for them, and its state; and what it asked
// for and dispatched.
type Hooks = {
  slots: Slot[]; next: number; states: StateSlot[]; nextState: number; state: State | undefined; reducer: Reducer | undefined;
  reducerCalls: (readonly unknown[])[]; effects: AskedEffect[]; dispatched: Action[];
};
const freshHooks = (): Hooks => ({
  slots: [], next: 0, states: [], nextState: 0, state: undefined, reducer: undefined, reducerCalls: [], effects: [], dispatched: [],
});
const mockHooks: Hooks = freshHooks();

/** React's dispatch: one function for the component's whole life, which runs the reducer the component handed useReducer. */
function mockDispatch(action: Action): void {
  mockHooks.dispatched.push(action);
  if (mockHooks.state !== undefined && mockHooks.reducer !== undefined) mockHooks.state = mockHooks.reducer(mockHooks.state, action);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    // Called with an initializer, it runs it on the first render only, as React does.
    useReducer: (reducer: Reducer, arg: unknown, init: (arg: unknown) => State): [State, typeof mockDispatch] => {
      mockHooks.reducerCalls.push([reducer, arg, init]);
      mockHooks.reducer = reducer;
      mockHooks.state ??= init(arg);
      return [mockHooks.state, mockDispatch];
    },
    useRef: (initial: unknown): Slot => {
      const at = mockHooks.next++;
      return (mockHooks.slots[at] ??= { current: initial });
    },
    // One setter for the value's whole life, as React's, holding its own slot, so an old editor's setter never writes a new one's.
    useState: (initial: unknown): [unknown, jest.Mock] => {
      const at = mockHooks.nextState++;
      if (mockHooks.states[at] === undefined) {
        const slot: StateSlot = { value: initial, set: jest.fn((value: unknown) => { slot.value = value; }) };
        mockHooks.states[at] = slot;
      }
      return [mockHooks.states[at].value, mockHooks.states[at].set];
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
  };
});

jest.mock("@/components/lesson/uploaded-video/editor-video", () => ({ EditorVideo: jest.fn(() => null) }));
jest.mock("@/lib/video/play-edit", () => ({ playEdit: jest.fn(() => jest.fn()) }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
jest.mock("@/lib/uploads/leave-warning", () => ({ warnWhile: jest.fn(() => jest.fn()) }));
jest.mock("@/components/layout/uploads-provider", () => ({ browserLeaveTarget: jest.fn() }));
jest.mock("@/lib/captions/caption-editor-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/caption-editor-effects")>("@/lib/captions/caption-editor-effects");
  return { ...actual, closeOnEscape: jest.fn(() => jest.fn()) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const SHELL = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-video-editor.tsx");
const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const LESSON_ID = "lesson-1";
const SOURCE: EditSource = Object.freeze({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT });
const AT = Date.UTC(2026, 11, 9, 12, 14);
const WAIT_MS = 7_200_000;
// The caption editor's question before leaving, without its sentence, which names captions.
const LEAVE = leaveQuestion(1, "");
const ASKED = ["", { title: LEAVE.title, confirmLabel: LEAVE.confirm, cancelLabel: LEAVE.cancel, danger: true }];
const LEAVE_TARGET = { addEventListener: jest.fn(), removeEventListener: jest.fn() };

// The shell's effects, in the order it asks for them; the session hold's is useSessionHold's own.
const OPEN = 0;
const POLL = 1;
const PLAY = 2;
const LEAVE_BOX = 3;
const ESCAPE = 4;
const HOLD = 5;

let answers: ((outcome: RenderOutcome) => void)[] = [];
const makeVersion = jest.fn((_assetId: string, _lessonId: string, _body: unknown) => new Promise<RenderOutcome>((resolve) => { answers.push(resolve); }));
const onClose = jest.fn();
const PROPS: LessonVideoEditorProps = { assetId: ASSET_ID, lessonId: LESSON_ID, title: LESSON_TITLE, maxDurationSeconds: CAP_SECONDS, makeVersion, onClose };

type Props = Readonly<Record<string, unknown>>;
type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
type VideoProps = {
  readonly assetId: string; readonly title: string; readonly signedOut: boolean; readonly onSession: (source: EditSource & { readonly editor: EditorState | null }) => void;
  readonly onHandle: (handle: EditorVideoHandle | null) => void; readonly onGone: () => void;
};
type StandIn = { currentTime: number; paused: boolean; ended: boolean; seeking: boolean; readyState: number; play: jest.Mock; pause: jest.Mock };

/** A new editor on the page, with nothing kept from before. */
function mount(): void {
  Object.assign(mockHooks, freshHooks());
}

/** One render, as React calls the component: the tree it returned and the effects it asked for. */
function render(props: LessonVideoEditorProps = PROPS): Rendered {
  mockHooks.next = 0;
  mockHooks.nextState = 0;
  const before = mockHooks.effects.length;
  const tree = LessonVideoEditor(props);
  return { tree, effects: mockHooks.effects.slice(before) };
}

const state = (): State => {
  if (mockHooks.state === undefined) throw new Error("no state yet");
  return mockHooks.state;
};
const editNow = (): Edit => {
  const { edit } = state();
  if (edit === null) throw new Error("no edit yet");
  return edit;
};
const propsOf = (element: ReactElement): Props => element.props as Props;
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  return [node, ...elementsOf((node.props as { readonly children?: ReactNode }).children)];
}
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const one = (found: readonly ReactElement[]): ReactElement => {
  if (found.length !== 1) throw new Error(`${found.length} elements, not one`);
  return found[0];
};
const visibleText = (tree: ReactElement): string =>
  renderToStaticMarkup(tree).replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const buttonOf = (tree: ReactElement, name: string): ReactElement =>
  one(elementsOf(tree).filter((element) => element.type === "button" && textIn(element) === name));
/** Presses the button the tree draws with this text: Save new version is the save bar's button, the one with its name. */
const press = (tree: ReactElement, name: string): void => (propsOf(buttonOf(tree, name)).onClick as () => void)();
/** The mark button whose label starts with this word, whatever time it shows. */
const pressMark = (tree: ReactElement, word: string): void =>
  (propsOf(one(elementsOf(tree).filter((element) => element.type === "button" && textIn(element).startsWith(word)))).onClick as () => void)();
type Fn = (event: unknown) => void;
/** The trim's time box a row's label names (the save mock's S3, which took the sliders and this file's slide away). */
function boxOf(tree: ReactElement, word: string): Props {
  const label = one(elementsOf(tree).filter((element) => element.type === "label" && textIn(element) === word));
  return propsOf(one(elementsOf(tree).filter((element) => element.type === "input" && propsOf(element).id === propsOf(label).htmlFor)));
}
/** Types a time in a row's box and presses Enter, each on the newest render, as a tutor does. */
function typeTime(word: string, text: string): void {
  (boxOf(render().tree, word).onChange as Fn)({ target: { value: text } });
  (boxOf(render().tree, word).onKeyDown as Fn)({ key: "Enter", preventDefault: () => undefined, stopPropagation: () => undefined });
}
/**
 * Drags the handle with this name from its middle to x, on a timeline 1,000 px wide from 0, each step on the newest
 * render. Its middle is its value on the video's length, the frame's trim.max: until the review of 11 Dec the length
 * was read from the handle's aria-valuemax, which is now as far as that handle can go.
 */
function drag(word: string, x: number): void {
  const held = new Set<unknown>();
  const element = {
    parentElement: { getBoundingClientRect: () => ({ left: 0, width: 1000 }) }, hasPointerCapture: (id: unknown) => held.has(id),
    setPointerCapture: (id: unknown) => { held.add(id); }, releasePointerCapture: (id: unknown) => { held.delete(id); },
  };
  const handle = (): Props => propsOf(one(elementsOf(render().tree).filter((each) => propsOf(each).role === "slider" && propsOf(each)["aria-label"] === word)));
  const middle = (1000 * Number(handle()["aria-valuenow"])) / editNow().duration;
  const at = (clientX: number) => ({ currentTarget: element, pointerId: 1, button: 0, clientX });
  (handle().onPointerDown as Fn)(at(middle));
  (handle().onPointerMove as Fn)(at(x));
  (handle().onPointerUp as Fn)(at(x));
}
const videoOf = (tree: ReactElement): ReactElement => one(elementsOf(tree).filter((element) => element.type === EditorVideo));
const videoProps = (tree: ReactElement): VideoProps => propsOf(videoOf(tree)) as unknown as VideoProps;
const alertText = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).filter((element) => propsOf(element).role === "alert").flatMap((alert) => elementsOf(alert).filter((element) => element.type === "p").map(textIn));
const standIn = (currentTime = 0): StandIn => ({
  currentTime, paused: true, ended: false, seeking: false, readyState: 4, play: jest.fn(() => Promise.resolve()), pause: jest.fn(),
});

/**
 * What the views draw for a frame and a box, with handlers that do nothing: the words a test expects the shell to show.
 * The Pauses group is drawn with the box never ticked, as every case here leaves it (PTd-2).
 */
const NO_OP = (): void => undefined;
const OFF_VIEW: PausesView = Object.freeze({ on: false, level: 10, line: null, note: null, candidates: 0, long: false });
const NO_TRIM = Object.freeze({ move: NO_OP, key: NO_OP, nudge: NO_OP, type: NO_OP, leave: NO_OP, here: NO_OP, draft: NO_OP, seek: NO_OP });
const expectedText = (frame: EditorFrame | null, make: MakeBox<unknown> = { kind: "idle" }, now = 0): string => visibleText(editorView({
  title: LESSON_TITLE, frame, make, playing: false, now, preview: null, onClose: NO_OP, onPlayEdit: NO_OP, onPlayOriginal: NO_OP, onMake: NO_OP,
  onGoBack: NO_OP, onTryAgain: NO_OP, trimDraft: null, onTrim: NO_TRIM, onMarkStart: NO_OP, onMarkEnd: NO_OP, onCut: NO_OP, onBringBack: NO_OP, onUndo: NO_OP,
  pauses: OFF_VIEW, analysing: false, failedLine: null, onPausesOn: NO_OP, onPauseLevel: NO_OP,
}));

/** Whether React would run an effect again: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

type Page = {
  readonly win: { readonly setInterval: jest.Mock; readonly clearInterval: jest.Mock; readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock };
  readonly doc: { readonly nodeName: string };
};
// Runs something with a stand-in window and document on the global object, where the effects find
// them in a browser, then takes them away again: a server render has neither.
function onPage<T>(act: (page: Page) => T): T {
  const page: Page = {
    win: { setInterval: jest.fn(() => 31), clearInterval: jest.fn(), setTimeout: jest.fn(), clearTimeout: jest.fn() },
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

/** The editor mounted and opened on the live version, with no stored state, its preview's handle giving the element: the render after both. */
function openWith(element: StandIn | null, props: LessonVideoEditorProps = PROPS, source: EditSource = SOURCE): Rendered {
  const first = render(props);
  first.effects[OPEN].effect();
  videoProps(first.tree).onSession({ ...source, editor: null });
  videoProps(first.tree).onHandle({ media: () => element });
  return render(props);
}
/** Cut 2 of the mock made: marked at 8:40 and 9:05 on the element, then cut. */
function cutTwo(element: StandIn): Rendered {
  element.currentTime = 520;
  pressMark(render().tree, EDITOR_WORDS.markStart);
  element.currentTime = 545;
  pressMark(render().tree, EDITOR_WORDS.markEnd);
  press(render().tree, EDITOR_WORDS.cutThisPart);
  return render();
}

beforeEach(() => {
  jest.clearAllMocks();
  (askConfirm as jest.Mock).mockImplementation(() => Promise.resolve(false));
  (browserLeaveTarget as jest.Mock).mockReturnValue(LEAVE_TARGET);
  answers = [];
  mount();
});

// Only this file's own clock spies are put back: restoring every mock would empty the module stand-ins' implementations.
const clocks: jest.SpyInstance[] = [];
afterEach(() => clocks.splice(0).forEach((clock) => clock.mockRestore()));

describe("opening the editor", () => {
  it("L1 before its first session it draws the heading, Close, the banner and the preview", () => {
    const { tree } = render();
    expect(visibleText(tree)).toBe([EDITOR_WORDS.heading, titlePart(LESSON_TITLE), EDITOR_WORDS.close, EDITOR_WORDS.banner].join(" "));
    expect(visibleText(tree)).toBe(expectedText(null));
    expect(mockHooks.reducerCalls[0][1]).toBeUndefined();
    expect(state()).toEqual(initialShellState());
    // The preview plays the live video, keyed on it, so another video remounts it.
    const video = videoOf(tree);
    expect(video.key).toBe(ASSET_ID);
    expect(propsOf(video)).toEqual({ assetId: ASSET_ID, title: LESSON_TITLE, signedOut: false, onSession: expect.any(Function), onHandle: expect.any(Function), onGone: onClose });
  });

  it("L2 the first session opens the edit from the live version's kept parts, and a renewal changes nothing", () => {
    const shown = openWith(null);
    // With no stored state, reopenEdit opens the very edit openEdit does: the box off, held to the cap.
    const opened = reopenEdit(SOURCE, CAP_SECONDS, null);
    expect(editNow()).toEqual(opened);
    expect([opened, opened.pauses, opened.capSeconds]).toEqual([openEdit(SOURCE, CAP_SECONDS), OFF_PAUSES, CAP_SECONDS]);
    // The frame takes the pauses cut, none with the box off, the playhead at 0 before the first reading.
    expect(visibleText(shown.tree)).toBe(expectedText(editorFrame(opened, pausesCut(opened), 0)));
    const edit = editNow();
    videoProps(shown.tree).onSession({ originalMs: ORIGINAL_MS, kept: null, editor: null });
    expect(editNow()).toBe(edit);
    // The cap is the wizard's, handed on to the edit, which holds the body to it.
    mount();
    openWith(null, { ...PROPS, maxDurationSeconds: 600 });
    expect([editNow().capSeconds, editNow()]).toEqual([600, reopenEdit(SOURCE, 600, null)]);
  });

  it("L13 the preview's gone call is the editor's Close, and its handle is kept for the handlers", () => {
    const element = standIn();
    const shown = openWith(element);
    expect(videoProps(shown.tree).onGone).toBe(onClose);
    press(shown.tree, EDITOR_WORDS.playOriginal);
    expect(element.play).toHaveBeenCalledTimes(1);
    videoProps(shown.tree).onHandle(null);
    press(render().tree, EDITOR_WORDS.playOriginal);
    expect(element.play).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("making the new version", () => {
  it("L3 Save new version posts the edit's kept parts for the wizard's lesson and closes when the version starts", async () => {
    const element = standIn();
    openWith(element);
    const shown = cutTwo(element);
    const edit = editNow();
    expect(edit.cuts.map(({ start, end }) => [start, end])).toEqual([[192, 245], [520, 545]]);
    // The save bar says what Save makes, from the shell's own edit (the save mock's S2).
    const frame = editorFrame(edit, pausesCut(edit), 0);
    expect([visibleText(shown.tree), visibleText(shown.tree).includes(frame.saveLine)]).toEqual([expectedText(frame), true]);
    press(shown.tree, EDITOR_WORDS.save);
    // The kept parts with the editor's state beside them: the box never ticked, it stores the pauses off at level 10, with none.
    const body = { ...editBody(keptOf(edit, pausesCut(edit)), ORIGINAL_MS, CAP_SECONDS), editor: storedStateOf(edit) };
    expect(body.editor?.pauses).toEqual({ on: false, level: 10, spans: [] });
    expect(makeVersion.mock.calls).toEqual([[ASSET_ID, LESSON_ID, body]]);
    expect(state().make).toEqual({ kind: "sending", body });
    // While the call is out, the bar says the version is being made (S4), in the summary's place.
    const sending = visibleText(render().tree);
    expect([sending, sending.includes(VERSION_MAKING.step), sending.includes(frame.saveLine)]).toEqual([expectedText(frame, { kind: "sending", body }), true, false]);
    answers[0]({ kind: "started" });
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockHooks.dispatched.filter((action) => action.type === "answered")).toEqual([]);
  });

  it.each<readonly [string, RenderOutcome]>([
    ["a job that could not start", { kind: "failed" }],
    ["a video no longer in the lesson", { kind: "refused", reason: "not_found", httpStatus: 404 }],
    ["a video replaced", { kind: "refused", reason: "not_pending", httpStatus: 409 }],
    ["a video removed", { kind: "refused", reason: "edit_not_available", httpStatus: 409 }],
    ["another version being made", { kind: "refused", reason: "render_in_progress", httpStatus: 409 }],
    ["a lost permission", { kind: "refused", reason: "forbidden", httpStatus: 403 }],
  ])("L4 a version whose job could not start, and a video that is gone, close the editor too: %s", async (_label, outcome) => {
    const element = standIn();
    openWith(element);
    press(cutTwo(element).tree, EDITOR_WORDS.save);
    answers[0](outcome);
    await settle();
    expect([onClose.mock.calls.length, makeVersion.mock.calls.length]).toEqual([1, 1]);
  });

  it("L5 the daily limit keeps the editor open with its card, and a failed call with Try again, which sends the same body", async () => {
    clocks.push(jest.spyOn(Date, "now").mockReturnValue(AT));
    const element = standIn();
    openWith(element);
    press(cutTwo(element).tree, EDITOR_WORDS.save);
    answers[0]({ kind: "version_limit", retryAfterMs: WAIT_MS });
    await settle();
    expect(state().make).toEqual({ kind: "limit", until: AT + WAIT_MS });
    expect(alertText(render().tree)).toEqual(versionLimitLines(AT + WAIT_MS, AT));
    // A wait that doesn't read names no time: E4's Failed card.
    press(render().tree, EDITOR_WORDS.save);
    answers[1]({ kind: "version_limit", retryAfterMs: null });
    await settle();
    expect(alertText(render().tree)).toEqual([VERSION_FAILED.title, VERSION_FAILED.body]);
    const failing: readonly RenderOutcome[] = [
      { kind: "offline" }, { kind: "rate_limited", retryAfterMs: 42_000 }, { kind: "refused", reason: "invalid", httpStatus: 400 },
      { kind: "refused", reason: "too_large", httpStatus: 413 }, { kind: "refused", reason: "off", httpStatus: 503 },
      { kind: "refused", reason: "unexpected", httpStatus: 500 }, { kind: "refused", reason: "not_retryable", httpStatus: 409 },
    ];
    for (const outcome of failing) {
      press(render().tree, VERSION_FAILED.tryAgain);
      answers[answers.length - 1](outcome);
      await settle();
      expect(alertText(render().tree)).toEqual([VERSION_FAILED.title, VERSION_FAILED.body]);
    }
    // Each Try again sent the very body the Failed card holds, the second Save's, and none closed the editor.
    const bodies = makeVersion.mock.calls.map(([, , body]) => body);
    expect(bodies).toHaveLength(9);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies.slice(2).every((body) => body === bodies[1])).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("L6 Go back to the original posts the whole original as one span, held to the cap", () => {
    const shown = openWith(standIn(), { ...PROPS, maxDurationSeconds: 600 });
    press(shown.tree, EDITOR_WORDS.goBack);
    expect(makeVersion.mock.calls).toEqual([[ASSET_ID, LESSON_ID, { kept: [{ startMs: 0, endMs: 600_000 }] }]]);
    expect(makeVersion.mock.calls[0][2]).toEqual(wholeBody(ORIGINAL_MS, 600));
  });

  it("L7 a second press while a call is out sends nothing, and an answer after the editor has closed changes nothing", async () => {
    const element = standIn();
    openWith(element);
    const shown = cutTwo(element);
    press(shown.tree, EDITOR_WORDS.save);
    press(shown.tree, EDITOR_WORDS.save);
    press(render().tree, EDITOR_WORDS.goBack);
    expect(makeVersion).toHaveBeenCalledTimes(1);
    // The editor goes (the open effect's cleanup); its answer then closes nothing and draws nothing.
    (shown.effects[OPEN].effect() as () => void)();
    const before = state();
    answers[0]({ kind: "started" });
    await settle();
    expect([onClose.mock.calls.length, state()]).toEqual([0, before]);
    mount();
    openWith(element);
    const again = cutTwo(element);
    press(again.tree, EDITOR_WORDS.save);
    (again.effects[OPEN].effect() as () => void)();
    answers[1]({ kind: "version_limit", retryAfterMs: WAIT_MS });
    await settle();
    expect(state().make.kind).toBe("sending");
  });

  it("L8 a signed-out answer hands the preview signedOut", async () => {
    const element = standIn();
    openWith(element);
    const cut = cutTwo(element);
    press(cut.tree, EDITOR_WORDS.save);
    mockDispatch({ type: "playEdit" });
    expect(state().playing).toBe(true);
    // The video stops before the player's card shows, and the edit's play ends with it.
    const seenAtPause: boolean[] = [];
    element.pause.mockImplementation(() => { seenAtPause.push(state().signedOut); });
    answers[0]({ kind: "refused", reason: "signed_out", httpStatus: 401 });
    await settle();
    expect(seenAtPause).toEqual([false]);
    expect([state().signedOut, state().playing, state().make]).toEqual([true, false, { kind: "idle" }]);
    expect(videoProps(render().tree).signedOut).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    // The video is only hidden under the card, so neither play button plays it: no sound runs under the card.
    const signedOut = render().tree;
    press(signedOut, EDITOR_WORDS.playOriginal);
    press(signedOut, EDITOR_WORDS.playEdit);
    expect([element.play.mock.calls.length, state().playing]).toEqual([0, false]);
    // With no video standing when the answer comes, the card shows all the same.
    mount();
    openWith(element);
    press(cutTwo(element).tree, EDITOR_WORDS.save);
    videoProps(render().tree).onHandle(null);
    answers[1]({ kind: "refused", reason: "signed_out", httpStatus: 401 });
    await settle();
    expect([state().signedOut, element.pause.mock.calls.length]).toEqual([true, 1]);
  });

  it("L16 with nothing kept, Save new version is off with no handler, and a press from an older tree sends nothing", () => {
    const element = standIn();
    openWith(element);
    // Cut 2 made: Save is on in this tree, which a step from an old tree may still press (decision 7).
    const older = cutTwo(element).tree;
    expect(propsOf(buttonOf(older, EDITOR_WORDS.save))["aria-disabled"]).toBeUndefined();
    element.currentTime = 4;
    pressMark(render().tree, EDITOR_WORDS.markStart);
    element.currentTime = 751;
    pressMark(render().tree, EDITOR_WORDS.markEnd);
    press(render().tree, EDITOR_WORDS.cutThisPart);
    expect(keptOf(editNow())).toEqual([]);
    // Before the save mock the off button kept its handler and was pressed here; off by aria-disabled now, it has none.
    const save = buttonOf(render().tree, EDITOR_WORDS.save);
    expect([propsOf(save)["aria-disabled"], propsOf(save).onClick]).toEqual([true, undefined]);
    // The shell sends nothing either: its handler reads the newest edit, which keeps nothing.
    press(older, EDITOR_WORDS.save);
    expect([makeVersion.mock.calls, state().make]).toEqual([[], { kind: "idle" }]);
    // An original whose length doesn't read keeps nothing either, so Go back sends nothing.
    mount();
    press(openWith(element, PROPS, { originalMs: 0, kept: null }).tree, EDITOR_WORDS.goBack);
    expect(makeVersion).not.toHaveBeenCalled();
  });
});

describe("cutting and playing", () => {
  it("L9 Mark start and Mark end read the standing video's time, and do nothing without one", () => {
    const shown = openWith(null);
    pressMark(shown.tree, EDITOR_WORDS.markStart);
    pressMark(shown.tree, EDITOR_WORDS.markEnd);
    expect(mockHooks.dispatched.filter((action) => action.type === "marked")).toEqual([]);
    const element = standIn(12.5);
    videoProps(shown.tree).onHandle({ media: () => element });
    pressMark(render().tree, EDITOR_WORDS.markStart);
    element.currentTime = 20;
    pressMark(render().tree, EDITOR_WORDS.markEnd);
    expect([editNow().startMark, editNow().endMark]).toEqual([12.5, 20]);
    expect(mockHooks.dispatched.filter((action) => action.type === "marked")).toHaveLength(2);
  });

  it("L10 Trim moves the video to the new point and pauses an edit that is playing", () => {
    // The sliders did this until the save mock's S3; the typed times do it here, the handles and the nudges in
    // lesson-video-editor-trim.test.ts.
    const element = standIn(100);
    const shown = openWith(element);
    press(shown.tree, EDITOR_WORDS.playEdit);
    typeTime(EDITOR_WORDS.startAt, "0:30");
    expect([editNow().trimStart, element.currentTime, element.pause.mock.calls.length, state().playing]).toEqual([30, 30, 1, false]);
    typeTime(EDITOR_WORDS.endAt, "11:40");
    expect([editNow().trimEnd, element.currentTime, element.pause.mock.calls.length]).toEqual([700, 700, 1]);
    // A move that changes nothing does nothing: the edit plays on, and the video stays where it is.
    press(render().tree, EDITOR_WORDS.playEdit);
    element.currentTime = 650;
    const sent = mockHooks.dispatched.length;
    typeTime(EDITOR_WORDS.endAt, "11:40");
    expect([element.currentTime, element.pause.mock.calls.length, state().playing, mockHooks.dispatched.length]).toEqual([650, 1, true, sent]);
    // Held to the end, the start moves the video to where it was held.
    typeTime(EDITOR_WORDS.startAt, "12:41");
    expect([editNow().trimStart, element.currentTime]).toEqual([699.5, 699.5]);
  });

  it("L21 the end handle dragged back to the timeline's end keeps a whole video whole, whatever its length", () => {
    // The end slider did this until the save mock's S3, its top held to its 0.1 s steps. The handle reads the far right
    // as the exact end, even where the end's tenth rounds down: 761.234 s shows 12:41.2.
    openWith(standIn(), PROPS, { originalMs: 761_234, kept: null });
    drag(EDITOR_WORDS.endAt, 500);
    expect(editNow().trimEnd).toBe(380.6);
    drag(EDITOR_WORDS.endAt, 1000);
    const after = render();
    expect([editNow().trimEnd, after.effects[LEAVE_BOX].deps, after.effects[HOLD].deps]).toEqual([761.234, [false], [null]]);
  });

  it("L11 Play the edit starts the engine on the edit's kept parts with the window's timers, and Play the original stops it and plays the video on", async () => {
    const element = standIn();
    const shown = openWith(element);
    expect(shown.effects[PLAY].deps).toEqual([false]);
    expect(shown.effects[PLAY].effect()).toBeUndefined();
    press(shown.tree, EDITOR_WORDS.playEdit);
    const playing = render();
    expect([state().playing, playing.effects[PLAY].deps]).toEqual([true, [true]]);
    // While it plays, Play the edit is off.
    expect(propsOf(buttonOf(playing.tree, EDITOR_WORDS.playEdit)).disabled).toBe(true);
    const { page, stop } = onPage((stand) => ({ page: stand, stop: playing.effects[PLAY].effect() }));
    const input = lastInput(playEdit);
    expect(input).toEqual({ media: expect.any(Function), kept: keptOf(editNow(), pausesCut(editNow())), setTimer: page.win.setTimeout, clearTimer: page.win.clearTimeout, onDone: expect.any(Function) });
    expect((input.media as () => unknown)()).toBe(element);
    expect(stop).toBe((playEdit as jest.Mock).mock.results[0].value);
    // A mark keeps the engine: its deps are the play alone.
    element.currentTime = 300;
    pressMark(playing.tree, EDITOR_WORDS.markStart);
    expect(rerunsFor(playing.effects[PLAY].deps, render().effects[PLAY].deps)).toBe(false);
    // Play the original ends the play, so React stops the engine, and plays the video on from where it stands.
    press(render().tree, EDITOR_WORDS.playOriginal);
    const original = render();
    expect([state().playing, element.play.mock.calls.length, rerunsFor(playing.effects[PLAY].deps, original.effects[PLAY].deps)]).toEqual([false, 1, true]);
    // A play the browser refuses is swallowed.
    element.play.mockImplementationOnce(() => Promise.reject(new Error("NotAllowedError")));
    press(original.tree, EDITOR_WORDS.playOriginal);
    await settle();
    // The engine's end ends the play too.
    press(render().tree, EDITOR_WORDS.playEdit);
    (input.onDone as () => void)();
    expect(state().playing).toBe(false);
  });

  it("L12 each effect calls its helper with the right arguments and exact deps", () => {
    const element = standIn(42);
    const shown = openWith(element);
    expect(shown.effects.map(({ deps }) => deps)).toEqual([[], [], [false], [false], [], [null]]);
    const { page, cleanup } = onPage((stand) => ({ page: stand, cleanup: shown.effects[POLL].effect() as () => void }));
    // The poll runs on the window's own setInterval and clearInterval, four times a second.
    expect(page.win.setInterval.mock.calls).toEqual([[expect.any(Function), 250]]);
    (page.win.setInterval.mock.calls[0][0] as () => void)();
    expect(mockHooks.dispatched[mockHooks.dispatched.length - 1]).toEqual({ type: "polled", time: 42, paused: true });
    expect(state().position).toBe(42);
    // The frame's playhead and its text alternative stand where the video does.
    const timeline = one(elementsOf(render().tree).filter((element) => propsOf(element).role === "img"));
    expect(propsOf(timeline)["aria-label"]).toBe(editorFrame(editNow(), [], 42).label);
    cleanup();
    expect(page.win.clearInterval.mock.calls).toEqual([[31]]);
    // Escape listens on the document, with the editor's own question flag.
    const doc = onPage((stand) => {
      shown.effects[ESCAPE].effect();
      return stand.doc;
    });
    expect(lastInput(closeOnEscape)).toEqual({ doc, asking: { current: false }, onClose: expect.any(Function) });
  });

  it("L15 closing the editor while the edit plays (unmount) runs playEdit's stop and the poll's clearInterval", () => {
    const shown = openWith(standIn());
    press(shown.tree, EDITOR_WORDS.playEdit);
    const playing = render();
    const { page, cleanups } = onPage((stand) => ({ page: stand, cleanups: [playing.effects[POLL].effect(), playing.effects[PLAY].effect()] as (() => void)[] }));
    const stop = (playEdit as jest.Mock).mock.results[0].value as jest.Mock;
    expect([stop.mock.calls.length, page.win.clearInterval.mock.calls.length]).toEqual([0, 0]);
    cleanups.forEach((cleanup) => cleanup());
    expect([stop.mock.calls.length, page.win.clearInterval.mock.calls]).toEqual([1, [[31]]]);
  });

  it("L20 Bring back takes out the live version's cut and Undo a new one, each by its row's id, and each stops an edit that is playing", () => {
    const element = standIn();
    openWith(element);
    const cut = cutTwo(element);
    const before = editNow();
    expect(before.cuts.map(({ earlier }) => earlier)).toEqual([true, false]);
    press(cut.tree, EDITOR_WORDS.playEdit);
    press(render().tree, EDITOR_WORDS.bringBack);
    const brought = editNow();
    expect([brought, state().playing, element.pause.mock.calls.length]).toEqual([bringBack(before, before.cuts[0].id), false, 1]);
    // With no video standing (the preview between two players), Undo still ends the play, with nothing to pause.
    videoProps(render().tree).onHandle(null);
    press(render().tree, EDITOR_WORDS.playEdit);
    press(render().tree, EDITOR_WORDS.undo);
    expect([editNow(), editNow().cuts, state().playing, element.pause.mock.calls.length]).toEqual([undoCut(brought, before.cuts[1].id), [], false, 1]);
  });
});

describe("Close, Escape, the leave box and the session hold", () => {
  it("L17 Close and Escape ask before dropping changed cuts, with the caption editor's words, one question at a time", async () => {
    const element = standIn();
    const opened = openWith(element);
    press(opened.tree, EDITOR_WORDS.close);
    await settle();
    expect([onClose.mock.calls.length, (askConfirm as jest.Mock).mock.calls.length]).toEqual([1, 0]);
    // A mark alone changes no cut.
    element.currentTime = 30;
    pressMark(render().tree, EDITOR_WORDS.markStart);
    onPage(() => render().effects[ESCAPE].effect());
    const escape = lastInput(closeOnEscape) as { readonly asking: { current: boolean }; readonly onClose: () => void };
    escape.onClose();
    await settle();
    expect([onClose.mock.calls.length, (askConfirm as jest.Mock).mock.calls.length]).toEqual([2, 0]);
    // With a cut made, both ask, and only Leave closes.
    const cut = cutTwo(element);
    press(cut.tree, EDITOR_WORDS.close);
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls, onClose.mock.calls.length]).toEqual([[ASKED], 2]);
    let answer: (ok: boolean) => void = () => undefined;
    (askConfirm as jest.Mock).mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    escape.onClose();
    expect(escape.asking.current).toBe(true);
    press(render().tree, EDITOR_WORDS.close);
    escape.onClose();
    await settle();
    expect(askConfirm).toHaveBeenCalledTimes(2);
    answer(true);
    await settle();
    expect([escape.asking.current, onClose.mock.calls.length]).toEqual([false, 3]);
    // Once the editor has gone, Leave closes nothing.
    (cut.effects[OPEN].effect() as () => void)();
    (askConfirm as jest.Mock).mockImplementation(() => Promise.resolve(true));
    press(render().tree, EDITOR_WORDS.close);
    await settle();
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("L22 Close and Escape wait while a version call is out, so its answer never meets an open question (review S1, R4)", async () => {
    const element = standIn();
    openWith(element);
    press(cutTwo(element).tree, EDITOR_WORDS.save);
    onPage(() => render().effects[ESCAPE].effect());
    const escape = lastInput(closeOnEscape) as { readonly asking: { current: boolean }; readonly onClose: () => void };
    press(render().tree, EDITOR_WORDS.close);
    escape.onClose();
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls.length, escape.asking.current, onClose.mock.calls.length]).toEqual([0, false, 0]);
    // The version starts: the editor closes once, and no question is left over the wizard.
    answers[0]({ kind: "started" });
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls.length, onClose.mock.calls.length]).toEqual([0, 1]);
    // A call that fails keeps the editor open, and Close asks again once its answer is in.
    mount();
    openWith(element);
    press(cutTwo(element).tree, EDITOR_WORDS.save);
    press(render().tree, EDITOR_WORDS.close);
    await settle();
    expect((askConfirm as jest.Mock).mock.calls.length).toBe(0);
    answers[1]({ kind: "offline" });
    await settle();
    press(render().tree, EDITOR_WORDS.close);
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
    // Go back to the original sends with no cut changed: Close waits for that call too, and its start closes.
    mount();
    openWith(element);
    press(render().tree, EDITOR_WORDS.goBack);
    press(render().tree, EDITOR_WORDS.close);
    await settle();
    expect(onClose.mock.calls.length).toBe(1);
    answers[2]({ kind: "started" });
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls.length, onClose.mock.calls.length]).toEqual([1, 2]);
  });

  it("L18 the browser's own leave box and the session hold are on only while the cuts differ", () => {
    const element = standIn();
    const opened = openWith(element);
    expect([opened.effects[LEAVE_BOX].deps, opened.effects[HOLD].deps]).toEqual([[false], [null]]);
    expect([opened.effects[LEAVE_BOX].effect(), opened.effects[HOLD].effect(), sessionHoldLimit()]).toEqual([undefined, undefined, null]);
    expect(warnWhile).not.toHaveBeenCalled();
    const cut = cutTwo(element);
    expect([cut.effects[LEAVE_BOX].deps, cut.effects[HOLD].deps]).toEqual([[true], [PAUSED_HOLD_MS]]);
    expect(rerunsFor(opened.effects[LEAVE_BOX].deps, cut.effects[LEAVE_BOX].deps)).toBe(true);
    const stop = cut.effects[LEAVE_BOX].effect();
    expect((warnWhile as jest.Mock).mock.calls).toEqual([[LEAVE_TARGET]]);
    expect(stop).toBe((warnWhile as jest.Mock).mock.results[0].value);
    const release = cut.effects[HOLD].effect() as () => void;
    expect(sessionHoldLimit()).toBe(PAUSED_HOLD_MS);
    release();
    expect(sessionHoldLimit()).toBeNull();
    // Undo puts the cuts back as they were: both go off.
    press(cut.tree, EDITOR_WORDS.undo);
    const undone = render();
    expect([undone.effects[LEAVE_BOX].deps, undone.effects[HOLD].deps]).toEqual([[false], [null]]);
    // Cutting everything is a change too.
    element.currentTime = 4;
    pressMark(undone.tree, EDITOR_WORDS.markStart);
    element.currentTime = 751;
    pressMark(render().tree, EDITOR_WORDS.markEnd);
    press(render().tree, EDITOR_WORDS.cutThisPart);
    expect(render().effects[LEAVE_BOX].deps).toEqual([true]);
  });
});

describe("the file", () => {
  it("L14 is a Client Component, and names no player module but the preview", () => {
    expect(readFileSync(SHELL, "utf8").split("\n")[0]).toBe('"use client";');
    const references = moduleReferences(parsePage(SHELL));
    expect(references.filter((specifier) => specifier.startsWith("@/lib/player") || /hls/.test(specifier))).toEqual([]);
    expect(references.filter((specifier) => specifier.startsWith("@/components/lesson/"))).toEqual(["@/components/lesson/uploaded-video/editor-video"]);
    // No provider hook: the wizard hands makeVersion down, so a node test drives the editor.
    expect(readFileSync(SHELL, "utf8")).not.toMatch(/useUploads|useStore/);
  });

  it("L19 the handle gives the editor no src: its element is a Pick of what the editor uses", () => {
    const handle: EditorVideoHandle = { media: () => null };
    // @ts-expect-error On the iPhone's own HLS path the element's src is the bearer playlist link.
    expect(handle.media()?.src).toBeUndefined();
    // @ts-expect-error currentSrc is the same link.
    expect(handle.media()?.currentSrc).toBeUndefined();
  });
});
