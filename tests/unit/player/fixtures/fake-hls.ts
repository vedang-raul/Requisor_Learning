// A stand-in for hls.js's default export, for the lesson player's tests (plan task 4.1). Jest runs
// in node, with no DOM, so the class writes down every call made on it instead of playing, and an
// object stands in for the video element.
import type { HlsLibrary, HlsPlayback } from "@/lib/player/attach-hls";
import type { HlsPlayerOptions } from "@/lib/player/hls-options";

/** A master playlist URL as the playback session hands it out (playback-links.ts, playlistPath). */
export const PLAYLIST_SRC = "/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl/master.m3u8";

export type Step = readonly [step: string, ...args: readonly unknown[]];
export type FakeSettings = { readonly supported?: boolean; readonly failOn?: "loadSource" | "attachMedia" };
export type Fake = { readonly Hls: HlsLibrary; readonly steps: readonly Step[] };

/** A stand-in for hls.js's default export that writes down each call made on it, in order. */
export function fakeHls({ supported = true, failOn }: FakeSettings = {}): Fake {
  const steps: Step[] = [];
  class FakeHls implements HlsPlayback {
    static isSupported(): boolean {
      steps.push(["isSupported"]);
      return supported;
    }

    constructor(options: HlsPlayerOptions) {
      steps.push(["new", options]);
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
    }
  }
  return { Hls: FakeHls, steps };
}

/** An object in place of the lesson's video element. */
export const FAKE_VIDEO = { nodeName: "VIDEO" } as unknown as HTMLVideoElement;

/** How many times the player was destroyed. */
export const destroys = (steps: readonly Step[]): number => steps.filter(([step]) => step === "destroy").length;
