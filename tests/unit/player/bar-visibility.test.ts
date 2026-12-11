// Whether the control bar shows in full screen (Q6 of the owner's approved mock of 11 Dec,
// player-controls.html, option B, P8): it sits over the picture there, and hides 3 seconds after
// the mouse stops while the video plays. It comes back on any mouse move, tap or key, and never
// hides while the video is paused, while a menu is open or while the focus is in it.
import { BAR_HIDE_AFTER_MS, fullScreenBarShown, type BarActivity } from "@/lib/player/bar-visibility";

const MOVED_AT = 10_000;

/** The video playing, no menu open, the focus elsewhere, and the learner last moved the pointer at MOVED_AT. */
const playing = (now: number, settings: Partial<BarActivity> = {}): BarActivity =>
  ({ playing: true, lastActivity: MOVED_AT, now, menuOpen: false, focusInside: false, ...settings });

describe("fullScreenBarShown", () => {
  it("hides 3 seconds after the last pointer move, tap or key", () => {
    expect(BAR_HIDE_AFTER_MS).toBe(3000);
  });

  it("shows while the video plays, until that time has passed since the last activity", () => {
    const at = [MOVED_AT, MOVED_AT + 1, MOVED_AT + BAR_HIDE_AFTER_MS - 1, MOVED_AT + BAR_HIDE_AFTER_MS, MOVED_AT + 60_000];
    expect(at.map((now) => fullScreenBarShown(playing(now)))).toEqual([true, true, true, false, false]);
  });

  it("comes back on the next pointer move, tap or key", () => {
    const later = MOVED_AT + 60_000;
    expect(fullScreenBarShown(playing(later, { lastActivity: later }))).toBe(true);
  });

  it("always shows while the video is paused", () => {
    expect(fullScreenBarShown(playing(MOVED_AT + 60_000, { playing: false }))).toBe(true);
  });

  it("never hides while a menu is open or the focus is in the bar", () => {
    const later = MOVED_AT + 60_000;
    expect([
      fullScreenBarShown(playing(later, { menuOpen: true })),
      fullScreenBarShown(playing(later, { focusInside: true })),
    ]).toEqual([true, true]);
  });

  // Every combination: hidden only while playing, with no menu open, the focus elsewhere and the time passed.
  it("hides only when every reason to show is gone", () => {
    const flags = [false, true];
    const outcomes = flags.flatMap((isPlaying) => flags.flatMap((menuOpen) => flags.flatMap((focusInside) => flags.map((passed) => ({
      hidden: isPlaying && !menuOpen && !focusInside && passed,
      shown: fullScreenBarShown({ playing: isPlaying, lastActivity: MOVED_AT, now: MOVED_AT + (passed ? BAR_HIDE_AFTER_MS : 0), menuOpen, focusInside }),
    })))));
    expect(outcomes).toHaveLength(16);
    expect(outcomes.filter(({ hidden, shown }) => hidden === shown)).toEqual([]);
  });

  // performance.now() never goes back, but a clock that did would show the bar, not hide it early.
  it("shows when the last activity reads later than now", () => {
    expect(fullScreenBarShown(playing(MOVED_AT - 5000))).toBe(true);
  });

  it("hides, while the video plays, when either time isn't a number", () => {
    expect([
      fullScreenBarShown(playing(MOVED_AT, { lastActivity: Number.NaN })),
      fullScreenBarShown(playing(Number.NaN)),
    ]).toEqual([false, false]);
  });
});
