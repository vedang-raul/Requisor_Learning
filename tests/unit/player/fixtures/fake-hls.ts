// A stand-in for hls.js's default export, for the lesson player's tests (plan task 4.1). Jest runs
// in node, with no DOM, so the class writes down every call made on it instead of playing, and an
// object stands in for the video element. Since task 4.2.3 the tests can also fire events on the
// player it made last, under hls.js's own names, which hls-names.test.ts checks.
import type { HlsLibrary, HlsListener, HlsPlayback } from "@/lib/player/attach-hls";
import type { HlsPlayerOptions } from "@/lib/player/hls-options";

/** A master playlist URL as the playback session hands it out (playback-links.ts, playlistPath). */
export const PLAYLIST_SRC = "/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl/master.m3u8";

export type Step = readonly [step: string, ...args: readonly unknown[]];
export type FakeSettings = { readonly supported?: boolean; readonly failOn?: "loadSource" | "attachMedia" };
export type Fake = {
  readonly Hls: HlsLibrary;
  readonly steps: readonly Step[];
  /** Fires an event on the player made last, as hls.js does: each listener for it gets the event's name and data. */
  readonly emit: (event: string, data: unknown) => void;
};

type Listening = readonly [event: string, listener: HlsListener];

/** A stand-in for hls.js's default export that writes down each call made on it, in order. */
export function fakeHls({ supported = true, failOn }: FakeSettings = {}): Fake {
  const steps: Step[] = [];
  let latest: Listening[] | undefined;
  class FakeHls implements HlsPlayback {
    static readonly Events = {
      MANIFEST_PARSED: "hlsManifestParsed",
      ERROR: "hlsError",
      FRAG_BUFFERED: "hlsFragBuffered",
      MEDIA_ENDED: "hlsMediaEnded",
    };

    static readonly ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };

    static isSupported(): boolean {
      steps.push(["isSupported"]);
      return supported;
    }

    private readonly listening: Listening[] = [];

    constructor(options: HlsPlayerOptions) {
      steps.push(["new", options]);
      latest = this.listening;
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
