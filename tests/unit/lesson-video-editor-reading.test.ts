// The lesson video editor's shell reading the copy's audio for the Pauses group (plan task PTd-2):
// ticking the box, or moving the slider while it is ticked with no audio held, reads the video's
// full-length copy once, in the tutor's browser, through PTc's requestEditorAudio and its chunked
// reader loudnessOfM4a, each a jest.fn here whose answers a test hands back by hand. The answer
// finds the pauses at the level the newest edit holds when it lands; a failure turns the box back
// off with its line, or keeps a reopened version's stored pauses cut at their level; Close stops
// the reading; and a step from an old tree keeps a newer answer. Jest has no DOM, so the setup is
// copied from tests/unit/lesson-video-editor-pauses.test.ts, which these cases would take past 800
// lines: the stand-in hooks (StateSlot, Hooks, freshHooks, mockHooks, mockDispatch and the react
// mock's useReducer, useRef, useState and useEffect); the stand-ins for the editing preview, the
// play engine, the question, the leave box, the leave target and Escape, the views' editorView
// watched around the real one, and PTc's two calls; the effect places OPEN and PLAY; ASSET_ID,
// LESSON_ID, answers, makeVersion, onClose and PROPS; the types AskedEffect, Slot, State, Action,
// Reducer, Props, Rendered, Session, VideoProps, StandIn and Page; and the helpers session, mount,
// render, state, editNow, propsOf, elementsOf, textIn, one, buttonOf, press, videoOf, videoProps,
// standIn, onPage, settle, lastInput, openWith, frameShown, shown and FAILED_LINE. New here:
// ANALYSING, deferred, the links AUDIO and AUDIO2, para-PTd's envelope ENV and ENVELOPE with what
// it finds at each level, the route's limit LIMIT_MS, asked, read, answer, setterOf, requests,
// readAt17 and serialized. Every pause list an edit holds is also compared with foundPauses(ENV,
// level), and every found line with pausesView, from the real modules.
import * as React from "react";
import { isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CAP_SECONDS, E1_KEPT, E1_STATE, LESSON_TITLE, LIVE_KEPT, ORIGINAL_MS, PAUSES } from "./video/fixtures/editor-frames";
import { EditorVideo, type EditorVideoHandle } from "@/components/lesson/uploaded-video/editor-video";
import { LessonVideoEditor, type LessonVideoEditorProps } from "@/components/tutor/lesson-video-editor";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import type { KeptSpan } from "@/lib/media/clips";
import { editBody } from "@/lib/media/edit-request";
import type { EditorState } from "@/lib/media/editor-state";
import type { RenderOutcome } from "@/lib/media/render-request";
import { loudnessOfM4a, type DecodeAt8k, type Envelope, type EnvelopeResult } from "@/lib/video/audio-envelope";
import { keptOf, type Edit, type EditSource } from "@/lib/video/edit-cuts";
import { foundPauses, pausesCut, pausesView, storedStateOf } from "@/lib/video/edit-pauses";
import { requestEditorAudio, type EditorAudio, type EditorAudioResult } from "@/lib/video/editor-audio";
import type { EditorFrame } from "@/lib/video/editor-frame";
import type { ShellAction, ShellState } from "@/lib/video/editor-shell";
import { DOT, EDITOR_WORDS, pausesFailedLine } from "@/lib/video/editor-words";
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
// Watched around the real one: what the views are handed.
jest.mock("@/components/tutor/lesson-video-editor-views", () => {
  const actual = jest.requireActual<typeof import("@/components/tutor/lesson-video-editor-views")>("@/components/tutor/lesson-video-editor-views");
  return { ...actual, editorView: jest.fn(actual.editorView) };
});
// PTc's two calls, whose answers a test hands back by hand (asked, read).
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
// The shell's effects this file runs, by their places in the order it asks for them.
const OPEN = 0;
const PLAY = 2;
// The shell's two useStates, by the order it asks for them: whether the audio is being read, and the failure line.
const ANALYSING = 0;
const FAILED_LINE = 1;

let answers: ((outcome: RenderOutcome) => void)[] = [];
const makeVersion = jest.fn((_assetId: string, _lessonId: string, _body: unknown) => new Promise<RenderOutcome>((resolve) => { answers.push(resolve); }));
const onClose = jest.fn();
const PROPS: LessonVideoEditorProps = { assetId: ASSET_ID, lessonId: LESSON_ID, title: LESSON_TITLE, maxDurationSeconds: CAP_SECONDS, makeVersion, onClose };

