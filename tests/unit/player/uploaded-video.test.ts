// The uploaded lecture video's container (plan task 4.2.14). Jest runs in node, with no DOM, and a server render runs no effect, so
// useReducer, useEffect, useLayoutEffect and useRef are stand-ins that keep the refs and the state between renders, as React does, and the
// tests call the component, run its effects by hand on a stand-in window and document, and press its buttons through the elements it returns.
// The player's loader, the helpers and the page actions are mocked: what each helper does is player-effects.test.ts's, and the container in a
// browser, with hls.js and full screen, is 4.2.17's; in the whole player's full screen (P8), uploaded-video-full-screen.test.ts's.
import * as React from "react";
import { createElement, isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { PlayerErrorBoundary } from "@/components/lesson/uploaded-video/player-error-boundary";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { VideoOverlay } from "@/components/lesson/uploaded-video/video-overlay";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import type { Playback, PlayerLink, PlayerReport } from "@/lib/player/hls-controller";
import { focusQuietly, reloadPage, signInAgain } from "@/lib/player/page-actions";
import type { PlayerError } from "@/lib/player/playback-errors";
import {
  exitFullscreenFor, noteMediaChange, runSessionRequest, scheduleRenewal, scheduleSlowLine, startReread, watchFullScreen, watchPlayerWidth, watchVisibility,
} from "@/lib/player/player-effects";
import { initialPlayerState, playerReducer, viewOf, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import type { ClockReading } from "@/lib/player/renewal";
import {
  CAPTIONS, DUE, EDIT, NEW_EDIT, NEW_VERSION, NOT_YET_DUE, OPENED, POSTER, SECOND, STOPPED_INSTANCE,
  after, answer, idle, okAt, refusal, refused, renewing, report, rereading, run, watching,
} from "./fixtures/player-state-fixtures";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Ref = { current: unknown };
type PlayerReducer = (state: PlayerState, action: PlayerAction) => PlayerState;

// What React keeps for the one UploadedVideo on the page, kept here by the stand-in hooks: its refs,
// by the order the component asks for them, and its state; and what it asked for and dispatched.
type Hooks = {
  refs: Ref[]; nextRef: number; state: PlayerState | undefined; reducer: PlayerReducer | undefined;
  reducerCalls: (readonly unknown[])[]; effects: AskedEffect[]; dispatched: PlayerAction[];
};

/** A new UploadedVideo's hooks: nothing kept, and the state given, or none for the reducer's initializer to make. */
const freshHooks = (state?: PlayerState): Hooks => ({ refs: [], nextRef: 0, state, reducer: undefined, reducerCalls: [], effects: [], dispatched: [] });
const mockHooks: Hooks = freshHooks();

/** React's dispatch: one function for the component's whole life, which runs the reducer the component handed useReducer. */
function mockDispatch(action: PlayerAction): void {
  mockHooks.dispatched.push(action);
  if (mockHooks.state !== undefined && mockHooks.reducer !== undefined) mockHooks.state = mockHooks.reducer(mockHooks.state, action);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    // Called with an initializer, it runs it on the first render only, as React does.
    useReducer: (reducer: PlayerReducer, arg: unknown, init: (arg: unknown) => PlayerState): [PlayerState, typeof mockDispatch] => {
      mockHooks.reducerCalls.push([reducer, arg, init]);
      mockHooks.reducer = reducer;
      mockHooks.state ??= init(arg);
      return [mockHooks.state, mockDispatch];
    },
    ...Object.fromEntries(["useEffect", "useLayoutEffect"].map((hook) => [hook, (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); }])),
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// Stand-ins for the helpers, each handing back a cleanup of its own. noteMediaChange is the real
// one, watched: what it dispatches is one test's point, and it touches nothing else.
jest.mock("@/lib/player/player-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/player-effects")>("@/lib/player/player-effects");
  const cleanup = (): (() => void) => () => undefined;
  const stubs = ["runSessionRequest", "scheduleRenewal", "watchVisibility", "scheduleSlowLine", "startReread", "exitFullscreenFor", "watchFullScreen", "watchPlayerWidth"];
  return { ...actual, ...Object.fromEntries(stubs.map((name) => [name, jest.fn(cleanup)])), noteMediaChange: jest.fn(actual.noteMediaChange) };
});

// The buttons' page actions, watched and inert. posterUrl stays real, since viewOf builds the poster with it.
jest.mock("@/lib/player/page-actions", () => ({
  ...jest.requireActual<typeof import("@/lib/player/page-actions")>("@/lib/player/page-actions"),
  focusQuietly: jest.fn(), reloadPage: jest.fn(), signInAgain: jest.fn(),
}));

