// How the hls.js controller stops hls.js on a non-fatal refusal once hls.js has no rendition left,
// and what that instance never does after (plan task 4.2.7a, decision D3 as revised 2026-12-03),
// then hlsErrorAction, the one decision behind every error the controller acts on (task 4.2.7).
// Task 4.2.12c moved both here from hls-controller.test.ts, which keeps the fatal errors and the
// recovery, under the same describe names, so every test keeps its full name. The stand-ins and
// builders are fixtures/hls-controller-fixtures.ts's.
import type { HlsLibrary } from "@/lib/player/attach-hls";
import { hlsErrorAction, type PlayerLink, type PlayerReport } from "@/lib/player/hls-controller";
import { fakeHls } from "./fixtures/fake-hls";
import {
  NO_RENDITION_LEFT, PARSED, PLAYING_CARRY, RETRYING, SWITCHING, attempt, errorReports, keyError, loads, manifestError, mediaError,
  nonFatal, ofKind, offline, playlistError, recordingStopLoad, recoveries, segmentError, setup, stops, type Emitted,
} from "./fixtures/hls-controller-fixtures";

// The same describe as in hls-controller.test.ts, so each test keeps its full name.
describe("startHlsController", () => {
  // D3, revised 2026-12-03 (board D3R): with no rendition left, hls.js retries a refused request for
  // 3 to 30 s before its error turns fatal, with only a spinner showing. The controller stops it at
  // once instead, stopLoad first, so no retry hls.js has scheduled fires once the container knows
  // (base-stream-controller.ts:181-199, base-playlist-controller.ts:60-63). Each first refusal is
  // followed by itself again, a refusal of another kind and a fatal one.
  it("a non-fatal refusal with no rendition left stops loading, then reports refused once", () => {
    const firsts: ReadonlyArray<readonly [Emitted, PlayerReport]> = [
      [keyError(401, 18), { kind: "refused", status: 401, at: 18 }],
      [segmentError(403, 12), { kind: "refused", status: 403, at: 12 }],
      [playlistError(429), { kind: "refused", status: 429, at: null }],
    ];
    const seen = firsts.map(([first]) => {
      const order: Array<string | PlayerReport> = [];
      const { video, fire } = setup({ report: (sent) => { order.push(sent); }, extend: recordingStopLoad(order) });
      fire("MANIFEST_PARSED", PARSED);
      video.fire("play");
      const errors = [first, first, segmentError(403, 30)].map((data) => attempt(data, NO_RENDITION_LEFT));
      [...errors, segmentError(403, 36)].forEach((data) => fire("ERROR", data));
      return order;
    });
    expect(seen).toEqual(firsts.map(([, report]) => [{ kind: "ready" }, { kind: "play" }, "stopLoad", report]));
  });

  // D3: a 0 counts like a 403 only once the renewal is due or the session has expired, when it may
  // be an expired S3 link answered without CORS headers; before that, hls.js's own retries come
  // first. Only the container knows the time, and says so through the link's renewalDue. While
  // hls.js can still switch rendition, a 0 never counts.
  it("a non-fatal 0 with no rendition left counts only when the caller says the renewal is due or the session has expired", () => {
    const cases = [["not due", () => false], ["due", () => true]] as const;
    const seen = cases.map(([label, renewalDue]) => {
      const { steps, reports, video, fire } = setup({ renewalDue });
      fire("MANIFEST_PARSED", PARSED);
      video.fire("play");
      fire("ERROR", attempt(segmentError(0, 42), SWITCHING));
      fire("ERROR", attempt(segmentError(0, 48), NO_RENDITION_LEFT));
      return { label, stops: stops(steps), errors: errorReports(reports) };
    });
    expect(seen).toEqual([
      { label: "not due", stops: 0, errors: [] },
      { label: "due", stops: 1, errors: [{ kind: "failed", status: 0, at: 48 }] },
    ]);
  });

  // D3: offline, hls.js waits for the connection and carries on when it returns, with only the
  // browser's spinner. stopLoad would cancel that wait, so an offline 0 halts nothing, even once the
  // renewal is due, when a background renewal that failed offline keeps it due. Once the browser is
  // back online, a 0 with no rendition left counts again.
  it("lets hls.js wait for the connection: an offline 0 halts nothing, even when the renewal is due", () => {
    const { steps, reports, video, fire } = setup({ renewalDue: () => true });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    [offline(segmentError(0, 42), RETRYING), offline(keyError(0, 42), RETRYING), offline(playlistError(0), RETRYING),
      offline(segmentError(0, 42), NO_RENDITION_LEFT)].forEach((data) => fire("ERROR", data));
    expect({ stops: stops(steps), errors: errorReports(reports) }).toEqual({ stops: 0, errors: [] });
    fire("ERROR", attempt(segmentError(0, 48), NO_RENDITION_LEFT));
    expect({ stops: stops(steps), errors: errorReports(reports) }).toEqual({ stops: 1, errors: [{ kind: "failed", status: 0, at: 48 }] });
  });

  // D3 weighs a 0 by whether the renewal is due at the moment it comes, and an instance can outlive
  // the renewal time: one started halfway through a session sees its 0 after the session expired.
  // Only a 0 that would count asks: not a refusal, which counts anyway, nor a 0 hls.js can switch away from.
  it("asks whether the renewal is due at each 0 that would count, not once when the instance starts", () => {
    let due = false;
    let asked = 0;
    const { steps, reports, video, fire } = setup({ renewalDue: () => { asked += 1; return due; } });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    fire("ERROR", attempt(segmentError(0, 36), SWITCHING));
    fire("ERROR", attempt(segmentError(0, 42), NO_RENDITION_LEFT));
    expect({ asked, stops: stops(steps), errors: errorReports(reports) }).toEqual({ asked: 1, stops: 0, errors: [] });
    due = true;
    fire("ERROR", attempt(segmentError(0, 48), NO_RENDITION_LEFT));
    fire("ERROR", attempt(segmentError(403, 54), NO_RENDITION_LEFT));
    expect({ asked, stops: stops(steps), errors: errorReports(reports) }).toEqual({ asked: 2, stops: 1, errors: [{ kind: "failed", status: 0, at: 48 }] });
  });

  // The container writes the link's renewalDue on each render, as it does report (D6), so each 0 is
  // weighed by the answer the link holds at that moment, not the one it held at the start.
  it("weighs a 0 by the renewalDue the link holds when it comes", () => {
    const { steps, reports, link, video, fire } = setup({ renewalDue: () => false });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    link.renewalDue = () => true;
    fire("ERROR", attempt(segmentError(0, 42), NO_RENDITION_LEFT));
    expect({ stops: stops(steps), errors: errorReports(reports) }).toEqual({ stops: 1, errors: [{ kind: "failed", status: 0, at: 42 }] });
  });

  // Types only, as for startLoad's position in hls-controller.test.ts: a link that left renewalDue
  // out would turn the 0 rule off without a word, so every link must say. npx tsc --noEmit -p . is
  // the check, and fails with TS2578 if the field turns optional.
  it("asks every link whether the renewal is due (checked by tsc)", () => {
    // @ts-expect-error a link says whether the renewal is due
    const link: PlayerLink = { carry: null, media: null, report: () => undefined };
    expect(link.carry).toBeNull();
  });

  // stopLoad zeroes every rendition's error counts (level-controller.ts:82-92), so an instance that
  // loaded again would retry the refused links from scratch. The cases: halted after its load, and
  // halted before it, then the manifest in carry mode or the first play in start mode. Later errors
  // include a fatal media error, which would otherwise be recovered with a startLoad. A manifest
  // after the halt brings no ready and no play(): the container has heard the refusal, and nothing
  // will load. hls.js 1.7.4 sends no such error before the manifest, since only the master playlist
  // loads and its errors are fatal at once (playlist-loader.ts:654-658), but the controller doesn't
  // lean on that.
  it("after acting, the instance never calls startLoad again, and a later error from it reports nothing", () => {
    const refusal = attempt(segmentError(403, 12), NO_RENDITION_LEFT);
    const loaded = setup();
    loaded.fire("MANIFEST_PARSED", PARSED);
    loaded.video.fire("play");
    loaded.fire("ERROR", refusal);
    const carried = setup({ resume: "carry", carry: PLAYING_CARRY });
    carried.fire("ERROR", refusal);
    carried.fire("MANIFEST_PARSED", PARSED);
    const unplayed = setup();
    unplayed.fire("MANIFEST_PARSED", PARSED);
    unplayed.fire("ERROR", refusal);
    const seen = [loaded, carried, unplayed].map(({ steps, reports, video, fire }) => {
      (["pause", "seeking", "playing", "play"] as const).forEach((type) => video.fire(type));
      [refusal, attempt(keyError(401, 18), NO_RENDITION_LEFT), mediaError(36), segmentError(403, 48)].forEach((data) => fire("ERROR", data));
      return {
        loads: loads(steps), stops: stops(steps), recoveries: recoveries(steps), errors: errorReports(reports),
        ready: ofKind(reports, "ready"), plays: video.plays, rate: video.playbackRate,
      };
    });
    const halted = { stops: 1, recoveries: 0, errors: [{ kind: "refused", status: 403, at: 12 }], plays: 0, rate: 1 };
    expect(seen).toEqual([
      { ...halted, loads: [["startLoad", 0]], ready: 1 },
      { ...halted, loads: [], ready: 0 },
      { ...halted, loads: [], ready: 1 },
    ]);
  });

  // Nothing is marked before stopLoad returns, so an hls.js that throws there is not silenced: its
  // own fatal error still reaches the container, once.
  it("a stopLoad that throws marks nothing, so hls.js's fatal error is still reported", () => {
    const breakingStopLoad = (Hls: HlsLibrary): HlsLibrary =>
      class extends Hls {
        stopLoad(): void {
          super.stopLoad();
          throw new Error("stopLoad failed");
        }
      };
    const { steps, reports, video, fire } = setup({ extend: breakingStopLoad });
    fire("MANIFEST_PARSED", PARSED);
    video.fire("play");
    expect(() => fire("ERROR", attempt(segmentError(403, 12), NO_RENDITION_LEFT))).not.toThrow();
    expect(errorReports(reports)).toEqual([]);
    fire("ERROR", segmentError(403, 12));
    fire("ERROR", segmentError(403, 12));
    expect(errorReports(reports)).toEqual([{ kind: "refused", status: 403, at: 12 }]);
    expect(stops(steps)).toBe(1);
  });
});

