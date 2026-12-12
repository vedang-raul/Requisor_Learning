// The uploaded lecture video's container and the width of its player (the board's review of option
// B's step 2 of the owner's mock of 11 Dec, player-controls.html): the learner's control bar is the
// compact one, P7 a's look, by the player's own width, not the window's, so the row with the quality
// button never runs past the frame's clipped edge. The container reads its frame's width, the whole
// player's, for its life (watchPlayerWidth), keeps whether the bar is compact in its state, tells the
// bar, and keeps under the picture the room that very bar takes. Until the frame's width is first
// read, the room is the window's guess, as before. Since the verify of that fix, the width is read
// in a layout effect, whose news React renders before the browser paints, so in practice the guess
// is never painted where it is wrong, and again at each change of full screen, with the root's font
// size and whether the frame is in full screen. Board row FBQ-MID (the owner's approved mock of 11
// Dec, od-mocks-fbqmid-1211) gives the bar three looks, the phone bar's a second row where its row
// doesn't fit, and the container keeps which, tells the bar, and keeps the room of that very bar; the
// width's first read is the frame's border box less its border, to the fraction (FBQ-L4).
// uploaded-video.test.ts pins the page's look and
// is at its 800 lines, so this file writes its setup out again, the same way: Jest runs in node,
// with no DOM, and a server render runs no effect, so useReducer, useEffect, useLayoutEffect and
// useRef are stand-ins that keep the refs and the state between renders, and note which effects are
// layout effects. watchPlayerWidth is the real one, watched, on a stand-in ResizeObserver; the other
// helpers are stand-ins.
import * as React from "react";
import { isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { barHeight } from "@/components/lesson/player-bar/bar-room";
import type { BarLook } from "@/lib/player/bar-width";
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

// Changed on purpose for FBQ-MID: the frame's width tells the bar's look and whether the phone bar wraps, in place of compact.
const lookIs = (look: BarLook, wrap = false): PlayerAction => ({ type: "look", look, wrap });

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

/** A stand-in frame whose player box is the width given: its border box, to the fraction, has the 1 px border at each side, and clientWidth rounds. */
const standInFrame = (width: number) => ({ nodeName: "DIV", clientWidth: Math.round(width), getBoundingClientRect: () => ({ width: width + 2 }) });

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
 * root's font size is 16 px and the frame's border 1 px at each side, and a stand-in document with no
 * element in full screen and Larger text off, then takes them away again.
 */
function withPage<T>(ResizeObserver: unknown, act: (page: StandInPage) => T): T {
  const saved = (["window", "document"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const style = { fontSize: "16px", borderLeftWidth: "1px", borderRightWidth: "1px", paddingLeft: "0px", paddingRight: "0px" };
  const win = { setTimeout: jest.fn(), clearTimeout: jest.fn(), ResizeObserver, getComputedStyle: () => style };
  const doc = { addEventListener: jest.fn(), removeEventListener: jest.fn(), fullscreenElement: null, documentElement: { nodeName: "HTML", classList: { contains: () => false } } };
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
    const frame = standInFrame(0);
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
    // The frame's width reaches the reducer: an iPad held upright's player, M3's phone held sideways,
    // P2's laptop's, then a 320 px window's. Changed on purpose for FBQ-MID: the look and the wrap.
    const told = [488, 593, 663, 286].map((width) => {
      report(width);
      return [mockHooks.state?.look, mockHooks.state?.wrap];
    });
    expect(told).toEqual([["phone", false], ["middle", false], ["wide", false], ["phone", true]]);
  });

  // The verify of the board's fix: the observer's first report came a frame after a passive effect, so
  // a mid-size player's page painted the window's guess, 64 px of room, then 76 px, and the lesson
  // under it moved 12 px. React renders a layout effect's news before the browser paints.
  it("reads the frame's width as its layout effect runs, so the first paint has the room that width's bar takes, and again in and out of full screen", () => {
    mount(idle());
    const { tree, effects } = renderOnce();
    const frameRef = refOf(frameOf(tree));
    frameRef.current = standInFrame(498);
    const { ResizeObserver } = fakeObserver();
    withPage(ResizeObserver, () => effects.filter(({ layout }) => layout === true).forEach(({ effect }) => effect()));
    // An 820 px iPad held upright: the phone bar at once, with no report from the observer yet (Q4).
    expect([mockHooks.state?.look, mockHooks.state?.wrap]).toEqual(["phone", false]);
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-[76px]`);
    // Into full screen the deps change, so React runs it again, and the frame is read again there.
    mockDispatch({ type: "fullScreen", on: true });
    const inFull = renderOnce().effects.filter(({ layout }) => layout === true);
    expect(inFull.map(({ deps }) => deps)).toEqual([[true]]);
    frameRef.current = standInFrame(1180);
    withPage(ResizeObserver, () => inFull.forEach(({ effect }) => effect()));
    expect(mockHooks.state?.look).toBe("wide");
  });

  // FBQ-L4: the first read is the frame's border box less its border, to the fraction, as the
  // observer's entries give the width, so a 655.6 px player, whose clientWidth reads 656, the wide
  // bar's start, gets the middle bar's room at once and keeps it at the observer's first report.
  it("reads the first width to the fraction, so a player within a pixel of the wide bar's start keeps the middle bar's room", () => {
    mount(idle());
    const { tree, effects } = renderOnce();
    refOf(frameOf(tree)).current = standInFrame(655.6);
    const { ResizeObserver, report } = fakeObserver();
    withPage(ResizeObserver, () => effects.filter(({ layout }) => layout === true).forEach(({ effect }) => effect()));
    const first = mockHooks.state;
    expect([first?.look, frameOf(renderOnce().tree).props.className]).toEqual(["middle", `${FRAME} pb-16`]);
    report(655.6);
    expect(mockHooks.state).toBe(first);
  });

  // Changed on purpose for FBQ-MID: the middle bar keeps the wide bar's 64 px, and the wrapped phone
  // bar a row more, its height following the text (bar-room.test.ts).
  it("keeps the window's guess for the bar's room until the frame's width is read, then the room of the bar that width draws", () => {
    mount(idle());
    expect(frameOf(renderOnce().tree).props.className).toBe(`${FRAME} pb-[76px] sm:pb-16`);
    const rooms = [lookIs("phone"), lookIs("middle"), lookIs("wide"), lookIs("phone", true)].map((action) => {
      mockDispatch(action);
      return frameOf(renderOnce().tree).props.className;
    });
    expect(rooms).toEqual([`${FRAME} pb-[76px]`, `${FRAME} pb-16`, `${FRAME} pb-16`, `${FRAME} pb-[calc(6.375rem+14px)]`]);
  });

  // The room is the bar's height to the pixel, so the bar neither covers the frame's edge nor leaves a gap under it.
  // Changed on purpose for FBQ-MID: for each of the three looks, and the phone bar wrapped.
  it("keeps under the picture exactly the height of the bar it tells, for each look and the wrap", () => {
    const layouts: ReadonlyArray<readonly [look: BarLook, wrap: boolean]> = [["wide", false], ["middle", false], ["phone", false], ["phone", true]];
    const rooms = layouts.map(([look, wrap]) => {
      mount(playerReducer(idle(), lookIs(look, wrap)));
      const { tree } = renderOnce();
      const room = String(frameOf(tree).props.className).split(" ").filter((cls) => cls.startsWith("pb-"));
      const told = playerOf(tree).bar;
      return [room, told?.look, told?.wrap, barHeight(look, wrap)];
    });
    expect(rooms).toEqual([
      [["pb-16"], "wide", false, "h-16"], [["pb-16"], "middle", false, "h-16"], [["pb-[76px]"], "phone", false, "h-[76px]"],
      [["pb-[calc(6.375rem+14px)]"], "phone", true, "h-[calc(6.375rem+14px)]"],
    ]);
  });

  // The bar is drawn from its first render with what the frame said: in practice the frame's width
  // is read before the first session comes, and with it the player.
  // Changed on purpose for FBQ-MID: the bar is told its look and whether the phone bar wraps.
  it("tells the bar its look and whether it wraps: the wide bar until the frame's width says otherwise", () => {
    mount(idle());
    const frameRef = refOf(frameOf(renderOnce().tree));
    const told = [null, lookIs("phone", true), lookIs("phone"), lookIs("middle"), lookIs("wide")].map((action) => {
      if (action !== null) mockDispatch(action);
      return playerOf(renderOnce().tree).bar;
    });
    const layouts: ReadonlyArray<readonly [look: BarLook, wrap: boolean]> = [["wide", false], ["phone", true], ["phone", false], ["middle", false], ["wide", false]];
    expect(told).toStrictEqual(layouts.map(([look, wrap]) => ({ covered: false, fullScreen: false, look, wrap, frame: frameRef })));
  });

  it("keeps no room in the whole player's full screen, whatever the width, nor in the editor's frame, which has no bar", () => {
    mount(playerReducer(playerReducer(idle(), lookIs("phone", true)), { type: "fullScreen", on: true }));
    const full = renderOnce().tree;
    expect([frameOf(full).props.className, playerOf(full).bar?.look, playerOf(full).bar?.wrap]).toEqual([FULL_SCREEN_FRAME, "phone", true]);
    // The note sits over the picture there, inside the frame (P8).
    expect(elementsIn(frameOf(full)).some(({ type }) => type === VideoNote)).toBe(true);
    mount(playerReducer(idle(), lookIs("phone", true)));
    const editor = renderOnce({ ...PROPS, editor: { handle: { current: null }, preview: null } }).tree;
    expect([frameOf(editor).props.className, "bar" in playerOf(editor)]).toEqual([FRAME, false]);
  });
});
