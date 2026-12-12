// A stand-in for hls.js's default export, for the lesson player's tests (plan task 4.1). Jest runs
// in node, with no DOM, so the class writes down every call made on it instead of playing, and an
// object stands in for the video element. Since task 4.2.3 the tests can also fire events on the
// player it made last, under hls.js's own names, which hls-names.test.ts checks. Since the quality
// core (after the 10 Dec demo) it has hls.js's levels, filled from MANIFEST_PARSED as hls.js fills
// them, and writes down each setting of its bandwidth estimate and of its cap on Auto. Since the
// quality menu (option B's step 2) it has LEVEL_SWITCHED too, and writes down each setting of
// nextLevel, through which a pick reaches hls.js.
import type { HlsLevel, HlsLibrary, HlsListener, HlsPlayback } from "@/lib/player/attach-hls";
import type { HlsPlayerOptions } from "@/lib/player/hls-options";

/** A master playlist URL as the playback session hands it out (playback-links.ts, playlistPath). */
export const PLAYLIST_SRC = "/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl/master.m3u8";

export type Step = readonly [step: string, ...args: readonly unknown[]];
export type FakeSettings = {
  readonly supported?: boolean;
  readonly failOn?: "loadSource" | "attachMedia";
  /**
   * What bandwidthEstimate answers until it is set: NaN unless given. hls.js 1.7.4 never answers
   * NaN while it lives, so NaN here stands for an answer the controller's defensive checks turn down.
   */
  readonly estimate?: number;
};
export type Fake = {
  readonly Hls: HlsLibrary;
  readonly steps: readonly Step[];
  /** Fires an event on the player made last, as hls.js does: each listener for it gets the event's name and data. */
  readonly emit: (event: string, data: unknown) => void;
};

type Listening = readonly [event: string, listener: HlsListener];

/** The levels a MANIFEST_PARSED carries. hls.js always sends that event with them, so a test that sends it without them is mistaken. */
function levelsIn(data: unknown): readonly HlsLevel[] {
  const levels = typeof data === "object" && data !== null ? (data as { readonly levels?: unknown }).levels : undefined;
  if (!Array.isArray(levels)) throw new Error("these tests send MANIFEST_PARSED with its levels, as hls.js does");
  return levels;
}

/** A stand-in for hls.js's default export that writes down each call made on it, in order. */
export function fakeHls({ supported = true, failOn, estimate = Number.NaN }: FakeSettings = {}): Fake {
  const steps: Step[] = [];
  let latest: Listening[] | undefined;
  class FakeHls implements HlsPlayback {
    static readonly Events = {
      MANIFEST_PARSED: "hlsManifestParsed",
      ERROR: "hlsError",
      FRAG_BUFFERED: "hlsFragBuffered",
      MEDIA_ENDED: "hlsMediaEnded",
      LEVEL_SWITCHED: "hlsLevelSwitched",
    };

    static readonly ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };

    static isSupported(): boolean {
      steps.push(["isSupported"]);
      return supported;
    }

    levels: readonly HlsLevel[] = [];

    private readonly listening: Listening[] = [];

    private estimateNow = estimate;

    private cap = -1;

    private next = -1;

    constructor(options: HlsPlayerOptions) {
      steps.push(["new", options]);
      // hls.js fills its levels before it sends MANIFEST_PARSED, with the array that event carries
      // (level-controller.ts), so the fake's own first listener does the same, ahead of the
      // player's. It goes on without an "on" step, as hls.js's own listeners do.
      this.listening.push([FakeHls.Events.MANIFEST_PARSED, (_event, data) => {
        this.levels = levelsIn(data);
      }]);
      latest = this.listening;
    }

    get bandwidthEstimate(): number {
      return this.estimateNow;
    }

    set bandwidthEstimate(value: number) {
      steps.push(["bandwidthEstimate", value]);
      this.estimateNow = value;
    }

    get autoLevelCapping(): number {
      return this.cap;
    }

    set autoLevelCapping(level: number) {
      steps.push(["autoLevelCapping", level]);
      this.cap = level;
    }

    /** hls.js answers the level of the fragment buffered after the one that plays; the fake, the last one set, or -1. */
    get nextLevel(): number {
      return this.next;
    }

    set nextLevel(level: number) {
      steps.push(["nextLevel", level]);
      this.next = level;
    }

    loadSource(url: string): void {
      steps.push(["loadSource", url]);
      if (failOn === "loadSource") throw new Error("loadSource failed");
    }

    attachMedia(media: HTMLMediaElement): void {
      steps.push(["attachMedia", media]);
      if (failOn === "attachMedia") throw new Error("attachMedia failed");
    }

    destroy(): void {
      steps.push(["destroy"]);
      // hls.js's destroy() removes every listener, so events fired after it reach no one.
      if (latest === this.listening) latest = [];
    }

    on(event: string, listener: HlsListener): void {
      steps.push(["on", event]);
      this.listening.push([event, listener]);
    }

    startLoad(position?: number): void {
      steps.push(["startLoad", position]);
    }

    stopLoad(): void {
      steps.push(["stopLoad"]);
    }

    recoverMediaError(): void {
      steps.push(["recoverMediaError"]);
    }
  }
  const emit = (event: string, data: unknown): void => {
    if (latest === undefined) throw new Error("no player to fire the event on: the fake made none");
    latest.filter(([name]) => name === event).forEach(([, listener]) => listener(event, data));
  };
  return { Hls: FakeHls, steps, emit };
}

/** An object in place of the lesson's video element. */
export const FAKE_VIDEO = { nodeName: "VIDEO" } as unknown as HTMLVideoElement;

/** How many times the player was destroyed. */
export const destroys = (steps: readonly Step[]): number => steps.filter(([step]) => step === "destroy").length;
