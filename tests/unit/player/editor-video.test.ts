// The editing preview's container (plan task E2f-1, step 3): the lesson player's container on the
// editor's session, eager, so it loads at once, paused. Jest runs in node, with no DOM, and a server
// render runs no effect, so useReducer, useEffect and useRef are stand-ins that keep the refs and the
// state between renders, as React does, and the tests call the component, run its effects by hand on
// a stand-in window and document, and press its buttons through the elements it returns, as
// uploaded-video.test.ts does; its setup is written out again here, since that file is at 799 lines.
// The helpers are stubs, watched, startReread among them so a call would show; standingMedia stays
// the real one. The page actions are mocked and the player's loader is a plain video. The editor's
// session module is the real one, watched, on a stand-in fetch, with the route's answer built as
// editor-session.test.ts builds it.
import * as React from "react";
import { createElement, isValidElement, type ComponentProps, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { EditorVideo, type EditorVideoHandle } from "@/components/lesson/uploaded-video/editor-video";
import { PlayerErrorBoundary } from "@/components/lesson/uploaded-video/player-error-boundary";
import { VideoNote } from "@/components/lesson/uploaded-video/video-note";
import { VideoOverlay } from "@/components/lesson/uploaded-video/video-overlay";
import { requestEditorSession } from "@/lib/player/editor-session";
import type { Playback, PlayerLink, PlayerReport } from "@/lib/player/hls-controller";
import { focusQuietly, reloadPage, signInAgain } from "@/lib/player/page-actions";
import type { PlayerError } from "@/lib/player/playback-errors";
import type { FetchFn, SessionResult } from "@/lib/player/playback-session";
import {
  exitFullscreenFor, noteMediaChange, runSessionRequest, scheduleRenewal, scheduleSlowLine, startReread, watchVisibility,
  type AskSession, type SessionRequestInput,
} from "@/lib/player/player-effects";
import { EAGER_CARRY, initialPlayerState, playerReducer, viewOf, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import type { ClockReading } from "@/lib/player/renewal";
import { mediaEdit, mediaVersion, playlistPath } from "@/lib/server/media/playback-links";
import { E1_KEPT, E1_STATE, LIVE_KEPT, ORIGINAL_MS } from "../video/fixtures/editor-frames";
import { holdingFetch } from "./fixtures/effects-fixtures";
import {
  DUE, NEW_EDIT, NEW_VERSION, NOT_YET_DUE, OPENED, SECOND, STOPPED_INSTANCE, after, answer, okAt, refusal, refused, report, run, tick,
} from "./fixtures/player-state-fixtures";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Ref = { current: unknown };
type PlayerReducer = (state: PlayerState, action: PlayerAction) => PlayerState;

// What React keeps for the one EditorVideo on the page, kept here by the stand-in hooks: its refs,
// by the order the component asks for them, and its state; and what it asked for and dispatched.
type Hooks = {
  refs: Ref[]; nextRef: number; state: PlayerState | undefined; reducer: PlayerReducer | undefined;
  reducerCalls: (readonly unknown[])[]; effects: AskedEffect[]; dispatched: PlayerAction[];
};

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
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// Stand-ins for every helper, each handing back a cleanup of its own, so a call to any shows.
jest.mock("@/lib/player/player-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/player-effects")>("@/lib/player/player-effects");
  const cleanup = (): (() => void) => () => undefined;
  const stubs = ["runSessionRequest", "scheduleRenewal", "watchVisibility", "scheduleSlowLine", "startReread", "noteMediaChange", "exitFullscreenFor"];
  return { ...actual, ...Object.fromEntries(stubs.map((name) => [name, jest.fn(cleanup)])) };
});

// The real editor's session request, watched, so a test sees what the asker handed it.
jest.mock("@/lib/player/editor-session", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/editor-session")>("@/lib/player/editor-session");
  return { ...actual, requestEditorSession: jest.fn(actual.requestEditorSession) };
});

// The buttons' page actions, watched and inert.
jest.mock("@/lib/player/page-actions", () => ({
  ...jest.requireActual<typeof import("@/lib/player/page-actions")>("@/lib/player/page-actions"),
  focusQuietly: jest.fn(), reloadPage: jest.fn(), signInAgain: jest.fn(),
}));

