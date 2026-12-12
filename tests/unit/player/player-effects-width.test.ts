// The container's watch on its frame's width (the board's review of option B's step 2 of the owner's
// mock of 11 Dec, player-controls.html): the learner's control bar's look follows the player's own
// width, not the window's, and the frame keeps the room that bar takes. The frame's width is read at
// once, as the container's layout effect runs, before the browser paints, and a ResizeObserver on the
// frame, the whole player in the page and in full screen alike, reports it again on each change. With
// each width the root's font size is read, which the bar's rem sizes follow, and whether the frame is
// in full screen, where the bar's sides are wider. Board row FBQ-MID (the owner's approved mock of 11
// Dec, od-mocks-fbqmid-1211) gives the bar three looks and the phone bar a second row, and the
// reducer hears which (barLayout, bar-width.ts). The watch now also reads whether the app's Larger
// text is on, from the class AccessibilityProvider puts on the root element, since the bar's words
// follow it and not a browser's own default; it reads the frame's first width to the fraction, from
// its border box less its sides, as the observer's entries give it (board row FBQ-L4); and an
// unreadable style no longer throws out of the container's layout effect, which runs outside the
// player's error boundary (the staged diff's security review, LOW). Jest runs in node, with no DOM,
// so the observer, the frame and the page are stand-ins the test makes report, which stay quiet once
// disconnected, as a browser's do.
import { accessibilityClasses, NO_ACCESSIBILITY_PREFS } from "@/lib/accessibility/preferences";
import { LARGER_TEXT_CLASS, watchPlayerWidth, type WidthEntry, type WidthObserverClass } from "@/lib/player/player-effects";
import { initialPlayerState, playerReducer } from "@/lib/player/player-state";
import { dispatched, dispatcher } from "./fixtures/effects-fixtures";

type Made = { readonly observed: readonly unknown[]; readonly disconnected: () => boolean; readonly report: (...widths: readonly number[]) => void };

/** A stand-in ResizeObserver class, and each observer made with it: what it observes, whether it was disconnected, and a way to make it report. */
function fakeObserver(): { readonly Observer: WidthObserverClass; readonly made: readonly Made[] } {
  const made: Made[] = [];
  class Observer {
    private readonly observed: unknown[] = [];
    private disconnected = false;

    constructor(callback: (entries: readonly WidthEntry[]) => void) {
      made.push({
        observed: this.observed,
        disconnected: () => this.disconnected,
        report: (...widths) => {
          if (!this.disconnected) callback(widths.map((width) => ({ contentRect: { width } })));
        },
      });
    }

    observe(target: Element): void {
      this.observed.push(target);
    }

    disconnect(): void {
      this.disconnected = true;
    }
  }
  return { Observer, made };
}

/** A frame's sides, as its computed style gives them: its border, 1 px as uploaded-video.tsx draws it in the page, and any padding. */
type Sides = { readonly border?: number; readonly padding?: number };

/**
 * A frame whose content box is the width given, the player box's, as the observer's entries give it:
 * getBoundingClientRect reads its border box to the fraction, that width and its sides, and
 * clientWidth its padding box rounded to the whole pixel, as a browser does. Changed on purpose for
 * FBQ-L4: the first read is the border box's, so a stand-in frame has one.
 */
const frameOf = (width: number, { border = 1, padding = 0 }: Sides = {}): Element => Object.freeze({
  nodeName: "DIV", border, padding, clientWidth: Math.round(width + 2 * padding), getBoundingClientRect: () => ({ width: width + 2 * (border + padding) }),
}) as unknown as Element;
/** A frame the browser hasn't laid out, as one hidden with display: none, which reads 0 inside its border. */
const FRAME = frameOf(0);

/**
 * The page as the watch reads it: the root element, whose computed font size the bar's rem sizes
 * follow and whose class says whether the app's Larger text is on, and the element in full screen.
 * Each read of a computed style is written down: the root's, and a frame's sides.
 */
