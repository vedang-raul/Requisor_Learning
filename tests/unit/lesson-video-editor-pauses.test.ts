// The lesson video editor's shell on a version made with the editor's state (plan task PTd-1): it
// reopens with its pauses as pauses, not as section cuts, and every use of the kept parts takes the
// pauses cut: the frame, Play the edit, Save new version's body and the changed-or-not check
// behind Close, the leave box and the session hold. Save new version sends the editor's state
// beside the kept parts. PTd-2 adds its own cases to this file. Jest has no DOM, so the setup is
// copied from tests/unit/lesson-video-editor.test.ts, near the 800-line limit, as E2f did for a full
// file: the stand-in hooks (Hooks, freshHooks, mockHooks, mockDispatch and the react mock's
// useReducer, useRef and useEffect); the stand-ins for the editing preview, the play engine, the
// question, the leave box, the leave target and Escape; the effect places OPEN, PLAY, LEAVE_BOX and
// HOLD; ASSET_ID, LESSON_ID, LEAVE, ASKED, LEAVE_TARGET, answers, makeVersion, onClose and PROPS; the
// types AskedEffect, Slot, State, Action, Reducer, Props, Rendered, VideoProps (its onSession here
// taking a Session), StandIn and Page; and the helpers mount, render, state, editNow, propsOf,
// elementsOf, textIn, one, buttonOf, press, trimStart (slide until S3), videoOf, videoProps, alertText, standIn, onPage,
// settle, lastInput and openWith, which here opens from a session that carries its stored state.
// New here: the Session type, session, frameShown, the views' editorView and
// PTa's pausesCut and storedStateOf, each watched as a jest.fn around the real one, and a fetch that
// rejects, so a test sees that no audio is read. Every expected value comes from the real modules.
// PTd-2 adds the react stand-in's useState (kept by call order, as the refs are), PTc's
// requestEditorAudio and loudnessOfM4a as jest.fns whose answers never come, so a reading stays out,
// pausesView watched around the real one, and the cases where the Pauses group meets no answer:
// before the first session, a reopened version ticked again, Make held, Make while a reopened version
// reads, and the view's cache. The cases where an answer lands are in
// lesson-video-editor-reading.test.ts, which would take this file past 800 lines.
import * as React from "react";
import { isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { CAP_SECONDS, E1_KEPT, E1_PIECES, E1_STATE, LESSON_TITLE, LIVE_KEPT, ORIGINAL_MS, PAUSES, PAUSES_MS } from "./video/fixtures/editor-frames";
import { browserLeaveTarget } from "@/components/layout/uploads-provider";
import { EditorVideo, type EditorVideoHandle } from "@/components/lesson/uploaded-video/editor-video";
import { LessonVideoEditor, type LessonVideoEditorProps } from "@/components/tutor/lesson-video-editor";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { leaveQuestion } from "@/lib/captions/caption-editor-words";
import type { KeptSpan } from "@/lib/media/clips";
import { editBody, wholeBody } from "@/lib/media/edit-request";
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import type { RenderOutcome } from "@/lib/media/render-request";
import { PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { sessionHoldLimit } from "@/lib/session/session-holds";
import { warnWhile } from "@/lib/uploads/leave-warning";
import { VERSION_FAILED } from "@/lib/uploads/version-words";
import { keptOf, OFF_PAUSES, openEdit, type Edit, type EditSource } from "@/lib/video/edit-cuts";
import { pausesCut, pausesView, storedStateOf } from "@/lib/video/edit-pauses";
import { requestEditorAudio } from "@/lib/video/editor-audio";
import { editorFrame, type EditorFrame } from "@/lib/video/editor-frame";
import type { ShellAction, ShellState } from "@/lib/video/editor-shell";
import { DOT, EDITOR_WORDS } from "@/lib/video/editor-words";
import { playEdit } from "@/lib/video/play-edit";
import type { Span } from "@/lib/video/video-editing";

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
// Watched, each around the real one: what the views are handed, how often the shell works out the
// pauses cut, and the state it stores.
jest.mock("@/components/tutor/lesson-video-editor-views", () => {
  const actual = jest.requireActual<typeof import("@/components/tutor/lesson-video-editor-views")>("@/components/tutor/lesson-video-editor-views");
  return { ...actual, editorView: jest.fn(actual.editorView) };
});
jest.mock("@/lib/video/edit-pauses", () => {
  const actual = jest.requireActual<typeof import("@/lib/video/edit-pauses")>("@/lib/video/edit-pauses");
  return { ...actual, pausesCut: jest.fn(actual.pausesCut), storedStateOf: jest.fn(actual.storedStateOf), pausesView: jest.fn(actual.pausesView) };
});
// PTc's two calls, whose answers never come here (beforeEach), so a reading the shell starts stays out.
jest.mock("@/lib/video/editor-audio", () => {
  const actual = jest.requireActual<typeof import("@/lib/video/editor-audio")>("@/lib/video/editor-audio");
  return { ...actual, requestEditorAudio: jest.fn() };
});
jest.mock("@/lib/video/audio-envelope", () => {
  const actual = jest.requireActual<typeof import("@/lib/video/audio-envelope")>("@/lib/video/audio-envelope");
  return { ...actual, loudnessOfM4a: jest.fn() };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const LESSON_ID = "lesson-1";
// The caption editor's question before leaving, without its sentence, which names captions.
const LEAVE = leaveQuestion(1, "");
const ASKED = ["", { title: LEAVE.title, confirmLabel: LEAVE.confirm, cancelLabel: LEAVE.cancel, danger: true }];
const LEAVE_TARGET = { addEventListener: jest.fn(), removeEventListener: jest.fn() };

// The shell's effects this file runs, by their places in the order it asks for them; the session hold's is useSessionHold's own.
const OPEN = 0;
const PLAY = 2;
const LEAVE_BOX = 3;
const HOLD = 5;

let answers: ((outcome: RenderOutcome) => void)[] = [];
const makeVersion = jest.fn((_assetId: string, _lessonId: string, _body: unknown) => new Promise<RenderOutcome>((resolve) => { answers.push(resolve); }));
const onClose = jest.fn();
const PROPS: LessonVideoEditorProps = { assetId: ASSET_ID, lessonId: LESSON_ID, title: LESSON_TITLE, maxDurationSeconds: CAP_SECONDS, makeVersion, onClose };

type Props = Readonly<Record<string, unknown>>;
type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
/** What the preview hands the editor from a session: what an edit opens from, and the version's stored state. */
type Session = EditSource & { readonly editor: EditorState | null };
type VideoProps = {
  readonly assetId: string; readonly title: string; readonly signedOut: boolean; readonly onSession: (source: Session) => void;
  readonly onHandle: (handle: EditorVideoHandle | null) => void; readonly onGone: () => void;
};
type StandIn = { currentTime: number; paused: boolean; ended: boolean; seeking: boolean; readyState: number; play: jest.Mock; pause: jest.Mock };

/** A session on the original of the approved frames, with these kept parts and this stored state. */
const session = (kept: readonly KeptSpan[] | null, editor: EditorState | null): Session => ({ originalMs: ORIGINAL_MS, kept, editor });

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
const buttonOf = (tree: ReactElement, name: string): ReactElement =>
  one(elementsOf(tree).filter((element) => element.type === "button" && textIn(element) === name));
/** Presses the button the tree draws with this text: Save new version is the save bar's button, the one with its name. */
const press = (tree: ReactElement, name: string): void => (propsOf(buttonOf(tree, name)).onClick as () => void)();
/**
 * The trim's start moved to a time on a fresh render, as a dragged handle moves it: the save mock's S3 took the sliders
 * away, and with them this file's slide, which moved the start slider the same way.
 */
const trimStart = (seconds: number): void => {
  render();
  shown().onTrim.move("start", seconds);
};
const videoOf = (tree: ReactElement): ReactElement => one(elementsOf(tree).filter((element) => element.type === EditorVideo));
const videoProps = (tree: ReactElement): VideoProps => propsOf(videoOf(tree)) as unknown as VideoProps;
const alertText = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).filter((element) => propsOf(element).role === "alert").flatMap((alert) => elementsOf(alert).filter((element) => element.type === "p").map(textIn));
const standIn = (currentTime = 0): StandIn => ({
  currentTime, paused: true, ended: false, seeking: false, readyState: 4, play: jest.fn(() => Promise.resolve()), pause: jest.fn(),
});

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

/** The editor mounted and opened on the session, its preview's handle giving the element: the render after both. */
function openWith(element: StandIn | null, source: Session): Rendered {
  const first = render();
  first.effects[OPEN].effect();
  videoProps(first.tree).onSession(source);
  videoProps(first.tree).onHandle({ media: () => element });
  return render();
}

/** The frame the views were handed at the newest render. */
function frameShown(): EditorFrame {
  const { frame } = lastInput(editorView) as unknown as EditorViewProps;
  if (frame === null) throw new Error("no frame yet");
  return frame;
}
/** What the views were handed at the newest render, its handlers included: every handler starts from the newest edit. */
const shown = (): EditorViewProps => lastInput(editorView) as unknown as EditorViewProps;
/** The shell's second useState: the failure line, whose setter records each line. */
const FAILED_LINE = 1;

let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  (askConfirm as jest.Mock).mockImplementation(() => Promise.resolve(false));
  (browserLeaveTarget as jest.Mock).mockReturnValue(LEAVE_TARGET);
  answers = [];
  mount();
  // The shell never calls fetch itself: it hands it to PTc's calls, which never answer here.
  fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
  jest.mocked(requestEditorAudio).mockImplementation(() => new Promise(() => undefined));
});

// Only this file's own spy is put back: restoring every mock would empty the module stand-ins' implementations.
afterEach(() => fetchSpy.mockRestore());

describe("reopening a version", () => {
  it("PS1 a version with a stored state reopens with its pauses", () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    const edit = editNow();
    expect(edit.cuts.map(({ start, end, earlier }) => [start, end, earlier])).toEqual([[192, 245, true]]);
    expect(edit.pauses).toEqual({ on: true, level: 10, found: PAUSES });
    const frame = frameShown();
    expect(frame.lengthLine).toBe(`New version runs 10:02 of the original 12:41${DOT}14 pauses cut${DOT}1 section cut`);
    expect(frame.pieces).toEqual(E1_PIECES.filter(({ kind }) => kind !== "selected"));
    expect([frame.canMake, frame.canGoBack]).toEqual([false, true]);
    // No audio is read: PTc's request, a jest.fn here (PTd-2), is never made, and no fetch either.
    expect([fetchSpy.mock.calls, jest.mocked(requestEditorAudio).mock.calls]).toEqual([[], []]);
  });

  it("PS2 no state, or one that does not rebuild the parts, opens by today's rule", () => {
    openWith(standIn(), session(E1_KEPT, null));
    expect(editNow()).toEqual(openEdit(session(E1_KEPT, null), CAP_SECONDS));
    expect([editNow().cuts.length, editNow().pauses, editNow().capSeconds]).toEqual([15, OFF_PAUSES, 1800]);
    // Frame E1's state on the live version before frame E2: its pauses would cut parts that version keeps.
    mount();
    openWith(standIn(), session(LIVE_KEPT, E1_STATE));
    expect(editNow()).toEqual(openEdit(session(LIVE_KEPT, null), CAP_SECONDS));
    expect([editNow().cuts.map(({ start, end }) => [start, end]), editNow().pauses]).toEqual([[[192, 245]], OFF_PAUSES]);
  });
});

