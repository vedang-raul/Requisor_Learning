// Attaches hls.js to a video element (plan task 4.1). The hls.js class comes in as an argument,
// so this module never loads hls.js: only the player component does, and only its loader names
// that component, inside next/dynamic with ssr: false (tests/unit/player/player-boundary.test.ts).
// Where hls.js can't play, it says so and leaves the element alone; before it is called there,
// start-hls-player.ts tries Safari's own HLS (native-controller.ts, task 4.3).
import { hlsOptions, type HlsPlayerOptions } from "./hls-options";

/**
 * hls.js calls a listener with the event's name and its data. The data is unknown here, since
 * nothing in src/lib/player names hls.js's types, so a listener checks what it reads.
 */
export type HlsListener = (event: string, data: unknown) => void;

/** The parts of an hls.js player the lesson player uses. */
export interface HlsPlayback {
  loadSource(url: string): void;
  attachMedia(media: HTMLMediaElement): void;
  destroy(): void;
  on(event: string, listener: HlsListener): void;
  /** Required, though hls.js defaults it to -1 (hls.js picks): the player always knows where it loads from. */
  startLoad(position: number): void;
  stopLoad(): void;
  recoverMediaError(): void;
}

/** The parts of the hls.js class the lesson player uses. hls.js's default export fits it. */
export interface HlsLibrary {
  new (options: HlsPlayerOptions): HlsPlayback;
  isSupported(): boolean;
  /** The names of the events the player listens to, from hls.js's Events. */
  readonly Events: {
    readonly MANIFEST_PARSED: string;
    readonly ERROR: string;
    readonly FRAG_BUFFERED: string;
    readonly MEDIA_ENDED: string;
  };
  /** The error types the player tells apart, from hls.js's ErrorTypes. */
  readonly ErrorTypes: {
    readonly NETWORK_ERROR: string;
    readonly MEDIA_ERROR: string;
  };
}

export type AttachHlsInput = {
  /** hls.js's default export. */
  readonly Hls: HlsLibrary;
  /** The element to play in. */
  readonly media: HTMLMediaElement;
  /** The master playlist's URL from the lesson's playback session. */
  readonly src: string;
  /** Runs once the player is made and before it loads anything, so listeners added here hear every event. */
  readonly wire?: (hls: HlsPlayback) => void;
};

export type AttachHlsResult =
  | { readonly status: "attached"; readonly destroy: () => void }
  | { readonly status: "unsupported" };

const UNSUPPORTED: AttachHlsResult = Object.freeze({ status: "unsupported" });

/**
 * Plays the playlist in the element through hls.js, or reports that hls.js can't play here.
 * The returned destroy stops the player; calling it again does nothing. If wire or hls.js throws
 * while starting, the player is destroyed and the error passed on.
 */
export function attachHls({ Hls, media, src, wire }: AttachHlsInput): AttachHlsResult {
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
    wire?.(hls);
    hls.loadSource(src);
    hls.attachMedia(media);
  } catch (error) {
    destroy();
    throw error;
  }
  return { status: "attached", destroy };
}
