// The uploaded lecture video's container in the caption editor (plan task 5.2c-1): what the editor
// adds to the player, and what it must leave as a learner's page has it. uploaded-video.test.ts
// pins a learner's player and is at 799 lines, so this file writes its setup out again, the same
// way: Jest runs in node, with no DOM, and a server render runs no effect, so useReducer, useEffect,
// useLayoutEffect and useRef are stand-ins that keep the refs and the state between renders, as
// React does; the tests call the component, run its effects by hand on a stand-in window, and read
// the elements it returns. The player's loader, the helpers and the page actions are mocked, as there.
import * as React from "react";
import { isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { PlayerErrorBoundary } from "@/components/lesson/uploaded-video/player-error-boundary";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import type { SessionCaption } from "@/lib/player/playback-session";
import {
  exitFullscreenFor, noteMediaChange, runSessionRequest, scheduleRenewal, scheduleSlowLine, startReread, watchVisibility,
} from "@/lib/player/player-effects";
import { initialPlayerState, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import type { ClockReading } from "@/lib/player/renewal";
import { CAPTIONS, DUE, EDIT, OPENED, POSTER, answer, okAt, refused, renewing, report, run, watching } from "./fixtures/player-state-fixtures";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Ref = { current: unknown };
type PlayerReducer = (state: PlayerState, action: PlayerAction) => PlayerState;

// What React keeps for the one UploadedVideo on the page, kept here by the stand-in hooks: its refs,
// by the order the component asks for them, and its state; and what it asked for.
type Hooks = { refs: Ref[]; nextRef: number; state: PlayerState | undefined; reducer: PlayerReducer | undefined; effects: AskedEffect[] };

const freshHooks = (state?: PlayerState): Hooks => ({ refs: [], nextRef: 0, state, reducer: undefined, effects: [] });
const mockHooks: Hooks = freshHooks();

/** React's dispatch: one function for the component's whole life, which runs the reducer the component handed useReducer. */
function mockDispatch(action: PlayerAction): void {
  if (mockHooks.state !== undefined && mockHooks.reducer !== undefined) mockHooks.state = mockHooks.reducer(mockHooks.state, action);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    // Called with an initializer, it runs it on the first render only, as React does.
    useReducer: (reducer: PlayerReducer, arg: unknown, init: (arg: unknown) => PlayerState): [PlayerState, typeof mockDispatch] => {
      mockHooks.reducer = reducer;
      mockHooks.state ??= init(arg);
      return [mockHooks.state, mockDispatch];
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    // The width's effect is a layout effect since the verify of the board's fix: the same stand-in, run by hand like the rest.
    useLayoutEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// Stand-ins for the helpers, each handing back a cleanup of its own; noteMediaChange is the real one, watched.
jest.mock("@/lib/player/player-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/player-effects")>("@/lib/player/player-effects");
  const cleanup = (): (() => void) => () => undefined;
  const stubs = ["runSessionRequest", "scheduleRenewal", "watchVisibility", "scheduleSlowLine", "startReread", "exitFullscreenFor", "watchFullScreen"];
  return { ...actual, ...Object.fromEntries(stubs.map((name) => [name, jest.fn(cleanup)])), noteMediaChange: jest.fn(actual.noteMediaChange) };
});

// The buttons' page actions, watched and inert. posterUrl stays real, since viewOf builds the poster with it.
jest.mock("@/lib/player/page-actions", () => ({
  ...jest.requireActual<typeof import("@/lib/player/page-actions")>("@/lib/player/page-actions"),
  focusQuietly: jest.fn(), reloadPage: jest.fn(), signInAgain: jest.fn(),
}));

// A stand-in for the player's loader, so neither the player nor hls.js loads.
jest.mock("@/components/lesson/lazy-hls-player", () => {
  const { createElement: make } = jest.requireActual<typeof import("react")>("react");
  return {
    LazyHlsPlayer: ({ poster, title }: { readonly poster?: string; readonly title: string }) =>
      make("video", { "data-stand-in": "player", poster, "aria-label": title }),
  };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

type Props = ComponentProps<typeof UploadedVideo>;
type PlayerProps = ComponentProps<typeof LazyHlsPlayer>;
type BoundaryProps = ComponentProps<typeof PlayerErrorBoundary>;
type Handle = { current: HTMLVideoElement | null };

const LESSON_ID = "lesson-1";
const TITLE = "Week 1: Welcome";
// Frozen, as a course read gives it (lesson-video-mask.ts), and one object, as the editor keeps it.
const MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const PROPS: Props = { lessonId: LESSON_ID, title: TITLE, media: MEDIA };
const POSTER_NOW = `${POSTER}?v=${EDIT}`;
// The YouTube frame's look (video-embed.tsx), as the editor's frame has it.
const FRAME = "overflow-hidden rounded-2xl border border-zinc-200 bg-black shadow-soft";
// The editor's preview track: a Blob URL of the edits as typed.
const PREVIEW: SessionCaption = Object.freeze({ language: "en", label: "English", src: "blob:http://localhost:3000/0b0e5d4c-7a1f-4a57-9c1e-2f6d3b8a9c10" });

/** The editor's props: the learner's, with the editor's handle and preview track. */
const editing = (preview: SessionCaption | null = PREVIEW, handle: Handle = { current: null }): Props => ({ ...PROPS, editor: { handle, preview } });

// A ready session that lists two caption tracks, hls.js having parsed its playlist.
const readyWithCaptions = (): PlayerState => run(initialPlayerState(), answer(1, okAt(OPENED, { captions: CAPTIONS })), report({ kind: "ready" }));
// The renewal came back 404 while the video played: the lesson is read again, with the player still there.
const rereadingWithSession = (): PlayerState => run(renewing(), answer(2, refused(404), DUE));

/** A new UploadedVideo on the page, in the state given, with nothing kept from before. */
function mount(state?: PlayerState): void {
  Object.assign(mockHooks, freshHooks(state));
}

type Rendered = { readonly tree: ReactNode; readonly effects: readonly AskedEffect[] };

/** One render, as React calls the component: the elements it returns, and the effects it asked for. */
function renderOnce(props: Props = PROPS): Rendered {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree: ReactNode = UploadedVideo(props);
  return { tree, effects: mockHooks.effects.slice(before) };
}

type AnyProps = { readonly [prop: string]: unknown; readonly children?: ReactNode };
type AnyElement = ReactElement<AnyProps>;

/** The elements in a tree the component returns, depth first. */
function elementsIn(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn);
  if (!isValidElement<AnyProps>(node)) return [];
  return [node, ...elementsIn(node.props.children)];
}

/** The one element of the type in the tree. */
function only(tree: ReactNode, type: unknown): AnyElement {
  const found = elementsIn(tree).filter((element) => element.type === type);
  expect(found).toHaveLength(1);
  return found[0];
}

const playerOf = (tree: ReactNode): PlayerProps => only(tree, LazyHlsPlayer).props as unknown as PlayerProps;

function boundaryOf(tree: ReactNode): { readonly key: string | null; readonly props: BoundaryProps } {
  const element = only(tree, PlayerErrorBoundary);
  return { key: element.key === null ? null : String(element.key), props: element.props as unknown as BoundaryProps };
}

/** Whether React would run an effect again: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

type Page = { readonly win: { readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock }; readonly doc: { readonly nodeName: string } };

// Runs something with a stand-in window and document on the global object, where the effects find
// them in a browser, then takes them away again: a server render has neither.
function onPage<T>(act: (page: Page) => T): T {
  const page: Page = { win: { setTimeout: jest.fn(), clearTimeout: jest.fn() }, doc: { nodeName: "#document" } };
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

const HELPERS = { runSessionRequest, scheduleRenewal, watchVisibility, scheduleSlowLine, startReread, noteMediaChange, exitFullscreenFor };
type HelperName = keyof typeof HELPERS;
const HELPER_NAMES = Object.keys(HELPERS) as readonly HelperName[];
const helperMock = (name: HelperName): jest.Mock => HELPERS[name] as unknown as jest.Mock;

type EffectRun = { readonly helper: HelperName | null; readonly input: unknown };

/** Runs each effect, as React does after a commit, and says which helper each called, and with what. */
function runEffects(effects: readonly AskedEffect[]): readonly EffectRun[] {
  return effects.map(({ effect }) => {
    const before = HELPER_NAMES.map((name) => helperMock(name).mock.calls.length);
    effect();
    const called = HELPER_NAMES.filter((name, index) => helperMock(name).mock.calls.length > before[index]);
    expect(called.length).toBeLessThanOrEqual(1);
    const helper = called[0] ?? null;
    return { helper, input: helper === null ? undefined : helperMock(helper).mock.calls.at(-1)?.[0] };
  });
}

/** What the effects handed the helper, typed as the helper takes it. */
function inputOf<K extends HelperName>(runs: readonly EffectRun[], name: K): Parameters<(typeof HELPERS)[K]>[0] {
  const found = runs.find(({ helper }) => helper === name);
  expect(found).toBeDefined();
  return found?.input as Parameters<(typeof HELPERS)[K]>[0];
}

let wallClock: jest.SpyInstance<number, []>;
let monoClock: jest.SpyInstance<number, []>;

/** Sets what the browser's two clocks read from now on. */
function clocksRead(at: ClockReading): void {
  wallClock.mockReturnValue(at.wall);
  monoClock.mockReturnValue(at.mono);
}

beforeEach(() => {
  jest.clearAllMocks();
  wallClock = jest.spyOn(Date, "now");
  monoClock = jest.spyOn(performance, "now");
  clocksRead(OPENED);
});

afterEach(() => [wallClock, monoClock].forEach((spy) => spy.mockRestore()));

describe("UploadedVideo in the caption editor", () => {
  it("hands the player the editor's preview and handle beside the session's own five props", () => {
    const state = readyWithCaptions();
    const handle: Handle = { current: null };
    mount(state);
    const player = playerOf(renderOnce(editing(PREVIEW, handle)).tree);
    expect(player).toStrictEqual({
      playback: state.playback, link: expect.any(Object), poster: POSTER_NOW, title: TITLE, captions: CAPTIONS, preview: PREVIEW, videoHandle: handle,
    });
    expect(player.preview).toBe(PREVIEW);
    expect(player.videoHandle).toBe(handle);
  });

  // A preview left out would list the session's tracks beside the editor's (hls-player.tsx's one rule).
  it("a preview that isn't ready goes on as null, never left out", () => {
    mount(readyWithCaptions());
    const player = playerOf(renderOnce(editing(null)).tree);
    expect("preview" in player).toBe(true);
    expect(player.preview).toBeNull();
  });

  // Changed on purpose for the owner's mock of 11 Dec, option B: a learner's player now gets a sixth
  // prop, the bar, which the editor's never does (the test above, and the ones below).
  it("a learner's page hands the player six props: the session's five and its control bar", () => {
    mount(readyWithCaptions());
    expect(Object.keys(playerOf(renderOnce().tree)).sort()).toEqual(["bar", "captions", "link", "playback", "poster", "title"]);
  });

  it("a learner's bar is covered exactly while the loading or error look covers the picture", () => {
    const states: ReadonlyArray<readonly [PlayerState, boolean]> = [
      [readyWithCaptions(), false],
      [watching(), false],
      [run(initialPlayerState(), answer(1, okAt(OPENED))), true],
      [run(readyWithCaptions(), report({ kind: "play" })), true],
      [rereadingWithSession(), true],
      [run(readyWithCaptions(), report({ kind: "unsupported" })), true],
    ];
    const covered = states.map(([state]) => {
      mount(state);
      return playerOf(renderOnce().tree).bar;
    });
    // Changed on purpose for option B's full screen (P8): the bar also hears whether the whole player is in it, and gets the frame.
    // Changed on purpose again for the board's review of step 2: and whether it is the compact one, the wide one until the frame's width is read.
    // Changed on purpose for FBQ-MID: its look of three, the wide one until then, and whether the phone bar wraps.
    expect(covered).toStrictEqual(states.map(([, isCovered]) => ({ covered: isCovered, fullScreen: false, look: "wide", wrap: false, frame: { current: null } })));
  });

  it("the editor's player gets no bar, and its frame keeps no room for one; a learner's frame keeps the bar's room", () => {
    mount(readyWithCaptions());
    const frameOf = (tree: ReactNode): AnyElement => elementsIn(tree).filter(({ props }) => props.tabIndex === -1)[0];
    const editor = renderOnce(editing()).tree;
    expect("bar" in playerOf(editor)).toBe(false);
    expect(frameOf(editor).props.className).toBe(FRAME);
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-[76px] sm:pb-16`);
  });

  // The tutor page answers the catalog's event by loading its courses, and remounts the open course
  // editor when the course changed, which would drop the caption editor's unsaved changes (D12).
  it("in the editor a refused session reloads nothing on the page", () => {
    mount(rereadingWithSession());
    onPage((page) => {
      const fromEditor = inputOf(runEffects(renderOnce(editing()).effects), "startReread").win;
      expect(fromEditor).not.toBe(page.win);
      expect(Object.isFrozen(fromEditor)).toBe(true);
      expect(fromEditor.dispatchEvent(new Event("requisor:data-changed"))).toBe(true);
      expect(inputOf(runEffects(renderOnce().effects), "startReread").win).toBe(page.win);
    });
  });

  it("the editor's player keeps a learner's effects, deps, key and link", () => {
    mount(watching());
    const learner = renderOnce();
    const editor = renderOnce(editing());
    // Changed on purpose for option B's full screen (P8): a tenth effect watches the page's full screen, in the editor too.
    // Changed on purpose again for the board's review of step 2: an eleventh reads the frame's width, in the editor too.
    expect([learner.effects.length, editor.effects.length]).toEqual([11, 11]);
    expect(editor.effects.filter(({ deps }, index) => rerunsFor(learner.effects[index].deps, deps))).toEqual([]);
    expect(boundaryOf(editor.tree).key).toBe(boundaryOf(learner.tree).key);
    expect(only(editor.tree, LazyHlsPlayer).key).toBe(only(learner.tree, LazyHlsPlayer).key);
    expect(playerOf(editor.tree).playback).toBe(playerOf(learner.tree).playback);
    expect(playerOf(editor.tree).link).toBe(playerOf(learner.tree).link);
  });

  it("a new preview file changes only the player's preview", () => {
    mount(watching());
    const handle: Handle = { current: null };
    const [first, second] = [{ ...PREVIEW }, { ...PREVIEW, src: "blob:http://localhost:3000/5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b" }];
    const before = renderOnce(editing(first, handle)).tree;
    const after = renderOnce(editing(second, handle)).tree;
    expect(playerOf(after).playback).toBe(playerOf(before).playback);
    expect(playerOf(after).link).toBe(playerOf(before).link);
    expect(boundaryOf(after).key).toBe(boundaryOf(before).key);
    expect(playerOf(before).videoHandle).toBe(handle);
    expect(playerOf(after).videoHandle).toBe(handle);
    expect(playerOf(before).preview).toBe(first);
    expect(playerOf(after).preview).toBe(second);
  });
});
