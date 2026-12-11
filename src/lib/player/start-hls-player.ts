// Starts the lesson video's player from its effect (plan tasks 4.1, 4.2.8 and 4.3): hls.js wherever
// it runs, or Safari's own HLS where it can't and the element plays HLS itself. hls-player.tsx's
// effect is exactly useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]),
// a form tests/unit/player/player-boundary.test.ts holds it to, so React runs the cleanup returned
// here when the video unmounts and before it starts the player for a new playback request. Jest
// runs in node, with no DOM, so the effect's branches are tested here rather than in the component.
import type { HlsLibrary } from "./attach-hls";
import { startHlsController, type Playback, type PlayerLink } from "./hls-controller";
import { HLS_TYPE, playsHlsNatively, startNativeController } from "./native-controller";

/**
 * Whether the element plays through Safari's own HLS, the native controller, rather than hls.js:
 * only where hls.js can't run and the element plays HLS itself, in practice iPhones below iOS 17.1
 * (task 4.3). startHlsPlayer picks the controller by this one rule, and the control bar asks it
 * too, to stop the speeds at 2x there (speedChoices, bar-speeds.ts), so the two can't part. The
 * element is asked only where hls.js can't run, and no user agent is read.
 */
export function usesNativeHls(Hls: Pick<HlsLibrary, "isSupported">, media: Pick<HTMLMediaElement, "canPlayType">): boolean {
  return !Hls.isSupported() && playsHlsNatively(media.canPlayType(HLS_TYPE));
}

/**
 * Hands the element, the playback request and the container's link to a controller, and returns
 * its cleanup. Starts nothing and returns no cleanup while the element isn't there or no request
 * has come yet. hls.js goes first wherever it runs, desktop Safari and iPhones from iOS 17.1
 * included, which answer "maybe" too; only where it can't is the element asked whether it plays
 * HLS itself, and then Safari's own HLS plays (task 4.3). Where neither can, the hls.js
 * controller reports unsupported to the link and returns no cleanup (D8). Off the native path,
 * hls.js is asked twice whether it runs, here and in attachHls: an accepted cost.
 */
export function startHlsPlayer(
  Hls: HlsLibrary,
  media: HTMLMediaElement | null,
  playback: Playback | null,
  link: PlayerLink,
): (() => void) | undefined {
  if (media === null || playback === null) return undefined;
  if (usesNativeHls(Hls, media)) return startNativeController({ media, playback, link });
  return startHlsController({ Hls, media, playback, link });
}
