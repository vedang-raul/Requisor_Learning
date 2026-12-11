// When the learner's control bar hides in the whole player's full screen (Q6 of the owner's approved
// mock of 11 Dec, player-controls.html, option B, P8): watchActivity tells the bar's state when the
// learner moves the pointer, taps or presses a key, and, 3 seconds after the last of them, that the
// time has moved on; fullScreenBarShown then hides the bar while the video plays. It tells the state
// only at the start of a run of activity and when the time is up, so the bar draws again twice for
// a run, not at every pointer move. Jest runs in node, so the document and the timers are stand-ins
// on a clock of the test's own.
import { ACTIVITY_EVENTS, TAP_CLICK_WITHIN_MS, watchActivity } from "@/lib/player/bar-activity";
import type { BarUpdate } from "@/lib/player/bar-state";
import { BAR_HIDE_AFTER_MS } from "@/lib/player/bar-visibility";

const T0 = 50_000;

/**
 * An event as the browser hands a listener: its type, the pointer's for a press, its target, for a
 * mousedown or a click the clicks it counts (its detail), and whether it was marked handled or stopped.
 */
type FiredEvent = {
  readonly type: string;
  readonly pointerType?: string;
  readonly target: unknown;
  readonly detail?: number;
  readonly preventDefault: jest.Mock;
  readonly stopPropagation: jest.Mock;
};

// In the player box: the picture, which a press on the hidden bar lands on, and the bar's controls,
// which the browser hits again for the tap's mousedown and click once the bar shows. The note's
// Dismiss sits over the picture in full screen, outside the box.
const PICTURE = { name: "the picture" };
const SEEK_BAR = { name: "the seek bar" };
const PLAY_BUTTON = { name: "the bar's Play" };
const DISMISS = { name: "the note's Dismiss" };
const BOX = { contains: (node: unknown): boolean => node === PICTURE || node === SEEK_BAR || node === PLAY_BUTTON };

// A mousedown's or a click's detail counts the clicks: a tap's come with 1, as the finger lifts, and
// a key's click on a focused button, which has no press of its own, with 0.
const TAPPED = 1;
const KEYED = 0;

/** A clock, timers on it and a document, all stand-ins the test drives. */
function rig() {
  let time = T0;
  let nextId = 1;
  const timers: Array<{ readonly id: number; readonly due: number; readonly callback: () => void }> = [];
  const listening: Array<readonly [type: string, listener: (event: FiredEvent) => void, capture: unknown]> = [];
  const dispatched: BarUpdate[] = [];
  const setTimer = jest.fn((callback: () => void, ms: number): number => {
    const id = nextId++;
    timers.push({ id, due: time + ms, callback });
    return id;
  });
  const clearTimer = jest.fn((id: number): void => {
    const at = timers.findIndex((timer) => timer.id === id);
    if (at >= 0) timers.splice(at, 1);
  });
  const doc = {
    addEventListener: (type: string, listener: (event: FiredEvent) => void, capture?: unknown): void => {
      listening.push([type, listener, capture]);
    },
    removeEventListener: (type: string, listener: (event: FiredEvent) => void, capture?: unknown): void => {
      const at = listening.findIndex(([t, l, c]) => t === type && l === listener && c === capture);
      if (at >= 0) listening.splice(at, 1);
    },
  };
  /** Moves the clock on, firing each timer that falls due, in order. */
  const advance = (ms: number): void => {
    const end = time + ms;
    for (;;) {
      timers.sort((a, b) => a.due - b.due);
      const next = timers[0];
      if (next === undefined || next.due > end) break;
      timers.shift();
      time = next.due;
      next.callback();
    }
    time = end;
  };
  /** Fires an event at the document's listeners for its type, on the picture unless told otherwise, and hands it back. */
  const fire = (type: string, pointerType?: string, target: unknown = PICTURE, detail?: number): FiredEvent => {
    const event: FiredEvent = {
      type, ...(pointerType === undefined ? {} : { pointerType }), target, ...(detail === undefined ? {} : { detail }),
      preventDefault: jest.fn(), stopPropagation: jest.fn(),
    };
    listening.filter(([t]) => t === type).forEach(([, listener]) => listener(event));
    return event;
  };
  /** The learner moves the pointer, taps or presses a key. */
  const act = (type: string = "pointermove"): void => {
    fire(type, type === "keydown" ? undefined : "mouse");
  };
  /** A press with the pointer given, on the picture unless told otherwise, then the click it makes: whether the click was marked handled. */
  const press = (pointerType: string, target: unknown = PICTURE): boolean => {
    fire("pointerdown", pointerType, target);
    return fire("click", undefined, target, TAPPED).preventDefault.mock.calls.length > 0;
  };
  /**
   * A press on the target given, then its mousedown and click on the targets given, as the browser
   * sends them for a tap: after the finger lifts, hit again where it was, at once, with detail 1.
   */
  const tap = (pointerType: string, target: unknown, mousedownOn: unknown = target, clickOn: unknown = mousedownOn) => {
    fire("pointerdown", pointerType, target);
    return { mousedown: fire("mousedown", undefined, mousedownOn, TAPPED), click: fire("click", undefined, clickOn, TAPPED) };
  };
  /** Whether an event was marked handled, and whether it was stopped. */
  const marks = ({ preventDefault, stopPropagation }: FiredEvent): readonly [boolean, boolean] =>
    [preventDefault.mock.calls.length > 0, stopPropagation.mock.calls.length > 0];
  /** A mousedown and a click on the target given, with the detail given and no press of their own: each one's marks. */
  const mouseClick = (target: unknown, detail: number) =>
    [fire("mousedown", undefined, target, detail), fire("click", undefined, target, detail)].map(marks);
  const page = doc as unknown as Pick<Document, "addEventListener" | "removeEventListener">;
  /** Whether the bar showed when last drawn, as the test sets it. */
  let barShown = true;
  const input = (on = true) => ({
    on, doc: page, box: BOX, now: () => time, shown: () => barShown, setTimer, clearTimer, dispatch: (change: BarUpdate) => { dispatched.push(change); },
  });
  const drawn = (shown: boolean): void => {
    barShown = shown;
  };
  return { input, advance, act, fire, press, tap, marks, mouseClick, drawn, dispatched, listening, timers, setTimer, clearTimer, at: () => time };
}