/** The audio route's limit on each request, the player's for its background requests: the acceptance value. */
const LIMIT_MS = 20_000;
/** The route's answers: short-lived links to the copy's M4A, which must go nowhere but PTc's reader. */
const AUDIO: EditorAudio = Object.freeze({ url: "https://audio.test/copy.m4a", expiresAt: "2026-12-09T12:00:00.000Z" });
const AUDIO2: EditorAudio = Object.freeze({ url: "https://audio.test/copy-renewed.m4a", expiresAt: "2026-12-09T12:05:00.000Z" });
const OK_AUDIO: EditorAudioResult = Object.freeze({ kind: "ok", audio: AUDIO });
/** para-PTd's envelope: 761 s at 20 values a second, all 1, quiet for 3 s from 50 s, 1 s from 300 s and 0.65 s from 600 s. */
const QUIET: ReadonlyArray<readonly [number, number]> = [[1000, 1059], [6000, 6019], [12000, 12012]];
const ENV = Float32Array.from({ length: 15_220 }, (_, index) => (QUIET.some(([from, to]) => index >= from && index <= to) ? 0 : 1));
const ENVELOPE: Envelope = Object.freeze({ values: ENV, step: 0.05 });
const READ: EnvelopeResult = Object.freeze({ kind: "ok", envelope: ENVELOPE });
/** What foundPauses finds in ENV at levels 0 to 9, 10 to 16 and 17 to 20 (para-PTd, computed from findPauses). */
const LEVEL_4: readonly Span[] = [{ start: 50.18, end: 52.82 }];
const LEVEL_10: readonly Span[] = [...LEVEL_4, { start: 300.18, end: 300.82 }];
const LEVEL_17: readonly Span[] = [...LEVEL_10, { start: 600.18, end: 600.47 }];
const LEVEL_10_MS: readonly KeptSpan[] = [{ startMs: 50180, endMs: 52820 }, { startMs: 300180, endMs: 300820 }];

type Props = Readonly<Record<string, unknown>>;
type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
/** What the preview hands the editor from a session: what an edit opens from, and the version's stored state. */
type Session = EditSource & { readonly editor: EditorState | null };
type VideoProps = {
  readonly assetId: string; readonly title: string; readonly signedOut: boolean; readonly onSession: (source: Session) => void;
  readonly onHandle: (handle: EditorVideoHandle | null) => void; readonly onGone: () => void;
};
type StandIn = { currentTime: number; paused: boolean; ended: boolean; seeking: boolean; readyState: number; play: jest.Mock; pause: jest.Mock };
type Page = {
  readonly win: { readonly setInterval: jest.Mock; readonly clearInterval: jest.Mock; readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock };
  readonly doc: { readonly nodeName: string };
};
type Deferred<T> = { readonly promise: Promise<T>; readonly resolve: (value: T) => void; readonly reject: (reason: unknown) => void };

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
const videoOf = (tree: ReactElement): ReactElement => one(elementsOf(tree).filter((element) => element.type === EditorVideo));
const videoProps = (tree: ReactElement): VideoProps => propsOf(videoOf(tree)) as unknown as VideoProps;
const standIn = (currentTime = 0): StandIn => ({
  currentTime, paused: true, ended: false, seeking: false, readyState: 4, play: jest.fn(() => Promise.resolve()), pause: jest.fn(),
});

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

/** A promise and the two calls that settle it, for an answer a test hands back by hand. */
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// Each request to the audio route and each run of the reader, in order, its answer still to come.
let asked: Deferred<EditorAudioResult>[] = [];
let read: Deferred<EnvelopeResult>[] = [];

/** The route answers the newest request and, given a result, the reader its newest run; then every promise ready runs. */
async function answer(audio: EditorAudioResult, envelope?: EnvelopeResult): Promise<void> {
  asked[asked.length - 1].resolve(audio);
  await settle();
  if (envelope === undefined) return;
  read[read.length - 1].resolve(envelope);
  await settle();
}
const refused = (status: number) => (): Promise<void> => answer({ kind: "refused", status });

