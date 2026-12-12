// The learner's control bar's client component (option B of the owner's mock of 11 Dec): it keeps
// the bar's state in one reducer, runs seven one-line effects (the element, once for each new bar,
// which is when the kept speed is applied; each new playback; the open menu; the learner's activity
// while the whole player is in full screen, Q6; the bar showing or hiding; since step 2, the
// quality port on its link; and since the verify of the board's fix, the bar turning compact, since
// FBQ-MID any change of its look) and hands playerBox the facts and the handlers, the facts of the
// look and the wrap the container says (since FBQ-MID's view round). Jest runs in node, with no DOM, and a
// server render runs no effect, so useReducer, useEffect and useRef are stand-ins that keep the
// state and the refs between renders, as uploaded-video.test.ts's are, and the tests run the
// effects by hand on stand-in elements.
import * as React from "react";
import { createElement, Fragment, isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { playerBox } from "@/components/lesson/player-bar/bar-view";
import { PlayerBar, type PlayerBarProps } from "@/components/lesson/player-bar/player-bar";
import { watchActivity } from "@/lib/player/bar-activity";
import { noteBarShown, noteLook, notePlayback, watchBarMedia, watchMenu, watchQuality } from "@/lib/player/bar-effects";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, NO_READING, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import { setSpeed, type Playback } from "@/lib/player/hls-controller";
import { KEPT_SPEED_KEY } from "@/lib/player/kept-speed";
import { makeQualityHub, qualityHubOf, type QualityChoice } from "@/lib/player/quality-port";
import { BarVideo, memoryStorage } from "./fixtures/bar-video";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Ref = { current: unknown };
type BarReducer = (state: BarState, change: BarUpdate) => BarState;
type Hooks = {
  refs: Ref[]; nextRef: number; state: BarState | undefined; reducer: BarReducer | undefined;
  reducerCalls: (readonly unknown[])[]; effects: AskedEffect[];
};

const freshHooks = (): Hooks => ({ refs: [], nextRef: 0, state: undefined, reducer: undefined, reducerCalls: [], effects: [] });
const mockHooks: Hooks = freshHooks();

/** React's dispatch: one function for the component's whole life, which runs the reducer the component handed useReducer. */
function mockDispatch(change: BarUpdate): void {
  if (mockHooks.state !== undefined && mockHooks.reducer !== undefined) mockHooks.state = mockHooks.reducer(mockHooks.state, change);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useReducer: (reducer: BarReducer, arg: unknown, init: (arg: unknown) => BarState): [BarState, typeof mockDispatch] => {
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

// The helpers, real but watched, so a test sees what each effect hands its helper.
jest.mock("@/lib/player/bar-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/bar-effects")>("@/lib/player/bar-effects");
  return {
    ...actual, watchBarMedia: jest.fn(actual.watchBarMedia), notePlayback: jest.fn(actual.notePlayback), watchMenu: jest.fn(actual.watchMenu),
    noteBarShown: jest.fn(actual.noteBarShown), watchQuality: jest.fn(actual.watchQuality), noteLook: jest.fn(actual.noteLook),
  };
});
jest.mock("@/lib/player/bar-activity", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/bar-activity")>("@/lib/player/bar-activity");
  return { ...actual, watchActivity: jest.fn(actual.watchActivity) };
});
jest.mock("@/lib/player/hls-controller", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/hls-controller")>("@/lib/player/hls-controller");
  return { ...actual, setSpeed: jest.fn(actual.setSpeed) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const watchedMedia = jest.mocked(watchBarMedia);
const watchedPlayback = jest.mocked(notePlayback);
const watchedMenu = jest.mocked(watchMenu);
const watchedActivity = jest.mocked(watchActivity);
const watchedShown = jest.mocked(noteBarShown);
const watchedQuality = jest.mocked(watchQuality);
const watchedLook = jest.mocked(noteLook);
const watchedSetSpeed = jest.mocked(setSpeed);

const PLAYBACK: Playback = { src: "/api/media/play/token/master.m3u8", resume: "start" };
const VIDEO = createElement("video", { "data-stand-in": "video" });

type Rig = { readonly video: BarVideo; readonly props: PlayerBarProps; readonly nativeHls: jest.Mock };

/** A new bar on the page, for a stand-in element React has attached, with nothing kept from before. */
function mount(over: Partial<PlayerBarProps> = {}): Rig {
  Object.assign(mockHooks, freshHooks());
  const video = new BarVideo();
  const nativeHls = jest.fn(() => false);
  // Changed on purpose for the next step: the bar also hears whether the whole player is in full screen, gets the frame, and the caption tracks.
  // Changed on purpose for the board's review of step 2: and whether it is the compact one, as the container read the player's width.
  // Changed on purpose for FBQ-MID: its look of three, and whether the phone bar's buttons wrap.
  const props: PlayerBarProps = {
    video: { current: video.element as unknown as HTMLVideoElement }, playback: PLAYBACK, link: { carry: null }, nativeHls, covered: false,
    fullScreen: false, look: "wide", wrap: false, frame: { current: null }, captions: [], children: VIDEO, ...over,
  };
  return { video, props, nativeHls };
}

/** One render, as React calls the component: the tree it returns and the effects it asked for. */
function renderOnce(props: PlayerBarProps): { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] } {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree = PlayerBar(props) as ReactElement;
  return { tree, effects: mockHooks.effects.slice(before) };
}

type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;
function elementsOf(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsOf);
  if (!isValidElement<AnyElement["props"]>(node)) return [];
  return [node, ...elementsOf(node.props.children)];
}
/** The one element named so: by its aria-label, or for a menu item by the label among its children. */
const named = (tree: ReactNode, label: string): AnyElement => {
  const found = elementsOf(tree).filter((element) => element.props["aria-label"] === label
    || (element.props.role === "menuitemradio" && ([] as unknown[]).concat(element.props.children).includes(label)));
  expect(found).toHaveLength(1);
  return found[0];
};
/** Handlers that do nothing, for a drawing compared as markup, which leaves handlers out. */
const NO_HANDLERS = new Proxy({}, { get: () => () => undefined }) as BarHandlers;

