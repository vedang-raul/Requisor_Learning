// The learner's video element as the control bar reads and moves it (the owner's approved mock of
// 11 Dec, player-controls.html, option B): its reading for bar-state.ts, the events that change it,
// and each move the bar's buttons, sliders and keys make. Every speed goes through the controllers'
// setSpeed (hls-controller.ts), playbackRate and defaultPlaybackRate both, never playbackRate
// alone, since hls.js's own reload within a version sets the speed back to the default
// (PLAYBACK_SPEEDS' note); a speed the learner picks is kept for the next lesson in this browser
// (Q5, kept-speed.ts). Each move is guarded: an element that refuses one, or a play() the browser
// refuses, throws nothing and leaves no unhandled rejection, which the browser would print. Back
// and forward move from the position the bar shows, the held one during a renewal (bar-state.ts),
// since the element reads 0 then. Picture in picture (Q3) is offered only where the browser has
// the standard API and the video doesn't turn it off: Firefox has none and shows its own toggle.
// It runs in the browser, Safari 15 included: no .at or Object.hasOwn.
import type { BarReading } from "./bar-state";
import { setSpeed } from "./hls-controller";
import { keepSpeed, type StorageView } from "./kept-speed";
import { skipTarget } from "./playback-choices";

/** The parts of the video element the bar reads and moves. An HTMLVideoElement fits it. */
export type BarMedia = Pick<
  HTMLMediaElement,
  "currentTime" | "duration" | "paused" | "volume" | "muted" | "playbackRate" | "defaultPlaybackRate" | "buffered" | "play" | "pause"
>;

/** The parts of the document picture in picture asks. The page's document fits it; Firefox's has none of them. */
export type PictureDocument = {
  readonly pictureInPictureEnabled?: boolean;
  readonly pictureInPictureElement?: Element | null;
  readonly exitPictureInPicture?: () => Promise<void>;
};

/** The parts of the video picture in picture asks. An HTMLVideoElement fits it. */
export type PictureVideo = { readonly disablePictureInPicture?: boolean; readonly requestPictureInPicture?: () => Promise<unknown> };

/**
 * The element events that change what the bar shows: play and pause, the position, a seek, the
 * length, the loaded part, the volume, the speed, a new source, which reloads the element, and the
 * video going into picture in picture and coming out.
 */
export const BAR_EVENTS = Object.freeze([
  "play", "playing", "pause", "ended", "timeupdate", "seeking", "seeked", "durationchange", "loadedmetadata", "progress",
  "volumechange", "ratechange", "emptied", "enterpictureinpicture", "leavepictureinpicture",
] as const);

export type BarEvent = (typeof BAR_EVENTS)[number];

/** How far before a loaded range's start the position may stand and still count as in it: hls.js's first fragment can start just after 0. */
const RANGE_SLACK_S = 1;

const ignore = (): void => undefined;

/** Runs a move the element may refuse, by throwing or by rejecting the promise play() returns, and drops the refusal. */
function quietly(act: () => unknown): void {
  try {
    void Promise.resolve(act()).catch(ignore);
  } catch {
    // Refused at once: the bar shows what the element reads next.
  }
}

/** Where the loaded range the position is in ends, allowing RANGE_SLACK_S before its start; 0 outside every range. */
export function bufferedEnd(ranges: Pick<TimeRanges, "length" | "start" | "end">, time: number): number {
  for (let index = 0; index < ranges.length; index += 1) {
    if (ranges.start(index) <= time + RANGE_SLACK_S && time <= ranges.end(index)) return ranges.end(index);
  }
  return 0;
}

/** What the element reads, for bar-state.ts. A position that isn't a finite number reads 0; the length is the element's own. */
export function readBar(media: BarMedia): BarReading {
  const time = Number.isFinite(media.currentTime) ? media.currentTime : 0;
  return {
    time,
    duration: media.duration,
    bufferedEnd: bufferedEnd(media.buffered, time),
    paused: media.paused,
    volume: media.volume,
    muted: media.muted,
    rate: media.playbackRate,
  };
}

