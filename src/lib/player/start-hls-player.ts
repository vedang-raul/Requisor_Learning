// Starts hls.js from the lesson player's effect (plan tasks 4.1 and 4.2.8). hls-player.tsx's effect
// is exactly useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]), a
// form tests/unit/player/player-boundary.test.ts holds it to, so React runs the cleanup returned
// here when the video unmounts and before it starts the player for a new playback request. Jest
// runs in node, with no DOM, so the effect's branches are tested here rather than in the component.
import type { HlsLibrary } from "./attach-hls";
import { startHlsController, type Playback, type PlayerLink } from "./hls-controller";

/**
 * Hands the element, the playback request and the container's link to the hls.js controller, and
 * returns its cleanup. Starts nothing and returns no cleanup while the element isn't there or no
 * request has come yet. Where hls.js can't play, the controller reports unsupported to the link
 * and returns no cleanup either (D8).
 */
export function startHlsPlayer(
  Hls: HlsLibrary,
  media: HTMLMediaElement | null,
  playback: Playback | null,
  link: PlayerLink,
): (() => void) | undefined {
  if (media === null || playback === null) return undefined;
  return startHlsController({ Hls, media, playback, link });
}
