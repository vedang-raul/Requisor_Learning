// The uploaded lecture video's container in the whole player's full screen (the owner's approved
// mock of 11 Dec, player-controls.html, option B, P8): the learner's control bar puts the frame in
// full screen, not the video, so the bar and the note show there. The frame then fills the screen
// with no edge, corners or room under the picture, the note sits over the picture, and a new version
// leaves the learner there (the approved default that reverses decision 24's exit, D7, for this
// full screen only). uploaded-video.test.ts pins the page's look and is at its 800 lines, so this
// file writes its setup out again, the same way: Jest runs in node, with no DOM, and a server render
// runs no effect, so useReducer, useEffect, useLayoutEffect and useRef are stand-ins that keep the
// refs and the state between renders. The session and timer helpers are stand-ins; watchFullScreen,
// exitFullscreenFor and noteMediaChange are the real ones, watched, run on a stand-in document.
import * as React from "react";
import { createElement, isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { VideoOverlay } from "@/components/lesson/uploaded-video/video-overlay";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import { focusQuietly } from "@/lib/player/page-actions";
import { exitFullscreenFor, watchFullScreen } from "@/lib/player/player-effects";
import { playerReducer, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { DUE, NEW_EDIT, NEW_VERSION, answer, idle, okAt, renewing, report, run } from "./fixtures/player-state-fixtures";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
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
    // The width's effect is a layout effect since the verify of the board's fix: the same stand-in, run by hand like the rest.
    useLayoutEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// Stand-ins for the helpers that ask for sessions or set timers; the full-screen ones are real, watched.
jest.mock("@/lib/player/player-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/player-effects")>("@/lib/player/player-effects");
  const cleanup = (): (() => void) => () => undefined;
  const stubs = ["runSessionRequest", "scheduleRenewal", "watchVisibility", "scheduleSlowLine", "startReread"];
  return {
    ...actual,
    ...Object.fromEntries(stubs.map((name) => [name, jest.fn(cleanup)])),
    watchFullScreen: jest.fn(actual.watchFullScreen),
    exitFullscreenFor: jest.fn(actual.exitFullscreenFor),
  };
});

jest.mock("@/lib/player/page-actions", () => ({
  ...jest.requireActual<typeof import("@/lib/player/page-actions")>("@/lib/player/page-actions"),
  focusQuietly: jest.fn(),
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
type NoteProps = ComponentProps<typeof VideoNote>;

const MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const PROPS: Props = { lessonId: "lesson-1", title: "Week 1: Welcome", media: MEDIA };
// P8: the whole screen is the player. The browser's own rules for an element in full screen make
// it fixed over the whole screen; these take the page's edge, corners, shadow and the bar's room away.
const FULL_SCREEN_FRAME = "h-full w-full overflow-hidden bg-black";
const FULL_SCREEN_BOX = "relative h-full w-full";
const PAGE_FRAME = "overflow-hidden rounded-2xl border border-zinc-200 bg-black shadow-soft pb-[76px] sm:pb-16";

const inFullScreen = (state: PlayerState): PlayerState => playerReducer(state, { type: "fullScreen", on: true });
// The renewal brought a new version, a new render with its own edit: the replacement's note, and the
// count of exits D7 asks for goes up.
const replaced = (): PlayerState => run(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION, edit: NEW_EDIT }), DUE));
// The renewal brought the same version with another edit: the tutor's edit went live (decision 24).
const edited = (): PlayerState => run(renewing(), answer(2, okAt(DUE, { edit: NEW_EDIT }), DUE));

function mount(state?: PlayerState): void {
  Object.assign(mockHooks, freshHooks(state));
}

function renderOnce(props: Props = PROPS): { readonly tree: ReactNode; readonly effects: readonly AskedEffect[] } {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree: ReactNode = UploadedVideo(props);
  return { tree, effects: mockHooks.effects.slice(before) };
}

function markupIn(state: PlayerState): string {
  mount(state);
  return renderToStaticMarkup(createElement(UploadedVideo, PROPS));
}

const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().replace(/&#x27;/g, "'");

type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;

function elementsIn(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn);
  if (!isValidElement<AnyElement["props"]>(node)) return [];
  return [node, ...elementsIn(node.props.children)];
}

/** An element's own children that are elements, which must be of the types given, in that order. */
function childrenAre(element: AnyElement, types: readonly unknown[]): readonly AnyElement[] {
  const { children } = element.props;
  const found = (Array.isArray(children) ? children : [children]).filter((child): child is AnyElement => isValidElement(child));
  expect(found.map(({ type }) => type)).toEqual(types);
  return found;
}

