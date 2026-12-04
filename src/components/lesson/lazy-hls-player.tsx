"use client";

// The only way to load the lecture video player (plan tasks 4.1 and 4.2.8). next/dynamic with
// ssr: false, which Next.js allows only in a Client Component, keeps the player, and hls.js with
// it, out of every server bundle and every page's first bundle: the browser fetches them when a
// page first shows the player. tests/unit/player/player-boundary.test.ts holds this file to that
// form. While the player's chunk loads, a silent black box holds its place: the container's own
// status line says the video is loading (D11), so nothing is announced twice.
import dynamic from "next/dynamic";

export const LazyHlsPlayer = dynamic(
  () => import("@/components/lesson/hls-player").then((m) => m.HlsPlayer),
  {
    ssr: false,
    loading: () => <div aria-hidden="true" className="aspect-video w-full bg-black" />,
  },
);