/** A useState's setter, by its place in the order the shell asks for them. */
const setterOf = (at: number): jest.Mock => mockHooks.states[at].set;
/** The requests made to the audio route: the asset id, the signal, the fetch and the limit of each. */
const requests = () => jest.mocked(requestEditorAudio).mock.calls;

/** PS4's session: the live version opened, the box ticked and the slider moved to 17 while the audio is read, then the answer and a render. */
async function readAt17(element: StandIn = standIn()): Promise<void> {
  openWith(element, session(LIVE_KEPT, null));
  shown().onPausesOn(true);
  shown().onPauseLevel(17);
  await answer(OK_AUDIO, READ);
  render();
}

/** A value as text, each typed array as its size alone: what a test looks through for the audio link. */
const serialized = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) => (ArrayBuffer.isView(item) ? `${item.byteLength} bytes` : item)) ?? "";

let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  answers = [];
  asked = [];
  read = [];
  mount();
  // The shell never calls fetch itself: it hands the global's own, read as the reading starts, to PTc's calls.
  fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
  jest.mocked(requestEditorAudio).mockImplementation(() => {
    const later = deferred<EditorAudioResult>();
    asked.push(later);
    return later.promise;
  });
  jest.mocked(loudnessOfM4a).mockImplementation(() => {
    const later = deferred<EnvelopeResult>();
    read.push(later);
    return later.promise;
  });
});

// Only this file's own spy is put back: restoring every mock would empty the module stand-ins' implementations.
afterEach(() => fetchSpy.mockRestore());

