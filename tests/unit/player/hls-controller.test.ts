// The hls.js controller (plan task 4.2.7, decisions D3, D6 and D10): when one hls.js instance loads,
// where it carries on from, how it recovers, what it reports and how it cleans up. Jest runs in
// node, with no DOM, so hls.js is attach-hls.test.ts's fake, made to reset the element where
// hls.js's detachMedia does, and the element is a stand-in with listeners, the three fields the
// controller reads and a play() promise. Event data is typed from hls.js's own declarations, so
// npx tsc --noEmit -p . fails on a field hls.js doesn't have; Jest only transpiles.
// Task 4.2.12c split the file under the 800-line cap: the stand-ins and builders moved to
// fixtures/hls-controller-fixtures.ts, and the halts on a non-fatal refusal (task 4.2.7a) and the
// hlsErrorAction describe to hls-controller-errors.test.ts, each under its describe's own name, so
// every test keeps its full name.
import { hlsOptions } from "@/lib/player/hls-options";
import { startHlsController, type Playback, type PlayerLink, type PlayerReport } from "@/lib/player/hls-controller";
import { PLAYLIST_SRC, destroys, fakeHls } from "./fixtures/fake-hls";
import {
  FakeVideo, MEDIA_EVENTS, NO_RENDITION_LEFT, PARSED, PAUSED_CARRY, PLAYING_CARRY, SWITCHING, attempt, breakingStartLoad, buffered,
  emitHls, end, errorReports, keyError, loads, manifestError, mediaError, ofKind, recoveries, segmentError, segmentTimeout, settle,
  setup, type Emitted, type HlsEvent, type Settings,
} from "./fixtures/hls-controller-fixtures";

/** Runs a controller's cleanup, failing on an assertion when there is none. */
function stop(cleanup: (() => void) | undefined): void {
  expect(cleanup).toBeInstanceOf(Function);
  cleanup?.();
}

