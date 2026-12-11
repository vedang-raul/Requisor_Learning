// When the learner's control bar hides in the whole player's full screen (Q6 of the owner's approved
// mock of 11 Dec, player-controls.html, option B, P8). While the player is in full screen this
// watches the learner's pointer moves, taps and keys anywhere on the page, which in full screen are
// all inside the player, and tells the bar's state when they come and, 3 seconds after the last of
// them, that the time has moved on. fullScreenBarShown (bar-visibility.ts) then decides, so the bar
// never hides while the video is paused, a menu is open or the focus is in it. It tells the state
// only at the start of a run of activity and once the time is up, never at each pointer move, so
// the bar draws again twice for a run. They are heard on the way down, so a key a menu keeps to
// itself still counts. Entering full screen counts as activity, and leaving it leaves the state as
// just active, so the next full screen starts with the bar showing. A timer that fires early, as
// Firefox's can, looks again for the time left. A finger's or a pen's tap in the player box that
// finds the bar hidden only brings it back (P7: Android phones keep our bar), as Android's own
// controls and YouTube do. The press lands on the picture, since the hidden bar takes no pointer,
// and wakes the bar, which React draws again before the finger lifts; the browser then sends the
// tap's mousedown and click to whatever is under the finger by then, the picture, where a click
// plays and pauses, or one of the bar's controls. So that mousedown is marked handled, which keeps
// the seek bar from moving and any button from taking the focus, and the click is marked handled
// and stopped on its way down, before any handler in the bar, React's included, which hears it on
// the way up; the picture's click handler leaves a click marked handled anyway, as watchMenu marks
// one (bar-effects.ts). Whether the bar was hidden is read at the press, from the last bar drawn,
// before the activity shows it again. The mark belongs to that press alone: only a mousedown or a
// click that counts a click in its detail, as a tap's do (a key's click counts none), and that comes
// within a second of the press is the tap's, and its click, the next press or key, or a cancelled
// pointer (a swipe the browser pans for) ends it. So a press that made no click, as a swipe or a
// long press, never takes a later click for its own: Enter on a bar button or on the note's Dismiss
// still acts. A mouse click, a tap while the bar shows, and a tap outside the player box, as on the
// note's Dismiss over the picture, go on as they would: the bar always shows while the video is
// paused, so a press on the picture still starts it (P1). Nothing here logs.
import type { BarDispatch, Cleanup } from "./bar-effects";
import { BAR_HIDE_AFTER_MS } from "./bar-visibility";
import type { TimerFns } from "./player-effects";

/** What counts as the learner's activity: a pointer move, a tap or a click, and a key. */
export const ACTIVITY_EVENTS = Object.freeze(["pointermove", "pointerdown", "keydown"] as const);

/** The pointers whose tap on the hidden bar only brings it back: a finger's and a pen's. */
const TAPPING_POINTERS: ReadonlySet<unknown> = new Set(["touch", "pen"]);

/**
 * How long after its press a tap's mousedown and click may come, in ms: the browser sends them as
 * the finger lifts, well within it, and a long press sends none.
 */
export const TAP_CLICK_WITHIN_MS = 1000;

export type ActivityWatchInput<Id> = TimerFns<Id> & {
  /** Whether the whole player is in full screen: outside it the bar always shows, and nothing is watched. */
  readonly on: boolean;
  readonly doc: Pick<Document, "addEventListener" | "removeEventListener">;
  /** The player box, or null before React has attached it: only a tap in it keeps away from the bar. */
  readonly box: Pick<Node, "contains"> | null;
  /** A clock in ms that never goes back: performance.now. */
  readonly now: () => number;
  /** Whether the bar showed when it was last drawn (noteBarShown, bar-effects.ts). */
  readonly shown: () => boolean;
  readonly dispatch: BarDispatch;
};

const NOTHING: Cleanup = () => undefined;

/** Watches the learner's activity while the whole player is in full screen; the cleanup stops, and leaves the bar shown. */
export function watchActivity<Id>({ on, doc, box, now, shown, setTimer, clearTimer, dispatch }: ActivityWatchInput<Id>): Cleanup {
  if (!on) return NOTHING;
  let last = now();
  // The timer looking at the time, while one is set: a box, since an id may be any value, 0 too.
  let timer: { readonly id: Id } | null = null;
  // When the last press was a tap that found the bar hidden, whose own mousedown and click then only
  // bring it back; null from its click, the next key or a cancelled pointer on.
  let tapAt: number | null = null;
  const look = (): void => {
    const at = now();
    const left = BAR_HIDE_AFTER_MS - (at - last);
    if (left > 0) {
      timer = { id: setTimer(look, left) };
      return;
    }
    timer = null;
    dispatch({ type: "tick", at });
  };
  const wake = (): void => {
    last = now();
    if (timer !== null) return;
    dispatch({ type: "activity", at: last });
    timer = { id: setTimer(look, BAR_HIDE_AFTER_MS) };
  };
  // Heard before the activity is told, so the bar read is the one drawn before the press.
  const onActivity = (event: Event): void => {
    if (event.type === "pointerdown") {
      const tapping = TAPPING_POINTERS.has((event as Partial<PointerEvent>).pointerType);
      tapAt = tapping && !shown() && box?.contains(event.target as Node | null) === true ? now() : null;
    }
    // Enter or Space on a focused button sends its click after the key: that click is the key's.
    if (event.type === "keydown") tapAt = null;
    wake();
  };
  // A swipe the browser pans for makes no click: its press's mark ends here.
  const onCancel = (): void => {
    tapAt = null;
  };
  // Only the tap's own: a mousedown or click that counts a click in its detail, as a tap's do, where
  // a key's click counts none, and that comes within a second of the press, so a press that made no
  // click, as a swipe or a long press, never takes a later click for its own.
  const tapsOwn = (event: MouseEvent): boolean =>
    tapAt !== null && event.detail > 0 && now() - tapAt <= TAP_CLICK_WITHIN_MS;
  const onMouseDown = (event: MouseEvent): void => {
    if (tapsOwn(event)) event.preventDefault();
  };
  const onClick = (event: MouseEvent): void => {
    if (tapsOwn(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
    tapAt = null;
  };
  wake();
  ACTIVITY_EVENTS.forEach((type) => doc.addEventListener(type, onActivity, true));
  doc.addEventListener("pointercancel", onCancel, true);
  doc.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("click", onClick, true);
  return () => {
    ACTIVITY_EVENTS.forEach((type) => doc.removeEventListener(type, onActivity, true));
    doc.removeEventListener("pointercancel", onCancel, true);
    doc.removeEventListener("mousedown", onMouseDown, true);
    doc.removeEventListener("click", onClick, true);
    if (timer !== null) clearTimer(timer.id);
    dispatch({ type: "activity", at: now() });
  };
}
