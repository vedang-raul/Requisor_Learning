// Whether the control bar shows in full screen (Q6 of the owner's approved mock, player-controls.html,
// option B, 11 Dec, P8). In full screen the bar sits over the picture, so while the video plays it
// hides BAR_HIDE_AFTER_MS after the learner last moved the pointer, tapped or pressed a key, and
// comes back on the next. It never hides while the video is paused, while one of its menus is open
// or while the focus is in it, so it never hides from someone using the keyboard or a screen
// reader. Outside full screen the bar sits under the picture and always shows, so only full screen
// asks. The caller keeps the times, on one clock that never goes back, as performance.now().

/** How long after the last pointer move, tap or key the bar hides while the video plays, in ms (P8: 3 seconds). */
export const BAR_HIDE_AFTER_MS = 3000;

export type BarActivity = {
  /** Whether the video is playing. */
  readonly playing: boolean;
  /** When the learner last moved the pointer, tapped or pressed a key, in ms. */
  readonly lastActivity: number;
  /** Now, in ms, on lastActivity's clock. */
  readonly now: number;
  /** Whether one of the bar's menus is open. */
  readonly menuOpen: boolean;
  /** Whether the focus is in the bar. */
  readonly focusInside: boolean;
};

/**
 * Whether the bar shows in full screen: hidden only while the video plays, with no menu open and the
 * focus outside the bar, once BAR_HIDE_AFTER_MS has passed since the last activity. A time that
 * isn't a number counts as long past, so the bar can't stick over the picture.
 */
export function fullScreenBarShown({ playing, lastActivity, now, menuOpen, focusInside }: BarActivity): boolean {
  return !playing || menuOpen || focusInside || now - lastActivity < BAR_HIDE_AFTER_MS;
}
