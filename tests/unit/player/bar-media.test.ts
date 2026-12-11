// The learner's video element as the control bar reads and moves it (option B of the owner's mock
// of 11 Dec): its reading, the loaded part, and each move the bar's controls and keys make. Every
// speed goes through the controllers' setSpeed, never playbackRate alone, since hls.js's own reload
// within a version sets the speed back to the default (PLAYBACK_SPEEDS' note), and a speed the
// learner picks is kept for the next lesson (Q5). Jest runs in node, so the element is a stand-in.
import { setSpeed } from "@/lib/player/hls-controller";
import {
  BAR_EVENTS, bufferedEnd, pickSpeed, readBar, seekTo, setVolume, skipFrom, toggleMute, toggledMute, togglePlay, volumeFromSlider,
} from "@/lib/player/bar-media";
import { KEPT_SPEED_KEY } from "@/lib/player/kept-speed";
import { BarVideo, memoryStorage } from "./fixtures/bar-video";
import { refuseSpeed, speedWrites } from "./fixtures/hls-controller-fixtures";

// The controllers' own setSpeed, watched, so a test sees the bar hand every speed to it.
jest.mock("@/lib/player/hls-controller", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/hls-controller")>("@/lib/player/hls-controller");
  return { ...actual, setSpeed: jest.fn(actual.setSpeed) };
});

const watchedSetSpeed = jest.mocked(setSpeed);
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** An element whose currentTime setter throws, as a broken element's might. */
function refusingSeeks(video: BarVideo): BarVideo {
  Object.defineProperty(video, "currentTime", { configurable: true, get: () => 7, set: () => { throw new Error("refused"); } });
  return video;
}

beforeEach(() => watchedSetSpeed.mockClear());

describe("the element as the bar reads it", () => {
  // Changed on purpose for picture in picture (Q3 of the owner's mock of 11 Dec): the bar also hears
  // the video go into picture in picture and come out, for its button's pressed state.
  it("listens to the events that change what it shows", () => {
    expect([...BAR_EVENTS]).toEqual([
      "play", "playing", "pause", "ended", "timeupdate", "seeking", "seeked", "durationchange", "loadedmetadata", "progress",
      "volumechange", "ratechange", "emptied", "enterpictureinpicture", "leavepictureinpicture",
    ]);
  });

  it("reads the position, the length, the loaded part, play, the volume, mute and the speed", () => {
    const video = Object.assign(new BarVideo(), { currentTime: 192, duration: 2465, paused: false, volume: 0.7, muted: true, playbackRate: 1.5 });
    video.ranges = [[0, 384]];
    expect(readBar(video.element)).toStrictEqual({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: true, rate: 1.5 });
  });

  it("reads a position that isn't a finite number as 0, and the length as the element gives it", () => {
    const video = Object.assign(new BarVideo(), { currentTime: Number.NaN, duration: Number.POSITIVE_INFINITY });
    expect(readBar(video.element)).toMatchObject({ time: 0, duration: Number.POSITIVE_INFINITY, bufferedEnd: 0 });
  });

  it("takes the end of the loaded range the position is in, allowing 1 s before a range's start", () => {
    const video = new BarVideo();
    video.ranges = [[0.08, 30], [60, 90]];
    const at = (time: number): number => bufferedEnd(video.buffered, time);
    expect([at(0), at(10), at(30), at(59), at(59.5), at(75), at(45), at(91)]).toEqual([30, 30, 30, 90, 90, 90, 0, 0]);
    video.ranges = [];
    expect(at(10)).toBe(0);
  });
});

