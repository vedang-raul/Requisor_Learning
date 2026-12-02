"use client";

// The player for uploaded lecture videos (plan task 4.1): a <video> with the browser's own
// controls, played through hls.js. This is the only file that loads hls.js, and only
// lazy-hls-player.tsx loads this file, through next/dynamic with ssr: false, so hls.js stays out
// of every server bundle and every page's first bundle (tests/unit/player/player-boundary.test.ts).
// Its one effect hands all the work to startHlsPlayer, where Jest can test it without a DOM.
// Task 4.2 builds the lesson's video branch on it.
import { useEffect, useRef } from "react";
import Hls from "hls.js";
import { startHlsPlayer } from "@/lib/player/start-hls-player";

type HlsPlayerProps = {
  /** The master playlist's URL from the lesson's playback session. */
  readonly src: string;
  /** The lesson's title, used as the video's accessible name. */
  readonly title: string;
};

export function HlsPlayer({ src, title }: HlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // React runs the returned cleanup, which destroys the player, on unmount and before a new src.
  useEffect(() => startHlsPlayer(Hls, videoRef.current, src), [src]);

  return <video ref={videoRef} controls playsInline aria-label={title} className="aspect-video w-full bg-black" />;
}