describe("watchActivity", () => {
  it("watches nothing outside full screen, where the bar always shows", () => {
    const { input, dispatched, listening, setTimer } = rig();
    watchActivity(input(false))();
    expect([dispatched, listening, setTimer.mock.calls]).toEqual([[], [], []]);
  });

  it("counts entering full screen as activity, and 3 seconds later tells the state the time has moved on", () => {
    const { input, advance, dispatched } = rig();
    watchActivity(input());
    expect(dispatched).toEqual([{ type: "activity", at: T0 }]);
    advance(BAR_HIDE_AFTER_MS - 1);
    expect(dispatched).toHaveLength(1);
    advance(1);
    expect(dispatched).toEqual([{ type: "activity", at: T0 }, { type: "tick", at: T0 + BAR_HIDE_AFTER_MS }]);
  });

  // Changed on purpose (P7, Q6): it also hears clicks on the way down, to mark the one a tap on the
  // hidden bar makes. Changed on purpose again: and mousedowns, to mark that tap's, which the browser
  // sends once the finger lifts, by when the bar shows again under it. Changed on purpose a third
  // time (plb-fix-3): and cancelled pointers, as a swipe the browser pans for ends in one: that ends
  // the tap's mark, so a press that made no click never takes a later click for its own.
  it("listens on the way down for pointer moves, taps and keys, so a key a menu keeps to itself still counts, and for cancelled pointers, mousedowns and clicks", () => {
    const { input, listening } = rig();
    watchActivity(input());
    expect([...ACTIVITY_EVENTS]).toEqual(["pointermove", "pointerdown", "keydown"]);
    expect(listening.map(([type, , capture]) => [type, capture])).toEqual([
      ["pointermove", true], ["pointerdown", true], ["keydown", true], ["pointercancel", true], ["mousedown", true], ["click", true],
    ]);
  });

  // P7: Android phones keep our bar in full screen, and Q6 brings it back on any tap. The tap lands
  // on the picture, where a click plays and pauses: a learner who taps to see the bar would pause
  // the lecture each time. As Android's own controls and YouTube do, that tap only shows the bar:
  // its click is marked handled, which the picture's click handler skips (bar-handlers.ts).
  it("a finger's or a pen's tap that finds the bar hidden only brings it back: its click is marked handled", () => {
    const { input, press, drawn, dispatched } = rig();
    watchActivity(input());
    drawn(false);
    expect([press("touch"), press("pen")]).toEqual([true, true]);
    expect(dispatched[0]).toEqual({ type: "activity", at: T0 });
  });

  // The press wakes the bar, and React draws it again before the finger lifts: the browser then sends
  // the tap's mousedown and click to whatever control of the bar is now under the finger. Marked
  // handled, the mousedown moves no slider and focuses no button; stopped on the way down, the click
  // reaches no handler in the bar, React's included, which hears it on the way up.
  it("a finger's or a pen's tap that finds the bar hidden keeps away from the bar's controls too: its mousedown is marked handled, its click stopped", () => {
    const { input, tap, marks, drawn } = rig();
    watchActivity(input());
    drawn(false);
    const touch = tap("touch", PICTURE, SEEK_BAR, PLAY_BUTTON);
    const pen = tap("pen", PICTURE);
    expect([touch, pen].map(({ mousedown, click }) => [marks(mousedown), marks(click)])).toEqual([
      [[true, false], [true, true]], [[true, false], [true, true]],
    ]);
  });

  // In full screen the note over the picture is outside the player box: a first tap on its Dismiss
  // still dismisses it, and wakes the bar as any tap does.
  it("a tap outside the player box, as on the note's Dismiss over the picture, goes on as it would while the bar is hidden", () => {
    const { input, tap, marks, drawn, dispatched, advance, at } = rig();
    watchActivity(input());
    advance(BAR_HIDE_AFTER_MS);
    drawn(false);
    const { mousedown, click } = tap("touch", DISMISS);
    expect([marks(mousedown), marks(click)]).toEqual([[false, false], [false, false]]);
    expect(dispatched.slice(-1)).toEqual([{ type: "activity", at: at() }]);
  });

  // Before React has attached the player box, no press can be known to be in it.
  it("marks no tap while it has no player box", () => {
    const { input, tap, marks, drawn } = rig();
    watchActivity({ ...input(), box: null });
    drawn(false);
    const { mousedown, click } = tap("touch", PICTURE);
    expect([marks(mousedown), marks(click)]).toEqual([[false, false], [false, false]]);
  });

  // P1: pressing anywhere on the picture starts the video, and the bar always shows while it is paused.
  it("a mouse press and a tap while the bar shows keep their mousedown and click", () => {
    const { input, tap, marks, drawn } = rig();
    watchActivity(input());
    const shownTap = tap("touch", PICTURE, PLAY_BUTTON);
    drawn(false);
    const mouse = tap("mouse", PICTURE);
    expect([shownTap, mouse].map(({ mousedown, click }) => [marks(mousedown), marks(click)])).toEqual([
      [[false, false], [false, false]], [[false, false], [false, false]],
    ]);
  });

  // P1: pressing anywhere on the picture starts the video, and the bar always shows while it is paused.
  it("a mouse click, a tap while the bar shows, or a click with no press before it goes on as it would", () => {
    const { input, press, fire, drawn } = rig();
    watchActivity(input());
    expect(press("touch")).toBe(false);
    drawn(false);
    expect(press("mouse")).toBe(false);
    expect(fire("click").preventDefault).not.toHaveBeenCalled();
  });

  // Changed on purpose (plb-fix-3): this pin's clicks had no detail, as a key's click has none, and it
  // expected the first one marked. That was the hole: after a swipe, which makes no click, the next
  // key's click, on a bar button or the note's Dismiss, was stopped and lost. Its clicks are the
  // tap's own now, with detail 1; a press that made no click is pinned by the four tests below.
  it("marks only the click that follows the tap, and the next press sets the mark again", () => {
    const { input, fire, press, drawn } = rig();
    watchActivity(input());
    drawn(false);
    fire("pointerdown", "touch");
    const clicks = [fire("click", undefined, PICTURE, TAPPED), fire("click", undefined, PICTURE, TAPPED)];
    expect(clicks.map(({ preventDefault }) => preventDefault.mock.calls.length)).toEqual([1, 0]);
    fire("pointerdown", "touch");
    drawn(true);
    expect(press("mouse")).toBe(false);
  });

  // A swipe the browser doesn't cancel, or a long press, makes no click, so its press's mark stays.
  // A key's click on a focused button comes with detail 0 and no press of its own: Enter, or Space,
  // on Exit full screen, Play/Pause or the note's Dismiss acts, and is never taken for the tap's;
  // nor is a mousedown and click with detail 0 and no press, as a screen reader's action can send.
  it("never takes a click with detail 0 for the tap's, after a press that made no click: on the note's Dismiss, or on the bar's Play", () => {
    const { input, fire, marks, mouseClick, drawn } = rig();
    watchActivity(input());
    drawn(false);
    fire("pointerdown", "touch", PICTURE);
    const dismiss = marks(fire("click", undefined, DISMISS, KEYED));
    fire("pointerdown", "touch", PICTURE);
    const play = marks(fire("click", undefined, PLAY_BUTTON, KEYED));
    fire("pointerdown", "touch", PICTURE);
    expect([dismiss, play, ...mouseClick(PLAY_BUTTON, KEYED)]).toEqual([[false, false], [false, false], [false, false], [false, false]]);
  });

  // A swipe the browser pans for ends in pointercancel, and a press whose click hasn't come a second
  // on, as a long press, makes none: a mousedown and a click with no press of their own that come
  // later are not the tap's, even with detail 1.
  it("forgets a tap's press once its pointer is cancelled, or 2 seconds on with no click", () => {
    const { input, fire, mouseClick, drawn, advance } = rig();
    watchActivity(input());
    drawn(false);
    fire("pointerdown", "touch");
    fire("pointercancel", "touch");
    const cancelled = mouseClick(PLAY_BUTTON, TAPPED);
    fire("pointerdown", "touch");
    advance(2000);
    const late = mouseClick(PLAY_BUTTON, TAPPED);
    expect([cancelled, late]).toEqual([[[false, false], [false, false]], [[false, false], [false, false]]]);
  });

  // Enter, or Space, on a focused button sends its click after the key, which is heard first: a key
  // after the press ends the tap's mark, so the key's click acts whatever its detail.
  it("forgets a tap's press at the next key", () => {
    const { input, fire, mouseClick, drawn } = rig();
    watchActivity(input());
    drawn(false);
    fire("pointerdown", "touch");
    fire("keydown");
    expect(mouseClick(PLAY_BUTTON, TAPPED)).toEqual([[false, false], [false, false]]);
  });

  // The browser sends a tap's mousedown and click as the finger lifts: a slow tap's still come within
  // a second of the press, and a finger held longer makes a long press, which sends none.
  it("takes a mousedown and a click as the tap's up to a second after its press, and none later", () => {
    const { input, fire, mouseClick, drawn, advance } = rig();
    watchActivity(input());
    drawn(false);
    fire("pointerdown", "touch");
    advance(TAP_CLICK_WITHIN_MS);
    const slow = mouseClick(PLAY_BUTTON, TAPPED);
    fire("pointerdown", "touch");
    advance(TAP_CLICK_WITHIN_MS + 1);
    const late = mouseClick(PLAY_BUTTON, TAPPED);
    expect([TAP_CLICK_WITHIN_MS, slow, late]).toEqual([1000, [[true, false], [true, true]], [[false, false], [false, false]]]);
  });

  it("tells nothing while the learner keeps moving, and looks again 3 seconds after the last move", () => {
    const { input, advance, act, dispatched } = rig();
    watchActivity(input());
    advance(1000);
    act("pointermove");
    advance(1000);
    act("keydown");
    advance(BAR_HIDE_AFTER_MS - 1);
    expect(dispatched).toEqual([{ type: "activity", at: T0 }]);
    advance(1);
    expect(dispatched).toEqual([{ type: "activity", at: T0 }, { type: "tick", at: T0 + 2000 + BAR_HIDE_AFTER_MS }]);
  });

  it("after the time is up, the next activity tells the state at once, and the look comes 3 seconds later", () => {
    const { input, advance, act, dispatched, at } = rig();
    watchActivity(input());
    advance(10_000);
    act("pointerdown");
    const tapped = at();
    advance(BAR_HIDE_AFTER_MS);
    expect(dispatched.slice(1)).toEqual([{ type: "tick", at: T0 + BAR_HIDE_AFTER_MS }, { type: "activity", at: tapped }, { type: "tick", at: tapped + BAR_HIDE_AFTER_MS }]);
  });

  it("a timer that fires early looks again for the time left, as Firefox's can", () => {
    const { input, advance, dispatched, timers } = rig();
    watchActivity(input());
    // The timer fires 10 ms early: nothing is told, and a new timer is set for the 10 ms left.
    advance(BAR_HIDE_AFTER_MS - 10);
    const early = timers.shift();
    early?.callback();
    expect(dispatched).toEqual([{ type: "activity", at: T0 }]);
    expect(timers.map(({ due }) => due)).toEqual([T0 + BAR_HIDE_AFTER_MS]);
  });

  it("its cleanup takes the listeners off, clears the timer, and leaves the bar shown for the next full screen", () => {
    const { input, advance, dispatched, listening, timers, clearTimer } = rig();
    const cleanup = watchActivity(input());
    advance(1000);
    const pending = timers[0].id;
    cleanup();
    expect([listening, timers]).toEqual([[], []]);
    expect(clearTimer.mock.calls).toEqual([[pending]]);
    expect(dispatched).toEqual([{ type: "activity", at: T0 }, { type: "activity", at: T0 + 1000 }]);
    // Once the time was up, there is no timer left to clear.
    const done = rig();
    const stop = watchActivity(done.input());
    done.advance(BAR_HIDE_AFTER_MS);
    stop();
    expect(done.clearTimer).not.toHaveBeenCalled();
  });
});