describe("startHlsController", () => {
  it("starts nothing before the manifest is parsed", () => {
    const started = (["start", "carry"] as const).map((resume) => {
      const { steps, video } = setup({ resume, carry: PLAYING_CARRY });
      return { resume, last: steps.at(-1)?.[0], loads: loads(steps), plays: video.plays, rate: video.playbackRate };
    });
    expect(started).toEqual([
      { resume: "start", last: "attachMedia", loads: [], plays: 0, rate: 1 },
      { resume: "carry", last: "attachMedia", loads: [], plays: 0, rate: 1 },
    ]);
  });

  it("start mode: loads from 0 on the first play after the manifest", () => {
    const { steps, video, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([]);
    video.fire("play");
    expect(loads(steps)).toEqual([["startLoad", 0]]);
    video.fire("pause");
    video.fire("play");
    expect(loads(steps)).toEqual([["startLoad", 0]]);
  });

  it("start mode: a play before the manifest loads from 0 once it is parsed", () => {
    const { steps, video, fire } = setup();
    video.fire("play");
    expect(loads(steps)).toEqual([]);
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([["startLoad", 0]]);
  });

  // The link holds a carry here, which start mode must not use: it is for a new version (D6).
  it("start mode: never plays by itself", () => {
    const { steps, video, fire } = setup({ resume: "start", carry: PLAYING_CARRY });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    fire("FRAG_BUFFERED", buffered(0));
    fire("MEDIA_ENDED", end(false));
    expect(loads(steps)).toEqual([["startLoad", 0]]);
    expect(video.plays).toBe(0);
    expect(video.playbackRate).toBe(1);
  });

  it("carry mode: loads from the carried time, restores the speed and plays when it was playing", () => {
    const { steps, video, fire } = setup({ resume: "carry", carry: PLAYING_CARRY });
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([["startLoad", 42]]);
    expect(video.playbackRate).toBe(1.5);
    expect(video.plays).toBe(1);
    expect(video.paused).toBe(false);
  });

  it("carry mode: stays paused when the carry was paused", () => {
    const { steps, video, fire } = setup({ resume: "carry", carry: PAUSED_CARRY });
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([["startLoad", 42]]);
    expect(video.playbackRate).toBe(2);
    expect(video.plays).toBe(0);
    expect(video.paused).toBe(true);
  });

  it("carry mode: a refused play() is reported as pause", async () => {
    const { video, reports, fire } = setup({ resume: "carry", carry: PLAYING_CARRY, play: "reject" });
    fire("MANIFEST_PARSED", PARSED);
    expect(video.plays).toBe(1);
    await settle();
    expect(reports).toEqual([{ kind: "ready" }, { kind: "pause" }]);
  });

  // A recovery reloads the element, which rejects a pending play() with AbortError, and then plays
  // again; a pause() before playback starts does the same and fires its own pause. Neither means
  // the learner's browser refused to play.
  it("carry mode: a play() aborted by the element is not reported as pause", async () => {
    const { video, reports, fire } = setup({ resume: "carry", carry: PLAYING_CARRY, play: "abort" });
    fire("MANIFEST_PARSED", PARSED);
    expect(video.plays).toBe(1);
    await settle();
    expect(reports).toEqual([{ kind: "ready" }]);
  });

  // 4.2.12a's review, S1: the reducer counts only the current instance's reports, so a pause the
  // replaced instance sent after the next playback was committed never counted. hls.js's detach also
  // drops a pause event still queued: it reloads the element, and the load algorithm removes the
  // element's pending events (buffer-controller.ts:605-609). Either way the carry says paused.
  it("carry mode: a paused carry is reported as pause after ready, unless the element plays by then", () => {
    const paused = setup({ resume: "carry", carry: PAUSED_CARRY });
    paused.fire("MANIFEST_PARSED", PARSED);
    // The learner pressed play while the manifest loaded: the element plays, and its play was reported.
    const played = setup({ resume: "carry", carry: PAUSED_CARRY });
    Object.assign(played.video, { paused: false });
    played.video.fire("play");
    played.fire("MANIFEST_PARSED", PARSED);
    expect([paused.reports, played.reports]).toEqual([[{ kind: "ready" }, { kind: "pause" }], [{ kind: "play" }, { kind: "ready" }]]);
  });

  // A renewal asked for before any instance loaded leaves nothing to carry (D6's Strict Mode rule).
  it("carry mode without a carry waits for a play from 0, as start mode does", () => {
    const { steps, video, fire } = setup({ resume: "carry", carry: null });
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([]);
    expect(video.plays).toBe(0);
    video.fire("play");
    expect(loads(steps)).toEqual([["startLoad", 0]]);
  });

  // Starts are rarely whole numbers (6.006 at 29.97 fps), and D4's same-place rule compares them to 1 s.
  it("reports ready on MANIFEST_PARSED and buffered with each fragment's start", () => {
    const { reports, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    fire("FRAG_BUFFERED", buffered(0));
    fire("FRAG_BUFFERED", buffered(6.006));
    expect(reports).toEqual([{ kind: "ready" }, { kind: "buffered", start: 0 }, { kind: "buffered", start: 6.006 }]);
  });

  // The container sets link.report on each render (4.2.14), so a report kept from the start
  // would reach a closure from that first render.
  it("sends each report to the report the link holds at that moment", () => {
    const first: PlayerReport[] = [];
    const later: PlayerReport[] = [];
    const { link, fire } = setup({ report: (sent) => { first.push(sent); } });
    fire("MANIFEST_PARSED", PARSED);
    link.report = (sent) => { later.push(sent); };
    fire("FRAG_BUFFERED", buffered(0));
    expect(first).toEqual([{ kind: "ready" }]);
    expect(later).toEqual([{ kind: "buffered", start: 0 }]);
  });

  // 4.2.12's review, S1: React runs a replaced instance's cleanup only once it has committed the
  // next playback, so the container still hears that instance until then. Each report names the
  // playback its instance was started with, the very object, so the reducer can drop the replaced
  // one's (task 4.2.12a). Every way the controller reports is here: hls.js's events, the element's,
  // a refused play(), a paused carry, a fatal error, a halt, and hls.js unsupported.
  it("every report names the playback it is about: the very object the controller started with", async () => {
    type Controller = ReturnType<typeof setup>;
    const runs: ReadonlyArray<readonly [Settings, (controller: Controller) => void]> = [
      [{}, ({ video, fire }) => {
        fire("MANIFEST_PARSED", PARSED);
        video.fire("play");
        video.fire("playing");
        fire("FRAG_BUFFERED", buffered(0));
        fire("MEDIA_ENDED", end(false));
        video.fire("pause");
        fire("ERROR", segmentError(403, 12));
      }],
      [{}, ({ fire }) => fire("ERROR", manifestError(500))],
      [{ renewalDue: () => true }, ({ video, fire }) => {
        fire("MANIFEST_PARSED", PARSED);
        video.fire("play");
        fire("ERROR", attempt(segmentError(0, 42), NO_RENDITION_LEFT));
      }],
      [{ resume: "carry", carry: PLAYING_CARRY, play: "reject" }, ({ fire }) => fire("MANIFEST_PARSED", PARSED)],
      [{ resume: "carry", carry: PAUSED_CARRY }, ({ fire }) => fire("MANIFEST_PARSED", PARSED)],
      [{ supported: false }, () => undefined],
    ];
    const started = runs.map(([settings, act]) => {
      const named: Array<readonly [sent: PlayerReport, from: Playback]> = [];
      const controller = setup({ ...settings, report: (sent, from) => { named.push([sent, from]); } });
      act(controller);
      return { named, playback: controller.playback };
    });
    await settle();
    // Run by run, in order, so a way of reporting that went quiet shows even where another run sends its kind.
    expect(started.map(({ named }) => named.map(([sent]) => sent.kind))).toEqual([
      ["ready", "play", "playing", "buffered", "ended", "pause", "refused"],
      ["failed"],
      ["ready", "play", "failed"],
      ["ready", "pause"],
      ["ready", "pause"],
      ["unsupported"],
    ]);
    started.forEach(({ named, playback }) => named.forEach(([, from]) => expect(from).toBe(playback)));
  });

  it.each<[string, unknown]>([
    ["no data", undefined],
    ["no fragment", { id: "main" }],
    ["a null fragment", { id: "main", frag: null }],
    ["a start that isn't a number", { id: "main", frag: { start: "6" } }],
    ["a start that isn't finite", { id: "main", frag: { start: Number.NaN } }],
    ["an infinite start", { id: "main", frag: { start: Number.POSITIVE_INFINITY } }],
    // An audio rendition's fragment can buffer where the video's is refused, so it proves nothing
    // about D4's refused place (buffer-controller.ts:1219 sends the playlist type as id).
    ["an alternate audio fragment", { id: "audio", frag: { start: 6, duration: 6 } }],
  ])("reports nothing for a FRAG_BUFFERED with %s", (_label, data) => {
    const { reports, fire } = setup();
    fire("FRAG_BUFFERED", data);
    fire("FRAG_BUFFERED", buffered(12));
    expect(reports).toEqual([{ kind: "buffered", start: 12 }]);
  });

  // fact 12: the stall at the very end and then the browser's own ended give two MEDIA_ENDED for
  // one end (gap-controller.ts:328-341, then 132-140). pause and play don't start a new end.
  it("reports ended once per end: a second MEDIA_ENDED before the next playing or seeking is ignored", () => {
    const { reports, video, fire } = setup();
    fire("MEDIA_ENDED", end(true));
    // A stalled end is an end: the browser may send no ended of its own (fact 12).
    expect(ofKind(reports, "ended")).toBe(1);
    fire("MEDIA_ENDED", end(false));
    video.fire("pause");
    video.fire("play");
    fire("MEDIA_ENDED", end(false));
    expect(ofKind(reports, "ended")).toBe(1);
  });

  it("reports a new end after seeking or playing again", () => {
    const ends = (["seeking", "playing"] as const).map((type) => {
      const { reports, video, fire } = setup();
      fire("MEDIA_ENDED", end(false));
      video.fire(type);
      fire("MEDIA_ENDED", end(false));
      return [type, ofKind(reports, "ended")];
    });
    expect(ends).toEqual([["seeking", 2], ["playing", 2]]);
  });

  it("reports play, playing and pause from the element", () => {
    const { reports, video } = setup();
    video.fire("play");
    video.fire("playing");
    video.fire("pause");
    video.fire("seeking");
    expect(reports).toEqual([{ kind: "play" }, { kind: "playing" }, { kind: "pause" }]);
  });

  // Each first error is followed by itself again, a refusal elsewhere and a fatal media error.
  it("reports the first fatal refusal or failure once, with the fragment's start, and ignores later errors", () => {
    const firsts: ReadonlyArray<readonly [Emitted, PlayerReport]> = [
      [segmentError(403, 12), { kind: "refused", status: 403, at: 12 }],
      [keyError(401, 18), { kind: "refused", status: 401, at: 18 }],
      [manifestError(500), { kind: "failed", status: 500, at: null }],
      [segmentTimeout(24), { kind: "failed", status: null, at: 24 }],
    ];
    const seen = firsts.map(([first]) => {
      const { steps, reports, fire } = setup();
      [first, first, segmentError(429, 30), mediaError(36)].forEach((data) => fire("ERROR", data));
      return { reports, recoveries: recoveries(steps) };
    });
    expect(seen).toEqual(firsts.map(([, report]) => ({ reports: [report], recoveries: 0 })));
  });

  // hls.js gives each non-fatal error its errorAction before the player hears (error-controller.ts:
  // 138-196); while that names a rendition to switch to, the switch may heal it. The fatal error at
  // the end shows the controller was listening all along.
  it("ignores non-fatal errors while hls.js can still switch rendition", () => {
    const { steps, reports, fire } = setup();
    fire("ERROR", attempt(segmentError(403, 12), SWITCHING));
    fire("ERROR", attempt(keyError(401, 12), SWITCHING));
    fire("ERROR", attempt(mediaError(12), SWITCHING));
    expect(reports).toEqual([]);
    expect(steps.filter(([step]) => step === "recoverMediaError" || step === "stopLoad")).toEqual([]);
    fire("ERROR", segmentError(403, 12));
    expect(reports).toEqual([{ kind: "refused", status: 403, at: 12 }]);
  });

  // fact 11: hls.js's own error handler has already called stopLoad, so recoverMediaError won't
  // load again by itself (hls.ts:354-356, 616-618, 699-715). The fake resets the element in
  // recoverMediaError, so a time read after it would be 0.
  it("recovers a fatal media error once: reads the time, calls recoverMediaError, then startLoad(time)", () => {
    const { steps, reports, video, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    video.currentTime = 37.5;
    const before = steps.length;
    fire("ERROR", mediaError(36));
    expect(steps.slice(before)).toEqual([["recoverMediaError"], ["startLoad", 37.5]]);
    expect(ofKind(reports, "failed")).toBe(0);
  });

  // The fake resets the element in recoverMediaError, as the browser does: paused, at speed 1. A
  // recovery left paused says so, as a carry does, since that reload drops a queued pause event too.
  it("restores speed and play state after recovery", () => {
    const after = ([[false, 2], [true, 0.75]] as const).map(([paused, rate]) => {
      const { video, reports, fire } = setup();
      fire("MANIFEST_PARSED", PARSED);
      video.fire("play");
      Object.assign(video, { currentTime: 37.5, paused, playbackRate: rate });
      fire("ERROR", mediaError(36));
      return { paused: video.paused, rate: video.playbackRate, plays: video.plays, pauses: ofKind(reports, "pause") };
    });
    expect(after).toEqual([{ paused: false, rate: 2, plays: 1, pauses: 0 }, { paused: true, rate: 0.75, plays: 0, pauses: 1 }]);
  });

  it("reports failed after a second fatal media error", () => {
    const { steps, reports, video, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    fire("ERROR", mediaError(36));
    fire("ERROR", mediaError(40));
    expect(recoveries(steps)).toBe(1);
    expect(reports.at(-1)).toEqual({ kind: "failed", status: null, at: 40 });
  });

  // D3 counts recoveries for media errors only: links that expire after a recovery still ask
  // for D4's one new session.
  it("reports a refusal after a recovered media error as a refusal", () => {
    const { steps, reports, video, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    fire("ERROR", mediaError(36));
    fire("ERROR", segmentError(403, 48));
    expect(recoveries(steps)).toBe(1);
    expect(reports.at(-1)).toEqual({ kind: "refused", status: 403, at: 48 });
  });

  // hls.js moves the element to where it loaded from only once the first fragment has buffered
  // (stream-controller.ts:998-1000, 1134-1180). Until then the element reads 0, since attaching
  // reloads it (buffer-controller.ts:361-368), so its time says nothing about where playback is.
  it("a fatal media error before the first fragment buffers recovers at the loaded-from time", () => {
    const { steps, video, fire } = setup({ resume: "carry", carry: PAUSED_CARRY });
    fire("MANIFEST_PARSED", PARSED);
    expect(video.currentTime).toBe(0);
    fire("ERROR", mediaError(42));
    expect(loads(steps)).toEqual([["startLoad", 42], ["startLoad", 42]]);
  });

  // hls.js raises manifestIncompatibleCodecsError as a fatal media error before MANIFEST_PARSED and
  // builds no levels (level-controller.ts:230-259), so a recovery's startLoad would load nothing
  // and the learner would wait forever with nothing shown. In start mode a recovery before play
  // would also load before the learner asked (D6). Recovering needs an instance that has loaded.
  it("reports failed for a fatal media error before anything loads", () => {
    const codecs: Emitted = {
      type: "mediaError", details: "manifestIncompatibleCodecsError", fatal: true,
      error: new Error("no level with compatible codecs found in manifest"),
    };
    const cases = [["start", false], ["carry", false], ["start", true]] as const;
    const seen = cases.map(([resume, parsed]) => {
      const { steps, reports, fire } = setup({ resume, carry: PLAYING_CARRY });
      if (parsed) fire("MANIFEST_PARSED", PARSED);
      fire("ERROR", codecs);
      return { failed: reports.filter((report) => report.kind === "failed"), recoveries: recoveries(steps), loads: loads(steps) };
    });
    expect(seen).toEqual(cases.map(() => ({ failed: [{ kind: "failed", status: null, at: null }], recoveries: 0, loads: [] })));
  });

  // A report ends this instance's part: what comes next is the container's call, with a new
  // request. hls.js has stopped loading by then, and stopLoad zeroed every rendition's error counts
  // (level-controller.ts:82-92), so a reported instance that loaded again would retry the refused
  // links from scratch, with every error from that run ignored. hls.js 1.7.4 raises no fatal error
  // between the manifest and the first play in start mode, since nothing past the master playlist
  // loads, but the controller doesn't lean on that (security review F2c, note 1).
  it("a fatal error reported before the first play leaves the instance unloaded: play then starts nothing", () => {
    const firsts: readonly Emitted[] = [segmentError(403, 12), keyError(401, 18), segmentTimeout(24), mediaError(36)];
    const seen = firsts.map((first) => {
      const { steps, reports, video, fire } = setup();
      fire("MANIFEST_PARSED", PARSED);
      fire("ERROR", first);
      video.fire("play");
      return { loads: loads(steps), errors: errorReports(reports).length };
    });
    expect(seen).toEqual(firsts.map(() => ({ loads: [], errors: 1 })));
  });

  it("reports unsupported and attaches nothing where hls.js is unsupported", () => {
    const { steps, reports, video, link, cleanup } = setup({ supported: false });
    expect(reports).toEqual([{ kind: "unsupported" }]);
    expect(steps).toEqual([["isSupported"]]);
    expect(video.listening()).toEqual([]);
    expect(link.media).toBeNull();
    expect(cleanup).toBeUndefined();
  });

  it("sets link.media at start", () => {
    const { video, link } = setup();
    expect(link.media).toBe(video.element);
  });

  // attachHls destroys hls.js and passes the error on, and the error boundary takes over (D9).
  // Nothing of this instance may stay on the element or the link to report or be focused.
  it("an attach that throws leaves no element listener, no link.media and no hls.js behind", () => {
    const fake = fakeHls({ failOn: "attachMedia" });
    const video = new FakeVideo();
    const link: PlayerLink = { carry: PAUSED_CARRY, media: null, report: () => undefined, renewalDue: () => false };
    const start = (): unknown => startHlsController({
      Hls: fake.Hls, media: video.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link,
    });
    expect(start).toThrow("attachMedia failed");
    expect(video.listening()).toEqual([]);
    expect(link).toEqual({ carry: PAUSED_CARRY, media: null, report: expect.any(Function), renewalDue: expect.any(Function) });
    expect(destroys(fake.steps)).toBe(1);
  });

  // The fake resets the element in destroy(), so a carry read after it would be { 0, paused, 1 }.
  // A carry instance that loaded writes its carry too: renewals come about every 9 minutes, and
  // each must carry on from where the last one stood, not from where the first one did (D6).
  it("cleanup writes the carry from the element before it destroys hls.js", () => {
    const written = (["start", "carry"] as const).map((resume) => {
      const { steps, video, link, cleanup, fire } = setup({ resume, carry: PAUSED_CARRY });
      fire("MANIFEST_PARSED", PARSED);
      video.fire("play");
      Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
      stop(cleanup);
      return { resume, carry: link.carry, destroys: destroys(steps), time: video.currentTime };
    });
    expect(written).toEqual((["start", "carry"] as const).map((resume) => (
      { resume, carry: { time: 61, paused: false, rate: 1.25 }, destroys: 1, time: 0 }
    )));
  });

  it("cleanup runs once however often it is called", () => {
    const { steps, video, link, cleanup, fire } = setup();
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
    stop(cleanup);
    stop(cleanup);
    expect(link.carry).toEqual({ time: 61, paused: false, rate: 1.25 });
    expect(destroys(steps)).toBe(1);
  });

  // Until the first fragment buffers, the element reads 0 (see the recovery case above). A cleanup
  // then must still carry on from where it loaded: from the carry, or from where the element stood
  // before a recovery reloaded it.
  it("cleanup before the first fragment buffers carries the loaded-from time", () => {
    const carried = setup({ resume: "carry", carry: PLAYING_CARRY });
    carried.fire("MANIFEST_PARSED", PARSED);
    const recovered = setup();
    recovered.fire("MANIFEST_PARSED", PARSED);
    recovered.video.fire("play");
    Object.assign(recovered.video, { currentTime: 37.5, paused: false }); // the learner seeks to 37.5
    recovered.video.fire("seeking");
    recovered.fire("ERROR", mediaError(36));
    const after = [carried, recovered].map(({ video, link, cleanup }) => {
      const before = video.currentTime;
      stop(cleanup);
      return { before, carry: link.carry };
    });
    expect(after).toEqual([
      { before: 0, carry: { time: 42, paused: false, rate: 1.5 } },
      { before: 0, carry: { time: 37.5, paused: false, rate: 1 } },
    ]);
  });

  // An instance that has reported still writes the carry once it has loaded: Try again after a
  // second refusal, and the one new session D4 allows after a refusal, carry on from where the
  // learner was (D6). The cases: a fatal refusal, a fatal failure, and a halt on a non-fatal
  // refusal with no rendition left (4.2.12c's review, M1).
  it("cleanup after a refusal, a failure or a halt still writes the carry from the element", () => {
    const errors: readonly Emitted[] = [segmentError(403, 60), segmentTimeout(60), attempt(segmentError(403, 60), NO_RENDITION_LEFT)];
    const written = errors.map((error) => {
      const { video, link, cleanup, fire } = setup();
      fire("MANIFEST_PARSED", PARSED);
      video.fire("play");
      Object.assign(video, { currentTime: 61, paused: false, playbackRate: 1.25 });
      fire("ERROR", error);
      stop(cleanup);
      return link.carry;
    });
    expect(written).toEqual(errors.map(() => ({ time: 61, paused: false, rate: 1.25 })));
  });

  // After a seek the element is right, even at 0: a learner who goes back to the start must not be
  // sent back to where the instance loaded from.
  it("after a seek, the carry comes from the element even at 0", () => {
    const { video, link, cleanup, fire } = setup({ resume: "carry", carry: PLAYING_CARRY });
    fire("MANIFEST_PARSED", PARSED);
    fire("FRAG_BUFFERED", buffered(42));
    video.currentTime = 42; // hls.js's own seek to where it loaded from
    video.fire("seeking");
    video.currentTime = 0; // the learner goes back to the start
    video.fire("seeking");
    stop(cleanup);
    expect(link.carry).toEqual({ time: 0, paused: false, rate: 1.5 });
  });

  // D6: React's Strict Mode mounts twice in dev, and the first instance is gone before its manifest
  // arrives. A carry instance loads as soon as its manifest is parsed, so before it is the one case.
  it("cleanup before any startLoad leaves the earlier carry alone", () => {
    const { steps, video, link, cleanup } = setup({ resume: "carry", carry: PAUSED_CARRY });
    Object.assign(video, { currentTime: 3, paused: false });
    stop(cleanup);
    expect(link.carry).toBe(PAUSED_CARRY);
    expect(destroys(steps)).toBe(1);
  });

  // D6: an instance that never loaded leaves the carry alone even once it has reported, so a
  // renewal whose master playlist is refused hands the earlier carry on (4.2.12c's review, M2).
  it("an instance that reported before it loaded leaves the earlier carry alone", () => {
    const { video, link, cleanup, fire } = setup({ resume: "carry", carry: PLAYING_CARRY });
    fire("ERROR", manifestError(403));
    Object.assign(video, { currentTime: 3, paused: false });
    stop(cleanup);
    expect(link.carry).toBe(PLAYING_CARRY);
  });

  // A start instance plays a new version from 0 and waits for play (D6, P5). If it is refused or
  // fails before it loads, the carry instance that follows must not take the old version's place
  // and play state, so the start instance clears the carry when it starts. The cases: before the
  // manifest, with a play before it, and parsed but never played.
  it("start mode clears an earlier version's carry when it starts", () => {
    const cases = [null, "play", "MANIFEST_PARSED"] as const;
    const left = cases.map((event) => {
      const { video, link, cleanup, fire } = setup({ resume: "start", carry: PLAYING_CARRY });
      const atStart = link.carry;
      if (event === "play") video.fire(event);
      if (event === "MANIFEST_PARSED") fire(event, PARSED);
      Object.assign(video, { currentTime: 3, paused: false });
      stop(cleanup);
      return { atStart, carry: link.carry };
    });
    expect(left).toEqual(cases.map(() => ({ atStart: null, carry: null })));
  });

  it("cleanup clears link.media and removes the element's listeners", () => {
    const { video, link, reports, cleanup } = setup();
    expect(video.listening()).not.toEqual([]);
    stop(cleanup);
    expect(link.media).toBeNull();
    expect(video.listening()).toEqual([]);
    MEDIA_EVENTS.forEach((type) => video.fire(type));
    expect(reports).toEqual([]);
  });

  // A play() can settle after cleanup, refused here. That instance is gone by then, and its pause
  // must not reach the next one's container.
  it("reports nothing once cleaned up, even a play() refused after it", async () => {
    const { reports, cleanup, fire } = setup({ resume: "carry", carry: PLAYING_CARRY, play: "reject" });
    fire("MANIFEST_PARSED", PARSED);
    stop(cleanup);
    await settle();
    expect(reports).toEqual([{ kind: "ready" }]);
  });

  // In hls.js a throwing listener stops that event's later listeners and raises an internal error
  // (hls.ts:426-449). The fake passes the throw on to emit, so fire would throw here.
  it("a report that throws does not break hls.js's event handling", async () => {
    const report = jest.fn((_report: PlayerReport): void => {
      throw new Error("the container broke");
    });
    const { steps, video, fire } = setup({ resume: "carry", carry: PLAYING_CARRY, play: "reject", report });
    expect(() => fire("MANIFEST_PARSED", PARSED)).not.toThrow();
    expect(loads(steps)).toEqual([["startLoad", 42]]);
    expect(video.playbackRate).toBe(1.5);
    expect(() => fire("FRAG_BUFFERED", buffered(42))).not.toThrow();
    expect(() => fire("MEDIA_ENDED", end(false))).not.toThrow();
    expect(() => fire("ERROR", segmentError(403, 48))).not.toThrow();
    MEDIA_EVENTS.forEach((type) => expect(() => video.fire(type)).not.toThrow());
    await settle();
    const sent = report.mock.calls.map(([sentReport]) => sentReport.kind);
    expect(sent).toEqual(["ready", "buffered", "ended", "refused", "play", "playing", "pause", "pause"]);
  });

  it("a listener that throws for another reason does not break hls.js's event handling either", () => {
    const { steps, reports, video, fire } = setup({ resume: "carry", carry: PLAYING_CARRY, play: "throw" });
    expect(() => fire("MANIFEST_PARSED", PARSED)).not.toThrow();
    expect(video.plays).toBe(1);
    expect(loads(steps)).toEqual([["startLoad", 42]]);
    expect(reports).toEqual([{ kind: "ready" }]);
  });

  // The element's listeners run inside the browser's event dispatch, where a throw is an uncaught
  // error. The learner's first play is the one that calls hls.js there.
  it("an element listener that throws does not reach the browser's event dispatch", () => {
    const { steps, reports, video, fire } = setup({ extend: breakingStartLoad });
    fire("MANIFEST_PARSED", PARSED);
    expect(() => video.fire("play")).not.toThrow();
    expect(loads(steps)).toEqual([["startLoad", 0]]);
    expect(reports).toEqual([{ kind: "ready" }, { kind: "play" }]);
  });

  // A misspelt name in the controller would leave an event unheard; these lists catch it.
  it("listens to hls.js's events by their names and to the element's play, playing, pause and seeking", () => {
    const { fake, steps, video } = setup();
    const heard = steps.filter(([step]) => step === "on").map(([, event]) => event);
    expect([...heard].sort()).toEqual(Object.values(fake.Hls.Events).sort());
    expect([...video.listening()].sort()).toEqual([...MEDIA_EVENTS].sort());
  });

  // Types only: hls.js's startLoad() defaults to -1, which lets hls.js pick where to start, and the
  // controller always knows where it means to load from. The call reaches only the fake and Jest
  // transpiles without type checks, so nothing here can fail under Jest: npx tsc --noEmit -p . is
  // the check, and fails with TS2578 if the position turns optional.
  it("asks every load for the position to load from (checked by tsc)", () => {
    const hls = new (fakeHls().Hls)(hlsOptions());
    // @ts-expect-error startLoad takes the position to load from
    hls.startLoad();
  });

  it("these tests refuse to fire an hls.js event under a misspelt name", () => {
    const { fake } = setup();
    expect(() => emitHls(fake, "MEDIA_ENDD" as HlsEvent, end(false))).toThrow("hls.js has no event MEDIA_ENDD");
  });
});
