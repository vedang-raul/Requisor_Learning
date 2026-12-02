// Attaches hls.js to a video element (plan task 4.1). The hls.js class comes in as an argument,
// so this module never loads hls.js: only the player component does, and only its loader names
// that component, inside next/dynamic with ssr: false (tests/unit/player/player-boundary.test.ts).
// Where hls.js can't play, it says so and leaves the element alone; Safari's native HLS is task 4.3.
import { hlsOptions, type HlsPlayerOptions } from "./hls-options";

/** The parts of an hls.js player this module uses. */
export interface HlsPlayback {
  loadSource(url: string): void;
  attachMedia(media: HTMLMediaElement): void;
  destroy(): void;
}

/** The parts of the hls.js class this module uses. hls.js's default export fits it. */
export interface HlsLibrary {
  new (options: HlsPlayerOptions): HlsPlayback;
  isSupported(): boolean;
}

export type AttachHlsInput = {
  /** hls.js's default export. */
  readonly Hls: HlsLibrary;
  /** The element to play in. */
  readonly media: HTMLMediaElement;
  /** The master playlist's URL from the lesson's playback session. */
  readonly src: string;
};

export type AttachHlsResult =
  | { readonly status: "attached"; readonly destroy: () => void }
  | { readonly status: "unsupported" };

const UNSUPPORTED: AttachHlsResult = Object.freeze({ status: "unsupported" });

/**
 * Plays the playlist in the element through hls.js, or reports that hls.js can't play here.
 * The returned destroy stops the player; calling it again does nothing. If hls.js throws while
 * starting, the player is destroyed and the error passed on.
 */
export function attachHls({ Hls, media, src }: AttachHlsInput): AttachHlsResult {
  if (typeof src !== "string" || src.trim() === "") throw new TypeError("src must be the playlist's URL");
  if (!Hls.isSupported()) return UNSUPPORTED;
  const hls = new Hls(hlsOptions());
  let destroyed = false;
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    hls.destroy();
  };
  try {
    hls.loadSource(src);
    hls.attachMedia(media);
  } catch (error) {
    destroy();
    throw error;
  }
  return { status: "attached", destroy };
}
