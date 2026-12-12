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

/**
 * One rendition as hls.js lists it, with only what the player reads: its size in pixels, from the
 * master playlist's RESOLUTION, or 0 without one. hls.js's Level also holds the rendition's URLs,
 * with the playback token's path in them, which the player never reads.
 */
export type HlsLevel = { readonly width: number; readonly height: number };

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
  /** The renditions, lowest first, as hls.js sorts them by height: empty until the manifest is parsed. */
  readonly levels: readonly HlsLevel[];
  /**
   * hls.js's bandwidth estimate in bits per second. hls.js 1.7.4 always answers one: its default
   * (500 kbps, raised to the first variant's bitrate, up to 5 Mbps, while the manifest is parsed)
   * until it has measured; the player checks it anyway (hls-controller.ts, estimateOf). Setting it
   * makes the value hls.js's abrEwmaDefaultEstimate and starts its estimator again from it.
   */
  bandwidthEstimate: number;
  /** The highest level Auto may choose, by its index in levels, or -1 for none. loadSource sets it back to -1. */
  autoLevelCapping: number;
  /**
   * Set, the learner's pick from the quality menu (hls-quality.ts): the level, by its index in
   * levels, hls.js plays from the next fragment on as its manual level, or -1 to give the choice
   * back to Auto. Read, hls.js answers the level of the fragment buffered after the one that plays.
   */
  nextLevel: number;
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
    /** The level the picture plays switched, for the quality menu's label (hls-quality.ts's switchedHeight). */
    readonly LEVEL_SWITCHED: string;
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