// A stand-in for the player's loader, so neither the player nor hls.js loads: a plain video with
// the poster and the title it was handed.
jest.mock("@/components/lesson/lazy-hls-player", () => {
  const { createElement: make } = jest.requireActual<typeof import("react")>("react");
  return {
    LazyHlsPlayer: ({ poster, title }: { readonly poster?: string; readonly title: string }) =>
      make("video", { "data-stand-in": "player", poster, "aria-label": title }),
  };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const SOURCE = join(__dirname, "..", "..", "..", "src", "components", "lesson", "uploaded-video", "uploaded-video.tsx");

type Props = ComponentProps<typeof UploadedVideo>;
type PlayerProps = ComponentProps<typeof LazyHlsPlayer>;
type OverlayProps = ComponentProps<typeof VideoOverlay>;
type NoteProps = ComponentProps<typeof VideoNote>;
type BoundaryProps = ComponentProps<typeof PlayerErrorBoundary>;

const LESSON_ID = "lesson-1";
const TITLE = "Week 1: Welcome";
// Frozen, as a course read gives it (lesson-video-mask.ts), so nothing can write into it.
const MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const PROPS: Props = { lessonId: LESSON_ID, title: TITLE, media: MEDIA };
// The YouTube frame's look (video-embed.tsx), and the focus target for Try again (D16). Changed on purpose for the owner's mock of 11 Dec,
// option B: a learner's frame keeps the room for the control bar under the picture from the start (bar-room.ts); the editor's keeps none.
const FRAME = "overflow-hidden rounded-2xl border border-zinc-200 bg-black shadow-soft pb-[76px] sm:pb-16";
const FRAME_OPEN = `<div tabindex="-1" class="${FRAME}">`;
// The silent black box that holds the video's place before the first session.
const BLACK_BOX = '<div aria-hidden="true" class="aspect-video w-full bg-black"></div>';
const POSTER_NOW = `${POSTER}?v=${EDIT}`;
const playerMarkup = (poster: string): string => `<video data-stand-in="player" poster="${poster}" aria-label="${TITLE}"></video>`;

// The reports that lead to each error from idle: unsupported, a 503, a 429 and a 401 (D3).
const ERROR_REPORTS: Readonly<Record<PlayerError, PlayerReport>> = {
  a: { kind: "unsupported" }, b: { kind: "failed", status: 503, at: null }, c: refusal(null, 429), d: refusal(null, 401),
};
const ERRORS = Object.keys(ERROR_REPORTS) as readonly PlayerError[];

// The player's states, each reached through the real reducer, as player-state.test.ts reaches them.
// The first session came back, and hls.js hasn't parsed its playlist yet.
const opened = (): PlayerState => run(initialPlayerState(), answer(1, okAt(OPENED)));
const starting = (): PlayerState => run(idle(), report({ kind: "play" }));
const failedWith = (error: PlayerError): PlayerState => run(idle(), report(ERROR_REPORTS[error]));
const failedFirst = (): PlayerState => run(initialPlayerState(), answer(1, refused(503))); // An error before any session.
// The renewal came back 404 while the video played: the lesson is read again, with the player still there.
const rereadingWithSession = (): PlayerState => run(renewing(), answer(2, refused(404), DUE));
// The renewal brought a new version, a new render with its own edit: the note shows, and the page leaves full screen (D7).
const replaced = (): PlayerState => run(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION, edit: NEW_EDIT }), DUE));
// Then an error and Try again: a new mountKey, and a request out.
const retriedAfterReplace = (): PlayerState => run(replaced(), report({ kind: "ready" }), report({ kind: "unsupported" }), { type: "retry" });
const caughtFromIdle = (): PlayerState => run(idle(), { type: "caught" });

const shownStates = (): readonly PlayerState[] => [
  initialPlayerState(), opened(), idle(), starting(), watching(), ...ERRORS.map(failedWith), failedFirst(),
  rereading(), rereadingWithSession(), replaced(), caughtFromIdle(),
];

/** The state's playback, which the reports below name. */
function playbackOf(state: PlayerState): Playback {
  if (state.playback === null) throw new Error("the state has no playback to report on");
  return state.playback;
}

/** A new UploadedVideo on the page, in the state given or the reducer's first, with nothing kept from before. */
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

/** One render, written out as a server writes it. */
function markup(props: Props = PROPS): string {
  mockHooks.nextRef = 0;
  return renderToStaticMarkup(createElement(UploadedVideo, props));
}

/** The markup of a new UploadedVideo in the state given. */
function markupIn(state: PlayerState, props: Props = PROPS): string {
  mount(state);
  return markup(props);
}

// Every word a viewer can read: tags dropped, gaps collapsed to one space, and ' read back from React's &#x27;.
const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().replace(/&#x27;/g, "'");

type AnyProps = { readonly [prop: string]: unknown; readonly children?: ReactNode };
type AnyElement = ReactElement<AnyProps>;

/** The elements in a tree the component returns, depth first. Nothing renders it, so no handler is dropped. */
function elementsIn(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn);
  if (!isValidElement<AnyProps>(node)) return [];
  return [node, ...elementsIn(node.props.children)];
}

/** An element's own children that are elements. */
function childrenOf(element: AnyElement): readonly AnyElement[] {
  const { children } = element.props;
  return (Array.isArray(children) ? children : [children]).filter((child): child is AnyElement => isValidElement(child));
}

/** The ref React keeps beside an element's props: the markup leaves it out. */
const refOf = (element: AnyElement): Ref => (element as unknown as { readonly ref: Ref }).ref;

/** The one element of the type in the tree. */
function only(tree: ReactNode, type: unknown): AnyElement {
  const found = elementsIn(tree).filter((element) => element.type === type);
  expect(found).toHaveLength(1);
  return found[0];
}

const playerOf = (tree: ReactNode): PlayerProps => only(tree, LazyHlsPlayer).props as unknown as PlayerProps;
const overlayOf = (tree: ReactNode): OverlayProps => only(tree, VideoOverlay).props as unknown as OverlayProps;
const noteOf = (tree: ReactNode): NoteProps => only(tree, VideoNote).props as unknown as NoteProps;
const linkOf = (tree: ReactNode): PlayerLink => playerOf(tree).link;

