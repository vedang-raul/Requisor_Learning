// Starts hls.js from the lesson player's effect (plan task 4.1). hls-player.tsx's effect is
// exactly useEffect(() => startHlsPlayer(Hls, videoRef.current, src), [src]), a form
// tests/unit/player/player-boundary.test.ts holds it to, so React runs the cleanup returned here
// when the video unmounts and before it starts the player for a new src. Jest runs in node, with
// no DOM, so the effect's branches are tested here rather than in the component.
import { attachHls, type HlsLibrary } from "./attach-hls";

/**
 * Attaches hls.js to the element and returns the cleanup that destroys it. Starts nothing and
 * returns no cleanup while the element isn't there, or where hls.js can't play: there the element
 * stays empty for now, since Safari's native HLS is task 4.3.
 */
export function startHlsPlayer(Hls: HlsLibrary, media: HTMLMediaElement | null, src: string): (() => void) | undefined {
  if (media === null) return undefined;
  const attached = attachHls({ Hls, media, src });
  return attached.status === "attached" ? attached.destroy : undefined;
}