const refOf = (element: AnyElement): Ref => (element as unknown as { readonly ref: Ref }).ref;
const playerOf = (tree: ReactNode): PlayerProps => elementsIn(tree).filter(({ type }) => type === LazyHlsPlayer)[0].props as unknown as PlayerProps;

type FullScreenParts = { readonly frame: AnyElement; readonly box: AnyElement; readonly wrapper: AnyElement; readonly note: AnyElement };

// In full screen: the frame alone in the outer element; in the frame, the aspect box, then the note
// over the picture; in the box, the wrapper around the video, then the overlay.
function fullScreenParts(tree: ReactNode): FullScreenParts {
  const [frame] = childrenAre(tree as AnyElement, ["div"]);
  const [box, note] = childrenAre(frame, ["div", VideoNote]);
  const [wrapper] = childrenAre(box, ["div", VideoOverlay]);
  return { frame, box, wrapper, note };
}

/** A stand-in document: what it shows in full screen, its listeners, and each exit asked of it. */
function fakePage(shown: unknown = null) {
  const listening: Array<readonly [type: string, listener: () => void]> = [];
  const body = { nodeName: "BODY" };
  const doc = {
    body,
    activeElement: body,
    fullscreenElement: shown,
    exitFullscreen: jest.fn(() => Promise.resolve()),
    addEventListener: (type: string, listener: () => void): void => {
      listening.push([type, listener]);
    },
    removeEventListener: (type: string, listener: () => void): void => {
      const at = listening.findIndex(([t, l]) => t === type && l === listener);
      if (at >= 0) listening.splice(at, 1);
    },
  };
  const fire = (type: string): void => listening.filter(([t]) => t === type).forEach(([, listener]) => listener());
  return { doc, fire };
}