function fakePage(rootPx = 16, { largerText = false } = {}) {
  const read: unknown[] = [];
  let fontSize = `${rootPx}px`;
  const classes = new Set<string>(largerText ? [LARGER_TEXT_CLASS] : []);
  const root = Object.freeze({ nodeName: "HTML", classList: Object.freeze({ contains: (name: string) => classes.has(name) }) }) as unknown as Element;
  const doc: { fullscreenElement: Element | null; readonly documentElement: Element } = { fullscreenElement: null, documentElement: root };
  const view = {
    getComputedStyle: (element: Element) => {
      read.push(element);
      const { border = 0, padding = 0 } = element as Sides;
      return { fontSize: element === root ? fontSize : "16px", borderLeftWidth: `${border}px`, borderRightWidth: `${border}px`, paddingLeft: `${padding}px`, paddingRight: `${padding}px` };
    },
  };
  return {
    doc, view, read, root,
    rootIs: (px: number): void => { fontSize = `${px}px`; },
    largerTextIs: (on: boolean): void => { if (on) classes.add(LARGER_TEXT_CLASS); else classes.delete(LARGER_TEXT_CLASS); },
  };
}

// Changed on purpose for FBQ-MID: the reducer hears the bar's look, and whether the phone bar wraps, in place of compact.
const WRAPPED = { type: "look", look: "phone", wrap: true } as const;
const PHONE = { type: "look", look: "phone", wrap: false } as const;
const MIDDLE = { type: "look", look: "middle", wrap: false } as const;
const WIDE = { type: "look", look: "wide", wrap: false } as const;

