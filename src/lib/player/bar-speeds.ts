// The control bar's speed menu, as pure rules (the owner's approved mock, player-controls.html,
// option B, 11 Dec: P3, P7 b and Q4): which speeds it offers, how a speed reads, and where Shift
// with > or < moves it. The speeds are PLAYBACK_SPEEDS (playback-choices.ts), stopped at 2x where
// the phone's own player plays the video, iPhones below iOS 17.1, until a real iPhone shows that 3x
// plays well there. Whether it does is usesNativeHls's answer (start-hls-player.ts), the rule the
// player picks Safari's own HLS by, so no user agent is read here. Nothing here sets a speed: a
// control sets it as the controllers' setSpeed does, playbackRate and defaultPlaybackRate both,
// since hls.js's own reload within a version sets the speed back to the default (PLAYBACK_SPEEDS).
import { PLAYBACK_SPEEDS } from "./playback-choices";

/** The fastest speed offered where Safari's own HLS plays the video (P7 b). */
export const NATIVE_HLS_TOP_SPEED = 2;

const NATIVE_HLS_SPEEDS: readonly number[] = Object.freeze(PLAYBACK_SPEEDS.filter((speed) => speed <= NATIVE_HLS_TOP_SPEED));

/** Which way Shift with > or < moves the speed (Q4). */
export type SpeedStep = "faster" | "slower";

/** The speeds the menu offers, slowest first: PLAYBACK_SPEEDS, or up to 2x where Safari's own HLS plays the video (usesNativeHls). */
export function speedChoices(nativeHls: boolean): readonly number[] {
  return nativeHls ? NATIVE_HLS_SPEEDS : PLAYBACK_SPEEDS;
}

/**
 * How a speed reads on its button and in the menu (P3): "0.75x", "1x", "1.5x", "3x". Another speed
 * the element holds, as one the phone's own player set, reads to at most two decimals. One that
 * isn't a finite number, which no element reports since setting one throws, reads as the element's
 * default, 1x.
 */
export function speedLabel(speed: number): string {
  return `${Number.isFinite(speed) ? Number(speed.toFixed(2)) : 1}x`;
}

/**
 * Where Shift with > or < moves the speed (Q4): to the slowest choice faster than it, or the fastest
 * choice slower, and nowhere at either end. A speed between the choices, as one the phone's own
 * player set, moves to the nearest choice the way asked, never the other: a speed above every choice
 * stays put on faster. A speed that isn't a finite number counts as 1x.
 */
export function steppedSpeed(speed: number, step: SpeedStep, choices: readonly number[]): number {
  const from = Number.isFinite(speed) ? speed : 1;
  const ahead = choices.filter((choice) => (step === "faster" ? choice > from : choice < from));
  if (ahead.length === 0) return from;
  return step === "faster" ? Math.min(...ahead) : Math.max(...ahead);
}