// A stand-in for the player's loader, so neither the player nor hls.js loads: a plain video.
jest.mock("@/components/lesson/lazy-hls-player", () => {
  const { createElement: make } = jest.requireActual<typeof import("react")>("react");
  return {
    LazyHlsPlayer: ({ poster, title }: { readonly poster?: string; readonly title: string }) =>
      make("video", { "data-stand-in": "player", poster, "aria-label": title }),
  };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const SOURCE = join(__dirname, "..", "..", "..", "src", "components", "lesson", "uploaded-video", "editor-video.tsx");

type Props = ComponentProps<typeof EditorVideo>;
type PlayerProps = ComponentProps<typeof LazyHlsPlayer>;
type OverlayProps = ComponentProps<typeof VideoOverlay>;
type BoundaryProps = ComponentProps<typeof PlayerErrorBoundary>;

const editorRequests = jest.mocked(requestEditorSession);

const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const RENDER_ID = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const EDITOR_PATH = "/api/media/assets/3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607/editor/";
const TITLE = "Supply chains basics";
// When the route issued the token, as its Date header gives it.
const ISSUED = Date.UTC(2026, 10, 20, 12, 0, 0);
const base64url = (text: string | Buffer): string => Buffer.from(text).toString("base64url");
const CLAIMS = { v: 1, userId: 7, lessonId: "intro-course-lesson-1", assetId: ASSET_ID, renderId: RENDER_ID, exp: ISSUED + 600_000 };
const TOKEN = `${base64url(JSON.stringify(CLAIMS))}.${base64url(Buffer.alloc(32, 7))}`;
/** The route's answer, as editor-session.test.ts builds it. */
const ROUTE_ANSWER = Object.freeze({
  src: playlistPath(TOKEN, "master_360p.m3u8"),
  expiresAt: new Date(ISSUED + 600_000).toISOString(),
  version: mediaVersion(ASSET_ID),
  edit: mediaEdit(RENDER_ID),
  originalMs: ORIGINAL_MS,
  kept: LIVE_KEPT.map((span) => ({ ...span })),
});

// The editor's frame, and the focus target for Try again (D16).
const FRAME = "overflow-hidden rounded-lg bg-black";
const FRAME_OPEN = `<div tabindex="-1" class="${FRAME}">`;
// The black box before the first session, and the player's stand-in: the editor's sessions carry no poster.
const BLACK_BOX = '<div aria-hidden="true" class="aspect-video w-full bg-black"></div>';
const PLAYER_MARKUP = `<video data-stand-in="player" aria-label="${TITLE}"></video>`;

type Callbacks = { readonly onSession: jest.Mock; readonly onHandle: jest.Mock; readonly onGone: jest.Mock };

/** The props, with fresh watched callbacks, and what the test sets. */
const propsWith = (set: Partial<Props> = {}): Props & Callbacks =>
  ({ assetId: ASSET_ID, title: TITLE, signedOut: false, onSession: jest.fn(), onHandle: jest.fn(), onGone: jest.fn(), ...set }) as Props & Callbacks;

// The reports that lead to each error from idle: unsupported, a 503, a 429 and a 401 (D3).
const ERROR_REPORTS: Readonly<Record<PlayerError, PlayerReport>> = {
  a: { kind: "unsupported" }, b: { kind: "failed", status: 503, at: null }, c: refusal(null, 429), d: refusal(null, 401),
};
const ERRORS = Object.keys(ERROR_REPORTS) as readonly PlayerError[];

// The editor's states, each reached through the real reducer. Its sessions carry no poster and no captions.
const opening = (): PlayerState => initialPlayerState({ eager: true });
const opened = (): PlayerState => run(opening(), answer(1, okAt(OPENED, { poster: null })));
// The carry's paused state is put back as the manifest is parsed: P1, with nothing over the frame.
const idle = (): PlayerState => run(opened(), report({ kind: "ready" }), report({ kind: "pause" }));
const starting = (): PlayerState => run(idle(), report({ kind: "play" }));
const watching = (): PlayerState => run(starting(), report({ kind: "playing" }));
const renewing = (): PlayerState => playerReducer(watching(), tick(DUE));
const failedWith = (error: PlayerError): PlayerState => run(idle(), report(ERROR_REPORTS[error]));
const failedFirst = (): PlayerState => run(opening(), answer(1, refused(503)));
// The route refused the first session with 404: the reducer's re-read, which the editor ends at once.
const rereadingFirst = (): PlayerState => run(opening(), answer(1, refused(404)));
// Another video went live, then the tutor's edit of the same video did: each note is up in the state.
const replaced = (): PlayerState => playerReducer(renewing(), answer(2, okAt(DUE, { poster: null, version: NEW_VERSION }), DUE));
const edited = (): PlayerState => playerReducer(renewing(), answer(2, okAt(DUE, { poster: null, edit: NEW_EDIT }), DUE));
const caughtFromIdle = (): PlayerState => playerReducer(idle(), { type: "caught" });

const shownStates = (): readonly PlayerState[] => [
  opening(), opened(), idle(), starting(), watching(), ...ERRORS.map(failedWith), failedFirst(), rereadingFirst(), replaced(), edited(),
  caughtFromIdle(),
];

/** The state's playback, which the reports below name. */
function playbackOf(state: PlayerState): Playback {
  expect(state.playback).not.toBeNull();
  return state.playback as Playback;
}

/** A new EditorVideo on the page, in the state given or the reducer's first, with nothing kept from before. */
function mount(state?: PlayerState): void {
  Object.assign(mockHooks, freshHooks(state));
}

type Rendered = { readonly tree: ReactNode; readonly effects: readonly AskedEffect[] };

/** One render, as React calls the component: the elements it returns, and the effects it asked for. */
function renderOnce(props: Props = propsWith()): Rendered {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree: ReactNode = EditorVideo(props);
  return { tree, effects: mockHooks.effects.slice(before) };
}

/** The markup of a new EditorVideo in the state given, as a server writes it. */
function markupIn(state: PlayerState, props: Props = propsWith()): string {
  mount(state);
  return renderToStaticMarkup(createElement(EditorVideo, props));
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

/** An element's own children that are elements, which must be of the types given, in that order. */
function childrenAre(element: AnyElement, types: readonly unknown[]): readonly AnyElement[] {
  const { children } = element.props;
  const found = (Array.isArray(children) ? children : [children]).filter((child): child is AnyElement => isValidElement(child));
  expect(found.map(({ type }) => type)).toEqual(types);
  return found;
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
const linkOf = (tree: ReactNode): PlayerLink => playerOf(tree).link;

function boundaryOf(tree: ReactNode): { readonly key: string | null; readonly props: BoundaryProps } {
  const element = only(tree, PlayerErrorBoundary);
  return { key: element.key === null ? null : String(element.key), props: element.props as unknown as BoundaryProps };
}

type Parts = { readonly frame: AnyElement; readonly wrapper: AnyElement; readonly overlay: AnyElement };

// The parts of a render, and nothing else: the frame, which holds the aspect box alone, and in the
// box the wrapper around the video, then the overlay. No note under the frame (decision 8).
function partsOf(tree: ReactNode): Parts {
  expect(isValidElement(tree)).toBe(true);
  const frame = tree as AnyElement;
  const [box] = childrenAre(frame, ["div"]);
  const [wrapper, overlay] = childrenAre(box, ["div", VideoOverlay]);
  return { frame, wrapper, overlay };
}

/** Whether React would run an effect again: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

type Page = {
  readonly win: { readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock; readonly dispatchEvent: jest.Mock };
  readonly doc: { readonly nodeName: string };
};

// Runs something with a stand-in window and document on the global object, where the effects and
// the buttons find them in a browser, then takes them away again: a server render has neither.
function onPage<T>(act: (page: Page) => T): T {
  const page: Page = { win: { setTimeout: jest.fn(), clearTimeout: jest.fn(), dispatchEvent: jest.fn() }, doc: { nodeName: "#document" } };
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

/** What the effects handed the helper. */
function inputOf(runs: readonly EffectRun[], name: HelperName): Readonly<Record<string, unknown>> {
  const found = runs.find(({ helper }) => helper === name);
  expect(found).toBeDefined();
  return found?.input as Readonly<Record<string, unknown>>;
}

/** The asker a new EditorVideo hands runSessionRequest for its first session. */
function askerOf(props: Props): AskSession {
  mount();
  const runs = onPage(() => runEffects(renderOnce(props).effects));
  const { ask } = inputOf(runs, "runSessionRequest") as SessionRequestInput;
  expect(typeof ask).toBe("function");
  return ask as AskSession;
}

/** The handle a new EditorVideo in the state given hands its parent at mount, with the render. */
function handleOf(state: PlayerState, props: Props & Callbacks = propsWith()): { readonly handle: EditorVideoHandle; readonly tree: ReactNode } {
  mount(state);
  const { tree, effects } = renderOnce(props);
  onPage(() => runEffects(effects));
  expect(props.onHandle).toHaveBeenCalledTimes(1);
  return { handle: props.onHandle.mock.calls[0][0] as EditorVideoHandle, tree };
}

/** The link the newest render keeps, found among the refs: before the first session no player holds it. */
const keptLink = (): PlayerLink | undefined =>
  mockHooks.refs.map(({ current }) => current).find((current): current is PlayerLink => typeof current === "object" && current !== null && "renewalDue" in current);

/** Every node under root, root included. Comments aren't nodes, so they never count. */
function nodesOf(root: ts.Node): readonly ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(root, (child) => { children.push(child); });
  return [root, ...children.flatMap(nodesOf)];
}

const parseSource = (): ts.SourceFile => ts.createSourceFile(SOURCE, readFileSync(SOURCE, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** A stand-in for an element that can take focus, such as the frame or the video. */
const focusable = (nodeName: string): { readonly nodeName: string; readonly focus: jest.Mock } => ({ nodeName, focus: jest.fn() });

/** A stand-in video element that reads the time given. */
const videoAt = (currentTime: number): HTMLMediaElement => ({ nodeName: "VIDEO", currentTime }) as unknown as HTMLMediaElement;

/** A fetch that answers every request with a fresh Response from respond. */
const answering = (respond: () => Response): FetchFn => () => Promise.resolve(respond());
const refusing = (status: number): FetchFn => answering(() => Response.json({ error: "Refused." }, { status }));
const NO_ANSWER: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));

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

describe("EditorVideo", () => {
  it("holds the player state in useReducer(playerReducer, { eager: true }, initialPlayerState)", () => {
    mount();
    renderOnce();
    renderOnce();
    const asked = [playerReducer, { eager: true }, initialPlayerState];
    expect(mockHooks.reducerCalls).toStrictEqual([asked, asked]);
    // So the first render's state is an eager player's first: opening, with the first session request out.
    expect(mockHooks.state).toStrictEqual(initialPlayerState({ eager: true }));
    expect(mockHooks.state?.eager).toBe(true);
  });

  it("asks the editor's session route, never the lesson's playback route", async () => {
    const ask = askerOf(propsWith());
    const urls: string[] = [];
    for (const limitMs of [undefined, 20_000]) {
      const { fetchFn, held } = holdingFetch();
      const controller = new AbortController();
      const answered = ask(controller.signal, fetchFn, limitMs);
      const [assetId, signal, sentFetch, sentLimit] = editorRequests.mock.calls[editorRequests.mock.calls.length - 1];
      // Compared in booleans: Jest's diff can't print Node's signals.
      expect([assetId, signal === controller.signal, sentFetch === fetchFn, sentLimit]).toEqual([ASSET_ID, true, true, limitMs]);
      expect(held.map(({ url }) => url)).toEqual([EDITOR_PATH]);
      // With no limit, fetch gets the very signal; with one, a signal of the request's own that aborts with it.
      const sent = held[0].init.signal;
      expect(sent === controller.signal).toBe(limitMs === undefined);
      controller.abort();
      expect(sent?.aborted).toBe(true);
      await expect(answered).resolves.toEqual({ kind: "failed" });
      urls.push(...held.map(({ url }) => url));
    }
    expect(editorRequests).toHaveBeenCalledTimes(2);
    expect(urls.filter((url) => url.includes("/playback/"))).toEqual([]);
  });

  it("hands the reducer the session with no poster and no captions, and its parent only originalMs, kept and editor", async () => {
    const props = propsWith();
    const ask = askerOf(props);
    const respond = (): Response => Response.json(ROUTE_ANSWER, { headers: { date: new Date(ISSUED).toUTCString() } });
    const results = [
      await ask(new AbortController().signal, answering(respond), undefined),
      await ask(new AbortController().signal, answering(respond), undefined),
    ];
    const { src, expiresAt, version, edit } = ROUTE_ANSWER;
    const expected = { kind: "ok", session: { src, poster: null, captions: [], expiresAt, version, edit }, serverNow: ISSUED };
    expect(results).toStrictEqual([expected, expected]);
    // One frozen list of captions, the very same each time, as a learner's player gets before a session.
    const captions = results.map((result) => (result.kind === "ok" ? result.session.captions : null));
    expect([captions[0] === captions[1], Object.isFrozen(captions[0])]).toEqual([true, true]);
    // The parent gets what an edit opens from, the stored state null in this answer, and nothing else: no src, expiresAt or version leaves the preview.
    const source = { originalMs: ORIGINAL_MS, kept: LIVE_KEPT, editor: null };
    expect(props.onSession.mock.calls).toStrictEqual([[source], [source]]);
    const keys = ["editor", "kept", "originalMs"];
    expect(props.onSession.mock.calls.map(([sent]) => Object.keys(sent as object).sort())).toEqual([keys, keys]);
    expect(props.onGone).not.toHaveBeenCalled();
  });

  it("hands its parent the stored editor state the route sends, the very object the session holds", async () => {
    const props = propsWith();
    await askerOf(props)(new AbortController().signal, answering(() => Response.json({ ...ROUTE_ANSWER, kept: E1_KEPT, editor: E1_STATE })), undefined);
    const result = await editorRequests.mock.results[0].value;
    const [[sent]] = props.onSession.mock.calls as [[{ readonly editor: unknown }]];
    expect(sent).toStrictEqual({ originalMs: ORIGINAL_MS, kept: E1_KEPT, editor: E1_STATE });
    // No copy of its own; the answer crossed JSON, so the session's is readEditorState's copy, equal to the fixture, never it.
    expect([result.kind === "ok" && sent.editor === result.session.editor, sent.editor === E1_STATE]).toEqual([true, false]);
  });

  it.each<readonly [string, FetchFn, number, SessionResult]>([
    ["400", refusing(400), 0, { kind: "refused", status: 400 }],
    ["401", refusing(401), 0, { kind: "refused", status: 401 }],
    ["403", refusing(403), 1, { kind: "refused", status: 403 }],
    ["404", refusing(404), 1, { kind: "refused", status: 404 }],
    ["409", refusing(409), 1, { kind: "refused", status: 409 }],
    ["429", refusing(429), 0, { kind: "refused", status: 429 }],
    ["500", refusing(500), 0, { kind: "refused", status: 500 }],
    ["503", refusing(503), 0, { kind: "refused", status: 503 }],
    ["no answer", NO_ANSWER, 0, { kind: "failed" }],
  ])("tells its parent the video is gone for a 403, a 404 and a 409, once each, and for no other answer (%s)", async (_case, fetchFn, gone, result) => {
    const props = propsWith();
    const ask = askerOf(props);
    // Each result reaches the reducer as it came.
    await expect(ask(new AbortController().signal, fetchFn, undefined)).resolves.toStrictEqual(result);
    expect([props.onGone.mock.calls, props.onSession.mock.calls]).toEqual([Array.from({ length: gone }, () => []), []]);
  });

  it("an answer read after the effect cleaned up tells no one", async () => {
    const props = propsWith();
    const ask = askerOf(props);
    const answers = [(): Response => Response.json(ROUTE_ANSWER), (): Response => Response.json({ error: "Not found." }, { status: 404 })];
    for (const respond of answers) {
      const { fetchFn, held } = holdingFetch();
      const controller = new AbortController();
      const answered = ask(controller.signal, fetchFn, undefined);
      // Answered just before the cleanup ran, but read after it.
      held[0].answer(respond());
      controller.abort();
      await answered;
    }
    expect([props.onSession.mock.calls, props.onGone.mock.calls]).toEqual([[], []]);
  });

  it("a 404 ends in P4 a at once, with no event on the window", () => {
    mount(rereadingFirst());
    expect(mockHooks.state).toMatchObject({ phase: "rereading", rereadOf: 1 });
    const { effects } = renderOnce();
    onPage((page) => {
      runEffects(effects);
      expect(page.win.dispatchEvent).not.toHaveBeenCalled();
    });
    expect(mockHooks.dispatched).toStrictEqual([{ type: "rereadTimeout" }]);
    expect(mockHooks.state).toMatchObject({ phase: "error", error: "a" });
    expect(startReread).not.toHaveBeenCalled();
    // Outside a re-read the same effect does nothing.
    mount(idle());
    onPage(() => runEffects(renderOnce().effects));
    expect(mockHooks.dispatched).toEqual([]);
    // The source names neither startReread nor the re-read's module, nor the note under the video.
    const nodes = nodesOf(parseSource());
    const specifiers = nodes.filter(ts.isImportDeclaration).map(({ moduleSpecifier }) => (moduleSpecifier as ts.StringLiteral).text);
    expect(specifiers.filter((specifier) => /lesson-reread|video-note/.test(specifier))).toEqual([]);
    const names = nodes.filter(ts.isIdentifier).map(({ text }) => text);
    expect(names.filter((name) => ["startReread", "requestLessonReread", "useLessonReread", "VideoNote"].includes(name))).toEqual([]);
  });

  it("draws the player's loading line and P4 a to d in the player's own words, and no note", () => {
    // The loading line: before the first session, then over the video until hls.js is ready, and with its slow line.
    expect([opening(), opened()].map((state) => visibleText(markupIn(state)))).toEqual([PLAYER_WORDS.loading, PLAYER_WORDS.loading]);
    expect(visibleText(markupIn(playerReducer(opening(), { type: "slow" })))).toBe(`${PLAYER_WORDS.loading} ${PLAYER_WORDS.stillLoading}`);
    for (const error of ERRORS) {
      const { title, detail } = PLAYER_WORDS.errors[error];
      expect(visibleText(markupIn(failedWith(error)))).toBe(`${title} ${detail} ${error === "d" ? PLAYER_WORDS.signIn : PLAYER_WORDS.tryAgain}`);
    }
    // The state has each note up, the edit's included, which a learner's player would show.
    expect([replaced(), edited()].map(({ updatedNote, editedNote }) => [updatedNote, editedNote])).toEqual([[true, false], [false, true]]);
    expect(viewOf(edited()).note).toBe(PLAYER_WORDS.videoEdited);
    // No note in any state: the copy the editor plays doesn't change when an edit goes live (decision 8).
    for (const state of shownStates()) {
      mount(state);
      expect(elementsIn(renderOnce().tree).filter(({ type }) => type === VideoNote)).toEqual([]);
      const text = visibleText(markupIn(state));
      expect([PLAYER_WORDS.videoEdited, PLAYER_WORDS.videoUpdated, PLAYER_WORDS.dismiss].filter((words) => text.includes(words))).toEqual([]);
    }
    // With the edit's note up and the video playing on, nothing is written at all.
    expect(visibleText(markupIn(edited()))).toBe("");
  });

  it("signedOut draws P4 d over an invisible video in every state, and Sign in calls signInAgain", () => {
    const { title, detail } = PLAYER_WORDS.errors.d;
    for (const state of shownStates()) {
      mount(state);
      const { wrapper, overlay } = partsOf(renderOnce(propsWith({ signedOut: true })).tree);
      expect(wrapper.props.className).toBe("invisible");
      expect(overlay.props.view).toStrictEqual({ kind: "error", error: "d" });
      expect(visibleText(markupIn(state, propsWith({ signedOut: true })))).toBe(`${title} ${detail} ${PLAYER_WORDS.signIn}`);
    }
    // Without it, the player's own view: the video shows, with nothing over it.
    mount(idle());
    const { wrapper, overlay } = partsOf(renderOnce().tree);
    expect([wrapper.props.className, (overlay.props as unknown as OverlayProps).view]).toEqual([undefined, { kind: "none" }]);
    // Sign in, and nothing else: no session request, no focus and no reload of its own (D13).
    mount(idle());
    const { tree } = renderOnce(propsWith({ signedOut: true }));
    onPage((page) => {
      overlayOf(tree).onSignIn();
      expect(jest.mocked(signInAgain).mock.calls).toEqual([[page.win]]);
    });
    expect(mockHooks.dispatched).toEqual([]);
    expect([jest.mocked(focusQuietly).mock.calls, jest.mocked(reloadPage).mock.calls]).toEqual([[], []]);
  });

  it("an error of the player's own hides the box with the video kept in it, and before the first session only the black box is drawn", () => {
    // Signed in: the video stays in the box, which hides it and its controls (D5); with no session yet, the black box.
    for (const state of [...ERRORS.map(failedWith), failedFirst()]) {
      mount(state);
      expect(partsOf(renderOnce().tree).wrapper.props.className).toBe("invisible");
      expect(markupIn(state)).toContain(`<div class="invisible">${state.session === null ? BLACK_BOX : PLAYER_MARKUP}</div>`);
    }
    // Before the first session: no player, and the black box alone in the wrapper.
    mount(opening());
    const { tree } = renderOnce();
    expect(elementsIn(tree).filter(({ type }) => type === LazyHlsPlayer)).toEqual([]);
    expect(childrenAre(partsOf(tree).wrapper, ["div"])[0].props).toStrictEqual({ "aria-hidden": "true", className: "aspect-video w-full bg-black" });
    expect(markupIn(opening())).toContain(`<div class="relative aspect-video w-full"><div>${BLACK_BOX}</div>`);
  });

  it("starts its link on EAGER_CARRY and keeps the one link for its whole life", () => {
    // Before the first session the link is already there, in its ref, on EAGER_CARRY.
    mount();
    renderOnce();
    expect(keptLink()?.carry).toBe(EAGER_CARRY);
    const state = renewing();
    mount(state);
    const first = linkOf(renderOnce().tree);
    expect(first).toStrictEqual({ carry: EAGER_CARRY, media: null, report: expect.any(Function), renewalDue: expect.any(Function) });
    expect(first.carry).toBe(EAGER_CARRY);
    // What the controller writes stays: the container sets only report and renewalDue.
    const carry = { time: 12, paused: true, rate: 1 };
    const video = videoAt(12);
    first.carry = carry;
    first.media = video;
    const second = linkOf(renderOnce().tree);
    expect([second === first, second.carry === carry, second.media === video]).toEqual([true, true, true]);
    // The renewal came back with the same version: a new playback object, the same link.
    mockHooks.state = run(state, answer(2, okAt(DUE, { poster: null }), DUE));
    expect(mockHooks.state.playback).not.toBe(state.playback);
    expect(linkOf(renderOnce().tree)).toBe(first);
  });

  it("hands its parent one handle at mount and null at unmount, through the newest callback", async () => {
    const [firstHandle, newestHandle, firstSession, newestSession] = [jest.fn(), jest.fn(), jest.fn(), jest.fn()];
    mount(idle());
    const first = renderOnce(propsWith({ onHandle: firstHandle, onSession: firstSession }));
    const ran = onPage(() => runEffects(first.effects));
    expect(firstHandle).toHaveBeenCalledTimes(1);
    const [[handle]] = firstHandle.mock.calls as [[EditorVideoHandle]];
    expect([Object.keys(handle), typeof handle.media]).toEqual([["media"], "function"]);
    // The component keeps that very handle through every render.
    const kept = (): boolean => mockHooks.refs.some(({ current }) => current === handle);
    expect(kept()).toBe(true);
    // A render with new callbacks: React runs again only the effect that keeps them, the first one.
    const second = renderOnce(propsWith({ onHandle: newestHandle, onSession: newestSession }));
    const again = second.effects.flatMap(({ deps }, index) => (rerunsFor(first.effects[index].deps, deps) ? [index] : []));
    expect(again).toEqual([0]);
    onPage(() => again.forEach((index) => second.effects[index].effect()));
    expect(kept()).toBe(true);
    // A session read after that goes to the newest callback.
    await askerOfMounted(ran)(new AbortController().signal, answering(() => Response.json(ROUTE_ANSWER)), undefined);
    expect([firstSession.mock.calls.length, newestSession.mock.calls.length]).toEqual([0, 1]);
    // Unmount: the handle effect's cleanup tells the newest callback null, once.
    const cleanup = ran[1].returned;
    expect(typeof cleanup).toBe("function");
    (cleanup as () => void)();
    expect([firstHandle.mock.calls, newestHandle.mock.calls]).toEqual([[[handle]], [[null]]]);
  });

  it("the handle gives the element only while it stands where it reads", () => {
    const state = idle();
    const p1 = playbackOf(state);
    const { handle, tree } = handleOf(state);
    const link = linkOf(tree);
    // The controller rebuilt hls.js on the element from 42 s: it reads 0 until a fragment has buffered.
    link.carry = { time: 42, paused: true, rate: 1 };
    const video = videoAt(0);
    link.media = video;
    expect(handle.media()).toBeNull();
    // Another report from the current playback is no fragment.
    link.report({ kind: "pause" }, p1);
    expect(handle.media()).toBeNull();
    link.report({ kind: "buffered", start: 42 }, p1);
    expect(handle.media()).toBe(video);
    // A new playback, the same version's carry after a renewal: none again until its own fragment.
    mockHooks.state = run(watching(), tick(DUE), answer(2, okAt(DUE, { poster: null }), DUE));
    const p2 = playbackOf(mockHooks.state);
    expect(p2).not.toBe(p1);
    renderOnce();
    expect(handle.media()).toBeNull();
    // A report from the replaced playback counts for nothing, before and after the new one's own.
    link.report({ kind: "buffered", start: 42 }, p1);
    expect(handle.media()).toBeNull();
    link.report({ kind: "buffered", start: 42 }, p2);
    expect(handle.media()).toBe(video);
    link.report({ kind: "buffered", start: 48 }, p1);
    expect(handle.media()).toBe(video);
    // No element, nothing to give.
    link.media = null;
    expect(handle.media()).toBeNull();
  });

  it("each effect calls its helper with the right arguments and exact deps, and no other effect is asked for", () => {
    const props = propsWith();
    // Each argument must come from its own field, so the states differ in each.
    const states = [renewing(), rereadingFirst(), replaced(), run(failedFirst(), { type: "retry" })];
    expect(states.map(({ phase, request, rereadOf, mountKey }) => [phase, request?.id ?? null, rereadOf, mountKey]))
      .toEqual([["watching", 2, null, 0], ["rereading", null, 1, 0], ["opening", null, null, 0], ["opening", 2, null, 1]]);
    for (const state of states) {
      mount(state);
      const { effects } = renderOnce(props);
      onPage((page) => {
        const ran = runEffects(effects);
        // Seven effects: the callbacks', the handle's, a helper's each for four, and the re-read's end.
        expect(ran.map(({ helper }) => helper)).toEqual([null, null, "runSessionRequest", "scheduleRenewal", "watchVisibility", "scheduleSlowLine", null]);
        const timers = { setTimer: page.win.setTimeout, clearTimer: page.win.clearTimeout };
        const now = expect.any(Function);
        const ask = expect.any(Function);
        expect(inputOf(ran, "runSessionRequest")).toStrictEqual({ request: state.request, ask, fetchFn: fetch, now, dispatch: mockDispatch });
        expect(inputOf(ran, "scheduleRenewal")).toStrictEqual({ clock: state.clock, now, ...timers, dispatch: mockDispatch });
        expect(inputOf(ran, "watchVisibility")).toStrictEqual({ doc: page.doc, now, dispatch: mockDispatch });
        expect(inputOf(ran, "scheduleSlowLine")).toStrictEqual({ phase: state.phase, ...timers, dispatch: mockDispatch });
        expect(inputOf(ran, "watchVisibility").doc).toBe(page.doc);
        // One clock reader for every helper.
        expect(new Set(["runSessionRequest", "scheduleRenewal", "watchVisibility"].map((name) => inputOf(ran, name as HelperName).now)).size).toBe(1);
        // The deps follow the props and the state field by field, so React runs each effect again exactly when its field changes.
        const expected = [[props.onSession, props.onHandle, props.onGone], [], [state.request?.id], [state.clock], [], [state.phase], [state.rereadOf]];
        expect(ran.map(({ deps }) => deps)).toStrictEqual(expected);
        expect(ran.filter(({ deps }, index) => rerunsFor(deps, expected[index]))).toEqual([]);
        // Each helper's effect hands React the helper's own cleanup, and the others nothing but the handle's.
        expect(ran.filter(({ helper, returned, cleanup }) => helper !== null && (returned !== cleanup || typeof returned !== "function"))).toEqual([]);
        expect([typeof ran[0].returned, typeof ran[1].returned, typeof ran[6].returned]).toEqual(["undefined", "function", "undefined"]);
      });
    }
    expect([startReread, noteMediaChange, exitFullscreenFor].map((helper) => jest.mocked(helper).mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("Try again dispatches retry and focuses the frame; after a caught error it reloads the page", () => {
    for (const error of ["a", "b", "c"] as const) {
      mount(failedWith(error));
      const { tree } = renderOnce();
      const frame = focusable("DIV");
      refOf(partsOf(tree).frame).current = frame;
      jest.mocked(focusQuietly).mockClear();
      onPage(() => overlayOf(tree).onTryAgain());
      expect(mockHooks.dispatched).toStrictEqual([{ type: "retry" }]);
      expect(jest.mocked(focusQuietly).mock.calls).toEqual([[frame]]);
      expect(reloadPage).not.toHaveBeenCalled();
      // The reducer then asks for a new session and remounts the video under a new key, still eager.
      expect(mockHooks.state).toMatchObject({ phase: "opening", mountKey: 1, request: { reason: "retry" }, eager: true });
    }
    // The boundary caught a throw from the player: P4 a, whose Try again reloads the page (D9).
    jest.clearAllMocks();
    mount(idle());
    boundaryOf(renderOnce().tree).props.onCatch();
    expect(mockHooks.dispatched).toStrictEqual([{ type: "caught" }]);
    const caught = renderOnce().tree;
    expect(overlayOf(caught).view).toStrictEqual({ kind: "error", error: "a" });
    onPage((page) => {
      overlayOf(caught).onTryAgain();
      expect(jest.mocked(reloadPage).mock.calls).toEqual([[page.win]]);
    });
    expect(mockHooks.dispatched).toStrictEqual([{ type: "caught" }]);
    expect(focusQuietly).not.toHaveBeenCalled();
  });

  it("the only key is the boundary's mountKey", () => {
    const source = parseSource();
    const nodes = nodesOf(source);
    const keys = nodes.filter(ts.isJsxAttribute).filter(({ name }) => ts.isIdentifier(name) && name.text === "key")
      .map((attribute) => `${attribute.parent.parent.tagName.getText(source)} key=${attribute.initializer?.getText(source) ?? ""}`);
    expect(keys).toEqual(["PlayerErrorBoundary key={mountKey}"]);
    // A spread, or an element made or copied by a call, could carry a key past the check above.
    const otherWays = nodes
      .filter((node) => ts.isJsxSpreadAttribute(node) || (ts.isIdentifier(node) && ["createElement", "cloneElement"].includes(node.text)))
      .map((node) => node.getText(source));
    expect(otherWays).toEqual([]);
    // And the key changes only with Try again: a renewal's new playback keeps it.
    mount(renewing());
    const before = boundaryOf(renderOnce().tree).key;
    mockHooks.state = run(renewing(), answer(2, okAt(DUE, { poster: null }), DUE));
    expect([before, boundaryOf(renderOnce().tree).key]).toEqual(["0", "0"]);
  });

  // The editor's page renders on the server too, where there is no window or document. And nothing logs (D14).
  it("is a Client Component, and renders every state on a server without a word on the console", () => {
    expect(readFileSync(SOURCE, "utf8").split(/\r?\n/, 1)[0]).toBe('"use client";');
    expect([typeof window, typeof document]).toEqual(["undefined", "undefined"]);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
    try {
      const pages = shownStates().flatMap((state) => [false, true].map((signedOut) => markupIn(state, propsWith({ signedOut }))));
      expect(pages.filter((html) => !html.startsWith(FRAME_OPEN))).toEqual([]);
      expect(spies.map((spy) => spy.mock.calls)).toEqual([[], [], [], [], []]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it("each report reaches the reducer with the very playback and a fresh clock reading, and renewalDue weighs the newest state", () => {
    const state = watching();
    const playback = playbackOf(state);
    mount(state);
    const link = linkOf(renderOnce().tree);
    // Three reports at three readings, the last from an instance already replaced, which the reducer drops by that very object.
    const sent: readonly (readonly [PlayerReport, Playback, ClockReading])[] = [
      [{ kind: "pause" }, playback, after(SECOND)],
      [{ kind: "buffered", start: 6 }, playback, after(2 * SECOND)],
      [{ kind: "ended" }, STOPPED_INSTANCE, after(3 * SECOND)],
    ];
    sent.forEach(([sentReport, from, at]) => {
      clocksRead(at);
      link.report(sentReport, from);
    });
    expect(mockHooks.dispatched).toStrictEqual(sent.map(([sentReport, from, at]) => ({ type: "player", report: sentReport, from, at })));
    expect(mockHooks.dispatched.map((action, index) => action.type === "player" && action.from === sent[index][1] && action.report === sent[index][0]))
      .toEqual([true, true, true]);
    // renewalDue weighs the newest render's state at the clocks' reading as it is asked.
    mount(watching());
    const due = linkOf(renderOnce().tree);
    clocksRead(NOT_YET_DUE);
    expect(due.renewalDue()).toBe(false);
    clocksRead(DUE);
    expect(due.renewalDue()).toBe(true);
    // The renewal came back: a new clock, not due at that reading, and the same link.
    mockHooks.state = run(renewing(), answer(2, okAt(DUE, { poster: null }), DUE));
    expect(linkOf(renderOnce().tree)).toBe(due);
    expect(due.renewalDue()).toBe(false);
    // Before any session, nothing is due.
    mount();
    renderOnce();
    expect(keptLink()?.renewalDue()).toBe(false);
  });

  it("passes the player exactly playback, link, poster, title and captions: no videoHandle and no preview", () => {
    for (const state of [opened(), idle(), watching(), replaced(), edited()]) {
      mount(state);
      const handed = playerOf(renderOnce().tree);
      expect(Object.keys(handed).sort()).toEqual(["captions", "link", "playback", "poster", "title"]);
      expect(handed).toStrictEqual({ playback: state.playback, link: expect.any(Object), poster: undefined, title: TITLE, captions: viewOf(state).captions });
      // The reducer's own playback object, never a copy, since a report counts only when it names that very object.
      expect(handed.playback).toBe(state.playback);
    }
  });
});

/** The asker the effects already run for a mounted EditorVideo handed runSessionRequest. */
function askerOfMounted(ran: readonly EffectRun[]): AskSession {
  const { ask } = inputOf(ran, "runSessionRequest") as SessionRequestInput;
  expect(typeof ask).toBe("function");
  return ask as AskSession;
}
