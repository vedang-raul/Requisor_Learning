"use client";

// The player for uploaded lecture videos (plan tasks 4.1 and 4.2.8): a <video> with the browser's
// own controls, played through hls.js. This is the only file that loads hls.js, and only
// lazy-hls-player.tsx loads this file, through next/dynamic with ssr: false, so hls.js stays out
// of every server bundle and every page's first bundle (tests/unit/player/player-boundary.test.ts).
// Its one effect hands all the work to startHlsPlayer, where Jest can test it without a DOM. The
// container (task 4.2's uploaded-video branch) owns the playback request and the link; the types
// live in src/lib/player, since only the loader may name this file (D14).
import { useEffect, useRef } from "react";
import Hls from "hls.js";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import { startHlsPlayer } from "@/lib/player/start-hls-player";

type HlsPlayerProps = {
  /** The playlist and whether to start or carry on (D6). With null, nothing starts. */
  readonly playback: Playback | null;
  /** The one object the container shares with every hls.js instance (D6); passed on, never read here. */
  readonly link: PlayerLink;
  /** The poster's URL with the session's version (D14), or none. */
  readonly poster?: string;
  /** The lesson's title, used as the video's accessible name. */
  readonly title: string;
};

export function HlsPlayer({ playback, link, poster, title }: HlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // React runs the returned cleanup, which destroys the player, on unmount and before a new
  // playback request; a new request object rebuilds hls.js on the same element, so full screen
  // and volume stay (D5). The link stays out of the list: it is one object for the player's whole
  // life, and the controller reads its report and renewalDue only at the moment it uses them.
  useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]);

  // [&:fullscreen]:visible: during an error the box around the video is invisible (D5), and in full
  // screen the video would inherit that and go blank with its controls; this keeps it on show.
  return (
    <video
      ref={videoRef}
      controls
      playsInline
      poster={poster}
      aria-label={title}
      className="aspect-video w-full bg-black [&:fullscreen]:visible"
    />
  );
}
