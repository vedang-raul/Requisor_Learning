// The uploaded lecture video's container and the width of its player (the board's review of option
// B's step 2 of the owner's mock of 11 Dec, player-controls.html): the learner's control bar is the
// compact one, P7 a's look, by the player's own width, not the window's, so the row with the quality
// button never runs past the frame's clipped edge. The container reads its frame's width, the whole
// player's, for its life (watchPlayerWidth), keeps whether the bar is compact in its state, tells the
// bar, and keeps under the picture the room that very bar takes. Until the frame's width is first
// read, the room is the window's guess, as before. Since the verify of that fix, the width is read
// in a layout effect, whose news React renders before the browser paints, so in practice the guess
// is never painted where it is wrong, and again at each change of full screen, with the root's font
// size and whether the frame is in full screen. uploaded-video.test.ts pins the page's look and
// is at its 800 lines, so this file writes its setup out again, the same way: Jest runs in node,
// with no DOM, and a server render runs no effect, so useReducer, useEffect, useLayoutEffect and
// useRef are stand-ins that keep the refs and the state between renders, and note which effects are
// layout effects. watchPlayerWidth is the real one, watched, on a stand-in ResizeObserver; the other
// helpers are stand-ins.
import * as React from "react";
import { isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { barHeight } from "@/components/lesson/player-bar/bar-room";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import { watchPlayerWidth, type WidthEntry } from "@/lib/player/player-effects";
import { playerReducer, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import { idle } from "./fixtures/player-state-fixtures";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList; readonly layout?: true };
type Ref = { current: unknown };
type PlayerReducer = (state: PlayerState, action: PlayerAction) => PlayerState;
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
    useReducer: (reducer: PlayerReducer, arg: unknown, init: (arg: unknown) => PlayerState): [PlayerState, typeof mockDispatch] => {
      mockHooks.reducer = reducer;
      mockHooks.state ??= init(arg);
      return [mockHooks.state, mockDispatch];
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    useLayoutEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps, layout: true }); },
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// Stand-ins for the helpers that ask for sessions, set timers or watch the page; the width's is real, watched.
jest.mock("@/lib/player/player-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/player-effects")>("@/lib/player/player-effects");
  const cleanup = (): (() => void) => () => undefined;
  const stubs = ["runSessionRequest", "scheduleRenewal", "watchVisibility", "scheduleSlowLine", "startReread", "exitFullscreenFor", "watchFullScreen"];
  return { ...actual, ...Object.fromEntries(stubs.map((name) => [name, jest.fn(cleanup)])), watchPlayerWidth: jest.fn(actual.watchPlayerWidth) };
});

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

const MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const PROPS: Props = { lessonId: "lesson-1", title: "Week 1: Welcome", media: MEDIA };
// The YouTube frame's look (video-embed.tsx), which a learner's frame keeps with the bar's room under the picture.
const FRAME = "overflow-hidden rounded-2xl border border-zinc-200 bg-black shadow-soft";
const FULL_SCREEN_FRAME = "h-full w-full overflow-hidden bg-black";
const watched = jest.mocked(watchPlayerWidth);

const compactIs = (compact: boolean): PlayerAction => ({ type: "compact", compact });

function mount(state: PlayerState): void {
  Object.assign(mockHooks, freshHooks(state));
}

function renderOnce(props: Props = PROPS): { readonly tree: ReactNode; readonly effects: readonly AskedEffect[] } {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree: ReactNode = UploadedVideo(props);
  return { tree, effects: mockHooks.effects.slice(before) };
}

type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;

function elementsIn(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn);
  if (!isValidElement<AnyElement["props"]>(node)) return [];
  return [node, ...elementsIn(node.props.children)];
}