describe("reading the copy's audio", () => {
  it("PS4 ticking the box reads the copy's audio once, and the slider meanwhile reads nothing more", async () => {
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    render();
    const [[assetId, signal, fetchFn, limit]] = requests();
    expect([requests().length, assetId, signal.aborted, fetchFn, limit]).toEqual([1, ASSET_ID, false, globalThis.fetch, LIMIT_MS]);
    expect([shown().analysing, shown().pauses]).toEqual([true, { on: true, level: 10, line: null, note: null, candidates: 0, long: false }]);
    // Nothing else changed, so Make is off with no hold (PTd-w ruling S1).
    expect([frameShown().makeHeld, frameShown().canMake]).toEqual([false, false]);
    shown().onPauseLevel(12);
    shown().onPauseLevel(17);
    render();
    expect([requests().length, editNow().pauses.level, editNow().pauses.found]).toEqual([1, 17, null]);
    asked[0].resolve(OK_AUDIO);
    await settle();
    const input = lastInput(loudnessOfM4a);
    expect([jest.mocked(loudnessOfM4a).mock.calls.length, Object.keys(input).sort(), input.fetchFn]).toEqual([1, ["audio", "decode", "fetchFn", "renew", "signal"], globalThis.fetch]);
    expect([input.audio === AUDIO, input.signal === signal]).toEqual([true, true]);
    read[0].resolve(READ);
    await settle();
    render();
    // Found at the level the edit holds when the answer lands.
    expect([editNow().pauses.found, editNow().pauses.found]).toEqual([LEVEL_17, foundPauses(ENV, 17)]);
    expect([shown().analysing, shown().pauses, frameShown().lengthLine, frameShown().canMake])
      .toEqual([false, pausesView(editNow()), `New version runs 11:30 of the original 12:41${DOT}3 pauses cut${DOT}1 section cut`, true]);
  });

  it("PS5 with the audio read, the slider finds again at once, with no fetch", async () => {
    await readAt17();
    const sets = setterOf(ANALYSING).mock.calls.length;
    shown().onPauseLevel(4);
    render();
    expect([editNow().pauses.found, editNow().pauses.found, shown().pauses]).toEqual([LEVEL_4, foundPauses(ENV, 4), pausesView(editNow())]);
    expect(frameShown().lengthLine).toBe(`New version runs 11:31 of the original 12:41${DOT}1 pause cut${DOT}1 section cut`);
    shown().onPauseLevel(10);
    render();
    expect([editNow().pauses.found, editNow().pauses.found, shown().pauses]).toEqual([LEVEL_10, foundPauses(ENV, 10), pausesView(editNow())]);
    expect([requests().length, setterOf(ANALYSING).mock.calls.length]).toEqual([1, sets]);
  });

  it("PS6 unticking keeps what was found, and ticking again finds from the held audio", async () => {
    await readAt17();
    shown().onPausesOn(false);
    render();
    expect([editNow().pauses.on, editNow().pauses.found, editNow().pauses.found, shown().pauses.line]).toEqual([false, LEVEL_17, foundPauses(ENV, 17), null]);
    expect(frameShown().lengthLine).toBe(`New version runs 11:34 of the original 12:41${DOT}1 section cut`);
    shown().onPausesOn(true);
    render();
    expect([editNow().pauses.on, editNow().pauses.found, editNow().pauses.found, requests().length]).toEqual([true, LEVEL_17, foundPauses(ENV, 17), 1]);
    expect(frameShown().lengthLine).toBe(`New version runs 11:30 of the original 12:41${DOT}3 pauses cut${DOT}1 section cut`);
  });

  it("PS3 a reopened version keeps its stored pauses while the audio is read for a new level", async () => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    const stored = frameShown().lengthLine;
    shown().onPauseLevel(12);
    render();
    expect(requests().map(([assetId, , , limit]) => [assetId, limit])).toEqual([[ASSET_ID, LIMIT_MS]]);
    expect([editNow().pauses.level, editNow().pauses.found, frameShown().lengthLine]).toEqual([12, PAUSES, stored]);
    // PT-f: the stored pauses stay cut meanwhile, so nothing holds Make (O1), and the group listens.
    expect([frameShown().makeHeld, shown().analysing]).toEqual([false, true]);
    await answer(OK_AUDIO, READ);
    render();
    expect([editNow().pauses.found, editNow().pauses.found]).toEqual([LEVEL_10, foundPauses(ENV, 12)]);
    expect([frameShown().lengthLine, frameShown().canMake, shown().analysing])
      .toEqual([`New version runs 11:31 of the original 12:41${DOT}2 pauses cut${DOT}1 section cut`, true, false]);
  });

  it("PS14 one decoding context per reading", async () => {
    const SAMPLES = new Float32Array([0.5, 0.25]);
    const made: unknown[][] = [];
    const decoded: [unknown, ArrayBuffer][] = [];
    const getChannelData = jest.fn(() => SAMPLES);
    class StandInContext {
      constructor(...args: unknown[]) {
        made.push(args);
      }
      decodeAudioData(buffer: ArrayBuffer): Promise<{ readonly getChannelData: typeof getChannelData }> {
        decoded.push([this, buffer]);
        return Promise.resolve({ getChannelData });
      }
    }
    Object.defineProperty(globalThis, "OfflineAudioContext", { configurable: true, writable: true, value: StandInContext });
    try {
      openWith(standIn(), session(LIVE_KEPT, null));
      shown().onPausesOn(true);
      await answer(OK_AUDIO);
      const decode = lastInput(loudnessOfM4a).decode as DecodeAt8k;
      // Made at the first chunk, not before, and kept for the reading's other chunks.
      expect(made).toEqual([]);
      const [first, second] = [new ArrayBuffer(8), new ArrayBuffer(16)];
      const answered = [await decode(first), await decode(second)];
      expect([answered[0] === SAMPLES, answered[1] === SAMPLES, made, getChannelData.mock.calls]).toEqual([true, true, [[1, 1, 8000]], [[0], [0]]]);
      expect([decoded[0][1] === first, decoded[1][1] === second, decoded[0][0] === decoded[1][0]]).toEqual([true, true, true]);
      // The reading ends; the next reading's decode makes a context of its own.
      read[0].resolve({ kind: "broke_off" });
      await settle();
      shown().onPausesOn(true);
      await answer(OK_AUDIO);
      await (lastInput(loudnessOfM4a).decode as DecodeAt8k)(first);
      expect([made, decoded[2][0] === decoded[0][0]]).toEqual([[[1, 1, 8000], [1, 1, 8000]], false]);
    } finally {
      Reflect.deleteProperty(globalThis, "OfflineAudioContext");
    }
  });

  it("PS15 the renewal asks the route again and gives its audio, or null", async () => {
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    await answer(OK_AUDIO);
    const { renew, signal } = lastInput(loudnessOfM4a) as { readonly renew: () => Promise<EditorAudio | null>; readonly signal: AbortSignal };
    const renewals: readonly EditorAudioResult[] = [{ kind: "ok", audio: AUDIO2 }, { kind: "refused", status: 403 }, { kind: "failed" }];
    const given: (EditorAudio | null)[] = [];
    for (const result of renewals) {
      const renewed = renew();
      asked[asked.length - 1].resolve(result);
      given.push(await renewed);
    }
    expect([given[0] === AUDIO2, given.slice(1)]).toEqual([true, [null, null]]);
    // Each asks again with the asset id, the reading's own signal, the global's fetch and the limit.
    expect(requests().map(([assetId, , fetchFn, limit]) => [assetId, fetchFn, limit])).toEqual(requests().map(() => [ASSET_ID, globalThis.fetch, LIMIT_MS]));
    expect([requests().length, requests().every(([, asking]) => asking === signal)]).toEqual([4, true]);
  });

  it("PS19 a fresh session's body after a reading", async () => {
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    await answer(OK_AUDIO, READ);
    press(render().tree, EDITOR_WORDS.save);
    const edit = editNow();
    expect(makeVersion.mock.calls).toEqual([[ASSET_ID, LESSON_ID, {
      kept: [{ startMs: 4000, endMs: 50180 }, { startMs: 52820, endMs: 192000 }, { startMs: 245000, endMs: 300180 }, { startMs: 300820, endMs: 751000 }],
      editor: {
        v: 1, trim: { startMs: 4000, endMs: 751000 }, cuts: [{ startMs: 192000, endMs: 245000 }],
        pauses: { on: true, level: 10, spans: [{ startMs: 50180, endMs: 52820 }, { startMs: 300180, endMs: 300820 }] },
      },
    }]]);
    expect(makeVersion.mock.calls[0][2]).toEqual({ ...editBody(keptOf(edit, pausesCut(edit)), ORIGINAL_MS, CAP_SECONDS), editor: storedStateOf(edit) });
    // Play the edit skips the two pauses and Cut 1.
    press(render().tree, EDITOR_WORDS.playEdit);
    const playing = render();
    onPage(() => playing.effects[PLAY].effect());
    expect((lastInput(playEdit) as { readonly kept: readonly Span[] }).kept)
      .toEqual([{ start: 4, end: 50.18 }, { start: 52.82, end: 192 }, { start: 245, end: 300.18 }, { start: 300.82, end: 751 }]);
  });

  it("PS20 the audio link goes nowhere, while the audio is read or after", async () => {
    const link = new URL(AUDIO.url);
    const parts = [AUDIO.url, link.host, link.pathname];
    // The parts of the link in what a render shows and in all the editor keeps or hands on: each useState's value and
    // every value its setter was handed, the state, the refs, every action and every argument the views were given.
    const linkIn = (tree: ReactElement): readonly string[] => [
      renderToStaticMarkup(tree), serialized(mockHooks.states.map(({ value, set }) => [value, set.mock.calls])), serialized(mockHooks.state),
      serialized(mockHooks.slots.map(({ current }) => current)), serialized(mockHooks.dispatched), serialized(jest.mocked(editorView).mock.calls),
    ].flatMap((text) => parts.filter((part) => text.includes(part)));
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    shown().onPauseLevel(17);
    // The route has answered, and the reader holds the link while it reads.
    await answer(OK_AUDIO);
    expect([lastInput(loudnessOfM4a).audio === AUDIO, linkIn(render().tree)]).toEqual([true, []]);
    read[0].resolve(READ);
    await settle();
    const { tree } = render();
    expect([shown().analysing, linkIn(tree)]).toEqual([false, []]);
    // The look finds the link where it is.
    expect(parts.filter((part) => serialized(OK_AUDIO).includes(part))).toEqual(parts);
  });
});

