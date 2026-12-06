// Safari's own HLS (plan task 4.3): where hls.js can't run and the element says it plays HLS
// itself, in practice iPhones before iOS 17.1, the native controller gives the element the playlist
// and tells the player's container what happens, as the hls.js controller does for hls.js
// (hls-controller.test.ts holds the same rules there). Jest runs in node, with no DOM, so the
// element is fixtures/native-video.ts's stand-in, which resets as the browser's load algorithm
// does when its src is set or load() runs. Whether Safari plays, sends the key's cookie and errors
// rather than stalls is for task 4.5's checks on an iPhone.
import type { Carry, Playback, PlayerLink, PlayerReport } from "@/lib/player/hls-controller";
import { HLS_TYPE, playsHlsNatively, startNativeController } from "@/lib/player/native-controller";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";
import { PAUSED_CARRY, PLAYING_CARRY, ofKind, settle, type PlayResult } from "./fixtures/hls-controller-fixtures";
import { FakeNativeVideo, NATIVE_EVENTS } from "./fixtures/native-video";

/** A report, with the playback it named. */
type Named = readonly [sent: PlayerReport, from: Playback];

type NativeSettings = {
  readonly resume?: "start" | "carry";
  readonly carry?: Carry | null;
  readonly play?: PlayResult;
  /** Hears the reports in place of the link that writes them down. */
  readonly report?: (sent: PlayerReport, from: Playback) => void;
};

/**
 * Starts a native controller on a fresh stand-in element, with a link that holds the carry given
 * and writes down each report with the playback it names. renewalDue is never asked on this path.
 */
function setup({ resume = "start", carry = null, play = "resolve", report }: NativeSettings = {}) {
  const video = new FakeNativeVideo({ play });
  const named: Named[] = [];
  const link: PlayerLink = {
    carry, media: null, report: report ?? ((sent, from) => { named.push([sent, from]); }), renewalDue: () => false,
  };
  const playback: Playback = { src: PLAYLIST_SRC, resume };
  const cleanup = startNativeController({ media: video.element, playback, link });
  const reports = (): readonly PlayerReport[] => named.map(([sent]) => sent);
  return { video, link, playback, cleanup, named, reports };
}

/** Moves the element to the time given and fires timeupdate there, as playing on does. */
function playOnTo(video: FakeNativeVideo, time: number): void {
  video.currentTime = time;
  video.fire("timeupdate");
}

/** Gives the element a MediaError with the code given and fires error, as a failed load does. */
function failWith(video: FakeNativeVideo, code: number): void {
  video.error = { code };
  video.fire("error");
}

const nativeError = (at: number): PlayerReport => ({ kind: "nativeError", at });
const errorsIn = (reports: readonly PlayerReport[]): readonly PlayerReport[] => reports.filter(({ kind }) => kind === "nativeError");
const progressIn = (reports: readonly PlayerReport[]): readonly PlayerReport[] => reports.filter(({ kind }) => kind === "buffered");
const sorted = (events: readonly string[]): readonly string[] => [...events].sort();

describe("playsHlsNatively", () => {
  // canPlayType answers "", "maybe" or "probably". Desktop Safari and iPhones from iOS 17.1 answer
  // "maybe" too, which is why startHlsPlayer asks only where hls.js can't run.
  it('only "maybe" or "probably" means Safari\'s own HLS', () => {
    expect(["maybe", "probably"].map((answer) => playsHlsNatively(answer))).toEqual([true, true]);
    expect(["", "no", "Maybe", " maybe", "probably "].map((answer) => playsHlsNatively(answer)))
      .toEqual([false, false, false, false, false]);
    // The type the playlist route sends (src/app/api/media/play/[token]/[playlist]/route.ts).
    expect(HLS_TYPE).toBe("application/vnd.apple.mpegurl");
  });
});

