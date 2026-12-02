import { isUuid } from "./keys";
import { UUID_RULE } from "./rules";

// The HLS key URL a render's job writes into its playlists, in one place: the lecture-v1 profile
// puts it in the job, and the playlist rewriter in playlists.ts refuses any other key URL.

// The reserved .invalid domain never resolves, so a playlist served without rewriting points
// nowhere. The app swaps this URL for its key route at playback (ARCHITECTURE.md 8.4).
const KEY_URL_ORIGIN = "https://keys.alma41.invalid/";

/** The HLS key URL a render's job carries, under the reserved .invalid domain. Playlists must name exactly this URL. */
export function keyPlaceholderUrl(renderId: string): string {
  if (!isUuid(renderId)) throw new TypeError(`renderId ${UUID_RULE}`);
  return `${KEY_URL_ORIGIN}${renderId}`;
}