function boundaryOf(tree: ReactNode): { readonly key: string | null; readonly props: BoundaryProps } {
  const element = only(tree, PlayerErrorBoundary);
  return { key: element.key === null ? null : String(element.key), props: element.props as unknown as BoundaryProps };
}

/** An element's own children that are elements, which must be of the types given, in that order. */
function childrenAre(element: AnyElement, types: readonly unknown[]): readonly AnyElement[] {
  const children = childrenOf(element);
  expect(children.map(({ type }) => type)).toEqual(types);
  return children;
}

type Parts = { readonly frame: AnyElement; readonly box: AnyElement; readonly wrapper: AnyElement; readonly overlay: AnyElement; readonly note: AnyElement };

// The parts of a render, each where the plan's markup puts it, and nothing else: the frame and the
// note under it; in the frame, the aspect box alone; in the box, the wrapper around the video, then the overlay.
function partsOf(tree: ReactNode): Parts {
  expect(isValidElement(tree)).toBe(true);
  const [frame, note] = childrenAre(tree as AnyElement, ["div", VideoNote]);
  const [box] = childrenAre(frame, ["div"]);
  const [wrapper, overlay] = childrenAre(box, ["div", VideoOverlay]);
  return { frame, box, wrapper, overlay, note };
}

/** Whether React would run an effect again: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

type Page = { readonly win: { readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock }; readonly doc: { readonly nodeName: string } };

// Runs something with a stand-in window and document on the global object, where the effects and
// the buttons find them in a browser, then takes them away again: a server render has neither.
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

const HELPERS = { runSessionRequest, scheduleRenewal, watchVisibility, scheduleSlowLine, startReread, noteMediaChange, exitFullscreenFor, watchFullScreen, watchPlayerWidth };
type HelperName = keyof typeof HELPERS;
const HELPER_NAMES = Object.keys(HELPERS) as readonly HelperName[];
const helperMock = (name: HelperName): jest.Mock => HELPERS[name] as unknown as jest.Mock;

// What running an effect did: the helper it called, or null for none, and what it handed it; the
// effect's deps; and what the effect handed back to React, beside what the helper handed back to it.
type EffectRun = {
  readonly helper: HelperName | null; readonly input: unknown; readonly deps: DependencyList | undefined;
  readonly returned: unknown; readonly cleanup: unknown;
};

/** Runs each effect, as React does after a commit, and says which helper each called, with what, and what came back. */
function runEffects(effects: readonly AskedEffect[]): readonly EffectRun[] {
  return effects.map(({ effect, deps }) => {
    const before = HELPER_NAMES.map((name) => helperMock(name).mock.calls.length);
    const returned = effect();
    const called = HELPER_NAMES.filter((name, index) => helperMock(name).mock.calls.length > before[index]);
    expect(called.length).toBeLessThanOrEqual(1);
    const helper = called[0] ?? null;
    const mock = helper === null ? undefined : helperMock(helper).mock;
    return { helper, input: mock?.calls.at(-1)?.[0], deps, returned, cleanup: mock?.results.at(-1)?.value };
  });
}

/** What the effects handed the helper, typed as the helper takes it. */
function inputOf<K extends HelperName>(runs: readonly EffectRun[], name: K): Parameters<(typeof HELPERS)[K]>[0] {
  const found = runs.find(({ helper }) => helper === name);
  expect(found).toBeDefined();
  return found?.input as Parameters<(typeof HELPERS)[K]>[0];
}

// The plan's deps for each helper's effect, read from the state and the props (4.2.13's pairing).
const DEPS_OF: Readonly<Record<HelperName, (state: PlayerState, props: Props) => DependencyList>> = {
  runSessionRequest: (state) => [state.request?.id],
  scheduleRenewal: (state) => [state.clock],
  watchVisibility: () => [], watchFullScreen: () => [], watchPlayerWidth: (state) => [state.fullScreen], // the frame's width, again in and out of full screen (changed on purpose)
  scheduleSlowLine: (state) => [state.phase],
  startReread: (state) => [state.rereadOf],
  noteMediaChange: (_state, props) => [props.media],
  exitFullscreenFor: (state) => [state.fullscreenExits],
};

/** Every node under root, root included. Comments aren't nodes, so they never count. */
function nodesOf(root: ts.Node): readonly ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(root, (child) => { children.push(child); });
  return [root, ...children.flatMap(nodesOf)];
}

/** A stand-in for an element that can take focus, such as the frame or the video. */
const focusable = (nodeName: string): { readonly nodeName: string; readonly focus: jest.Mock } => ({ nodeName, focus: jest.fn() });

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

