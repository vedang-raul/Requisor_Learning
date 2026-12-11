// The quality core in the hls.js controller (the owner's asks after the 10 Dec demo). Once the
// manifest is parsed, Auto is capped at the highest rendition the screen is offered (which ones,
// playback-choices.test.ts holds), and hls.js's choice by bandwidth is left as it is below that
// cap: the connection first, then the screen, in the owner's order. A renewal's rebuild carries
// hls.js's bandwidth estimate to the next instance, which starts from it rather than from hls.js's
// default or the manifest's first variant. And a speed above 0 put back becomes the element's
// default speed too, so a reload keeps it, while start mode leaves the speed alone and a cleanup
// makes the element's speed its default, so a new version plays on at it. Safari's own HLS has no
// levels to cap; native-controller.test.ts holds its speed. The renditions are lecture-v1's own,
// as hls.js lists them (fixtures/lecture-renditions.ts). Jest runs in node, with no DOM, so the
// element is hls-controller-fixtures.ts's stand-in, whose document's window gives the screen.
import type { HlsLibrary } from "@/lib/player/attach-hls";
import { startHlsController, type Carry, type PlayerLink } from "@/lib/player/hls-controller";
import type { HlsPlayerOptions } from "@/lib/player/hls-options";
import { PLAYLIST_SRC, destroys, fakeHls, type Step } from "./fixtures/fake-hls";
import {
  FakeVideo, MEDIA_EVENTS, PARSED, PAUSED_CARRY, PLAYING_CARRY, buffered, emitHls, end, loads, mediaError, parsedWith, refuseSpeed,
  resetting, setup, speedWrites, windowWith,
} from "./fixtures/hls-controller-fixtures";
import {
  ABOVE_THE_FLOOR_LEVELS, EDITOR_LEVELS, HIGHEST_LEVEL_ALONE, LECTURE_V1_LEVELS, LOWEST_LEVEL_ALONE,
} from "./fixtures/lecture-renditions";

const LAPTOP_768 = windowWith(1366, 768, 1);
const MONITOR_1440 = windowWith(2560, 1440, 1);
const PHONE_DPR_3 = windowWith(390, 844, 3);
const TINY = windowWith(320, 240, 1);
// Chrome, Edge and Safari 26.4+ multiply devicePixelRatio by the page zoom, so this panel reads 1728x972.
const ZOOMED_90 = windowWith(1920, 1080, 0.9);

const LECTURE = parsedWith(LECTURE_V1_LEVELS);

/** The steps of one kind: each setting of the cap on Auto, say, in order. */
const stepsOf = (steps: readonly Step[], kind: "autoLevelCapping" | "bandwidthEstimate" | "startLoad"): readonly Step[] =>
  steps.filter(([step]) => step === kind);

/** Runs a controller's cleanup, failing on an assertion when there is none. */
function stop(cleanup: (() => void) | undefined): void {
  expect(cleanup).toBeInstanceOf(Function);
  cleanup?.();
}

/** A carry with hls.js's bandwidth estimate, as a cleanup writes one. */
const withEstimate = (carry: Carry, estimate: number): Carry => ({ ...carry, estimate });

/** A link with no container behind it, shared by the instances on one element, as the player's is. */
const quietLink = (): PlayerLink => ({ carry: null, media: null, report: () => undefined, renewalDue: () => false });

/**
 * Starts an instance on the element and the link given, as the next one after a renewal or a new
 * version does: a fresh fake hls.js, made to reload the element where hls.js's detach does, which
 * then parses lecture-v1's manifest. Gives back the instance's cleanup.
 */
function parsedOn(video: FakeVideo, link: PlayerLink, resume: "start" | "carry"): (() => void) | undefined {
  const fake = fakeHls();
  const cleanup = startHlsController({ Hls: resetting(fake.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume }, link });
  emitHls(fake, "MANIFEST_PARSED", LECTURE);
  return cleanup;
}

/**
 * A new version after the instance whose cleanup is given: that cleanup, then a start instance on
 * the same element and link, which the learner plays. Gives back the element's speed and default
 * speed then.
 */
function newVersionAfter(video: FakeVideo, link: PlayerLink, cleanup: (() => void) | undefined): readonly number[] {
  stop(cleanup);
  parsedOn(video, link, "start");
  video.fire("play");
  return [video.playbackRate, video.defaultPlaybackRate];
}