describe("watchPlayerWidth", () => {
  // The observer reports the frame's width once it starts observing a frame that is laid out, and on
  // each change; the bar is drawn right from its first render. Changed on purpose for FBQ-MID: a
  // 320 px window's player, P7 a's phone, an iPad held upright, M3's phone held sideways, P2's laptop
  // and a wide screen get the wrapped phone bar, the phone bar, the middle bar and the wide bar.
  it("observes the frame, and tells the reducer the bar's look and whether it wraps as each width comes", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: FRAME, Observer, doc, view, dispatch });
    expect(made.map(({ observed }) => observed)).toEqual([[FRAME]]);
    expect(made[0].observed[0]).toBe(FRAME);
    expect(dispatch).not.toHaveBeenCalled();
    [286, 356, 488, 593, 663, 1366].forEach((width) => made[0].report(width));
    expect(dispatched(dispatch)).toStrictEqual([WRAPPED, PHONE, PHONE, MIDDLE, WIDE, WIDE]);
  });

  // The verify of the board's fix: the frame's first room was the window's guess until the observer's
  // first report, a frame after the effect, so the page under a mid-size player moved 12 px. The
  // container runs this in a layout effect, whose news React renders before the browser paints.
  it("reads the frame's width at once, before the observer's first report, so the first paint has the right bar and room", () => {
    const { Observer } = fakeObserver();
    const { doc, view } = fakePage();
    const reads = [286, 498, 593, 663, 0].map((width) => {
      const dispatch = dispatcher();
      watchPlayerWidth({ frame: frameOf(width), Observer, doc, view, dispatch });
      return dispatched(dispatch);
    });
    expect(reads).toStrictEqual([[WRAPPED], [PHONE], [MIDDLE], [WIDE], []]);
  });

  // FBQ-L4: clientWidth reads a whole pixel and the observer's entries a fraction, so a player within
  // a pixel of a start read one look at once and flipped to the other at the observer's first report,
  // after the first paint. The first read is now the border box's, to the fraction, less its sides.
  it("reads the first width to the fraction, the frame's border box less its border, so a player within a pixel of a start never flips after the first paint", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    let state = initialPlayerState();
    // A 655.6 px player, whose clientWidth reads 656, the wide bar's start: the observer's 655.6 is the middle bar's.
    const frame = frameOf(655.6);
    expect(frame.clientWidth).toBe(656);
    watchPlayerWidth({ frame, Observer, doc, view, dispatch: (action) => { state = playerReducer(state, action); } });
    const first = state;
    made[0].report(655.6);
    expect([first.look, first.wrap]).toEqual(["middle", false]);
    expect(state).toBe(first);
    // In full screen the frame has no border: its border box is the player's. 675.6 px is the middle bar's there.
    const full = frameOf(675.6, { border: 0 });
    doc.fullscreenElement = full;
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: full, Observer, doc, view, dispatch });
    expect(dispatched(dispatch)).toStrictEqual([MIDDLE]);
  });

  // The observer's contentRect leaves the padding out as well as the border, so the first read does too.
  it("takes the frame's padding off the first width as well, and reads its clientWidth where its style gives no size", () => {
    const { Observer } = fakeObserver();
    const { doc, view } = fakePage();
    const padded = dispatcher();
    watchPlayerWidth({ frame: frameOf(655.6, { padding: 8 }), Observer, doc, view, dispatch: padded });
    // A style that gives its sides as no length at all: the whole-pixel clientWidth stands in, 567 px
    // here, the phone bar's, where the border box, 568.6 px with no sides taken off, would be the middle bar's.
    const unsized = dispatcher();
    const blank = { getComputedStyle: () => ({ fontSize: "16px", borderLeftWidth: "", borderRightWidth: "", paddingLeft: "", paddingRight: "" }) };
    watchPlayerWidth({ frame: frameOf(566.6), Observer, doc, view: blank, dispatch: unsized });
    expect([dispatched(padded), dispatched(unsized)]).toStrictEqual([[MIDDLE], [PHONE]]);
  });

  // The staged diff's security review (LOW): the container's layout effect runs outside the player's
  // error boundary, so a throw from getComputedStyle there would take the lesson page down. A window
  // that can't compute a style now reads the root as CSS's default 16 px, and the first width as the
  // frame's clientWidth.
  it("never throws where the window can't compute a style: the root counts as 16 px, and the first width is the frame's clientWidth", () => {
    const { Observer, made } = fakeObserver();
    const { doc } = fakePage();
    const view = { getComputedStyle: (): never => { throw new TypeError("getComputedStyle: the element is not in a window"); } };
    const dispatch = dispatcher();
    expect(() => watchPlayerWidth({ frame: frameOf(600.4), Observer, doc, view, dispatch })).not.toThrow();
    expect(() => made[0].report(560, 700)).not.toThrow();
    expect(dispatched(dispatch)).toStrictEqual([MIDDLE, PHONE, WIDE]);
  });

  // The verify of the board's fix: the row's boxes are rem and its words 13 px, which the app's Larger
  // text makes 0.875 rem. With Larger text on, P2's laptop's player is 646.5 px, or 663.5 px without a
  // classic scrollbar. Changed on purpose for FBQ-MID: there the middle bar starts at about 691 px, so
  // P2's laptop gets the phone bar and a 1440 px laptop's 720.5 px player the middle bar (W's notes).
  it("reads the root's font size with each width: under Larger text P2's laptop's player gets the phone bar", () => {
    const { Observer, made } = fakeObserver();
    const page = fakePage(19, { largerText: true });
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: FRAME, Observer, doc: page.doc, view: page.view, dispatch });
    [663.5, 720.5, 779].forEach((width) => made[0].report(width));
    // Larger text turned off: main's rem sides narrow, so the frame grows and reports again.
    page.largerTextIs(false);
    page.rootIs(16);
    [680, 600].forEach((width) => made[0].report(width));
    expect(dispatched(dispatch)).toStrictEqual([PHONE, MIDDLE, WIDE, WIDE, MIDDLE]);
    // The root's style with each width, the first read's too; the frame's sides only for the first read.
    expect([page.read.filter((element) => element === page.root).length, page.read.filter((element) => element === FRAME).length]).toEqual([6, 1]);
    expect(page.read.every((element) => element === page.root || element === FRAME)).toBe(true);
  });

  // Q2: the bar's words follow the app's Larger text, not the root's size alone. A browser's own 19 px
  // default leaves them at 13 px, where the middle row fits a 650 px player; Larger text's 19 px root
  // makes them 0.875 rem, about 16.6 px, where it doesn't.
  it("reads whether the app's Larger text is on with each width, from the root element's class, not from the root's size", () => {
    const { Observer, made } = fakeObserver();
    const page = fakePage(19);
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: FRAME, Observer, doc: page.doc, view: page.view, dispatch });
    made[0].report(650);
    page.largerTextIs(true);
    made[0].report(650);
    expect(dispatched(dispatch)).toStrictEqual([MIDDLE, PHONE]);
  });

  // The same review's rule for the root's classes: a root whose classes can't be read, as a document
  // without one, counts as Larger text off, and nothing throws out of the layout effect.
  it("reads Larger text as off where the root's classes can't be read, and throws nothing", () => {
    const { Observer } = fakeObserver();
    const bare = { fullscreenElement: null, documentElement: Object.freeze({ nodeName: "HTML" }) as unknown as Element };
    const at19 = { getComputedStyle: () => ({ fontSize: "19px", borderLeftWidth: "1px", borderRightWidth: "1px", paddingLeft: "0px", paddingRight: "0px" }) };
    const dispatch = dispatcher();
    expect(() => watchPlayerWidth({ frame: frameOf(650), Observer, doc: bare, view: at19, dispatch })).not.toThrow();
    expect(dispatched(dispatch)).toStrictEqual([MIDDLE]);
  });

  // The class AccessibilityProvider puts on <html> for Larger text (preferences.ts), which globals.css's
  // rules read. The watch names it itself, so a renamed class fails here, not silently in a browser.
  it("names the class the app puts on the root element for Larger text", () => {
    expect(accessibilityClasses({ ...NO_ACCESSIBILITY_PREFS, largerText: true })).toEqual([LARGER_TEXT_CLASS]);
    expect(LARGER_TEXT_CLASS).toBe("a11y-large-text");
  });

  // The verify of the board's fix: the full-screen bar's sides are px-5, 1.25 rem more than the page
  // bar's px-2.5. Changed on purpose for FBQ-MID: there the middle bar starts at 588 px and the wide
  // bar at 676 px ("Also, unless you say otherwise").
  it("holds the bar in the frame's own full screen to its wider sides, and in the page to the page bar's", () => {
    const { Observer, made } = fakeObserver();
    const page = fakePage();
    const dispatch = dispatcher();
    const frame = frameOf(0);
    watchPlayerWidth({ frame, Observer, doc: page.doc, view: page.view, dispatch });
    page.doc.fullscreenElement = frame;
    made[0].report(587, 588, 675, 676);
    // Another element in full screen is not the player's: the page bar's rule holds.
    page.doc.fullscreenElement = page.root;
    made[0].report(660);
    expect(dispatched(dispatch)).toStrictEqual([PHONE, MIDDLE, MIDDLE, WIDE, WIDE]);
  });

  it("says nothing for a report with no width in it: none, or a frame hidden with display: none, which reads 0", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: FRAME, Observer, doc, view, dispatch });
    made[0].report();
    made[0].report(0);
    made[0].report(Number.NaN);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("its cleanup disconnects the observer, so nothing is told after it", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    const dispatch = dispatcher();
    const cleanup = watchPlayerWidth({ frame: FRAME, Observer, doc, view, dispatch });
    expect(made[0].disconnected()).toBe(false);
    cleanup();
    made[0].report(356);
    expect([made[0].disconnected(), dispatched(dispatch)]).toEqual([true, []]);
  });

  // Every browser the app supports has ResizeObserver (package.json's browserslist); a server and
  // Jest's node have none. Then the frame keeps the window's guess for the room (barRoom).
  it("watches nothing without a frame, or without a ResizeObserver, and its cleanup still works", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    const dispatch = dispatcher();
    const cleanups = [watchPlayerWidth({ frame: null, Observer, doc, view, dispatch }), watchPlayerWidth({ frame: frameOf(488), Observer: undefined, doc, view, dispatch })];
    cleanups.forEach((cleanup) => cleanup());
    expect([made.length, dispatched(dispatch)]).toEqual([0, []]);
  });

  // The reducer keeps the look, null until the frame's width is first read; the same news gives back
  // the very same state, so React skips the render while the width changes within one look. Changed on
  // purpose for FBQ-MID: the look and the wrap in place of the compact flag.
  it("feeds the reducer, which keeps the look and the wrap and gives back the very same state for news it has", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    let state = initialPlayerState();
    watchPlayerWidth({ frame: FRAME, Observer, doc, view, dispatch: (action) => { state = playerReducer(state, action); } });
    expect([state.look, state.wrap]).toEqual([null, false]);
    made[0].report(488);
    const narrow = state;
    made[0].report(512);
    expect([narrow.look, narrow.wrap, state]).toEqual(["phone", false, narrow]);
    expect(state).toBe(narrow);
    made[0].report(286);
    expect([state.look, state.wrap]).toEqual(["phone", true]);
    made[0].report(600);
    expect([state.look, state.wrap]).toEqual(["middle", false]);
    made[0].report(850);
    expect([state.look, state.wrap]).toEqual(["wide", false]);
  });
});