describe("a reading that fails", () => {
  type Ending = readonly [label: string, kind: "retry" | "noRetry", readerRuns: number, end: () => Promise<void>];
  it.each<Ending>([
    ["the route's request failing", "retry", 0, () => answer({ kind: "failed" })],
    ["the route's limiter (429)", "retry", 0, refused(429)],
    ["a server fault (500)", "retry", 0, refused(500)],
    ["the route off (503)", "retry", 0, refused(503)],
    ["signed out (401)", "noRetry", 0, refused(401)],
    ["no permission (403)", "noRetry", 0, refused(403)],
    ["the video gone (404)", "noRetry", 0, refused(404)],
    ["no M4A, or the video moved on (409)", "noRetry", 0, refused(409)],
    ["a request the route refuses (400)", "noRetry", 0, refused(400)],
    ["the route's request rejecting", "retry", 0, async () => {
      asked[0].reject(new Error("unforeseen"));
      await settle();
    }],
    ["the reader breaking off", "retry", 1, () => answer(OK_AUDIO, { kind: "broke_off" })],
    ["a sound that can't be read", "noRetry", 1, () => answer(OK_AUDIO, { kind: "unreadable" })],
    ["the reader rejecting", "retry", 1, async () => {
      await answer(OK_AUDIO);
      read[0].reject(new Error("unforeseen"));
      await settle();
    }],
  ])("PS7 a first reading that fails turns the box back off, with its line, and the next tick reads again: %s", async (_label, kind, readerRuns, end) => {
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    render();
    await end();
    render();
    expect([editNow().pauses, shown().analysing, shown().failedLine]).toEqual([{ on: false, level: 10, found: null }, false, pausesFailedLine(kind, false)]);
    expect([jest.mocked(loudnessOfM4a).mock.calls.length, onClose.mock.calls.length]).toEqual([readerRuns, 0]);
    shown().onPausesOn(true);
    render();
    expect([requests().length, shown().failedLine]).toEqual([2, null]);
  });

  it.each<readonly [string, "retry" | "noRetry", EditorAudioResult]>([
    ["a failure worth trying again", "retry", { kind: "failed" }],
    ["a sound that can't be read here", "noRetry", { kind: "refused", status: 403 }],
  ])("PS7b a reopened version's failed reading keeps its stored pauses cut, at their level: %s", async (_label, kind, result) => {
    openWith(standIn(), session(E1_KEPT, E1_STATE));
    shown().onPauseLevel(12);
    render();
    await answer(result);
    render();
    expect([editNow().pauses.on, editNow().pauses.found, editNow().pauses.level]).toEqual([true, PAUSES, 10]);
    expect(frameShown().lengthLine).toBe(`New version runs 10:02 of the original 12:41${DOT}14 pauses cut${DOT}1 section cut`);
    expect([frameShown().canMake, shown().analysing, shown().failedLine]).toEqual([false, false, pausesFailedLine(kind, true)]);
    // The next try clears the line and reads again.
    shown().onPauseLevel(11);
    render();
    expect([shown().failedLine, requests().length]).toEqual([null, 2]);
  });

  it("PS21 the level a failure goes back to is the first session's", async () => {
    // A version stored at level 14, then a renewal whose state says 10, which the reducer does not take (O8).
    const AT_14: EditorState = { ...E1_STATE, pauses: { ...E1_STATE.pauses, level: 14 } };
    openWith(standIn(), session(E1_KEPT, AT_14));
    videoProps(render().tree).onSession(session(E1_KEPT, E1_STATE));
    expect([editNow().pauses.level, editNow().pauses.found]).toEqual([14, PAUSES]);
    shown().onPauseLevel(12);
    await answer({ kind: "failed" });
    expect([editNow().pauses.on, editNow().pauses.level, editNow().pauses.found]).toEqual([true, 14, PAUSES]);
  });

  it("PS7c unticked, a reading ends quietly", async () => {
    const element = standIn();
    openWith(element, session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    shown().onPausesOn(false);
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    const sent = mockHooks.dispatched.length;
    await answer(OK_AUDIO, READ);
    render();
    // Found and kept, cutting nothing while the box is off: a mark's step, and the edit plays on.
    expect([editNow().pauses.on, editNow().pauses.found, editNow().pauses.found]).toEqual([false, LEVEL_10, foundPauses(ENV, 10)]);
    expect(mockHooks.dispatched.slice(sent).map(({ type }) => type)).toEqual(["marked"]);
    expect([element.pause.mock.calls.length, state().playing, shown().failedLine]).toEqual([0, true, null]);
    // A later tick finds at once from the audio held, and the pauses it cuts stop the play.
    shown().onPausesOn(true);
    expect([editNow().pauses.on, editNow().pauses.found, editNow().pauses.found, requests().length]).toEqual([true, LEVEL_10, foundPauses(ENV, 10), 1]);
    expect([element.pause.mock.calls.length, state().playing]).toEqual([1, false]);
    // Separately: unticked, a reading that fails dispatches nothing and says nothing, and the next tick reads again.
    mount();
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    shown().onPausesOn(false);
    render();
    const before = mockHooks.dispatched.length;
    await answer({ kind: "refused", status: 503 });
    render();
    expect([mockHooks.dispatched.length - before, shown().failedLine, setterOf(FAILED_LINE).mock.calls.filter(([line]) => line !== null)]).toEqual([0, null, []]);
    shown().onPausesOn(true);
    expect(requests()).toHaveLength(3);
  });

  it.each<readonly [string, "retry" | "noRetry", () => Promise<void>]>([
    ["a failure worth trying again", "retry", () => answer({ kind: "failed" })],
    ["a sound that can't be read here", "noRetry", refused(404)],
  ])("PS22 a failed first reading keeps the slider's level, its line stays until the next try, and Make stores that level: %s", async (_label, kind, end) => {
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    shown().onPauseLevel(15);
    await end();
    render();
    expect([editNow().pauses, requests().length]).toEqual([{ on: false, level: 15, found: null }, 1]);
    // A trim is no try, so the line stays (O3). A dragged handle's move, the sliders' onTrimStart until the save mock's S3.
    shown().onTrim.move("start", 10);
    render();
    expect([editNow().trimStart, shown().failedLine]).toEqual([10, pausesFailedLine(kind, false)]);
    // With no reading out, Make stores the level the slider shows.
    shown().onMake();
    expect((makeVersion.mock.calls[0][2] as { readonly editor: EditorState }).editor.pauses).toEqual({ on: false, level: 15, spans: [] });
  });
});

describe("a reading and the newest step", () => {
  it.each<readonly [string, EditorAudioResult, EnvelopeResult | undefined]>([
    ["the audio read", OK_AUDIO, READ],
    ["the route's request failing", { kind: "failed" }, undefined],
  ])("PS8 an answer after Close changes nothing: %s", async (_label, audio, envelope) => {
    openWith(standIn(), session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    const ticked = render();
    const [[, signal]] = requests();
    const sent = mockHooks.dispatched.length;
    const setCalls = (): number[] => [setterOf(ANALYSING), setterOf(FAILED_LINE)].map((set) => set.mock.calls.length);
    const sets = setCalls();
    // The editor closes: the open effect's cleanup aborts the reading.
    (ticked.effects[OPEN].effect() as () => void)();
    expect(signal.aborted).toBe(true);
    await answer(audio, envelope);
    expect([mockHooks.dispatched.length, setCalls()]).toEqual([sent, sets]);
    // Run again, as Fast Refresh runs it: the cleanup cleared the reading, so a tick from a new render reads again.
    ticked.effects[OPEN].effect();
    render();
    shown().onPausesOn(true);
    expect(requests()).toHaveLength(2);
  });

  it("PS9 a late answer keeps every newer step, and a step from the old tree keeps the answer", async () => {
    const element = standIn();
    openWith(element, session(LIVE_KEPT, null));
    // Tree A's handlers only, from here on.
    const a = shown();
    a.onPausesOn(true);
    element.currentTime = 520;
    a.onMarkStart();
    element.currentTime = 545;
    a.onMarkEnd();
    a.onCut();
    await answer(OK_AUDIO, READ);
    const answered = editNow();
    expect(answered.cuts.map(({ start, end, earlier }) => [start, end, earlier])).toEqual([[192, 245, true], [520, 545, false]]);
    expect([answered.pauses.on, answered.pauses.found, answered.pauses.found]).toEqual([true, LEVEL_10, foundPauses(ENV, 10)]);
    element.currentTime = 100;
    a.onMarkStart();
    expect([editNow().startMark, editNow().cuts, editNow().pauses.found]).toEqual([100, answered.cuts, answered.pauses.found]);
  });

  it.each<readonly [string, (old: EditorViewProps) => void, boolean]>([
    // The trim's steps were the sliders' onTrimStart and onTrimEnd until the save mock's S3: a dragged handle's moves now.
    ["Trim start", (old) => old.onTrim.move("start", 10), true],
    ["Trim end", (old) => old.onTrim.move("end", 700), true],
    ["Bring back", (old) => old.onBringBack(1), true],
    ["Undo", (old) => old.onUndo(2), true],
    ["Make", (old) => old.onMake(), false],
  ])("PS9b a step from the tree drawn before the answer keeps it: %s", async (_label, step, edits) => {
    const element = standIn();
    openWith(element, session(LIVE_KEPT, null));
    // Cut 2, new, made before the tick, for Undo.
    element.currentTime = 520;
    shown().onMarkStart();
    element.currentTime = 545;
    shown().onMarkEnd();
    shown().onCut();
    render();
    const old = shown();
    old.onPausesOn(true);
    await answer(OK_AUDIO, READ);
    const answered = editNow();
    const before = mockHooks.dispatched.length;
    step(old);
    old.onMake();
    // The step starts from the answered edit, so the edit it makes keeps the box on and the list.
    const made = mockHooks.dispatched.slice(before).flatMap((action) => (action.type === "edited" ? [action.edit] : []));
    const kept = { on: true, level: 10, found: LEVEL_10 };
    expect([made.length, editNow() === answered, editNow().pauses, made.map((edit) => edit.pauses), editNow().pauses.found])
      .toEqual([edits ? 1 : 0, !edits, kept, made.map(() => kept), foundPauses(ENV, 10)]);
    // One Make, whose body holds them: its editor's spans are the level-10 list in whole milliseconds.
    expect(makeVersion.mock.calls).toHaveLength(1);
    expect((makeVersion.mock.calls[0][2] as { readonly editor: EditorState }).editor.pauses).toEqual({ on: true, level: 10, spans: LEVEL_10_MS });
  });

  it("PS13 a pause step while the edit plays pauses the video and stops the play; one that changes nothing does not", async () => {
    const element = standIn();
    openWith(element, session(LIVE_KEPT, null));
    // The tick from a tree drawn while nothing plays; the play starts before the answer, which changes the kept parts.
    shown().onPausesOn(true);
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    expect(state().playing).toBe(true);
    await answer(OK_AUDIO, READ);
    expect([element.pause.mock.calls.length, state().playing]).toEqual([1, false]);
    // With the audio held, a slider move that finds more pauses stops the play too; one that finds the same keeps it.
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    shown().onPauseLevel(17);
    expect([element.pause.mock.calls.length, state().playing]).toEqual([2, false]);
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    shown().onPauseLevel(20);
    expect([editNow().pauses.level, element.pause.mock.calls.length, state().playing]).toEqual([20, 2, true]);
    // Separately: ticked and unticked before the play, a failed reading dispatches nothing and the play goes on.
    mount();
    const other = standIn();
    openWith(other, session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    shown().onPausesOn(false);
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    const sent = mockHooks.dispatched.length;
    await answer({ kind: "failed" });
    expect([mockHooks.dispatched.length, other.pause.mock.calls.length, state().playing]).toEqual([sent, 0, true]);
    // And para-PTd's first half turned around (check correction 4): while the edit plays, a tick and an untick with
    // nothing found keep the kept parts, each a mark's step, so the play goes on.
    mount();
    const third = standIn();
    openWith(third, session(LIVE_KEPT, null));
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    shown().onPausesOn(true);
    shown().onPausesOn(false);
    expect([mockHooks.dispatched.slice(-2).map(({ type }) => type), third.pause.mock.calls.length, state().playing]).toEqual([["marked", "marked"], 0, true]);
  });

  it("PS23 a tick whose pauses take every kept second stops the play", async () => {
    const element = standIn();
    openWith(element, session(LIVE_KEPT, null));
    shown().onPausesOn(true);
    await answer(OK_AUDIO, READ);
    shown().onPausesOn(false);
    // 50.5 to 52.5 s kept, all inside the pause found from 50.18 to 52.82 s.
    shown().onTrim.move("start", 50.5);
    shown().onTrim.move("end", 52.5);
    press(render().tree, EDITOR_WORDS.playEdit);
    render();
    expect([frameShown().keepsAnything, state().playing]).toEqual([true, true]);
    const sent = mockHooks.dispatched.length;
    shown().onPausesOn(true);
    render();
    expect([frameShown().keepsAnything, mockHooks.dispatched.slice(sent).map(({ type }) => type), element.pause.mock.calls.length, state().playing])
      .toEqual([false, ["edited"], 1, false]);
  });
});
