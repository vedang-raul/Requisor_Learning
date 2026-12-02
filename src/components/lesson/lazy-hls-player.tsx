"use client";

// The only way to load the lecture video player (plan task 4.1). next/dynamic with ssr: false,
// which Next.js allows only in a Client Component, keeps the player, and hls.js with it, out of
// every server bundle and every page's first bundle: the browser fetches them when a page first
// shows the player. tests/unit/player/player-boundary.test.ts holds this file to that form.
import dynamic from "next/dynamic";

export const LazyHlsPlayer = dynamic(
  () => import("@/components/lesson/hls-player").then((m) => m.HlsPlayer),
  {
    ssr: false,
    loading: () => (
      <div role="status" className="aspect-video w-full bg-black">
        <span className="sr-only">Loading video…</span>
      </div>
    ),
  },
);