/** Play on a paused element, Pause on a playing one. A refused play() changes nothing, and the button keeps reading Play. */
export function togglePlay(media: BarMedia | null): void {
  if (media === null) return;
  if (media.paused) quietly(() => media.play());
  else quietly(() => media.pause());
}

/** Back or forward: from the position shown, by the step (negative goes back), within the start and the length (skipTarget). */
export function skipFrom(media: BarMedia | null, from: number, step: number, span: number): void {
  if (media === null) return;
  quietly(() => {
    media.currentTime = skipTarget(from, step, span);
  });
}

/** The seek bar: to the second given, never before 0. A value that isn't a number moves nothing. */
export function seekTo(media: BarMedia | null, seconds: number): void {
  if (media === null || !Number.isFinite(seconds)) return;
  quietly(() => {
    media.currentTime = Math.max(seconds, 0);
  });
}

/** The volume and mute a slider value gives: hundredths within 0 and 1, muted at 0. A value that isn't a number is 0. */
export function volumeFromSlider(value: number): { readonly volume: number; readonly muted: boolean } {
  const volume = Number.isFinite(value) ? Math.min(Math.max(value, 0), 100) / 100 : 0;
  return { volume, muted: volume === 0 };
}

/** The volume slider: sets the volume and mutes at 0, unmutes above it. */
export function setVolume(media: BarMedia | null, value: number): void {
  if (media === null) return;
  const { volume, muted } = volumeFromSlider(value);
  quietly(() => {
    media.volume = volume;
    media.muted = muted;
  });
}

/** Mute's next state: muted, or unmuted, at full volume when the volume was 0, so unmuting is heard. */
export function toggledMute({ muted, volume }: { readonly muted: boolean; readonly volume: number }): { readonly muted: boolean; readonly volume: number } {
  if (!muted) return { muted: true, volume };
  return { muted: false, volume: volume > 0 ? volume : 1 };
}

/** The mute button and the M key. */
export function toggleMute(media: BarMedia | null): void {
  if (media === null) return;
  const next = toggledMute(media);
  quietly(() => {
    media.muted = next.muted;
    if (next.volume !== media.volume) media.volume = next.volume;
  });
}

/**
 * A speed the learner picks, from the menu or with > and <: set through the controllers' setSpeed,
 * then kept for the next lesson in this browser. A speed the element refuses is not kept.
 */
export function pickSpeed(media: BarMedia | null, speed: number, view: StorageView | null | undefined): void {
  if (media === null) return;
  quietly(() => {
    setSpeed(media, speed);
    keepSpeed(view, speed);
  });
}

/**
 * Whether the bar offers picture in picture (Q3): where the browser has the standard API, Chrome,
 * Edge and Safari, and the video doesn't turn it off. Firefox has no API and shows its own toggle
 * over the video. Without a document or a video, as on a server, it offers none.
 */
export function pictureInPictureOffered(doc: PictureDocument | null | undefined, video: PictureVideo | null): boolean {
  return doc?.pictureInPictureEnabled === true && video !== null && video.disablePictureInPicture !== true
    && typeof video.requestPictureInPicture === "function";
}

/**
 * The picture-in-picture button: leaves picture in picture while this video is in it, else asks for
 * it, which swaps out any other video in it. Each call is made on its own object; a refusal, as
 * before the video has loaded, throws nothing and leaves no unhandled rejection.
 */
export function togglePictureInPicture(doc: PictureDocument | null | undefined, video: PictureVideo | null): void {
  if (doc === null || doc === undefined || video === null) return;
  const exit = doc.exitPictureInPicture;
  const request = video.requestPictureInPicture;
  if (doc.pictureInPictureElement === video) {
    if (typeof exit === "function") quietly(() => exit.call(doc));
  } else if (typeof request === "function") {
    quietly(() => request.call(video));
  }
}