describe("startNativeController", () => {
  // The link holds a carry here, which start mode must not use: it is for a new version (D6). D1:
  // before play only the poster loads, and the element's play button is what starts the rest.
  it("start mode sets the playlist as the element's source, loads nothing before play, and says ready", () => {
    const { video, link, reports } = setup({ resume: "start", carry: PLAYING_CARRY });
    expect(video.written).toEqual([["preload", "none"], ["src", PLAYLIST_SRC]]);
    expect(video.getAttribute("src")).toBe(PLAYLIST_SRC);
    // No crossOrigin, so the element's own request for the playlist carries the page's cookies.
    // Whether Safari's media stack sends the session cookie with the key request, which the key
    // route needs, is for task 4.5's checks on an iPhone.
    expect(video.crossOrigin).toBeNull();
    expect({ plays: video.plays, loads: video.loadedWith }).toEqual({ plays: 0, loads: [] });
    expect(reports()).toEqual([{ kind: "ready" }]);
    expect(link.media).toBe(video.element);
    expect(sorted(video.listening())).toEqual(sorted(NATIVE_EVENTS));
  });

  // D6: a start instance plays a new version from 0, so a carry instance after it that never
  // loaded must not take the old version's place. A carry instance keeps the carry it carries on
  // from until it has loaded, and its cleanup then writes where the element stood.
  it("start mode clears the carry; carry mode leaves it until it has loaded", () => {
    const started = setup({ resume: "start", carry: PLAYING_CARRY });
    expect(started.link.carry).toBeNull();
    // Nor does start mode use that carry once it loads: the learner's play from 0, at the speed they chose.
    started.video.fire("play");
    started.video.playbackRate = 2;
    started.video.fire("loadedmetadata");
    expect([started.video.currentTime, started.video.playbackRate, started.video.plays]).toEqual([0, 2, 0]);
    const carried = setup({ resume: "carry", carry: PAUSED_CARRY });
    expect(carried.link.carry).toBe(PAUSED_CARRY);
    carried.video.fire("loadedmetadata");
    expect(carried.link.carry).toBe(PAUSED_CARRY);
    carried.video.currentTime = 50;
    carried.cleanup();
    expect(carried.link.carry).toEqual({ time: 50, paused: true, rate: 2 });
  });

  // Setting src runs the load algorithm, which sets the speed back to 1, and a seek before the
  // metadata has nothing to seek in. The element sets its speed back here before the metadata comes,
  // to show that the first loadedmetadata puts it back again.
  it("carry mode loads metadata, puts the speed back after the source, and seeks once the metadata is in", () => {
    const { video } = setup({ resume: "carry", carry: PLAYING_CARRY });
    expect(video.written).toEqual([["preload", "metadata"], ["src", PLAYLIST_SRC]]);
    expect(video.playbackRate).toBe(1.5);
    expect(video.currentTime).toBe(0);
    video.playbackRate = 1;
    video.fire("loadedmetadata");
    expect([video.currentTime, video.playbackRate]).toEqual([42, 1.5]);
    // The learner seeks to 10, and a later loadedmetadata leaves them there.
    video.currentTime = 10;
    video.fire("seeking");
    video.fire("loadedmetadata");
    expect(video.currentTime).toBe(10);
    // A carry at 0 seeks nowhere: the element's time, set to 3 here so any write would show, stays.
    const fromZero = setup({ resume: "carry", carry: { time: 0, paused: true, rate: 1.25 } });
    Object.assign(fromZero.video, { currentTime: 3, playbackRate: 1 });
    fromZero.video.fire("loadedmetadata");
    expect([fromZero.video.currentTime, fromZero.video.playbackRate]).toEqual([3, 1.25]);
    // Safari queues the play event of resume's play() at once, while the metadata waits for the
    // network, so a playing carry's play comes first. So does a learner's play on a paused carry
    // before the metadata is in. The first loadedmetadata still seeks, after the play.
    const playedFirst = [PLAYING_CARRY, PAUSED_CARRY].map((carry) => {
      const { video: played } = setup({ resume: "carry", carry });
      played.fire("play");
      played.fire("loadedmetadata");
      return [played.currentTime, played.playbackRate];
    });
    expect(playedFirst).toEqual([[42, 1.5], [42, 2]]);
  });

  // D6: a refused play() counts as a pause. A pending play() rejects with AbortError when the
  // element loads again or pause() comes first, which is no refusal.
  it("a playing carry plays at once. A refused play() counts as a pause; an aborted one doesn't", async () => {
    const outcomes = (["resolve", "reject", "abort"] as const).map((play) => {
      const { video, reports } = setup({ resume: "carry", carry: PLAYING_CARRY, play });
      return { play, plays: video.plays, reports };
    });
    await settle();
    expect(outcomes.map(({ play, plays, reports }) => ({ play, plays, reports: reports() }))).toEqual([
      { play: "resolve", plays: 1, reports: [{ kind: "ready" }] },
      { play: "reject", plays: 1, reports: [{ kind: "ready" }, { kind: "pause" }] },
      { play: "abort", plays: 1, reports: [{ kind: "ready" }] },
    ]);
  });

  // The container may never have heard the pause before the carry: setting src pauses the element
  // and drops its queued events, and the reducer drops what a replaced instance sends.
  it("a paused carry stays paused and says so", () => {
    const { video, reports } = setup({ resume: "carry", carry: PAUSED_CARRY });
    expect({ plays: video.plays, paused: video.paused, rate: video.playbackRate }).toEqual({ plays: 0, paused: true, rate: 2 });
    expect(reports()).toEqual([{ kind: "ready" }, { kind: "pause" }]);
  });

  // Task 4.3: on this path progress comes only from timeupdate, 30 s on. A buffered report at
  // playing would clear D4's budget with the first frame after every carry.
  it("play, playing and pause pass through, and playing reports nothing more", () => {
    const { video, reports } = setup();
    video.fire("play");
    video.currentTime = 7;
    video.fire("playing");
    video.currentTime = 70;
    video.fire("playing");
    video.fire("seeking");
    video.fire("pause");
    expect(reports()).toEqual([{ kind: "ready" }, { kind: "play" }, { kind: "playing" }, { kind: "playing" }, { kind: "pause" }]);
  });

  // D10: a second end would restart the banner's countdown. pause and play don't start a new end.
  it("one end is reported once; playing or seeking arms the next", () => {
    const { video, reports } = setup();
    video.fire("ended");
    video.fire("ended");
    video.fire("pause");
    video.fire("play");
    video.fire("ended");
    expect(ofKind(reports(), "ended")).toBe(1);
    const ends = (["seeking", "playing"] as const).map((type) => {
      const again = setup();
      again.video.fire("ended");
      again.video.fire(type);
      again.video.fire("ended");
      return [type, ofKind(again.reports(), "ended")];
    });
    expect(ends).toEqual([["seeking", 2], ["playing", 2]]);
  });

  // The element gives a code, never the HTTP status, so the reducer sends this through its refusal
  // rule, and the new session's answer tells the causes apart. Until the element has moved, by
  // playing on or by a seek, it reads 0 after setting src, so where the carry began is the answer.
  it("the first element error is reported as nativeError at where playback stood", () => {
    const started = setup();
    failWith(started.video, 2);
    failWith(started.video, 3);
    expect(errorsIn(started.reports())).toEqual([nativeError(0)]);
    const carriedThen = (move: (video: FakeNativeVideo) => void): readonly PlayerReport[] => {
      const { video, reports } = setup({ resume: "carry", carry: PLAYING_CARRY });
      move(video);
      failWith(video, 2);
      return errorsIn(reports());
    };
    const seekToStart = (video: FakeNativeVideo): void => {
      video.fire("loadedmetadata");
      video.currentTime = 0;
      video.fire("seeking");
    };
    const playOn = (video: FakeNativeVideo): void => {
      video.fire("loadedmetadata");
      video.currentTime = 61;
    };
    expect([carriedThen(() => undefined), carriedThen(seekToStart), carriedThen(playOn)])
      .toEqual([[nativeError(42)], [nativeError(0)], [nativeError(61)]]);
  });

  // Code 1 is MEDIA_ERR_ABORTED: the load was stopped, which is no failure.
  it("an aborted load, or an error event without a MediaError, reports nothing", () => {
    const { video, reports } = setup();
    video.fire("error");
    failWith(video, 1);
    expect(errorsIn(reports())).toEqual([]);
    failWith(video, 4);
    expect(errorsIn(reports())).toEqual([nativeError(0)]);
  });

  // Removing src alone leaves the old source loading in a browser: the load() after it lets it go,
  // and resets the element, so a carry read after it would say { 0, paused, 1 }.
  it("cleanup runs once. It keeps where the element stood, takes the source away and lets go of the element", () => {
    const { video, link, cleanup } = setup();
    video.fire("play");
    Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.5 });
    cleanup();
    const carry = link.carry;
    expect(carry).toEqual({ time: 61, paused: false, rate: 1.5 });
    expect({ listening: video.listening(), src: video.getAttribute("src"), loads: video.loadedWith, media: link.media })
      .toEqual({ listening: [], src: null, loads: [null], media: null });
    expect([video.currentTime, video.paused, video.playbackRate]).toEqual([0, true, 1]);
    cleanup();
    expect(link.carry).toBe(carry);
    expect(video.loadedWith).toEqual([null]);
  });

  // Until the element has moved, by playing on or by a seek, it reads 0 after setting src. Safari
  // queues the play event of a playing carry's play() at once, so the instance has loaded before
  // the metadata comes, and a cleanup then, once a renewal's playlist has failed say, must still
  // carry on from the carry's time, as hls-controller.test.ts holds for hls.js.
  it("cleanup before the element has moved carries the carry's time", () => {
    const { video, link, cleanup } = setup({ resume: "carry", carry: PLAYING_CARRY });
    video.fire("play");
    cleanup();
    expect(link.carry).toEqual({ time: 42, paused: false, rate: 1.5 });
  });

  // An instance that has reported still writes the carry once it has loaded: the one new session
  // D4 allows after an error, and Try again after a second one, carry on from where the learner was
  // (D6), as hls-controller.test.ts holds for hls.js (4.2.12c's review, M1). The cases: start mode,
  // whose start cleared the carry, and a carry that played on past where it began.
  it("cleanup after an element error still writes the carry from the element", () => {
    const written = [setup(), setup({ resume: "carry", carry: PLAYING_CARRY })].map(({ video, link, cleanup }) => {
      video.fire("play");
      video.fire("loadedmetadata");
      Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
      failWith(video, 2);
      cleanup();
      return link.carry;
    });
    expect(written).toEqual([{ time: 61, paused: false, rate: 1.25 }, { time: 61, paused: false, rate: 1.25 }]);
  });

  // After a seek the element is right, even at 0: a learner who goes back to the start must not be
  // sent back to where the carry began, as hls-controller.test.ts holds for hls.js.
  it("after a seek, the carry comes from the element even at 0", () => {
    const { video, link, cleanup } = setup({ resume: "carry", carry: PLAYING_CARRY });
    video.fire("loadedmetadata");
    video.fire("seeking"); // the carry's own seek to 42
    video.currentTime = 0; // the learner goes back to the start
    video.fire("seeking");
    cleanup();
    expect(link.carry).toEqual({ time: 0, paused: false, rate: 1.5 });
  });

  // D6: React's Strict Mode mounts twice in dev, and the first instance is gone before anything
  // loads. A playing carry has called play() by then, but the element's play event comes later.
  it("a cleanup before anything loaded leaves the carry alone", () => {
    const left = [PAUSED_CARRY, PLAYING_CARRY].map((carry) => {
      const { video, link, cleanup } = setup({ resume: "carry", carry });
      Object.assign(video, { currentTime: 3, paused: false });
      cleanup();
      return { kept: link.carry === carry, src: video.getAttribute("src"), loads: video.loadedWith };
    });
    expect(left).toEqual([{ kept: true, src: null, loads: [null] }, { kept: true, src: null, loads: [null] }]);
  });

  // An instance that is gone must not reach the next one's container, and a fault in a listener,
  // in the container or in the element must not reach the browser's event dispatch or stop the
  // controller, as hls-controller.test.ts holds for hls.js.
  it("nothing is reported after cleanup, and nothing that throws stops the controller", async () => {
    const refusedLate = setup({ resume: "carry", carry: PLAYING_CARRY, play: "reject" });
    refusedLate.cleanup();
    await settle();
    expect(refusedLate.reports()).toEqual([{ kind: "ready" }]);

    const heard: PlayerReport[] = [];
    const brokenReport = setup({
      report: (sent) => {
        if (sent.kind === "ready") throw new Error("the container broke");
        heard.push(sent);
      },
    });
    expect(brokenReport.cleanup).toBeInstanceOf(Function);
    brokenReport.video.fire("play");
    expect(heard).toEqual([{ kind: "play" }]);

    const brokenTime = setup();
    Object.defineProperty(brokenTime.video, "currentTime", {
      configurable: true,
      get: (): number => {
        throw new Error("the element broke");
      },
      set: () => undefined,
    });
    expect(() => brokenTime.video.fire("timeupdate")).not.toThrow();
    brokenTime.video.fire("pause");
    expect(brokenTime.reports()).toEqual([{ kind: "ready" }, { kind: "pause" }]);

    const started: Array<ReturnType<typeof setup>> = [];
    expect(() => started.push(setup({ resume: "carry", carry: PLAYING_CARRY, play: "throw" }))).not.toThrow();
    const [brokenPlay] = started;
    expect(brokenPlay.video.plays).toBe(1);
    expect(brokenPlay.cleanup).toBeInstanceOf(Function);
    expect(brokenPlay.reports()).toEqual([{ kind: "ready" }]);
    expect(sorted(brokenPlay.video.listening())).toEqual(sorted(NATIVE_EVENTS));
  });

  // attach-hls.ts's rule and its fixed message: nothing past it may touch the element. The
  // element's own refusal goes on as it is, and the error boundary takes over (D9).
  it("a missing or blank source is refused, and a source the element won't take leaves nothing behind", () => {
    const refused = [undefined, "", "  "].map((src) => {
      const video = new FakeNativeVideo();
      const link: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
      const playback = { src, resume: "start" } as unknown as Playback;
      const start = (): unknown => startNativeController({ media: video.element, playback, link });
      expect(start).toThrow(TypeError);
      expect(start).toThrow("src must be the playlist's URL");
      return { written: video.written, src: video.getAttribute("src"), listening: video.listening(), media: link.media };
    });
    expect(refused).toEqual([undefined, "", "  "].map(() => ({ written: [], src: null, listening: [], media: null })));

    const unwilling = new FakeNativeVideo({ refuseSrc: true });
    const link: PlayerLink = { carry: null, media: null, report: () => undefined, renewalDue: () => false };
    const start = (): unknown => startNativeController({
      media: unwilling.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link,
    });
    expect(start).toThrow("the element refused the source");
    expect({ listening: unwilling.listening(), media: link.media }).toEqual({ listening: [], media: null });
  });

  // 4.2.12's review, S1: the reducer drops a report that names any playback but the current one,
  // so each must name the very object the controller was started with (task 4.2.12a). Every way
  // this controller reports is here: the element's events, a refused play() and a paused carry.
  it("every report names the very playback object the controller was started with", async () => {
    type Controller = ReturnType<typeof setup>;
    const runs: ReadonlyArray<readonly [NativeSettings, (controller: Controller) => void]> = [
      [{}, ({ video }) => {
        video.fire("play");
        video.fire("playing");
        playOnTo(video, 30);
        video.fire("pause");
        video.fire("ended");
        failWith(video, 2);
      }],
      [{ resume: "carry", carry: PLAYING_CARRY, play: "reject" }, () => undefined],
      [{ resume: "carry", carry: PAUSED_CARRY }, () => undefined],
    ];
    const started = runs.map(([settings, act]) => {
      const controller = setup(settings);
      act(controller);
      return controller;
    });
    await settle();
    expect(started.map(({ reports }) => reports().map(({ kind }) => kind))).toEqual([
      ["ready", "play", "playing", "buffered", "pause", "ended", "nativeError"],
      ["ready", "pause"],
      ["ready", "pause"],
    ]);
    started.forEach(({ named, playback }) => named.forEach(([, from]) => expect(from).toBe(playback)));
  });

  // Task 4.3: 30 s is hls.js's own forward buffer, so a fault Safari fetches ahead comes back before
  // it. A carry's own seek, and the learner's, fire timeupdate while seeking, which is no progress.
  it("progress is reported once, 30 s past where the instance began, and never during a seek", () => {
    const started = setup();
    playOnTo(started.video, 29.9);
    expect(progressIn(started.reports())).toEqual([]);
    playOnTo(started.video, 30);
    playOnTo(started.video, 45);
    expect(progressIn(started.reports())).toEqual([{ kind: "buffered", start: 30 }]);

    const carried = setup({ resume: "carry", carry: PLAYING_CARRY });
    carried.video.fire("loadedmetadata");
    playOnTo(carried.video, 71.9);
    expect(progressIn(carried.reports())).toEqual([]);
    playOnTo(carried.video, 72);
    expect(progressIn(carried.reports())).toEqual([{ kind: "buffered", start: 72 }]);

    const seeking = setup();
    seeking.video.seeking = true;
    playOnTo(seeking.video, 80);
    expect(progressIn(seeking.reports())).toEqual([]);
    seeking.video.seeking = false;
    playOnTo(seeking.video, 80);
    expect(progressIn(seeking.reports())).toEqual([{ kind: "buffered", start: 80 }]);
  });
});