/** The frame: the element with tabIndex -1, the first child of the outer element in the page and in full screen. */
const frameOf = (tree: ReactNode): AnyElement => {
  const found = elementsIn(tree).filter(({ props }) => props.tabIndex === -1);
  expect(found).toHaveLength(1);
  return found[0];
};
const refOf = (element: AnyElement): Ref => (element as unknown as { readonly ref: Ref }).ref;
const playerOf = (tree: ReactNode): PlayerProps => elementsIn(tree).filter(({ type }) => type === LazyHlsPlayer)[0].props as unknown as PlayerProps;

/** A stand-in ResizeObserver class, whose observers the test makes report the width given. */
function fakeObserver() {
  const reporters: Array<(width: number) => void> = [];
  const observed: unknown[] = [];
  const ResizeObserver = jest.fn(function made(callback: (entries: readonly WidthEntry[]) => void) {
    reporters.push((width) => callback([{ contentRect: { width } }]));
    return { observe: (target: unknown) => { observed.push(target); }, disconnect: jest.fn() };
  });
  return { ResizeObserver, observed, report: (width: number) => reporters.forEach((report) => report(width)) };
}

type StandInPage = { readonly win: object; readonly doc: object };

/**
 * Runs the effects with a window holding the ResizeObserver given, whose computed styles say the
 * root's font size is 16 px, and a stand-in document with no element in full screen, then takes
 * them away again.
 */