type PageWindow = { readonly localStorage: Storage; readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock };
type Page = { readonly win: PageWindow; readonly kept: ReadonlyArray<readonly [string, string]>; readonly doc: object };

// Runs something with a stand-in window and document on the global object, where the effects and
// the handlers find them in a browser, then takes them away again: a server render has neither.
function onPage<T>(act: (page: Page) => T, stored: Readonly<Record<string, string>> = {}): T {
  const { view, writes } = memoryStorage(stored);
  const win = { ...view, setTimeout: jest.fn(() => 7), clearTimeout: jest.fn() } as unknown as PageWindow;
  const page: Page = { win, kept: writes, doc: { addEventListener: jest.fn(), removeEventListener: jest.fn() } };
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

beforeEach(() => jest.clearAllMocks());

describe("PlayerBar", () => {
  it("holds the bar's state in useReducer(barReducer, undefined, initialBarState)", () => {
    const { props } = mount();
    renderOnce(props);
    renderOnce(props);
    const asked = [barReducer, undefined, initialBarState];
    expect(mockHooks.reducerCalls).toStrictEqual([asked, asked]);
  });

  // Changed on purpose for the next step (Q6): a fourth effect watches the learner's activity while
  // the whole player is in full screen. Changed on purpose again: a fifth follows the bar as it shows
  // and hides, so a focus the mouse left in it goes to the video as it hides, and a tap that finds it
  // hidden only brings it back. Changed on purpose for step 2 (P4, P7 a): a sixth watches the
  // quality port on the link, which is one object for the link's life, so once, and whether the
  // bar is compact; it comes last, so the other five keep their places. Changed on purpose for the
  // verify of the board's fix: a seventh notes the bar turning compact, which takes Mute, the volume
  // and picture in picture away, so a focus that fell to the page with one goes to the video (D16);
  // it comes last, so the other six keep their places. Changed on purpose for FBQ-MID: the seventh
  // notes each change of the bar's look (noteLook), and runs again for the look alone, not the wrap.
  it("asks for seven effects: the element once for the bar's life, each new playback, the open menu, full screen, the bar shown, the link's quality and the bar's look", () => {
    const { props } = mount();
    const first = renderOnce(props).effects;
    expect(first.map(({ deps }) => deps)).toStrictEqual([[], [PLAYBACK], [null], [false], [true], [props.link], ["wide"]]);
    expect(first[1].deps?.[0]).toBe(PLAYBACK);
    expect(first[5].deps?.[0]).toBe(props.link);
    mockDispatch({ type: "menu", menu: "captions" });
    const next = { ...PLAYBACK };
    expect(renderOnce({ ...props, playback: next, fullScreen: true, look: "phone", wrap: true }).effects.map(({ deps }) => deps))
      .toStrictEqual([[], [next], ["captions"], [true], [true], [props.link], ["phone"]]);
    // In full screen, while the video plays, 3 seconds after the last activity, the bar hides.
    mockDispatch({ type: "menu", menu: null });
    mockDispatch({ type: "event", event: "play", reading: { ...NO_READING, paused: false } });
    mockDispatch({ type: "tick", at: 10_000 });
    expect(renderOnce({ ...props, fullScreen: true }).effects[4].deps).toStrictEqual([false]);
  });

  it("watches the element React attached, with the player's native rule, the window and its dispatch, and applies the kept speed then, once", () => {
    const { video, props, nativeHls } = mount();
    const [media] = renderOnce(props).effects;
    onPage((page) => {
      const cleanup = media.effect();
      // Changed on purpose for picture in picture (Q3): the document comes too, which says whether the browser offers it.
      expect(watchedMedia.mock.calls).toEqual([[{ media: video.element, nativeHls, view: page.win, doc: page.doc, dispatch: mockDispatch }]]);
      expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1.5]]);
      expect(mockHooks.state?.reading.rate).toBe(1.5);
      expect(typeof cleanup).toBe("function");
    }, { [KEPT_SPEED_KEY]: "1.5" });
    // A re-render, for a new playback too, asks for the same empty list, so React never runs it again: no second speed.
    expect(renderOnce({ ...props, playback: { ...PLAYBACK } }).effects[0].deps).toStrictEqual([]);
    expect(nativeHls.mock.calls).toEqual([[video.element]]);
  });

  // Changed on purpose (D16): the document, the player box and the video come too, so a new video's
  // start moves a focus in the bar to the video before the bar starts over. Changed on purpose
  // again: and whether the box had the focus, as its focus events last said, for a focus that fell
  // to the page with the control that had it.
  it("notes each new playback with where the link's carry stood, with the document, the box, the video and whether the box had the focus", () => {
    const carry = { time: 192, paused: false, rate: 1 };
    const { video, props } = mount({ playback: { ...PLAYBACK, resume: "carry" }, link: { carry } });
    const [, noted] = renderOnce(props).effects;
    const [box] = mockHooks.refs;
    onPage((page) => {
      noted.effect();
      expect(watchedPlayback.mock.calls).toEqual([[{
        playback: props.playback, link: props.link, dispatch: mockDispatch, doc: page.doc, box: box.current, media: video.element, boxHadFocus: false,
      }]]);
    });
    expect(mockHooks.state).toMatchObject({ started: true, hold: 192 });
  });

  it("watches the menu while it is open, with the document and the elements React put in its refs", () => {
    const { props } = mount();
    renderOnce(props);
    mockDispatch({ type: "menu", menu: "speed" });
    const { effects } = renderOnce(props);
    const [box, anchor, , menu] = mockHooks.refs;
    box.current = { contains: () => true };
    anchor.current = { contains: () => true };
    menu.current = { querySelector: () => null, querySelectorAll: () => [] };
    onPage((page) => {
      effects[2].effect();
      expect(watchedMenu.mock.calls).toEqual([[{ open: true, doc: page.doc, box: box.current, anchor: anchor.current, menu: menu.current, dispatch: mockDispatch }]]);
    });
  });

  // Changed on purpose for the next step: each menu's refs come apart, the caption tracks are drawn,
  // and the facts know full screen. Changed on purpose again (D16): the box hears the focus come and
  // go, for a control that goes with the focus on it. Changed on purpose for step 2: the quality
  // menu's refs join them, after the note of the bar shown, so the refs before keep their places.
  it("draws playerBox with this render's facts, the video, its tracks and its refs", () => {
    const tracks = [{ language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/" }];
    const { props } = mount({ covered: true, fullScreen: true, captions: tracks });
    const { tree } = renderOnce(props);
    const [box, anchor, button, menu, captionsAnchor, captionsButton, captionsMenu, , qualityAnchor, qualityButton, qualityMenu, drawnLook] = mockHooks.refs;
    // Changed on purpose for FBQ-MID: a twelfth ref, made last, keeps the look the bar last drew (noteLook).
    expect(mockHooks.refs).toHaveLength(12);
    expect(drawnLook.current).toBe("wide");
    expect((tree as unknown as { ref: unknown }).ref).toBe(box);
    const handlers = Object.fromEntries(Object.keys(tree.props).filter((key) => key.startsWith("on")).map((key) => [key, tree.props[key]]));
    expect(Object.keys(handlers).sort()).toEqual(["onBlur", "onClick", "onFocus", "onKeyDown"]);
    const drawn = (element: ReactElement): string => renderToStaticMarkup(createElement(Fragment, null, element));
    const facts = barFacts(mockHooks.state as BarState, true, true);
    const refs = {
      box, speed: { anchor, button, menu }, captions: { anchor: captionsAnchor, button: captionsButton, menu: captionsMenu },
      quality: { anchor: qualityAnchor, button: qualityButton, menu: qualityMenu },
    };
    expect(drawn(tree)).toBe(drawn(playerBox({ facts, handlers: NO_HANDLERS, refs: refs as never, tracks, children: VIDEO })));
    expect(drawn(tree)).toContain('aria-label="Captions"');
    expect(drawn(tree)).toContain('aria-label="Exit full screen"');
    expect(elementsOf(tree).filter((element) => element === VIDEO)).toHaveLength(1);
    expect(elementsOf(tree).some((element) => element.props["aria-label"] === "Play" && String(element.props.className).includes("rounded-full"))).toBe(false);
  });

  it("a pick in its speed menu sets the speed through the controllers' setSpeed on the element, and keeps it", () => {
    const { video, props } = mount();
    onPage((page) => {
      (named(renderOnce(props).tree, "Speed: 1x").props.onClick as () => void)();
      expect(mockHooks.state?.menu).toBe("speed");
      (named(renderOnce(props).tree, "2x").props.onClick as () => void)();
      expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 2]]);
      expect(page.kept).toEqual([[KEPT_SPEED_KEY, "2"]]);
      expect(mockHooks.state?.menu).toBeNull();
    });
  });

  it("its box's keys and a click on the picture reach the element", () => {
    const { video, props } = mount();
    const { tree } = renderOnce(props);
    const keydown = { key: " ", ctrlKey: false, altKey: false, metaKey: false, target: null, preventDefault: jest.fn(), stopPropagation: jest.fn() };
    (tree.props.onKeyDown as (event: unknown) => void)(keydown);
    expect([video.plays, keydown.preventDefault.mock.calls.length]).toEqual([1, 1]);
    (tree.props.onClick as (event: unknown) => void)({ target: video.element });
    expect(video.pauses).toBe(1);
  });

  it("with no menu open, watches no menu: no anchor and no menu", () => {
    const { props } = mount();
    const { effects } = renderOnce(props);
    onPage((page) => {
      effects[2].effect();
      expect(watchedMenu.mock.calls).toEqual([[{ open: false, doc: page.doc, box: null, anchor: null, menu: null, dispatch: mockDispatch }]]);
    });
  });

  it("watches the open captions menu with its own elements", () => {
    const { props } = mount();
    renderOnce(props);
    mockDispatch({ type: "menu", menu: "captions" });
    const { effects } = renderOnce(props);
    const [box, , , , captionsAnchor, , captionsMenu] = mockHooks.refs;
    captionsAnchor.current = { contains: () => true };
    captionsMenu.current = { querySelector: () => null, querySelectorAll: () => [] };
    onPage((page) => {
      effects[2].effect();
      expect(watchedMenu.mock.calls).toEqual([[{ open: true, doc: page.doc, box: box.current, anchor: captionsAnchor.current, menu: captionsMenu.current, dispatch: mockDispatch }]]);
    });
  });

  // Changed on purpose (Q6, P7): the watcher also reads whether the bar showed when last drawn, as
  // the fifth effect notes it, so a tap that finds the bar hidden only brings it back. Changed on
  // purpose again: and gets the player box, since only a tap in it keeps away from the bar, so a
  // first tap on the note's Dismiss over the picture still dismisses it.
  it("watches the learner's activity while the whole player is in full screen, with the document, the box, the clock, the window's timers and the bar shown", () => {
    const { props } = mount({ fullScreen: true });
    const { effects } = renderOnce(props);
    const [box] = mockHooks.refs;
    onPage((page) => {
      const cleanup = effects[3].effect();
      expect(watchedActivity.mock.calls).toEqual([[{
        on: true, doc: page.doc, box: box.current, now: expect.any(Function), shown: expect.any(Function), setTimer: page.win.setTimeout,
        clearTimer: page.win.clearTimeout, dispatch: mockDispatch,
      }]]);
      const { now, shown } = watchedActivity.mock.calls[0][0];
      expect(now()).toBeGreaterThan(0);
      expect(shown()).toBe(true);
      const seen = mockHooks.refs[7];
      seen.current = false;
      expect(shown()).toBe(false);
      expect(typeof cleanup).toBe("function");
    });
  });

  it("follows the bar as it shows and hides, with the note the activity watcher reads, the document, the box and the video", () => {
    const { video, props } = mount({ fullScreen: true });
    const { effects } = renderOnce(props);
    const [box] = mockHooks.refs;
    const seen = mockHooks.refs[7];
    onPage((page) => {
      const cleanup = effects[4].effect();
      expect(watchedShown.mock.calls).toEqual([[{ shown: true, seen, doc: page.doc, box: box.current, media: video.element }]]);
      expect(seen.current).toBe(true);
      expect(typeof cleanup).toBe("function");
    });
  });

  it("its full-screen button puts the container's frame in full screen, its captions menu shows a track, and C turns captions off", () => {
    const requestFullscreen = jest.fn(() => Promise.resolve());
    const frame = { current: { requestFullscreen } as unknown as HTMLElement };
    const tracks = [{ language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/" }];
    const { video, props } = mount({ frame, captions: tracks });
    const shown = { language: "en", mode: "disabled" as TextTrackMode };
    video.textTracks.push(shown);
    onPage(() => {
      (named(renderOnce(props).tree, "Full screen").props.onClick as () => void)();
      expect(requestFullscreen.mock.contexts).toEqual([frame.current]);
      (named(renderOnce(props).tree, "Captions").props.onClick as () => void)();
      (named(renderOnce(props).tree, "English").props.onClick as () => void)();
      expect([shown.mode, mockHooks.state?.chosen, mockHooks.state?.menu]).toEqual(["showing", "en", null]);
      mockDispatch({ type: "captions", showing: "en" });
      const keydown = { key: "c", ctrlKey: false, altKey: false, metaKey: false, target: null, preventDefault: jest.fn(), stopPropagation: jest.fn() };
      (renderOnce(props).tree.props.onKeyDown as (event: unknown) => void)(keydown);
      expect(shown.mode).toBe("disabled");
    });
  });

  // Q4: Space plays and pauses after a click on one of the bar's buttons. Chrome's :focus-visible
  // matches that button as soon as any key is pressed, so the bar notes whose focus it is when the
  // focus comes (onBarFocus), and the keys read the note, not the button.
  it("Space after a click on a bar button plays and pauses at every press, though a key makes the button match :focus-visible", () => {
    const { video, props } = mount();
    let visible = false;
    const forward = { tagName: "BUTTON", getAttribute: () => null, closest: () => null, matches: (selectors: string) => selectors === ":focus-visible" && visible };
    const bar = elementsOf(renderOnce(props).tree).filter((element) => String(element.props.className).includes("on-dark"));
    expect(bar).toHaveLength(1);
    (bar[0].props.onFocus as (event: unknown) => void)({ target: forward });
    const presses = [1, 2, 3].map(() => {
      const space = { key: " ", ctrlKey: false, altKey: false, metaKey: false, target: forward, preventDefault: jest.fn(), stopPropagation: jest.fn() };
      (renderOnce(props).tree.props.onKeyDown as (event: unknown) => void)(space);
      visible = true;
      return space.preventDefault.mock.calls.length;
    });
    expect([presses, video.plays, video.pauses]).toEqual([[1, 1, 1], 2, 1]);
  });

  // D16: before the first play our Play is the player box's first tab stop, and K plays from it. React
  // hands the keydown to our Play, then to the box: it plays once, and the focus goes to the video
  // before our Play goes with the play, as when it is pressed.
  it("K on our Play over the poster plays once and moves the focus to the video, as pressing it does", () => {
    const { video, props } = mount();
    const { tree } = renderOnce(props);
    const ourPlay = elementsOf(tree).filter((element) => element.props["aria-label"] === "Play" && String(element.props.className).includes("rounded-full"));
    expect(ourPlay).toHaveLength(1);
    const target = { tagName: "BUTTON", getAttribute: () => null, closest: () => null, matches: () => true };
    const k = { key: "k", ctrlKey: false, altKey: false, metaKey: false, target, defaultPrevented: false, preventDefault: jest.fn(), stopPropagation: jest.fn() };
    k.preventDefault.mockImplementation(() => {
      k.defaultPrevented = true;
    });
    [ourPlay[0].props.onKeyDown, tree.props.onKeyDown].forEach((handler) => (handler as ((event: unknown) => void) | undefined)?.(k));
    expect([video.plays, video.focused]).toEqual([1, [{ options: { preventScroll: true }, afterPlays: 1 }]]);
  });

  // D16: a new version without captions takes the captions button away in the very render that
  // brings its playback, before any effect runs, and the page drops the focus on it to the body.
  // React hears no blur while it commits, so the box's note still says it had the focus, and the
  // new playback's effect puts it on the video.
  it("a new version without captions, with the focus on the captions button, moves the focus to the video", () => {
    const tracks = [{ language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/" }];
    const { video, props } = mount({ captions: tracks, fullScreen: true });
    const { tree } = renderOnce(props);
    // Tab brings the keyboard's focus to the captions button: the bar and the box both hear it come.
    const tabbed = { matches: (selectors: string) => selectors === ":focus-visible" };
    const bar = elementsOf(tree).filter((element) => String(element.props.className).includes("on-dark"));
    [bar[0].props.onFocus, tree.props.onFocus].forEach((handler) => (handler as ((event: unknown) => void) | undefined)?.({ target: tabbed }));
    expect(mockHooks.state?.focusInside).toBe(true);
    const { tree: redrawn, effects } = renderOnce({ ...props, playback: { ...PLAYBACK }, captions: [] });
    expect(elementsOf(redrawn).some((element) => element.props["aria-label"] === "Captions")).toBe(false);
    onPage((page) => {
      const body = { name: "the page's body" };
      Object.assign(page.doc, { activeElement: body, body });
      effects[1].effect();
    });
    expect(video.focused).toEqual([{ options: { preventScroll: true }, afterPlays: 0 }]);
    // No blur reached the bar, so it is told the focus left: in full screen, once the video plays, it may hide again.
    expect(mockHooks.state?.focusInside).toBe(false);
  });

  // Step 2 (P4, P7 a): the bar reaches the quality port through its link, which the player hands it
  // and every hls.js instance plugs into; whichever asks first makes the hub there, and the effect
  // runs before the player's, so the bar usually does. Changed on purpose for the board's review of
  // step 2: the effect no longer hands the window over, whose media query said whether the bar was
  // compact; the container now says so from the player's width (compact, a prop).
  it("watches the quality port on its link, with its dispatch: the very hub the player's instances plug into", () => {
    const { props } = mount();
    const { effects } = renderOnce(props);
    expect(props.link.quality).toBeUndefined();
    onPage(() => {
      const cleanup = effects[5].effect();
      expect(props.link.quality).toBeDefined();
      expect(watchedQuality.mock.calls).toEqual([[{ port: props.link.quality, dispatch: mockDispatch }]]);
      expect(qualityHubOf(props.link)).toBe(props.link.quality);
      expect(typeof cleanup).toBe("function");
    });
    // A hub the player made first is the one the bar watches.
    const made = makeQualityHub();
    const { props: second } = mount({ link: { carry: null, quality: made } });
    onPage(() => renderOnce(second).effects[5].effect());
    expect(watchedQuality.mock.calls[1][0].port).toBe(made);
  });

  it("watches the open quality menu with its own elements, and a click outside its button and itself closes it", () => {
    const { props } = mount();
    renderOnce(props);
    mockDispatch({ type: "quality", reading: { heights: [720, 360], choice: "auto", playing: 720 } });
    mockDispatch({ type: "menu", menu: "quality" });
    const { effects } = renderOnce(props);
    const [box] = mockHooks.refs;
    const [qualityAnchor, , qualityMenu] = mockHooks.refs.slice(8);
    const inside = { name: "the quality button" };
    qualityAnchor.current = { contains: (node: unknown) => node === inside };
    qualityMenu.current = { querySelector: () => null, querySelectorAll: () => [] };
    onPage((page) => {
      effects[2].effect();
      expect(watchedMenu.mock.calls).toEqual([[{ open: true, doc: page.doc, box: box.current, anchor: qualityAnchor.current, menu: qualityMenu.current, dispatch: mockDispatch }]]);
      const [[type, onClick, capture]] = (page.doc as { readonly addEventListener: jest.Mock }).addEventListener.mock.calls;
      expect([type, capture]).toEqual(["click", true]);
      (onClick as (event: unknown) => void)({ target: inside, preventDefault: jest.fn() });
      expect(mockHooks.state?.menu).toBe("quality");
      (onClick as (event: unknown) => void)({ target: { name: "the lesson text" }, preventDefault: jest.fn() });
      expect(mockHooks.state?.menu).toBeNull();
    });
  });

  // P4's notes: the list is checked again each time the menu opens, and a size picked keeps playing.
  // The round's rule: a pick is never stored, unlike the speed (kept-speed.ts), so each new video starts on Auto.
  it("its quality button reads the sizes again through the hub on its link and opens the menu; a pick goes through the same hub, and nothing is stored", () => {
    const { props } = mount();
    let offered: readonly number[] = [720, 360];
    const applied: QualityChoice[] = [];
    const take = (choice: QualityChoice): boolean => {
      applied.push(choice);
      return true;
    };
    const line = qualityHubOf(props.link).plug({ fitScreen: () => offered, apply: take }, "start");
    line.parsed();
    line.switched(720);
    const labels = (tree: ReactNode): readonly unknown[] => elementsOf(tree).filter((element) => element.props.role === "menuitemradio")
      .map((item) => ([] as unknown[]).concat(item.props.children).find((child) => typeof child === "string"));
    onPage((page) => {
      renderOnce(props).effects[5].effect();
      offered = [1080, 720, 360];
      (named(renderOnce(props).tree, "Quality: Auto (720p)").props.onClick as () => void)();
      const opened = renderOnce(props).tree;
      expect([mockHooks.state?.menu, labels(opened)]).toEqual(["quality", ["Auto (720p)", "1080p", "720p", "360p"]]);
      (named(opened, "1080p").props.onClick as () => void)();
      expect([applied, mockHooks.state?.menu, mockHooks.state?.quality.choice]).toEqual([[1080], null, 1080]);
      expect(page.kept).toEqual([]);
      expect(named(renderOnce(props).tree, "Quality: 1080p").props["aria-expanded"]).toBe(false);
    });
  });

  // The board's review of step 2: P7 a's look, with the times under the seek bar and no volume or
  // picture in picture, whenever the container says the player is too narrow for the wide row.
  // Changed on purpose for FBQ-MID: the container says the bar's look; the phone look draws the compact
  // bar. Until the view round draws M1's middle look and M5 c's wrap, the middle look draws the compact
  // bar too, as the quality round drew every player below the wide bar's start, so no row runs past
  // the frame meanwhile; the view round changes this pin on purpose.
  // Changed on purpose for FBQ-MID's view round: barFacts is told the look and the wrap the container
  // says, so the middle look draws M1's row (Mute and the volume, the quality button's short words, no
  // picture in picture) and the wrap M5 c's two rows, each its own drawing, no longer the compact bar's.
  it("draws the look and the wrap the container says, with the quality button's words to match", () => {
    const { props } = mount({ look: "phone" });
    renderOnce(props);
    mockDispatch({ type: "quality", reading: { heights: [720, 360], choice: "auto", playing: 720 } });
    const drawn = (tree: ReactNode): string => renderToStaticMarkup(createElement(Fragment, null, tree));
    const layouts = [["phone", false], ["wide", false], ["middle", false], ["phone", true]] as const;
    const [compact, wide, middle, wrapped] = layouts.map(([look, wrap]) => drawn(renderOnce({ ...props, look, wrap }).tree));
    const state = mockHooks.state as BarState;
    // Markup carries no refs or handlers, so none are needed to compare the drawings.
    const noRefs = { box: null, speed: {}, captions: {}, quality: {} } as never;
    const told = layouts.map(([look, wrap]) => drawn(playerBox({ facts: barFacts(state, false, false, look, wrap), handlers: NO_HANDLERS, refs: noRefs, tracks: [], children: VIDEO })));
    expect([compact, wide, middle, wrapped]).toEqual(told);
    expect(new Set([compact, wide, middle, wrapped]).size).toBe(4);
    expect([compact, wide, middle].map((html) => html.includes('aria-label="Quality: Auto"'))).toEqual([true, false, true]);
    expect(wide).toContain('aria-label="Quality: Auto (720p)"');
    expect([compact, wide, middle].map((html) => html.includes('aria-label="Volume"'))).toEqual([false, true, true]);
    expect([compact, wrapped].map((html) => html.includes("basis-full"))).toEqual([false, true]);
  });

  // Changed on purpose for FBQ-MID: noteLook, with the look and the bar's own note of the look it last drew.
  it("notes the bar's look, with the look it last drew, whether the box had the focus, the document and the video", () => {
    const { video, props } = mount({ look: "phone" });
    const { effects } = renderOnce(props);
    onPage((page) => {
      const cleanup = effects[6].effect();
      expect(watchedLook.mock.calls).toEqual([[{ look: "phone", drawn: { current: "phone" }, boxHadFocus: false, doc: page.doc, media: video.element, dispatch: mockDispatch }]]);
      expect(watchedLook.mock.calls[0][0].doc).toBe(page.doc);
      // The note is the bar's own ref, kept between renders, made last, so the other refs keep their places.
      expect(mockHooks.refs.indexOf(watchedLook.mock.calls[0][0].drawn as Ref)).toBe(mockHooks.refs.length - 1);
      expect(typeof cleanup).toBe("function");
    });
  });

  // D16 (the verify of the board's fix): on a mid-size player, a 1280 px window with the course
  // contents beside the video, the bar is wide in full screen and compact in the page. Leaving full
  // screen with the keyboard's focus on the volume slider, by F or Escape, takes the slider away, and
  // the page drops the focus to the body. React hears no blur while it commits, so the box's note
  // still says it had the focus, and the bar's that the keyboard's focus is in it.
  it("turning compact with the focus on the volume slider moves the focus to the video and tells the bar it left", () => {
    const { video, props } = mount({ fullScreen: true });
    const { tree } = renderOnce(props);
    // Tab brings the keyboard's focus to the volume slider: the bar and the box both hear it come.
    const tabbed = { matches: (selectors: string) => selectors === ":focus-visible" };
    const bar = elementsOf(tree).filter((element) => String(element.props.className).includes("on-dark"));
    [bar[0].props.onFocus, tree.props.onFocus].forEach((handler) => (handler as ((event: unknown) => void) | undefined)?.({ target: tabbed }));
    expect([mockHooks.state?.focusInside, mockHooks.state?.focusInBox]).toEqual([true, true]);
    expect(elementsOf(tree).some((element) => element.props["aria-label"] === "Volume")).toBe(true);
    // Out of full screen the container reads a 594 px player and says the bar is compact. Changed on
    // purpose for FBQ-MID: a 512 px player's, which gets the phone look, as an 11-inch iPad's held upright.
    const { tree: redrawn, effects } = renderOnce({ ...props, fullScreen: false, look: "phone" });
    expect(elementsOf(redrawn).some((element) => element.props["aria-label"] === "Volume")).toBe(false);
    onPage((page) => {
      const body = { name: "the page's body" };
      Object.assign(page.doc, { activeElement: body, body });
      effects[6].effect();
    });
    expect(video.focused).toEqual([{ options: { preventScroll: true }, afterPlays: 0 }]);
    // No blur reached the bar, so it is told the focus left: in full screen it may hide again.
    expect(mockHooks.state?.focusInside).toBe(false);
  });

  // FBQ-MID (D16 for every look): picture in picture leaves at the middle width (M1), Mute and the
  // volume at the phone width (P7 a). The bar notes the look it last drew in a ref of its own, so a
  // wider look, which takes nothing away, moves nothing; and the phone bar's wrap is no change of
  // look (M5 c), so React doesn't run the effect again for it, and the focus stays on its control.
  it("moves a focus that fell to the page to the video at each look that takes a control away, and nothing at a wider look or the wrap", () => {
    const { video, props } = mount();
    const { tree } = renderOnce(props);
    (tree.props.onFocus as () => void)();
    expect(mockHooks.state?.focusInBox).toBe(true);
    const lookTo = (look: BarLook, wrap = false): AskedEffect => renderOnce({ ...props, look, wrap }).effects[6];
    const moves = (["middle", "phone", "middle", "wide", "phone"] as const).map((look) => {
      const asked = lookTo(look);
      onPage((page) => {
        const body = { name: "the page's body" };
        Object.assign(page.doc, { activeElement: body, body });
        asked.effect();
      });
      return video.focused.length;
    });
    // Wide to middle, middle to phone and wide to phone move it; phone to middle and middle to wide don't.
    expect(moves).toEqual([1, 2, 2, 2, 3]);
    // The wrap alone asks for the effect with the same deps, which React skips.
    expect([lookTo("phone").deps, lookTo("phone", true).deps]).toEqual([["phone"], ["phone"]]);
  });

  it("renders P1 on a server, with no window or document, and asks the player's native rule nothing", () => {
    const { props, nativeHls } = mount();
    const html = renderToStaticMarkup(createElement(PlayerBar, props));
    expect(html.startsWith('<div tabindex="-1" class="relative')).toBe(true);
    expect(html).toContain('<video data-stand-in="video"></video><button type="button" aria-label="Play"');
    expect(html).toContain(">0:00<");
    expect(nativeHls).not.toHaveBeenCalled();
  });
});
