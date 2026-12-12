// The container's watch on its frame's width (the board's review of option B's step 2 of the owner's
// mock of 11 Dec, player-controls.html): the learner's control bar is the compact one, P7 a's look,
// by the player's own width, not the window's, and the frame keeps the room that bar takes. The
// frame's width is read at once, as the container's layout effect runs, before the browser paints,
// and a ResizeObserver on the frame, the whole player in the page and in full screen alike, reports
// it again on each change. With each width the root's font size is read, which the bar's rem sizes
// follow, and whether the frame is in full screen, where the bar's sides are wider, and the reducer
// hears whether the bar is compact (compactBar, bar-width.ts). Jest runs in node, with no DOM, so
// the observer, the frame and the page are stand-ins the test makes report, which stay quiet once
// disconnected, as a browser's do.
import { watchPlayerWidth, type WidthEntry, type WidthObserverClass } from "@/lib/player/player-effects";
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

/** A frame of the width given, as its clientWidth reads it: the player box's, since the frame has no side padding. */
const frameOf = (clientWidth: number): Element => Object.freeze({ nodeName: "DIV", clientWidth }) as unknown as Element;
/** A frame the browser hasn't laid out, as one hidden with display: none, which reads 0. */
const FRAME = frameOf(0);
const ROOT_ELEMENT = Object.freeze({ nodeName: "HTML" }) as unknown as Element;

/**
 * The page as the watch reads it: the root element, whose computed font size the bar's rem sizes
 * follow, and the element in full screen. Each read of the root's style is written down.
 */
function fakePage(rootPx = 16) {
  const read: unknown[] = [];
  let fontSize = `${rootPx}px`;
  const doc: { fullscreenElement: Element | null; readonly documentElement: Element } = { fullscreenElement: null, documentElement: ROOT_ELEMENT };
  const view = {
    getComputedStyle: (element: Element) => {
      read.push(element);
      return { fontSize };
    },
  };
  return { doc, view, read, rootIs: (px: number): void => { fontSize = `${px}px`; } };
}

const COMPACT = { type: "compact", compact: true } as const;
const WIDE = { type: "compact", compact: false } as const;

describe("watchPlayerWidth", () => {
  // The observer reports the frame's width once it starts observing a frame that is laid out, and on
  // each change; the bar is drawn right from its first render.
  it("observes the frame, and tells the reducer whether the bar is compact as each width comes", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: FRAME, Observer, doc, view, dispatch });
    expect(made.map(({ observed }) => observed)).toEqual([[FRAME]]);
    expect(made[0].observed[0]).toBe(FRAME);
    expect(dispatch).not.toHaveBeenCalled();
    // P7 a's phone, an iPad held upright, P2's laptop, then a wide screen.
    made[0].report(356);
    made[0].report(488);
    made[0].report(663);
    made[0].report(1366);
    expect(dispatched(dispatch)).toStrictEqual([COMPACT, COMPACT, WIDE, WIDE]);
  });

  // The verify of the board's fix: the frame's first room was the window's guess until the observer's
  // first report, a frame after the effect, so the page under a mid-size player moved 12 px. The
  // container runs this in a layout effect, whose news React renders before the browser paints.
  it("reads the frame's width at once, before the observer's first report, so the first paint has the right bar and room", () => {
    const { Observer } = fakeObserver();
    const { doc, view } = fakePage();
    const reads = [498, 663, 0].map((width) => {
      const dispatch = dispatcher();
      watchPlayerWidth({ frame: frameOf(width), Observer, doc, view, dispatch });
      return dispatched(dispatch);
    });
    expect(reads).toStrictEqual([[COMPACT], [WIDE], []]);
  });

  // The verify of the board's fix: the row's boxes are rem and its words 13 px, which the app's Larger
  // text makes 0.875 rem. With Larger text on, P2's laptop's player is 646.5 px, or 663.5 px without a
  // classic scrollbar, and the wide row needs about 769 px there.
  it("reads the root's font size with each width: under Larger text P2's laptop's player is compact", () => {
    const { Observer, made } = fakeObserver();
    const page = fakePage(19);
    const dispatch = dispatcher();
    watchPlayerWidth({ frame: FRAME, Observer, doc: page.doc, view: page.view, dispatch });
    made[0].report(663.5);
    made[0].report(779);
    // Larger text turned off: main's rem sides narrow, so the frame grows and reports again.
    page.rootIs(16);
    made[0].report(680);
    expect(dispatched(dispatch)).toStrictEqual([COMPACT, WIDE, WIDE]);
    expect(page.read.length).toBeGreaterThanOrEqual(3);
    expect(page.read.every((element) => element === ROOT_ELEMENT)).toBe(true);
  });

  // The verify of the board's fix: the full-screen bar's sides are px-5, 1.25 rem more than the page
  // bar's px-2.5, so a 640 to 660 px screen, a 360 x 640 phone held sideways, cut into Exit full screen.
  it("holds the bar in the frame's own full screen to its wider sides, and in the page to the page bar's", () => {
    const { Observer, made } = fakeObserver();
    const page = fakePage();
    const dispatch = dispatcher();
    const frame = frameOf(0);
    watchPlayerWidth({ frame, Observer, doc: page.doc, view: page.view, dispatch });
    page.doc.fullscreenElement = frame;
    made[0].report(651, 675, 676);
    // Another element in full screen is not the player's: the page bar's rule holds.
    page.doc.fullscreenElement = ROOT_ELEMENT;
    made[0].report(660);
    expect(dispatched(dispatch)).toStrictEqual([COMPACT, COMPACT, WIDE, WIDE]);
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

  // The reducer keeps the flag, null until the frame's width is first read; the same news gives
  // back the very same state, so React skips the render while the width changes within one look.
  it("feeds the reducer, which keeps the flag and gives back the very same state for news it has", () => {
    const { Observer, made } = fakeObserver();
    const { doc, view } = fakePage();
    let state = initialPlayerState();
    watchPlayerWidth({ frame: FRAME, Observer, doc, view, dispatch: (action) => { state = playerReducer(state, action); } });
    expect(state.compact).toBeNull();
    made[0].report(488);
    const narrow = state;
    made[0].report(512);
    expect([narrow.compact, state]).toEqual([true, narrow]);
    expect(state).toBe(narrow);
    made[0].report(850);
    expect(state.compact).toBe(false);
  });
});