describe("making the new version", () => {
  it("PS10 Make sends the kept parts with the editor's state; Go back the whole video alone", async () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    trimStart(10);
    const edit = editNow();
    expect([edit.trimStart, pausesCut(edit).length]).toEqual([10, 14]);
    press(render().tree, EDITOR_WORDS.save);
    const sent = makeVersion.mock.calls[0][2] as { readonly kept: readonly KeptSpan[]; readonly editor: EditorState };
    const expected = { ...editBody(keptOf(edit, pausesCut(edit)), ORIGINAL_MS, CAP_SECONDS), editor: storedStateOf(edit) };
    expect(makeVersion.mock.calls).toEqual([[ASSET_ID, LESSON_ID, expected]]);
    // The 14 pauses as found, in whole milliseconds, in a state PTb's server takes as it is rather than dropping it unseen.
    expect(sent.editor.pauses).toEqual({ on: true, level: 10, spans: PAUSES_MS });
    expect(readEditorState(sent.editor)).toStrictEqual(sent.editor);
    // E4's Failed card, as L5 builds it (the day's limit with a wait that doesn't read): Try again sends that very body.
    answers[0]({ kind: "version_limit", retryAfterMs: null });
    await settle();
    expect(alertText(render().tree)).toEqual([VERSION_FAILED.title, VERSION_FAILED.body]);
    press(render().tree, VERSION_FAILED.tryAgain);
    expect(makeVersion.mock.calls[1][2]).toBe(sent);
    answers[1]({ kind: "offline" });
    await settle();
    press(render().tree, EDITOR_WORDS.goBack);
    const back = makeVersion.mock.calls[2][2];
    expect([back, Object.keys(back as object)]).toEqual([wholeBody(ORIGINAL_MS, CAP_SECONDS), ["kept"]]);
  });

  it("PS11 with no state to store, the body is the kept parts alone", () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    trimStart(10);
    const edit = editNow();
    jest.mocked(storedStateOf).mockReturnValueOnce(null);
    press(render().tree, EDITOR_WORDS.save);
    // Asked of the very edit sent, it answered null, as past 1,000 spans: editBody's own body, with no editor key.
    expect(jest.mocked(storedStateOf).mock.calls.map(([asked]) => asked === edit)).toEqual([true]);
    const body = makeVersion.mock.calls[0][2];
    expect([Object.keys(body as object), body]).toEqual([["kept"], editBody(keptOf(edit, pausesCut(edit)), ORIGINAL_MS, CAP_SECONDS)]);
  });

  it("PS17 Make waits for the first reading", () => {
    openWith(standIn(), session(LIVE_KEPT, null));
    // A trim first, so Make would be on.
    trimStart(10);
    shown().onPausesOn(true);
    render();
    expect([frameShown().makeHeld, frameShown().canMake, jest.mocked(requestEditorAudio).mock.calls.length]).toEqual([true, false, 1]);
    // Make is off, and its handler sends nothing either while it waits (O1).
    shown().onMake();
    expect(makeVersion).not.toHaveBeenCalled();
    shown().onPausesOn(false);
    render();
    expect([frameShown().makeHeld, frameShown().canMake]).toEqual([false, true]);
    shown().onMake();
    const edit = editNow();
    const body = makeVersion.mock.calls[0][2] as { readonly kept: readonly KeptSpan[]; readonly editor: EditorState };
    expect([body.kept, body.editor.pauses]).toEqual([editBody(keptOf(edit, pausesCut(edit)), ORIGINAL_MS, CAP_SECONDS)?.kept, { on: false, level: 10, spans: [] }]);
  });

  it("PS18 a version made while a reopened version reads stores the shown level", () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    trimStart(10);
    shown().onPauseLevel(12);
    render();
    // The stored pauses stay cut while the new level is read, so nothing holds Make (PT-f).
    expect([editNow().pauses.level, jest.mocked(requestEditorAudio).mock.calls.length, frameShown().makeHeld]).toEqual([12, 1, false]);
    shown().onMake();
    const edit = editNow();
    const body = makeVersion.mock.calls[0][2] as { readonly kept: readonly KeptSpan[]; readonly editor: EditorState };
    // The level the shown pauses were found at, with those pauses, and the very parts shown (O8).
    expect(body.editor.pauses).toEqual({ on: true, level: 10, spans: PAUSES_MS });
    expect(body.kept).toEqual(editBody(keptOf(edit, pausesCut(edit)), ORIGINAL_MS, CAP_SECONDS)?.kept);
    expect(readEditorState(body.editor)).toStrictEqual(body.editor);
  });
});