describe("what the bar's controls do to the element", () => {
  it("Play plays a paused element and Pause pauses a playing one", () => {
    const video = new BarVideo();
    togglePlay(video.element);
    expect([video.plays, video.paused]).toEqual([1, false]);
    togglePlay(video.element);
    expect([video.plays, video.pauses, video.paused]).toEqual([1, 1, true]);
  });

  it("a refused or broken play() throws nothing and leaves no unhandled rejection", async () => {
    const unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    try {
      for (const play of ["reject", "abort", "throw"] as const) expect(() => togglePlay(new BarVideo({ play }).element)).not.toThrow();
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    expect(() => togglePlay(null)).not.toThrow();
  });

  it("back and forward move 10 s from the position shown, within the start and the end", () => {
    const video = new BarVideo();
    skipFrom(video.element, 192, 10, 2465);
    expect(video.currentTime).toBe(202);
    skipFrom(video.element, 5, -10, 2465);
    expect(video.currentTime).toBe(0);
    skipFrom(video.element, 2460, 10, 2465);
    expect(video.currentTime).toBe(2465);
    // While the length is unknown, the element stops the seek at the end of what it has.
    skipFrom(video.element, 30, 10, Number.NaN);
    expect(video.currentTime).toBe(40);
    expect(() => skipFrom(refusingSeeks(new BarVideo()).element, 0, 10, 60)).not.toThrow();
    expect(() => skipFrom(null, 0, 10, 60)).not.toThrow();
  });

  it("the seek bar moves the element to the second it gives, never before 0, and ignores what isn't a number", () => {
    const video = new BarVideo();
    seekTo(video.element, 120);
    expect(video.currentTime).toBe(120);
    seekTo(video.element, Number.NaN);
    expect(video.currentTime).toBe(120);
    seekTo(video.element, -5);
    expect(video.currentTime).toBe(0);
    expect(() => seekTo(refusingSeeks(new BarVideo()).element, 5)).not.toThrow();
    expect(() => seekTo(null, 5)).not.toThrow();
  });

  it("the volume slider sets the volume in hundredths, mutes at 0 and unmutes above it", () => {
    expect([70, 0, 100, 120, -3, Number.NaN].map(volumeFromSlider)).toStrictEqual([
      { volume: 0.7, muted: false }, { volume: 0, muted: true }, { volume: 1, muted: false },
      { volume: 1, muted: false }, { volume: 0, muted: true }, { volume: 0, muted: true },
    ]);
    const video = Object.assign(new BarVideo(), { muted: true });
    setVolume(video.element, 70);
    expect([video.volume, video.muted]).toEqual([0.7, false]);
    setVolume(video.element, 0);
    expect([video.volume, video.muted]).toEqual([0, true]);
    expect(() => setVolume(null, 50)).not.toThrow();
  });

  it("Mute mutes; pressed again it unmutes, at full volume when the volume was 0", () => {
    expect(toggledMute({ muted: false, volume: 0.7 })).toStrictEqual({ muted: true, volume: 0.7 });
    expect(toggledMute({ muted: true, volume: 0.7 })).toStrictEqual({ muted: false, volume: 0.7 });
    expect(toggledMute({ muted: true, volume: 0 })).toStrictEqual({ muted: false, volume: 1 });
    const video = Object.assign(new BarVideo(), { volume: 0, muted: true });
    toggleMute(video.element);
    expect([video.muted, video.volume]).toEqual([false, 1]);
    toggleMute(video.element);
    expect([video.muted, video.volume]).toEqual([true, 1]);
    expect(() => toggleMute(null)).not.toThrow();
  });

  it("a speed the learner picks goes through the controllers' setSpeed, both speeds, and is kept for the next lesson", () => {
    const video = new BarVideo();
    const writes = speedWrites(video);
    const { view, writes: kept } = memoryStorage();
    pickSpeed(video.element, 1.5, view);
    expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1.5]]);
    expect(writes).toEqual([["playbackRate", 1.5], ["defaultPlaybackRate", 1.5]]);
    expect(kept).toEqual([[KEPT_SPEED_KEY, "1.5"]]);
  });

  it("a speed the element refuses throws nothing and is not kept; with no element nothing happens", () => {
    const video = new BarVideo();
    refuseSpeed(video, "playbackRate");
    const { view, writes: kept } = memoryStorage();
    expect(() => pickSpeed(video.element, 2, view)).not.toThrow();
    expect(kept).toEqual([]);
    pickSpeed(null, 2, view);
    expect([watchedSetSpeed.mock.calls.length, kept]).toEqual([1, []]);
  });
});