describe("hlsErrorAction", () => {
  const { ErrorTypes } = fakeHls().Hls;
  const FRESH = { reported: false, recovered: false, loading: true };

  it("reports a fatal media error as failed while nothing has loaded", () => {
    const unloaded = { ...FRESH, loading: false };
    expect(hlsErrorAction(mediaError(36), ErrorTypes, unloaded)).toEqual({ act: "report", report: { kind: "failed", status: null, at: 36 } });
  });

  it("ignores a non-fatal error while hls.js can still switch rendition, or data that isn't hls.js's", () => {
    expect(hlsErrorAction(attempt(segmentError(403, 12), SWITCHING), ErrorTypes, FRESH)).toEqual({ act: "ignore" });
    expect(hlsErrorAction(undefined, ErrorTypes, FRESH)).toEqual({ act: "ignore" });
  });

  it("reports a fatal refusal or failure as readHlsError reads it", () => {
    expect(hlsErrorAction(segmentError(429, 12), ErrorTypes, FRESH)).toEqual({ act: "report", report: { kind: "refused", status: 429, at: 12 } });
    expect(hlsErrorAction(manifestError(0), ErrorTypes, FRESH)).toEqual({ act: "report", report: { kind: "failed", status: 0, at: null } });
  });

  it("recovers the first fatal media error and reports the next as failed", () => {
    expect(hlsErrorAction(mediaError(36), ErrorTypes, FRESH)).toEqual({ act: "recover" });
    expect(hlsErrorAction(mediaError(36), ErrorTypes, { ...FRESH, recovered: true }))
      .toEqual({ act: "report", report: { kind: "failed", status: null, at: 36 } });
  });

  it("reports a refusal or failure after a recovery as itself", () => {
    const recovered = { ...FRESH, recovered: true };
    expect(hlsErrorAction(segmentError(403, 12), ErrorTypes, recovered)).toEqual({ act: "report", report: { kind: "refused", status: 403, at: 12 } });
    expect(hlsErrorAction(manifestError(503), ErrorTypes, recovered)).toEqual({ act: "report", report: { kind: "failed", status: 503, at: null } });
  });

  it("ignores every error once one is reported", () => {
    const reported = { ...FRESH, reported: true };
    expect(hlsErrorAction(segmentError(403, 12), ErrorTypes, reported)).toEqual({ act: "ignore" });
    expect(hlsErrorAction(mediaError(36), ErrorTypes, reported)).toEqual({ act: "ignore" });
  });

  // Task 4.2.7a (D3, revised 2026-12-03): halting is stopLoad, then the report a fatal error gets.
  it("halts on a non-fatal refusal with no rendition left, unless one is reported", () => {
    const refusal = attempt(keyError(401, 18), NO_RENDITION_LEFT);
    expect(hlsErrorAction(refusal, ErrorTypes, FRESH)).toEqual({ act: "halt", report: { kind: "refused", status: 401, at: 18 } });
    expect(hlsErrorAction(refusal, ErrorTypes, { ...FRESH, reported: true })).toEqual({ act: "ignore" });
  });

  // PlayerLink's renewalDue is asked only about a 0 with no rendition left: a refusal counts
  // anyway (4.2.12c's review, M3).
  it("asks renewalDue only about a 0: never about a refusal, which counts anyway", () => {
    const asked = jest.fn(() => true);
    expect(hlsErrorAction(attempt(keyError(401, 18), NO_RENDITION_LEFT), ErrorTypes, FRESH, asked))
      .toEqual({ act: "halt", report: { kind: "refused", status: 401, at: 18 } });
    expect(asked).not.toHaveBeenCalled();
  });

  it("halts on a non-fatal 0 with no rendition left only when renewalDue answers true", () => {
    const zero = attempt(segmentError(0, 42), NO_RENDITION_LEFT);
    const answers = [undefined, () => false, () => true];
    expect(answers.map((renewalDue) => hlsErrorAction(zero, ErrorTypes, FRESH, renewalDue))).toEqual([
      { act: "ignore" },
      { act: "ignore" },
      { act: "halt", report: { kind: "failed", status: 0, at: 42 } },
    ]);
  });

  // hls.js has stopped by itself on a fatal error (error-controller.ts:502-505), so a fatal 0 is
  // reported as before 4.2.7a, for the container to weigh.
  it("reports a fatal 0 as before, whatever renewalDue answers", () => {
    expect(hlsErrorAction(segmentError(0, 42), ErrorTypes, FRESH, () => true)).toEqual({ act: "report", report: { kind: "failed", status: 0, at: 42 } });
  });

  // response.url carries a presigned segment URL or the token's path (F2N item 5), and a browser's
  // console is easy to share. So the decision writes nothing there, and its reports carry no URL.
  it("the error decision logs nothing", () => {
    const methods = ["log", "info", "warn", "error", "debug", "trace"] as const;
    const spies = methods.map((method) => jest.spyOn(console, method).mockImplementation(() => undefined));
    try {
      const errors: readonly unknown[] = [
        attempt(segmentError(403, 12), NO_RENDITION_LEFT),
        attempt(segmentError(0, 42), NO_RENDITION_LEFT),
        attempt(keyError(401, 18), SWITCHING),
        nonFatal(segmentError(503, 48)),
        segmentError(403, 12),
        manifestError(0),
        mediaError(36),
        { ...segmentError(403, 12), fatal: false, errorAction: "junk" },
        undefined,
      ];
      const reports = errors.flatMap((data) => {
        const { reports: sent, video, fire } = setup({ renewalDue: () => true });
        fire("MANIFEST_PARSED", PARSED);
        video.fire("play");
        fire("ERROR", data);
        return errorReports(sent);
      });
      const actions = errors.map((data) => hlsErrorAction(data, ErrorTypes, FRESH, () => true));
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual(methods.map(() => 0));
      expect(reports.length).toBe(4);
      expect(JSON.stringify([reports, actions])).not.toMatch(/https?:|\/api\/media\/play\//);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