/** Runs the effects with the stand-in document and a window on the global object, then takes them away again. */
function withPage<T>(doc: object, act: () => T): T {
  const saved = (["window", "document"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const win = { setTimeout: jest.fn(), clearTimeout: jest.fn() };
  Object.defineProperties(globalThis, { window: { configurable: true, value: win }, document: { configurable: true, value: doc } });
  try {
    return act();
  } finally {
    saved.forEach(([name, descriptor]) => {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, descriptor);
    });
  }
}

beforeEach(() => jest.clearAllMocks());

describe("UploadedVideo in the whole player's full screen (P8)", () => {
  it("watches the page's full screen once for its life, with the document, the frame React attached and its dispatch", () => {
    mount(idle());
    const { tree, effects } = renderOnce();
    const frame = { nodeName: "DIV", focus: jest.fn() };
    refOf(childrenAre(tree as AnyElement, ["div", VideoNote])[0]).current = frame;
    const { doc, fire } = fakePage();
    const watched = jest.mocked(watchFullScreen);
    // Run one at a time, to see which effect calls it, and what that effect hands back to React.
    const runs = withPage(doc, () => effects.map(({ effect, deps }) => {
      const before = watched.mock.calls.length;
      const returned = effect();
      return { called: watched.mock.calls.length > before, deps, returned };
    }));
    const watching = runs.filter(({ called }) => called);
    expect(watching.map(({ deps }) => deps)).toEqual([[]]);
    expect(watching[0].returned).toBe(watched.mock.results[0].value);
    expect(watched.mock.calls).toEqual([[{ doc, frame, dispatch: mockDispatch }]]);
    // The page's news reaches the reducer: Escape or the browser's own exit is news too.
    doc.fullscreenElement = frame;
    fire("fullscreenchange");
    expect(mockHooks.state?.fullScreen).toBe(true);
    doc.fullscreenElement = null;
    fire("fullscreenchange");
    expect(mockHooks.state?.fullScreen).toBe(false);
  });

  it("the frame fills the screen with no edge, corners, shadow or room under the picture, and the picture fills the frame", () => {
    mount(inFullScreen(idle()));
    const { frame, box, wrapper } = fullScreenParts(renderOnce().tree);
    expect([frame.props.tabIndex, frame.props.className, box.props.className, wrapper.props.className]).toEqual([-1, FULL_SCREEN_FRAME, FULL_SCREEN_BOX, "h-full"]);
    expect(markupIn(inFullScreen(idle())).startsWith(`<div><div tabindex="-1" class="${FULL_SCREEN_FRAME}"><div class="${FULL_SCREEN_BOX}"><div class="h-full"><video`)).toBe(true);
  });

  it("during an error the video box is invisible there too (D5), and the error look covers the whole screen", () => {
    mount(inFullScreen(run(idle(), report({ kind: "unsupported" }))));
    const { wrapper } = fullScreenParts(renderOnce().tree);
    expect(wrapper.props.className).toBe("invisible h-full");
    expect(visibleText(markupIn(inFullScreen(run(idle(), report({ kind: "unsupported" })))))).toBe(
      `${PLAYER_WORDS.errors.a.title} ${PLAYER_WORDS.errors.a.detail} ${PLAYER_WORDS.tryAgain}`,
    );
  });

  it("the note sits over the picture inside the frame, the edit's as P8 draws it, and none under the video", () => {
    for (const [state, words] of [[edited(), PLAYER_WORDS.videoEdited], [replaced(), PLAYER_WORDS.videoUpdated]] as const) {
      mount(inFullScreen(state));
      const { note } = fullScreenParts(renderOnce().tree);
      expect(note.props as unknown as NoteProps).toStrictEqual({ message: words, onDismiss: expect.any(Function), overPicture: true });
      const html = markupIn(inFullScreen(state));
      expect(html.indexOf(words)).toBeGreaterThan(html.indexOf('role="status"'));
      expect(html.endsWith("</div></div></div>")).toBe(true);
    }
  });

  it("keeps the note's empty status element over the picture, so a note that comes in full screen is announced", () => {
    mount(inFullScreen(idle()));
    const { note } = fullScreenParts(renderOnce().tree);
    expect(note.props as unknown as NoteProps).toStrictEqual({ message: null, onDismiss: expect.any(Function), overPicture: true });
  });

  it("Dismiss over the picture takes the note down and puts the focus on the video", () => {
    mount(inFullScreen(edited()));
    const { tree } = renderOnce();
    const video = { nodeName: "VIDEO", focus: jest.fn() } as unknown as HTMLMediaElement;
    playerOf(tree).link.media = video;
    (fullScreenParts(tree).note.props as unknown as NoteProps).onDismiss();
    expect(mockHooks.state?.editedNote).toBe(false);
    expect(jest.mocked(focusQuietly).mock.calls).toEqual([[video]]);
  });

  // Changed on purpose for the board's review of step 2: the bar also hears whether it is the compact
  // one, by the frame's width, the wide one until that is read (uploaded-video-width.test.ts).
  // Changed on purpose for FBQ-MID: its look of three, the wide one until then, and the phone bar's wrap.
  it("tells the bar whether the whole player is in full screen, and hands it the frame to put there", () => {
    mount(idle());
    const page = renderOnce().tree;
    const frameRef = refOf(childrenAre(page as AnyElement, ["div", VideoNote])[0]);
    expect(playerOf(page).bar).toStrictEqual({ covered: false, fullScreen: false, look: "wide", wrap: false, frame: frameRef });
    expect(playerOf(page).bar?.frame).toBe(frameRef);
    mockDispatch({ type: "fullScreen", on: true });
    const full = renderOnce().tree;
    expect(playerOf(full).bar).toStrictEqual({ covered: false, fullScreen: true, look: "wide", wrap: false, frame: frameRef });
    expect(playerOf(full).bar?.frame).toBe(frameRef);
  });

  // The approved default (P8): the player stays in full screen when the tutor replaces the video,
  // and the replacement's note shows there, over the picture, with the loading line.
  it("a new version leaves the learner in full screen, with its note over the picture", () => {
    mount(inFullScreen(replaced()));
    const { tree, effects } = renderOnce();
    const frame = { nodeName: "DIV", focus: jest.fn() };
    refOf(fullScreenParts(tree).frame).current = frame;
    const { doc } = fakePage(frame);
    withPage(doc, () => effects.forEach(({ effect }) => effect()));
    expect(jest.mocked(exitFullscreenFor).mock.calls).toEqual([[{ count: 1, doc, link: playerOf(tree).link, frame }]]);
    expect(doc.exitFullscreen).not.toHaveBeenCalled();
    expect(frame.focus).not.toHaveBeenCalled();
    expect(visibleText(markupIn(inFullScreen(replaced())))).toBe(`${PLAYER_WORDS.loading} ${PLAYER_WORDS.videoUpdated} ${PLAYER_WORDS.dismiss}`);
  });

  it("back in the page, everything is where it was: the page's frame, and the note under it", () => {
    mount(run(inFullScreen(idle()), { type: "fullScreen", on: false }));
    const { tree } = renderOnce();
    const [frame, note] = childrenAre(tree as AnyElement, ["div", VideoNote]);
    expect(frame.props.className).toBe(PAGE_FRAME);
    expect(note.props as unknown as NoteProps).toStrictEqual({ message: null, onDismiss: expect.any(Function), className: "mt-3" });
    expect(elementsIn(frame).some(({ type }) => type === VideoNote)).toBe(false);
  });
});
