// The stand-in for the learner's video element in the control bar's tests (option B of the owner's
// mock of 11 Dec). Jest runs in node, with no DOM, so it extends hls-controller-fixtures.ts's
// FakeVideo, whose play() and speeds the controllers' tests share, with what the bar reads and
// moves: the length, the volume, mute, the loaded ranges, pause(), canPlayType, every event the
// bar listens to, and its text tracks, a list with listeners of its own, for the captions menu (P6).
// Builders only: a helper that calls Jest's expect stays in a test file.
import type { CaptionTrack } from "@/lib/player/bar-captions";
import { BAR_EVENTS, type BarEvent } from "@/lib/player/bar-media";
import { FakeVideo, type PlayResult } from "./hls-controller-fixtures";

/** The element's text tracks, as TextTrackList gives them: a list of tracks, with the list's own listeners. */
export type FakeTracks = CaptionTrack[] & {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  /** Fires a list event at its listeners, as the browser does when a mode changes or a track comes or goes. */
  fire(type: string): void;
  /** The event types listened for, in order. */
  listening(): readonly string[];
};

/** A text track list holding a track for each language and mode given, in order. */
export function fakeTracks(...entries: ReadonlyArray<readonly [language: string, mode: TextTrackMode]>): FakeTracks {
  let listeners: ReadonlyArray<readonly [type: string, listener: () => void]> = [];
  const list: CaptionTrack[] = entries.map(([language, mode]) => ({ language, mode }));
  return Object.assign(list, {
    addEventListener: (type: string, listener: () => void): void => {
      listeners = [...listeners, [type, listener]];
    },
    removeEventListener: (type: string, listener: () => void): void => {
      listeners = listeners.filter(([t, l]) => t !== type || l !== listener);
    },
    fire: (type: string): void => listeners.filter(([t]) => t === type).forEach(([, listener]) => listener()),
    listening: (): readonly string[] => listeners.map(([type]) => type),
  });
}

/** One loaded range, in seconds. */
export type LoadedRange = readonly [start: number, end: number];

export type BarVideoSettings = {
  readonly play?: PlayResult;
  /** What canPlayType answers, whatever the type: "" unless given. */
  readonly answer?: string;
};

/** Stands in for the learner's video element. It writes down each pause() and each type canPlayType is asked about. */
export class BarVideo extends FakeVideo {
  duration = Number.NaN;
  volume = 1;
  muted = false;
  pauses = 0;
  /** The loaded ranges buffered gives, in order. */
  ranges: readonly LoadedRange[] = [];
  /** The types canPlayType was asked about, in order. */
  readonly asked: string[] = [];
  /** The element's text tracks: none unless a test puts some in. */
  textTracks: FakeTracks = fakeTracks();
  /** What each focus() was called with, in order, and how many plays had come by then: the bar moves the focus to the video (D16). */
  readonly focused: Array<{ readonly options: unknown; readonly afterPlays: number }> = [];
  private readonly answer: string;

  constructor({ play = "resolve", answer = "" }: BarVideoSettings = {}) {
    super(play);
    this.answer = answer;
  }

  focus(options?: unknown): void {
    this.focused.push({ options, afterPlays: this.plays });
  }

  /** The loaded ranges as TimeRanges gives them. */
  get buffered(): TimeRanges {
    const { ranges } = this;
    return { length: ranges.length, start: (index: number) => ranges[index][0], end: (index: number) => ranges[index][1] };
  }

  pause(): void {
    this.pauses += 1;
    this.paused = true;
  }

  canPlayType(type: string): string {
    this.asked.push(type);
    return this.answer;
  }

  /** Fires one of the bar's events at its listeners, as the browser does. */
  fire(type: BarEvent): void {
    if (!BAR_EVENTS.includes(type)) throw new Error(`these tests fire no element event ${type}`);
    this.listeners.filter(([t]) => t === type).forEach(([, listener]) => listener());
  }

  /** How many listeners are on for each of the bar's events, in BAR_EVENTS' order. */
  listenerCounts(): readonly number[] {
    return BAR_EVENTS.map((event) => this.listeners.filter(([type]) => type === event).length);
  }
}

/** A window whose localStorage holds what it is given, and writes down every write. */
export function memoryStorage(entries: Readonly<Record<string, string>> = {}) {
  const held = new Map(Object.entries(entries));
  const writes: Array<readonly [key: string, text: string]> = [];
  const localStorage = {
    getItem: (key: string): string | null => held.get(key) ?? null,
    setItem: (key: string, text: string): void => {
      writes.push([key, text]);
      held.set(key, text);
    },
  };
  return { view: { localStorage }, writes };
}