describe("the Pauses group before any answer", () => {
  it("PS16 before the first session the group is off and nothing reads", () => {
    render();
    const before = shown();
    expect([before.frame, before.pauses, before.analysing, before.failedLine])
      .toEqual([null, { on: false, level: 10, line: null, note: null, candidates: 0, long: false }, false, null]);
    before.onPausesOn(true);
    before.onPauseLevel(5);
    expect([mockHooks.dispatched, jest.mocked(requestEditorAudio).mock.calls, mockHooks.states[FAILED_LINE].set.mock.calls]).toEqual([[], [], []]);
  });

  it("PS7d ticking a reopened version again reads nothing", () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    shown().onPausesOn(false);
    render();
    // Unticked, its pauses are kept but no longer cut.
    expect([editNow().pauses.on, editNow().pauses.found, frameShown().canMake]).toEqual([false, PAUSES, true]);
    shown().onPausesOn(true);
    render();
    expect([jest.mocked(requestEditorAudio).mock.calls, editNow().pauses.found, frameShown().canMake]).toEqual([[], PAUSES, false]);
  });
});

describe("the timeline and Play the edit", () => {
  it("PS12 the timeline and Play the edit use the pauses cut", () => {
    const shown = openWith(standIn(), session(E1_KEPT, E1_STATE));
    const edit = editNow();
    expect(pausesCut(edit)).toEqual(PAUSES);
    expect(frameShown()).toEqual(editorFrame(edit, pausesCut(edit), 0));
    press(shown.tree, EDITOR_WORDS.playEdit);
    const playing = render();
    onPage(() => playing.effects[PLAY].effect());
    const { kept } = lastInput(playEdit) as { readonly kept: readonly Span[] };
    expect(kept).toEqual(keptOf(edit, pausesCut(edit)));
    // 16 parts, and the gaps between them are the 14 pauses and Cut 1.
    const gaps = kept.slice(1).map((part, index) => ({ start: kept[index].end, end: part.start }));
    expect([kept.length, gaps]).toEqual([16, [...PAUSES.slice(0, 3), { start: 192, end: 245 }, ...PAUSES.slice(3)]]);
  });
});