describe("UploadedVideo", () => {
  it("holds the player state in useReducer(playerReducer, undefined, initialPlayerState)", () => {
    mount();
    renderOnce();
    renderOnce();
    const asked = [playerReducer, undefined, initialPlayerState];
    expect(mockHooks.reducerCalls).toStrictEqual([asked, asked]);
    // So the first render's state is the reducer's first: opening, with the first session request out.
    expect(mockHooks.state).toStrictEqual(initialPlayerState());
  });

  it("opening shows P2 b on black, then P2 a over the poster", () => {
    // Before the first session: the loading line over the black box, with no poster under it.
    mount();
    expect(overlayOf(renderOnce().tree).view).toStrictEqual(viewOf(initialPlayerState()).overlay);
    const onBlack = markup();
    expect(onBlack).toContain(`<div class="relative aspect-video w-full"><div>${BLACK_BOX}</div>`);
    expect(onBlack).not.toContain("poster=");
    expect(visibleText(onBlack)).toBe(PLAYER_WORDS.loading);
    // The first session came back: the player and its poster, under the loading line until hls.js is ready.
    const state = opened();
    expect(state.phase).toBe("opening");
    mount(state);
    expect(overlayOf(renderOnce().tree).view).toStrictEqual(viewOf(state).overlay);
    const overPoster = markup();
    expect(overPoster).toContain(`<div class="relative aspect-video w-full"><div>${playerMarkup(POSTER_NOW)}</div>`);
    expect(visibleText(overPoster)).toBe(PLAYER_WORDS.loading);
  });

  // P1: the player alone, nothing of the container's over it, and both status elements there, empty (D7, D11).
  it("idle shows the player alone", () => {
    expect(markupIn(idle())).toBe(
      `<div>${FRAME_OPEN}<div class="relative aspect-video w-full">`
      + `<div>${playerMarkup(POSTER_NOW)}</div><div class="sr-only"><div role="status"></div></div>`
      + '</div></div><div><p role="status"></p></div></div>',
    );
  });

  it("starting shows P2 a", () => {
    const state = starting();
    expect(state.phase).toBe("starting");
    mount(state);
    expect(overlayOf(renderOnce().tree).view).toStrictEqual(viewOf(state).overlay);
    const html = markup();
    expect(html).toContain(`<div>${playerMarkup(POSTER_NOW)}</div>`);
    expect(visibleText(html)).toBe(PLAYER_WORDS.loading);
  });

  it("each error shows its overlay and makes the video box invisible", () => {
    for (const error of ERRORS) {
      mount(failedWith(error));
      const { wrapper, overlay } = partsOf(renderOnce().tree);
      expect(wrapper.props.className).toBe("invisible");
      expect(overlay.props.view).toStrictEqual({ kind: "error", error });
      const html = markup();
      // The video stays in the box, which hides it and its controls (D5).
      expect(html).toContain(`<div class="invisible">${playerMarkup(POSTER_NOW)}</div>`);
      const { title, detail } = PLAYER_WORDS.errors[error];
      expect(visibleText(html)).toBe(`${title} ${detail} ${error === "d" ? PLAYER_WORDS.signIn : PLAYER_WORDS.tryAgain}`);
    }
    // An error before any session hides the black box the same way.
    expect(markupIn(failedFirst())).toContain(`<div class="invisible">${BLACK_BOX}</div>`);
  });

  it("rereading shows P2", () => {
    for (const state of [rereading(), rereadingWithSession()]) {
      expect(state.phase).toBe("rereading");
      mount(state);
      expect(overlayOf(renderOnce().tree).view).toStrictEqual(viewOf(state).overlay);
      expect(visibleText(markup())).toBe(PLAYER_WORDS.loading);
    }
  });

  it("the note shows under the video", () => {
    const state = replaced();
    expect(state.updatedNote).toBe(true);
    mount(state);
    const { frame, note } = partsOf(renderOnce().tree);
    expect(note.props).toStrictEqual({ message: PLAYER_WORDS.videoUpdated, onDismiss: expect.any(Function), className: "mt-3" });
    // Under the frame, not over the video: it covers nothing (D7).
    expect(elementsIn(frame).some(({ type }) => type === VideoNote)).toBe(false);
    const html = markup();
    expect(visibleText(html)).toBe(`${PLAYER_WORDS.loading} ${PLAYER_WORDS.videoUpdated} ${PLAYER_WORDS.dismiss}`);
    expect(html.indexOf(PLAYER_WORDS.videoUpdated)).toBeGreaterThan(html.indexOf(PLAYER_WORDS.loading));
    // With nothing to say, the note's status element stays on the page, empty, so the note is announced when it comes.
    mount(idle());
    expect(noteOf(renderOnce().tree)).toStrictEqual({ message: null, onDismiss: expect.any(Function), className: "mt-3" });
  });

  it("mounts the player only after a session returned a src", () => {
    // Before any session, and after a first request that failed: the black box, and no player.
    for (const state of [initialPlayerState(), failedFirst()]) {
      mount(state);
      const { tree } = renderOnce();
      const { wrapper } = partsOf(tree);
      expect(elementsIn(tree).filter(({ type }) => type === LazyHlsPlayer || type === PlayerErrorBoundary)).toEqual([]);
      const [blackBox] = childrenAre(wrapper, ["div"]);
      expect(blackBox.props).toStrictEqual({ "aria-hidden": "true", className: "aspect-video w-full bg-black" });
    }
    // Once a session came back: the player inside its boundary, in the box's place.
    mount(opened());
    const [boundary] = childrenAre(partsOf(renderOnce().tree).wrapper, [PlayerErrorBoundary]);
    childrenAre(boundary, [LazyHlsPlayer]);
  });

  it("keys the boundary by mountKey and keeps the player mounted after an error", () => {
    const state = watching();
    mount(state);
    const before = renderOnce().tree;
    expect(boundaryOf(before).key).toBe("0");
    // An error stops hls.js, with a null playback, but leaves the boundary and the video where they
    // were, under the same key, so the learner stays in full screen (D5).
    mockHooks.state = run(state, report(refusal(null, 429)));
    expect(mockHooks.state.phase).toBe("error");
    const during = renderOnce().tree;
    expect(boundaryOf(during).key).toBe("0");
    expect(playerOf(during).playback).toBeNull();
    expect(playerOf(during).link).toBe(playerOf(before).link);
    // Only Try again changes the key, which remounts the boundary and the video.
    mockDispatch({ type: "retry" });
    expect(boundaryOf(renderOnce().tree).key).toBe("1");
  });

  it("passes the poster with ?v=, the lesson title, the session's captions and the learner's bar, uncovered and in the page while idle", () => {
    const state = run(initialPlayerState(), answer(1, okAt(OPENED, { captions: CAPTIONS })), report({ kind: "ready" }));
    mount(state);
    const bar = { covered: false, fullScreen: false, compact: false, frame: { current: null } }; // Changed on purpose for P8 (full screen, the frame), and for the compact bar by the frame's width.
    expect(playerOf(renderOnce().tree)).toStrictEqual({ playback: state.playback, link: expect.any(Object), poster: POSTER_NOW, title: TITLE, captions: CAPTIONS, bar });
    // Without a poster, none: the video shows black until it plays.
    mount(run(initialPlayerState(), answer(1, okAt(OPENED, { poster: null }))));
    expect(playerOf(renderOnce().tree).poster).toBeUndefined();
    // A new version's poster carries its render's edit, so the browser fetches the new poster (D14, task 4.R-F).
    mount(replaced());
    expect(playerOf(renderOnce().tree).poster).toBe(`${POSTER}?v=${NEW_EDIT}`);
  });

  it("the frame has tabIndex -1", () => {
    for (const state of [initialPlayerState(), idle(), failedWith("a"), replaced()]) {
      mount(state);
      const { frame } = partsOf(renderOnce().tree);
      expect([frame.props.tabIndex, frame.props.className]).toEqual([-1, FRAME]);
      // With a ref, so Try again, Dismiss and the full-screen exit can focus it (D16).
      expect(refOf(frame)).toStrictEqual({ current: null });
      expect(markup()).toContain(FRAME_OPEN);
    }
  });

  it("each effect calls its helper with the right arguments and exact deps", () => {
    const [onEnded, onRefused] = [jest.fn(), jest.fn()];
    const props: Props = { ...PROPS, onEnded, onRefused };
    // Each argument must come from its own field, so the states differ in each: rereadOf 2, fullscreenExits 1 under mountKey 0.
    const states = [renewing(), rereadingWithSession(), replaced(), retriedAfterReplace()];
    expect(states.map(({ phase, rereadOf, fullscreenExits, mountKey }) => [phase, rereadOf, fullscreenExits, mountKey]))
      .toEqual([["watching", null, 0, 0], ["rereading", 2, 0, 0], ["opening", null, 1, 0], ["opening", null, 1, 1]]);
    const runs = states.map((state) => {
      mount(state);
      const { tree, effects } = renderOnce(props);
      const frame = focusable("DIV");
      refOf(partsOf(tree).frame).current = frame;
      const link = linkOf(tree);
      return onPage((page) => {
        const ran = runEffects(effects);
        // The callback refs' two effects come first, call no helper and hand back nothing; then one effect for each helper.
        expect(ran.slice(0, 2).map(({ helper, returned }) => [helper, returned])).toEqual([[null, undefined], [null, undefined]]);
        expect(ran.slice(2).map(({ helper }) => helper).sort()).toEqual([...HELPER_NAMES].sort());
        const timers = { setTimer: page.win.setTimeout, clearTimer: page.win.clearTimeout };
        const [dispatch, now] = [mockDispatch, expect.any(Function)];
        expect(inputOf(ran, "runSessionRequest")).toStrictEqual({ request: state.request, lessonId: LESSON_ID, fetchFn: fetch, now, dispatch });
        expect(inputOf(ran, "scheduleRenewal")).toStrictEqual({ clock: state.clock, now, ...timers, dispatch });
        expect(inputOf(ran, "watchVisibility")).toStrictEqual({ doc: page.doc, now, dispatch });
        expect(inputOf(ran, "scheduleSlowLine")).toStrictEqual({ phase: state.phase, ...timers, dispatch });
        expect(inputOf(ran, "startReread")).toStrictEqual({
          rereadOf: state.rereadOf, handled: { current: null }, win: page.win, now, onRefused: expect.any(Function), ...timers, dispatch,
        });
        expect(inputOf(ran, "noteMediaChange")).toStrictEqual({ dispatch });
        expect(inputOf(ran, "exitFullscreenFor")).toStrictEqual({ count: state.fullscreenExits, doc: page.doc, link, frame });
        // The very objects, as the helpers use them: the page's own document and window, the link the
        // controller writes media into, and the frame React attached.
        expect(inputOf(ran, "watchVisibility").doc).toBe(page.doc);
        expect(inputOf(ran, "exitFullscreenFor").doc).toBe(page.doc);
        expect(inputOf(ran, "startReread").win).toBe(page.win);
        expect(inputOf(ran, "exitFullscreenFor").link).toBe(link);
        expect(inputOf(ran, "exitFullscreenFor").frame).toBe(frame);
        // The deps follow the state field by field, so React runs each effect again exactly when its field changes.
        const expected = ran.map(({ helper }, index) => (helper === null ? [index === 0 ? onEnded : onRefused] : DEPS_OF[helper](state, props)));
        expect(ran.map(({ deps }) => deps)).toStrictEqual(expected);
        expect(ran.filter(({ deps }, index) => rerunsFor(deps, expected[index]))).toEqual([]);
        return ran;
      });
    });
    // Each helper's effect hands React the helper's own cleanup.
    expect(runs.flat().filter(({ helper, returned, cleanup }) => helper !== null && (returned !== cleanup || typeof returned !== "function"))).toEqual([]);
    // onRefused calls the onRefused the page passed.
    inputOf(runs[0], "startReread").onRefused?.();
    expect(onRefused.mock.calls).toEqual([[]]);
    // handled outlives the render, as a ref does, so a second run for the same refusal never asks again (D12).
    const again = onPage(() => runEffects(renderOnce(props).effects));
    expect(inputOf(again, "startReread").handled).toBe(inputOf(runs[runs.length - 1], "startReread").handled);
  });

  it("reports every end to onEnded and to the reducer", () => {
    // It answers how many actions the reducer had by then: the reducer hears first, so a throw from onEnded can't keep the end from it.
    const onEnded = jest.fn(() => mockHooks.dispatched.length);
    const state = watching();
    const playback = playbackOf(state);
    mount(state);
    const link = linkOf(renderOnce({ ...PROPS, onEnded }).tree);
    const ended: PlayerReport = { kind: "ended" };
    // Two ends, then a replaced instance's: the element really ended, though the reducer drops that report (4.2.12a).
    const sent = [playback, playback, STOPPED_INSTANCE];
    sent.forEach((from) => link.report(ended, from));
    expect(onEnded.mock.calls).toEqual([[], [], []]);
    expect(mockHooks.dispatched).toStrictEqual(sent.map((from) => ({ type: "player", report: ended, from, at: OPENED })));
    // Each report names its playback, the very object, which the reducer compares (4.2.12a).
    expect(mockHooks.dispatched.map((action, index) => action.type === "player" && action.from === sent[index])).toEqual([true, true, true]);
    // Any other report goes to the reducer alone.
    link.report({ kind: "pause" }, playback);
    expect(onEnded).toHaveBeenCalledTimes(3);
    expect(mockHooks.dispatched).toHaveLength(4);
    // Whatever the state rendered: after a new version nothing plays, and the replaced instance's end still counts.
    mount(replaced());
    linkOf(renderOnce({ ...PROPS, onEnded }).tree).report(ended, STOPPED_INSTANCE);
    expect(onEnded.mock.results.map(({ value }) => value)).toEqual([1, 2, 3, 1]);
    // Without an onEnded, an end goes to the reducer alone.
    mount(state);
    linkOf(renderOnce().tree).report(ended, playback);
    expect(mockHooks.dispatched).toStrictEqual([{ type: "player", report: ended, from: playback, at: OPENED }]);
  });

  it("Try again dispatches retry and focuses the frame", () => {
    for (const error of ["a", "b", "c"] as const) {
      mount(failedWith(error));
      const { tree } = renderOnce();
      const frame = focusable("DIV");
      refOf(partsOf(tree).frame).current = frame;
      jest.mocked(focusQuietly).mockClear();
      onPage(() => overlayOf(tree).onTryAgain());
      expect(mockHooks.dispatched).toStrictEqual([{ type: "retry" }]);
      // Each stand-in carries a jest.fn of its own, so toEqual tells them apart as toBe would.
      expect(jest.mocked(focusQuietly).mock.calls).toEqual([[frame]]);
      expect(reloadPage).not.toHaveBeenCalled();
      // The reducer then asks for a new session and remounts the video under a new key (D4, D5).
      expect(mockHooks.state).toMatchObject({ phase: "opening", mountKey: 1, request: { reason: "retry" } });
    }
  });

  it("Try again after a caught error reloads the page", () => {
    mount(idle());
    const before = renderOnce().tree;
    // The boundary caught a throw from the player: P4 a, whose Try again reloads the page (D9).
    boundaryOf(before).props.onCatch();
    expect(mockHooks.dispatched).toStrictEqual([{ type: "caught" }]);
    const after = renderOnce().tree;
    expect(overlayOf(after).view).toStrictEqual({ kind: "error", error: "a" });
    onPage((page) => {
      overlayOf(after).onTryAgain();
      expect(jest.mocked(reloadPage).mock.calls).toEqual([[page.win]]);
    });
    expect(mockHooks.dispatched).toStrictEqual([{ type: "caught" }]);
    expect(focusQuietly).not.toHaveBeenCalled();
  });

  it("Dismiss focuses the video, or the frame without one", () => {
    mount(replaced());
    const { tree } = renderOnce();
    const frame = focusable("DIV");
    refOf(partsOf(tree).frame).current = frame;
    const link = linkOf(tree);
    const video = focusable("VIDEO") as unknown as HTMLMediaElement;
    link.media = video;
    noteOf(tree).onDismiss();
    expect(mockHooks.dispatched).toStrictEqual([{ type: "dismiss" }]);
    expect(mockHooks.state?.updatedNote).toBe(false);
    // With no video on the page, the frame takes focus.
    link.media = null;
    noteOf(tree).onDismiss();
    expect(jest.mocked(focusQuietly).mock.calls).toEqual([[video], [frame]]);
  });

  it("Sign in calls signInAgain", () => {
    mount(failedWith("d"));
    const { tree } = renderOnce();
    onPage((page) => {
      overlayOf(tree).onSignIn();
      expect(jest.mocked(signInAgain).mock.calls).toEqual([[page.win]]);
    });
    // And nothing else: no session request, no focus and no reload of its own (D13).
    expect(mockHooks.dispatched).toEqual([]);
    expect(focusQuietly).not.toHaveBeenCalled();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  // VideoEmbed's YouTube frame holds a link bar under its box, "Open ... on YouTube"; this one holds the box alone (mock P1).
  it("renders no YouTube bar", () => {
    for (const state of shownStates()) {
      mount(state);
      partsOf(renderOnce().tree);
      const html = markup();
      expect(html).toContain(FRAME_OPEN);
      expect(html).not.toMatch(/youtube/i);
      expect(html).not.toContain("<a");
    }
  });

  // Security review F2c, note 2: a new playback object makes HlsPlayer rebuild hls.js and fetch its
  // playlists again, so the container hands over the reducer's own object, never a copy.
  it("a re-render with unchanged state hands LazyHlsPlayer the identical playback object", () => {
    const state = watching();
    mount(state);
    const handed = [renderOnce().tree, renderOnce().tree].map((tree) => playerOf(tree).playback);
    expect(handed.map((playback) => playback === state.playback)).toEqual([true, true]);
    // A step that leaves the playback, such as a pause, makes a new state and hands over the same object.
    mockHooks.state = run(state, report({ kind: "pause" }));
    expect(mockHooks.state).not.toBe(state);
    expect(playerOf(renderOnce().tree).playback).toBe(state.playback);
  });

  // Security review F2b, note 1: a key from the lesson or its media would remount the player on each catalog
  // reload, emptying the handled-refusal ref, so 404, re-read, reload and remount could loop. The parse sees every key.
  it("the only key is the boundary's mountKey: none comes from the lesson or the media object", () => {
    const source = ts.createSourceFile(SOURCE, readFileSync(SOURCE, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const nodes = nodesOf(source);
    const keys = nodes.filter(ts.isJsxAttribute).filter(({ name }) => ts.isIdentifier(name) && name.text === "key")
      .map((attribute) => `${attribute.parent.parent.tagName.getText(source)} key=${attribute.initializer?.getText(source) ?? ""}`);
    expect(keys).toEqual(["PlayerErrorBoundary key={mountKey}"]);
    // A spread, or an element made or copied by a call, could carry a key past the check above.
    const otherWays = nodes
      .filter((node) => ts.isJsxSpreadAttribute(node) || (ts.isIdentifier(node) && ["createElement", "cloneElement"].includes(node.text)))
      .map((node) => node.getText(source));
    expect(otherWays).toEqual([]);
  });

  it("a fresh media object with the same content dispatches mediaChanged but keeps the player mounted", () => {
    const fresh: LessonMedia = { status: "ready", hasCaptions: false };
    expect(fresh).toEqual(MEDIA);
    mount(idle());
    const first = renderOnce();
    onPage(() => runEffects(first.effects));
    jest.clearAllMocks();
    mockHooks.dispatched.length = 0;
    const second = renderOnce({ ...PROPS, media: fresh });
    // React runs again only the effects whose deps changed: here, the [media] one alone.
    const again = second.effects.filter(({ deps }, index) => rerunsFor(first.effects[index].deps, deps));
    expect(again).toHaveLength(1);
    onPage(() => runEffects(again));
    expect(HELPER_NAMES.filter((name) => helperMock(name).mock.calls.length > 0)).toEqual(["noteMediaChange"]);
    expect(mockHooks.dispatched).toStrictEqual([{ type: "mediaChanged" }]);
    // The boundary keeps its key, and the player its playback and link, so React keeps the video mounted.
    expect(boundaryOf(second.tree).key).toBe(boundaryOf(first.tree).key);
    expect(playerOf(second.tree).playback).toBe(playerOf(first.tree).playback);
    expect(playerOf(second.tree).link).toBe(playerOf(first.tree).link);
    // During a re-read, the same fresh object ends it in P4 a, with the video still in place (D12).
    mount(rereadingWithSession());
    const reading = renderOnce();
    const changed = renderOnce({ ...PROPS, media: fresh });
    onPage(() => runEffects(changed.effects.filter(({ deps }, index) => rerunsFor(reading.effects[index].deps, deps))));
    const shown = renderOnce({ ...PROPS, media: fresh }).tree;
    expect(overlayOf(shown).view).toStrictEqual({ kind: "error", error: "a" });
    expect(boundaryOf(shown).key).toBe(boundaryOf(reading.tree).key);
    expect(playerOf(shown).link).toBe(playerOf(reading.tree).link);
  });

  // D6: HlsPlayer's effect runs again only for a new playback, so the controller keeps the link it
  // was handed and reads report and renewalDue from it as it uses them.
  it("the link is one object for the player's whole life, with report and renewalDue set at each render", () => {
    const state = renewing();
    mount(state);
    const first = linkOf(renderOnce().tree);
    expect(first).toStrictEqual({ carry: null, media: null, report: expect.any(Function), renewalDue: expect.any(Function) });
    const { report: firstReport, renewalDue: firstRenewalDue } = first;
    // What the controller writes stays: the container sets only report and renewalDue.
    const carry = { time: 12, paused: false, rate: 1.5 };
    const video = focusable("VIDEO") as unknown as HTMLMediaElement;
    first.carry = carry;
    first.media = video;
    const second = linkOf(renderOnce().tree);
    expect(second).toBe(first);
    expect(second.carry).toBe(carry);
    expect(second.media).toBe(video);
    expect([second.report === firstReport, second.renewalDue === firstRenewalDue]).toEqual([false, false]);
    // renewalDue weighs the newest render's state at the clocks' reading as it is asked.
    clocksRead(NOT_YET_DUE);
    expect(second.renewalDue()).toBe(false);
    clocksRead(DUE);
    expect(second.renewalDue()).toBe(true);
    // The renewal came back with the same version: a new clock, a new playback object, the same link.
    mockHooks.state = run(state, answer(2, okAt(DUE), DUE));
    const third = linkOf(renderOnce().tree);
    expect(third).toBe(first);
    expect(third.renewalDue()).toBe(false);
    // Before any session, nothing is due.
    mount();
    renderOnce();
    const opening = mockHooks.refs.map(({ current }) => current).find((current) => current !== null && typeof current === "object" && "renewalDue" in current);
    expect((opening as PlayerLink | undefined)?.renewalDue()).toBe(false);
  });

  // As VideoEmbed keeps its onEnded (video-embed.tsx), so a new callback restarts nothing; and before every
  // helper's effect, so a refusal that comes in the same commit as a new onRefused tells the new one.
  it("keeps onEnded and onRefused in refs that effects update before the helpers run, so a new callback restarts nothing", () => {
    const [endedA, endedB, refusedA, refusedB] = [jest.fn(), jest.fn(), jest.fn(), jest.fn()];
    const state = watching();
    const playback = playbackOf(state);
    mount(state);
    const first = renderOnce({ ...PROPS, onEnded: endedA, onRefused: refusedA });
    const runs = onPage(() => runEffects(first.effects));
    const toldRefused = inputOf(runs, "startReread").onRefused;
    const link = linkOf(first.tree);
    const second = renderOnce({ ...PROPS, onEnded: endedB, onRefused: refusedB });
    // Only the callback refs' effects see new deps, and they come before every helper's.
    const again = second.effects.flatMap(({ deps }, index) => (rerunsFor(first.effects[index].deps, deps) ? [index] : []));
    expect(again).toEqual([0, 1]);
    const calls = (): readonly number[] => [endedA, refusedA, endedB, refusedB].map((callback) => callback.mock.calls.length);
    // Until React runs them, the refs hold the first callbacks.
    link.report({ kind: "ended" }, playback);
    toldRefused?.();
    expect(calls()).toEqual([1, 1, 0, 0]);
    onPage(() => again.forEach((index) => second.effects[index].effect()));
    link.report({ kind: "ended" }, playback);
    toldRefused?.();
    expect(calls()).toEqual([1, 1, 1, 1]);
    // With no onRefused at all, telling the page does nothing.
    mount(state);
    const without = onPage(() => runEffects(renderOnce().effects));
    expect(inputOf(without, "startReread").onRefused?.()).toBeUndefined();
  });

  it("reads both clocks afresh for every action, through one clock reader", () => {
    const state = watching();
    const playback = playbackOf(state);
    mount(state);
    [wallClock, monoClock].forEach((spy) => spy.mockClear());
    const { tree, effects } = renderOnce();
    // A render reads no clock: each action reads them as it happens.
    expect([wallClock.mock.calls.length, monoClock.mock.calls.length]).toEqual([0, 0]);
    const runs = onPage(() => runEffects(effects));
    const readers = runs.flatMap(({ helper, input }) =>
      (helper !== null && typeof input === "object" && input !== null && "now" in input ? [[helper, input.now] as const] : []));
    expect(readers.map(([helper]) => helper).sort()).toEqual(["runSessionRequest", "scheduleRenewal", "startReread", "watchVisibility"]);
    expect(new Set(readers.map(([, now]) => now)).size).toBe(1);
    const now = readers[0][1] as () => ClockReading;
    const reads = [after(SECOND), after(2 * SECOND)];
    expect(reads.map((at) => { clocksRead(at); return now(); })).toStrictEqual(reads);
    // The link's reports read them the same way, afresh for each one.
    mockHooks.dispatched.length = 0;
    const reported = [after(3 * SECOND), after(4 * SECOND)];
    reported.forEach((at) => { clocksRead(at); linkOf(tree).report({ kind: "pause" }, playback); });
    expect(mockHooks.dispatched.map((action) => (action.type === "player" ? action.at : null))).toStrictEqual(reported);
  });

  it("is a Client Component", () => {
    expect(readFileSync(SOURCE, "utf8").split(/\r?\n/, 1)[0]).toBe('"use client";');
  });

  // The lesson page renders on the server too, where there is no window or document: the container
  // reaches them only in its effects and buttons. And nothing logs (D14).
  it("renders every state on a server, with no window or document, and without a word on the console", () => {
    expect([typeof window, typeof document]).toEqual(["undefined", "undefined"]);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
    try {
      const pages = shownStates().map((state) => markupIn(state));
      expect(pages.filter((html) => !html.startsWith(`<div>${FRAME_OPEN}`))).toEqual([]);
      expect(spies.map((spy) => spy.mock.calls)).toEqual([[], [], [], [], []]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