/** An hls.js whose instances refuse both settings the quality core makes, as a broken build might. */
const refusingSettings = (Hls: HlsLibrary): HlsLibrary =>
  class extends Hls {
    constructor(options: HlsPlayerOptions) {
      super(options);
      const refuse = (): never => {
        throw new Error("refused");
      };
      Object.defineProperty(this, "autoLevelCapping", { get: () => -1, set: refuse });
      Object.defineProperty(this, "bandwidthEstimate", { get: () => Number.NaN, set: refuse });
    }
  };

/** An hls.js whose instances can't give their bandwidth estimate. */
const unreadableEstimate = (Hls: HlsLibrary): HlsLibrary =>
  class extends Hls {
    constructor(options: HlsPlayerOptions) {
      super(options);
      Object.defineProperty(this, "bandwidthEstimate", {
        get: (): number => {
          throw new Error("no estimator");
        },
      });
    }
  };

describe("Auto capped at the screen", () => {
  it("a 1366x768 laptop at DPR 1 caps Auto below 1080p once the manifest is parsed, before the first load", () => {
    const { steps, video, fire } = setup({ screen: LAPTOP_768 });
    expect(stepsOf(steps, "autoLevelCapping")).toEqual([]);
    fire("MANIFEST_PARSED", LECTURE);
    expect(stepsOf(steps, "autoLevelCapping")).toEqual([["autoLevelCapping", 1]]);
    expect(LECTURE_V1_LEVELS[1].height).toBe(720);
    video.fire("play");
    expect(steps.slice(-2)).toEqual([["autoLevelCapping", 1], ["startLoad", 0]]);
  });

  it("a 2560x1440 screen leaves Auto uncapped", () => {
    const { steps, video, fire } = setup({ screen: MONITOR_1440 });
    fire("MANIFEST_PARSED", LECTURE);
    video.fire("play");
    expect(stepsOf(steps, "autoLevelCapping")).toEqual([]);
    expect(loads(steps)).toEqual([["startLoad", 0]]);
  });

  it("a 390x844 phone at DPR 3 fits 1080p, so Auto stays uncapped", () => {
    const { steps, fire } = setup({ screen: PHONE_DPR_3 });
    fire("MANIFEST_PARSED", LECTURE);
    expect(stepsOf(steps, "autoLevelCapping")).toEqual([]);
  });

  // A screen counts as showing a rendition at 80% of its size (playback-choices.test.ts).
  it("a 1920x1080 panel at 90% zoom in Chrome leaves Auto uncapped", () => {
    const { steps, fire } = setup({ screen: ZOOMED_90 });
    fire("MANIFEST_PARSED", LECTURE);
    expect(stepsOf(steps, "autoLevelCapping")).toEqual([]);
  });

  // The floor at 720 lines (playback-choices.test.ts): a reading too small for 720p, under 720
  // lines or too narrow, is almost always a zoomed-out page, so 720p stays within the cap.
  it("a zoomed-out page is never capped below 720p: a 1366x768 laptop at 67% zoom, a 1920x1080 panel at 50% and a 1280x1024 panel at 75%, which reads 960x768", () => {
    const capped = [windowWith(1366, 768, 0.67), windowWith(1920, 1080, 0.5), windowWith(1280, 1024, 0.75)].map((screen) => {
      const { steps, fire } = setup({ screen });
      fire("MANIFEST_PARSED", LECTURE);
      return stepsOf(steps, "autoLevelCapping");
    });
    expect(capped).toEqual([[["autoLevelCapping", 1]], [["autoLevelCapping", 1]], [["autoLevelCapping", 1]]]);
  });

  // hls.js picks the first rendition at startLoad, within the cap it has then, so a learner who
  // presses play before the manifest is parsed must still get the cap first.
  it("caps before the first load when play comes before the manifest", () => {
    const { steps, video, fire } = setup({ screen: LAPTOP_768 });
    video.fire("play");
    expect(loads(steps)).toEqual([]);
    fire("MANIFEST_PARSED", LECTURE);
    expect(steps.slice(-2)).toEqual([["autoLevelCapping", 1], ["startLoad", 0]]);
  });

  // A renewal on a small screen must not start its first rendition above the cap either.
  it("caps before a carry loads too", () => {
    const { steps, fire } = setup({ resume: "carry", carry: PLAYING_CARRY, screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    expect(steps.slice(-2)).toEqual([["autoLevelCapping", 1], ["startLoad", 42]]);
  });

  // Each instance reads the screen afresh, so a window moved to another screen is capped for it at
  // the next renewal.
  it("reads the screen when the manifest is parsed, not when hls.js is made", () => {
    const { steps, video, fire } = setup({ screen: MONITOR_1440 });
    video.ownerDocument = { defaultView: LAPTOP_768 };
    fire("MANIFEST_PARSED", LECTURE);
    expect(stepsOf(steps, "autoLevelCapping")).toEqual([["autoLevelCapping", 1]]);
  });

  it("leaves Auto as hls.js has it without a window to read the screen from, or without levels", () => {
    const noWindow = setup();
    noWindow.fire("MANIFEST_PARSED", LECTURE);
    const noLevels = setup({ screen: LAPTOP_768 });
    noLevels.fire("MANIFEST_PARSED", PARSED);
    expect([stepsOf(noWindow.steps, "autoLevelCapping"), stepsOf(noLevels.steps, "autoLevelCapping")]).toEqual([[], []]);
  });

  // On a screen smaller than every rendition the floor holds lecture-v1 at 720p, and a ladder with
  // nothing at or under 720 lines is capped at its lowest, index 0, which is still a cap to set.
  // hls.js lists the editing preview's one copy unsized (fixtures/lecture-renditions.ts); a sized
  // lone level isn't capped either, under the floor or over it.
  it("caps lecture-v1 at 720p on a screen smaller than every rendition, a ladder over the floor at its lowest, and never a lone level", () => {
    const tiny = setup({ screen: TINY });
    tiny.fire("MANIFEST_PARSED", LECTURE);
    const aboveTheFloor = setup({ screen: LAPTOP_768 });
    aboveTheFloor.fire("MANIFEST_PARSED", parsedWith(ABOVE_THE_FLOOR_LEVELS));
    const editors = [EDITOR_LEVELS, LOWEST_LEVEL_ALONE, HIGHEST_LEVEL_ALONE].map((levels) => {
      const editor = setup({ resume: "carry", carry: PAUSED_CARRY, screen: TINY });
      editor.fire("MANIFEST_PARSED", parsedWith(levels));
      return stepsOf(editor.steps, "autoLevelCapping");
    });
    expect([stepsOf(tiny.steps, "autoLevelCapping"), stepsOf(aboveTheFloor.steps, "autoLevelCapping"), ...editors])
      .toEqual([[["autoLevelCapping", 1]], [["autoLevelCapping", 0]], [], [], []]);
  });
});

describe("the bandwidth estimate carried across a renewal's rebuild", () => {
  it("cleanup carries hls.js's bandwidth estimate with the time, play state and speed", () => {
    const { video, link, cleanup, fire } = setup({ estimate: 3_100_000 });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
    stop(cleanup);
    expect(link.carry).toStrictEqual({ time: 61, paused: false, rate: 1.25, estimate: 3_100_000 });
  });

  // hls.js 1.7.4 always answers an estimate; these are answers the controller's defensive checks
  // turn down. A carry holds an estimate only when it can start one.
  it.each([Number.NaN, 0, -1, Number.POSITIVE_INFINITY])("an estimate of %p is none: the carry holds no estimate", (estimate) => {
    const { video, link, cleanup, fire } = setup({ estimate });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
    stop(cleanup);
    expect(link.carry).toStrictEqual({ time: 61, paused: false, rate: 1.25 });
  });

  // The cleanup reads the estimate before it destroys hls.js, and must still destroy it.
  it("an estimate hls.js can't give leaves the carry without one, and the cleanup still destroys hls.js", () => {
    const { steps, video, link, cleanup, fire } = setup({ extend: unreadableEstimate });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
    stop(cleanup);
    expect({ carry: link.carry, destroys: destroys(steps), media: link.media })
      .toStrictEqual({ carry: { time: 61, paused: false, rate: 1.25 }, destroys: 1, media: null });
  });

  // Set at MANIFEST_PARSED, after hls.js has lifted its own starting estimate to the first
  // variant's bitrate (hls-names.test.ts), and before the load picks the first rendition from it.
  it("a carry starts the next instance from its estimate once the manifest is parsed, before it loads", () => {
    const { steps, fire } = setup({ resume: "carry", carry: withEstimate(PLAYING_CARRY, 3_100_000) });
    expect(stepsOf(steps, "bandwidthEstimate")).toEqual([]);
    fire("MANIFEST_PARSED", LECTURE);
    expect(steps.slice(-2)).toEqual([["bandwidthEstimate", 3_100_000], ["startLoad", 42]]);
  });

  it("a renewal on a small screen sets the cap and the estimate, then loads", () => {
    const { steps, fire } = setup({ resume: "carry", carry: withEstimate(PAUSED_CARRY, 1_200_000), screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    expect(steps.slice(-3)).toEqual([["autoLevelCapping", 1], ["bandwidthEstimate", 1_200_000], ["startLoad", 42]]);
  });

  // Start mode plays a new version and never uses the old carry (D6).
  it("start mode and a carry without an estimate leave hls.js's own estimate alone", () => {
    const started = setup({ resume: "start", carry: withEstimate(PLAYING_CARRY, 3_100_000) });
    started.fire("MANIFEST_PARSED", LECTURE);
    started.video.fire("play");
    const carried = setup({ resume: "carry", carry: PLAYING_CARRY });
    carried.fire("MANIFEST_PARSED", LECTURE);
    expect([stepsOf(started.steps, "bandwidthEstimate"), stepsOf(carried.steps, "bandwidthEstimate")]).toEqual([[], []]);
    expect([loads(started.steps), loads(carried.steps)]).toEqual([[["startLoad", 0]], [["startLoad", 42]]]);
  });

  it.each([Number.NaN, 0, -5, Number.POSITIVE_INFINITY])("a carried estimate of %p is not set", (estimate) => {
    const { steps, fire } = setup({ resume: "carry", carry: withEstimate(PLAYING_CARRY, estimate) });
    fire("MANIFEST_PARSED", LECTURE);
    expect(stepsOf(steps, "bandwidthEstimate")).toEqual([]);
    expect(loads(steps)).toEqual([["startLoad", 42]]);
  });

  // The whole path a renewal takes: one instance on the link stops, and the next starts from where
  // it stood, its estimate included.
  it("the estimate goes from one instance to the next on the same link", () => {
    const video = new FakeVideo("resolve", LAPTOP_768);
    const link: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
    const first = fakeHls({ estimate: 2_400_000 });
    const stopFirst = startHlsController({ Hls: resetting(first.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link });
    emitHls(first, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    Object.assign(video, { currentTime: 75, paused: false, playbackRate: 2 });
    stop(stopFirst);
    const second = fakeHls();
    startHlsController({ Hls: resetting(second.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume: "carry" }, link });
    emitHls(second, "MANIFEST_PARSED", LECTURE);
    expect(link.carry).toStrictEqual({ time: 75, paused: false, rate: 2, estimate: 2_400_000 });
    expect(second.steps.slice(-3)).toEqual([["autoLevelCapping", 1], ["bandwidthEstimate", 2_400_000], ["startLoad", 75]]);
    expect(video.playbackRate).toBe(2);
  });

  // Quality is a nicety: if hls.js refuses the cap or the estimate, the carry still loads and plays.
  it("a cap or an estimate hls.js refuses still loads the carry and puts back its speed and play state", () => {
    const { steps, video, reports, fire } = setup({
      resume: "carry", carry: withEstimate(PLAYING_CARRY, 3_100_000), screen: LAPTOP_768, extend: refusingSettings,
    });
    fire("MANIFEST_PARSED", LECTURE);
    expect({ loads: loads(steps), rate: video.playbackRate, plays: video.plays, reports })
      .toEqual({ loads: [["startLoad", 42]], rate: 1.5, plays: 1, reports: [{ kind: "ready" }] });
  });
});

// The browser's load algorithm sets playbackRate back to defaultPlaybackRate on every new source:
// hls.js's detach when an instance stops, its attach when the next one starts, and a recovery's
// reload. The stand-in's reset does the same (hls-controller-fixtures.ts).
describe("the speed kept through a reload", () => {
  it("a carry puts its speed back as the element's default speed too, so the next reload keeps it", () => {
    const { video, cleanup, fire } = setup({ resume: "carry", carry: PLAYING_CARRY });
    fire("MANIFEST_PARSED", PARSED);
    expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([1.5, 1.5]);
    stop(cleanup);
    expect(video.playbackRate).toBe(1.5);
  });

  it("a recovery puts the speed back as the default too", () => {
    const { video, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 37.5, paused: false, playbackRate: 2 });
    fire("ERROR", mediaError(36));
    expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([2, 2]);
  });

  // The speed goes first, then the default, so whatever the element does with the default, the
  // speed is set, as before the quality core, which set the speed alone.
  it("a carry at 1.5x sets the speed first and then the default, and leaves both at 1.5x", () => {
    const { video, fire } = setup({ resume: "carry", carry: PLAYING_CARRY });
    const writes = speedWrites(video);
    fire("MANIFEST_PARSED", PARSED);
    expect({ writes, speeds: [video.playbackRate, video.defaultPlaybackRate] })
      .toEqual({ writes: [["playbackRate", 1.5], ["defaultPlaybackRate", 1.5]], speeds: [1.5, 1.5] });
  });

  // No browser refuses a default speed the element produced itself, but a page script or an
  // extension can make its setter throw. The renewed video must still play at the carried speed.
  it("an element that refuses the default speed still gets a renewal carry's speed and play", () => {
    const { steps, video, reports, fire } = setup({ resume: "carry", carry: { time: 12, paused: false, rate: 1.5 } });
    refuseSpeed(video, "defaultPlaybackRate");
    fire("MANIFEST_PARSED", PARSED);
    expect({ loads: loads(steps), speeds: [video.playbackRate, video.defaultPlaybackRate], plays: video.plays, paused: video.paused, reports })
      .toEqual({ loads: [["startLoad", 12]], speeds: [1.5, 1], plays: 1, paused: false, reports: [{ kind: "ready" }] });
  });

  it("an element that refuses the default speed still gets its speed back and plays after a fatal media error's recovery", () => {
    const { steps, video, reports, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 37.5, paused: false, playbackRate: 2 });
    refuseSpeed(video, "defaultPlaybackRate");
    fire("ERROR", mediaError(36));
    expect({ loads: loads(steps), speeds: [video.playbackRate, video.defaultPlaybackRate], plays: video.plays, paused: video.paused, reports })
      .toEqual({
        loads: [["startLoad", 0], ["startLoad", 37.5]], speeds: [2, 1], plays: 1, paused: false, reports: [{ kind: "ready" }, { kind: "play" }],
      });
  });

  // A speed of 0 holds the video still, and made the default it would hold the next source still
  // too. Safari accepts a speed below 0. A carry or a recovery puts either back, as before the
  // quality core, and leaves the default as it was.
  it.each([0, -1])("a carry at %p puts that speed back and leaves the default as it was", (rate) => {
    const { video, fire } = setup({ resume: "carry", carry: { ...PAUSED_CARRY, rate } });
    video.defaultPlaybackRate = 1.25;
    fire("MANIFEST_PARSED", PARSED);
    expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([rate, 1.25]);
  });

  it.each([0, -1])("a recovery at %p puts that speed back and leaves the default as it was", (rate) => {
    const { video, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 37.5, paused: true, playbackRate: rate, defaultPlaybackRate: 1.25 });
    fire("ERROR", mediaError(36));
    expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([rate, 1.25]);
  });

  // The attach sets the speed to the element's default speed, which the old instance's cleanup has
  // made the speed the learner had, however it was set (the new version's tests below). Start mode
  // uses nothing of an old carry (D6) and leaves the speed alone, as it did before the quality
  // core, so a new version plays on at that speed.
  it("start mode leaves the speed alone: with the element's speed and default speed at 1.5x, a new version plays at 1.5x", () => {
    const video = new FakeVideo();
    Object.assign(video, { playbackRate: 1.5, defaultPlaybackRate: 1.5 });
    const fake = fakeHls();
    const link: PlayerLink = { carry: PAUSED_CARRY, media: null, report: () => undefined, renewalDue: () => false };
    startHlsController({ Hls: resetting(fake.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link });
    emitHls(fake, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    expect({ loads: loads(fake.steps), speeds: [video.playbackRate, video.defaultPlaybackRate] })
      .toEqual({ loads: [["startLoad", 0]], speeds: [1.5, 1.5] });
  });

  // A start instance's life without a recovery: its start, the manifest, the learner's play, a
  // seek and a pause, a buffered fragment and the end. Only a carry or a recovery puts a speed
  // back, and a start instance can recover too. Its cleanup writes one speed: the element's own, as
  // its default, before hls.js's detach reloads the element.
  it("start mode itself writes no speed in a start instance's life without a recovery, and its cleanup writes one: the element's speed as its default", () => {
    const video = new FakeVideo();
    const writes = speedWrites(video);
    const fake = fakeHls();
    const link: PlayerLink = { carry: PAUSED_CARRY, media: null, report: () => undefined, renewalDue: () => false };
    const cleanup = startHlsController({
      Hls: resetting(fake.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link,
    });
    emitHls(fake, "MANIFEST_PARSED", LECTURE);
    MEDIA_EVENTS.forEach((event) => video.fire(event));
    emitHls(fake, "FRAG_BUFFERED", buffered(0));
    emitHls(fake, "MEDIA_ENDED", end(false));
    expect(writes).toEqual([]);
    // The learner picks 1.25x with a control that sets playbackRate alone: the one write here that
    // no controller makes.
    video.playbackRate = 1.25;
    stop(cleanup);
    expect(writes).toEqual([["playbackRate", 1.25], ["defaultPlaybackRate", 1.25]]);
  });

  // Where hls.js can't play, the element is left as it is (D8), and there is no cleanup to write a
  // speed.
  it("where hls.js is unsupported, a start instance writes no speed and returns no cleanup (D8)", () => {
    const video = new FakeVideo();
    const writes = speedWrites(video);
    const fake = fakeHls({ supported: false });
    const link: PlayerLink = { carry: PAUSED_CARRY, media: null, report: () => undefined, renewalDue: () => false };
    const cleanup = startHlsController({
      Hls: resetting(fake.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link,
    });
    expect(writes).toEqual([]);
    expect(cleanup).toBeUndefined();
  });

  // A speed of 0 holds the video still, and made the default it would hold a new version still too.
  // The others are no speed at all.
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("a cleanup makes no speed of %p the default", (rate) => {
    const { video, cleanup, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    video.playbackRate = rate;
    const writes = speedWrites(video);
    stop(cleanup);
    expect({ writes, defaultSpeed: video.defaultPlaybackRate }).toEqual({ writes: [], defaultSpeed: 1 });
  });

  // Keeping the speed is a nicety: whatever the element does with it, the cleanup goes on.
  it("an element that refuses the default speed at the cleanup still has hls.js destroyed and is let go, and the cleanup throws nothing", () => {
    const { steps, video, link, cleanup, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
    refuseSpeed(video, "defaultPlaybackRate");
    expect(() => stop(cleanup)).not.toThrow();
    expect({ carry: link.carry, destroys: destroys(steps), media: link.media })
      .toStrictEqual({ carry: { time: 61, paused: false, rate: 1.25 }, destroys: 1, media: null });
  });
});

// A new version arrives as the old instance stops, at a renewal or at a play after expiry. The old
// instance's cleanup makes the element's speed its default before hls.js's detach reloads the
// element, so the reload, the next attach and start mode, which leaves the speed alone, keep the
// speed the learner had, however it was set. Chrome's and Edge's own menu sets both speeds; a
// control that sets playbackRate alone, as an extension may, leaves the default behind until then.
describe("a new version plays on at the speed the learner had", () => {
  it("1x, where the learner went back to it after a renewal made 2x the default, each speed set on playbackRate alone", () => {
    const video = new FakeVideo();
    const link = quietLink();
    const first = parsedOn(video, link, "start");
    video.fire("play");
    video.playbackRate = 2;
    stop(first);
    // The renewal's carry instance puts 2x back, as the default too.
    const renewed = parsedOn(video, link, "carry");
    expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([2, 2]);
    video.playbackRate = 1;
    expect(newVersionAfter(video, link, renewed)).toEqual([1, 1]);
  });

  it.each<[string, (video: FakeVideo) => void]>([
    ["after the learner's play", (video) => video.fire("play")],
    ["before any play, with nothing loaded", () => undefined],
  ])("1.5x, set on playbackRate alone %s, with no renewal since", (_when, before) => {
    const video = new FakeVideo();
    const link = quietLink();
    const first = parsedOn(video, link, "start");
    before(video);
    video.playbackRate = 1.5;
    expect(newVersionAfter(video, link, first)).toEqual([1.5, 1.5]);
  });

  it("1.5x on both speeds, as Chrome's and Edge's own menu sets them, as before", () => {
    const video = new FakeVideo();
    const link = quietLink();
    const first = parsedOn(video, link, "start");
    video.fire("play");
    Object.assign(video, { playbackRate: 1.5, defaultPlaybackRate: 1.5 });
    expect(newVersionAfter(video, link, first)).toEqual([1.5, 1.5]);
  });
});