describe("Close, the leave box and the session hold", () => {
  it("PC1 a reopened version with its stored pauses is unchanged", async () => {
    const opened = openWith(standIn(), session(E1_KEPT, E1_STATE));
    expect([editNow().cuts.length, editNow().pauses.on]).toEqual([1, true]);
    expect([opened.effects[LEAVE_BOX].deps, opened.effects[HOLD].deps]).toEqual([[false], [null]]);
    expect([opened.effects[LEAVE_BOX].effect(), opened.effects[HOLD].effect(), sessionHoldLimit()]).toEqual([undefined, undefined, null]);
    press(opened.tree, EDITOR_WORDS.close);
    await settle();
    expect([onClose.mock.calls.length, (askConfirm as jest.Mock).mock.calls.length, (warnWhile as jest.Mock).mock.calls.length]).toEqual([1, 0, 0]);
  });

  it("PC2 a trim on it is a change", async () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    expect(editNow().pauses.on).toBe(true);
    trimStart(10);
    const trimmed = render();
    expect([trimmed.effects[LEAVE_BOX].deps, trimmed.effects[HOLD].deps]).toEqual([[true], [PAUSED_HOLD_MS]]);
    trimmed.effects[LEAVE_BOX].effect();
    expect((warnWhile as jest.Mock).mock.calls).toEqual([[LEAVE_TARGET]]);
    const release = trimmed.effects[HOLD].effect() as () => void;
    expect(sessionHoldLimit()).toBe(PAUSED_HOLD_MS);
    release();
    press(trimmed.tree, EDITOR_WORDS.close);
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls, onClose.mock.calls.length]).toEqual([[ASKED], 0]);
  });
});

describe("the pauses cut", () => {
  it("PC3 the pauses are worked out once per edit", () => {
    const worked = (): number => jest.mocked(pausesCut).mock.calls.length;
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    expect(worked()).toBe(1);
    // A poll moves the playhead and keeps the edit: the render takes the pauses it has.
    mockDispatch({ type: "polled", time: 42, paused: true });
    render();
    expect([state().position, worked()]).toEqual([42, 1]);
    // A trim is a new edit: its pauses are worked out once, at the next render, and then kept.
    trimStart(10);
    render();
    const trimmed = worked();
    render();
    expect([trimmed, worked()]).toEqual([2, 2]);
  });

  it("PC4 the Pauses view is worked out once per edit", () => {
    const worked = (): number => jest.mocked(pausesView).mock.calls.length;
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    expect(worked()).toBe(1);
    // A poll moves the playhead and keeps the edit: the render takes the view it has.
    mockDispatch({ type: "polled", time: 42, paused: true });
    render();
    expect([state().position, worked()]).toEqual([42, 1]);
    // A pause step is a new edit: its view is worked out once, at the next render, and then kept.
    shown().onPauseLevel(12);
    render();
    render();
    expect([editNow().pauses.level, worked()]).toEqual([12, 2]);
  });
});
