// The speed the learner chose last, carried on to the next lesson (Q5 of the owner's approved mock,
// player-controls.html, option B, 11 Dec): kept in this browser, not in the learner's account,
// under one localStorage key, as the menu's number, "1.5". Only a speed PLAYBACK_SPEEDS holds is
// read back, by its exact text, so nothing is parsed. Anything else, or a storage that refuses or
// can't be reached, reads as 1x, and nothing here throws: Safari's private mode once threw on every
// write, and where a learner blocks site data, reaching localStorage itself throws. The quality is
// never kept: a size the learner picked goes back to Auto on each new video.
import { PLAYBACK_SPEEDS } from "./playback-choices";

/** The one key, named as the app's other localStorage keys are. */
export const KEPT_SPEED_KEY = "requisor-player-speed";

/** The part of a window the kept speed reads and writes. A Window fits it. */
export type StorageView = { readonly localStorage: Pick<Storage, "getItem" | "setItem"> };

/** The element's own default speed, which a lesson starts at with nothing kept. */
const DEFAULT_SPEED = 1;

/**
 * The kept speed: the one in PLAYBACK_SPEEDS whose text the key holds exactly, when the choices
 * offer it too, as speedChoices (bar-speeds.ts), which stops at 2x where Safari's own HLS plays the
 * video. Otherwise 1, as with no window, or a storage that throws. The window comes in, rather than
 * its localStorage, so reaching localStorage happens inside the guard.
 */
export function readKeptSpeed(view: StorageView | null | undefined, choices: readonly number[] = PLAYBACK_SPEEDS): number {
  try {
    const text = view?.localStorage.getItem(KEPT_SPEED_KEY);
    const kept = PLAYBACK_SPEEDS.find((speed) => String(speed) === text);
    return kept !== undefined && choices.includes(kept) ? kept : DEFAULT_SPEED;
  } catch {
    return DEFAULT_SPEED;
  }
}

/**
 * Keeps a speed PLAYBACK_SPEEDS holds for the next lesson; any other is left unkept. A storage that
 * refuses or can't be reached keeps nothing, and the next lesson starts at 1x.
 */
export function keepSpeed(view: StorageView | null | undefined, speed: number): void {
  if (!PLAYBACK_SPEEDS.includes(speed)) return;
  try {
    view?.localStorage.setItem(KEPT_SPEED_KEY, String(speed));
  } catch {
    // Dropped on purpose: the video plays on at the speed chosen, and only the next lesson misses it.
  }
}