function withPage<T>(ResizeObserver: unknown, act: (page: StandInPage) => T): T {
  const saved = (["window", "document"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const win = { setTimeout: jest.fn(), clearTimeout: jest.fn(), ResizeObserver, getComputedStyle: () => ({ fontSize: "16px" }) };
  const doc = { addEventListener: jest.fn(), removeEventListener: jest.fn(), fullscreenElement: null, documentElement: { nodeName: "HTML" } };
  Object.defineProperties(globalThis, { window: { configurable: true, value: win }, document: { configurable: true, value: doc } });
  try {
    return act({ win, doc });
  } finally {
    saved.forEach(([name, descriptor]) => {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, descriptor);
    });
  }
}

beforeEach(() => jest.clearAllMocks());

describe("UploadedVideo and its player's width", () => {
  // Changed on purpose for the verify of the board's fix: a layout effect, run again at each change of
  // full screen, where it was a passive one run once; and it hands over the page's document and window,
  // which say the root's font size and whether the frame is in full screen.
  it("watches the frame's width in a layout effect run again at each change of full screen, with the frame, the window's ResizeObserver, the page and its dispatch", () => {
    mount(idle());
    const { tree, effects } = renderOnce();
    const frame = { nodeName: "DIV", clientWidth: 0 };
    refOf(frameOf(tree)).current = frame;
    const { ResizeObserver, observed, report } = fakeObserver();
    // Run one at a time, to see which effect calls it, and what that effect hands back to React.
    const { runs, page } = withPage(ResizeObserver, (standIn) => ({
      page: standIn,
      runs: effects.map(({ effect, deps, layout }) => {
        const before = watched.mock.calls.length;
        const returned = effect();
        return { called: watched.mock.calls.length > before, deps, layout, returned };
      }),
    }));
    const watching = runs.filter(({ called }) => called);
    expect(watching.map(({ deps, layout }) => [deps, layout])).toEqual([[[false], true]]);
    expect(runs.filter(({ layout }) => layout === true)).toHaveLength(1);
    expect(watching[0].returned).toBe(watched.mock.results[0].value);
    expect(watched.mock.calls).toEqual([[{ frame, Observer: ResizeObserver, doc: page.doc, view: page.win, dispatch: mockDispatch }]]);
    expect([watched.mock.calls[0][0].Observer, watched.mock.calls[0][0].doc, watched.mock.calls[0][0].view]).toEqual([ResizeObserver, page.doc, page.win]);
    expect(watched.mock.calls[0][0].doc).toBe(page.doc);
    expect(watched.mock.calls[0][0].view).toBe(page.win);
    expect(observed).toEqual([frame]);
    // The frame's width reaches the reducer: an iPad held upright's player, then P2's laptop's.
    report(488);
    expect(mockHooks.state?.compact).toBe(true);
    report(663);
    expect(mockHooks.state?.compact).toBe(false);
  });

  // The verify of the board's fix: the observer's first report came a frame after a passive effect, so
  // a mid-size player's page painted the window's guess, 64 px of room, then 76 px, and the lesson
  // under it moved 12 px. React renders a layout effect's news before the browser paints.
  it("reads the frame's width as its layout effect runs, so the first paint has the room that width's bar takes, and again in and out of full screen", () => {
    mount(idle());
    const { tree, effects } = renderOnce();
    const frame = { nodeName: "DIV", clientWidth: 498 };
    refOf(frameOf(tree)).current = frame;
    const { ResizeObserver } = fakeObserver();
    withPage(ResizeObserver, () => effects.filter(({ layout }) => layout === true).forEach(({ effect }) => effect()));
    // An 820 px iPad held upright: compact at once, with no report from the observer yet.
    expect(mockHooks.state?.compact).toBe(true);
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-[76px]`);
    // Into full screen the deps change, so React runs it again, and the frame is read again there.
    mockDispatch({ type: "fullScreen", on: true });
    const inFull = renderOnce().effects.filter(({ layout }) => layout === true);
    expect(inFull.map(({ deps }) => deps)).toEqual([[true]]);
    frame.clientWidth = 1180;
    withPage(ResizeObserver, () => inFull.forEach(({ effect }) => effect()));
    expect(mockHooks.state?.compact).toBe(false);
  });

  it("keeps the window's guess for the bar's room until the frame's width is read, then the room of the bar that width draws", () => {
    mount(idle());
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-[76px] sm:pb-16`);
    mockDispatch(compactIs(true));
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-[76px]`);
    mockDispatch(compactIs(false));
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-16`);
  });

  // The room is the bar's height to the pixel, so the bar neither covers the frame's edge nor leaves a gap under it.
  it("keeps under the picture exactly the height of the bar it tells, compact or wide", () => {
    const rooms = [true, false].map((compact) => {
      mount(playerReducer(idle(), compactIs(compact)));
      const { tree } = renderOnce();
      const room = String(frameOf(tree).props.className).split(" ").filter((cls) => cls.startsWith("pb-"));
      return [room, playerOf(tree).bar?.compact, barHeight(compact)];
    });
    expect(rooms).toEqual([[["pb-[76px]"], true, "h-[76px]"], [["pb-16"], false, "h-16"]]);
  });

  // The bar is drawn from its first render with what the frame said: in practice the frame's width
  // is read before the first session comes, and with it the player.
  it("tells the bar whether it is compact: the wide bar until the frame's width says otherwise", () => {
    mount(idle());
    const frameRef = refOf(frameOf(renderOnce().tree));
    const told = [null, true, false].map((compact) => {
      if (compact !== null) mockDispatch(compactIs(compact));
      return playerOf(renderOnce().tree).bar;
    });
    expect(told).toStrictEqual([false, true, false].map((compact) => ({ covered: false, fullScreen: false, compact, frame: frameRef })));
  });

  it("keeps no room in the whole player's full screen, whatever the width, nor in the editor's frame, which has no bar", () => {
    mount(playerReducer(playerReducer(idle(), compactIs(true)), { type: "fullScreen", on: true }));
    const full = renderOnce().tree;
    expect([frameOf(full).props.className, playerOf(full).bar?.compact]).toEqual([FULL_SCREEN_FRAME, true]);
    // The note sits over the picture there, inside the frame (P8).
    expect(elementsIn(frameOf(full)).some(({ type }) => type === VideoNote)).toBe(true);
    mount(playerReducer(idle(), compactIs(true)));
    const editor = renderOnce({ ...PROPS, editor: { handle: { current: null }, preview: null } }).tree;
    expect([frameOf(editor).props.className, "bar" in playerOf(editor)]).toEqual([FRAME, false]);
  });
});
