// The session request's asker and the standing element (plan task E2f-1, decisions 1 and 5). The
// editor's preview asks its own session route through the same helper the lesson player uses: the
// asker gets the effect's own signal, the fetch and the time limit, and its answer is dispatched as
// the playback route's is, while a learner's player, with no asker, asks the lesson's playback route
// as before. standingMedia hands a parent the video element only while it stands where it reads: a
// carry rebuilds hls.js on the element, which reads 0 until the first fragment has buffered and
// hls.js has moved it back. The lesson's session request is the real one, watched, as in
// player-effects.test.ts, and the rebuild is the real controller on fake-hls.ts's fake and a
// FakeVideo. A file of its own, since player-effects.test.ts is near its 800-line cap.
import type { PlayerReport } from "@/lib/player/hls-controller";
import type { PlaybackSession, SessionResult } from "@/lib/player/playback-session";
import { runSessionRequest, standingMedia, type AskSession } from "@/lib/player/player-effects";
import type { PlayerAction, RequestReason } from "@/lib/player/player-state";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";
import {
  LESSON, OPENED, SECOND, after, clockAt, dispatched, dispatcher, holdingFetch, sessionRequests, signalOf,
} from "./fixtures/effects-fixtures";
import { FakeVideo, PARSED, buffered, loads, settle, setup } from "./fixtures/hls-controller-fixtures";

// The real session request, watched, so a test sees whether the helper asked the lesson's route.
jest.mock("@/lib/player/playback-session", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/playback-session")>("@/lib/player/playback-session");
  return { ...actual, requestPlaybackSession: jest.fn(actual.requestPlaybackSession) };
});

beforeEach(() => {
  sessionRequests.mockClear();
});

type SessionAnswer = Extract<PlayerAction, { readonly type: "session" }>;

/** An asker, watched, and its one answer, which the test gives or takes back with a rejection. */
type HeldAsker = {
  readonly ask: jest.Mock<Promise<SessionResult>, Parameters<AskSession>>;
  readonly answer: (result: SessionResult) => void;
  readonly fail: (reason: unknown) => void;
};

function heldAsker(): HeldAsker {
  const settlers: { answer: (result: SessionResult) => void; fail: (reason: unknown) => void } = { answer: () => undefined, fail: () => undefined };
  const pending = new Promise<SessionResult>((resolve, reject) => {
    settlers.answer = resolve;
    settlers.fail = reject;
  });
  const ask = jest.fn<Promise<SessionResult>, Parameters<AskSession>>(() => pending);
  return { ask, answer: (result) => settlers.answer(result), fail: (reason) => settlers.fail(reason) };
}

/** A session as readPlaybackSession lets it through, and the answer that carries it. */
const SESSION: PlaybackSession = Object.freeze({
  src: PLAYLIST_SRC, poster: null, captions: [], expiresAt: "2026-12-03T17:10:00.000Z", version: "0123456789abcdef", edit: "a1b2c3d4e5f60718",
});
const OK: SessionResult = Object.freeze({ kind: "ok", session: SESSION, serverNow: null });
const EVERY_REASON: readonly RequestReason[] = ["open", "play", "renew", "refused", "retry"];

describe("runSessionRequest with an asker", () => {
  it("with an asker, hands it the effect's own signal, the fetch and no limit, and dispatches its answer with the time", async () => {
    for (const reason of ["open", "play", "retry"] as const) {
      const { ask, answer } = heldAsker();
      const { fetchFn } = holdingFetch();
      const now = clockAt(after(2 * SECOND));
      const dispatch = dispatcher();
      const cleanup = runSessionRequest({ request: { id: 3, reason }, ask, fetchFn, now, dispatch });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask.mock.calls[0]).toHaveLength(3);
      const [signal, sentFetch, limitMs] = ask.mock.calls[0];
      // Compared in a boolean: Jest's diff can't print Node's signals.
      expect([signal.aborted, sentFetch === fetchFn, limitMs]).toEqual([false, true, undefined]);
      // The clocks are read as the answer arrives, which is when the renewal counts from (D2).
      expect(now).not.toHaveBeenCalled();
      answer(OK);
      await settle();
      expect(dispatched(dispatch)).toStrictEqual([{ type: "session", id: 3, result: OK, at: after(2 * SECOND) }]);
      expect((dispatched(dispatch)[0] as SessionAnswer).result).toBe(OK);
      expect(now).toHaveBeenCalledTimes(1);
      // The effect's own signal: its cleanup is what aborts it.
      cleanup();
      expect(signal.aborted).toBe(true);
    }
  });

  it("hands a renewal's and a refusal's asker the 20 s limit", () => {
    const limits = EVERY_REASON.map((reason) => {
      const { ask } = heldAsker();
      runSessionRequest({ request: { id: 1, reason }, ask, fetchFn: holdingFetch().fetchFn, now: clockAt(OPENED), dispatch: dispatcher() })();
      return [reason, ask.mock.calls[0][2]];
    });
    expect(limits).toEqual([["open", undefined], ["play", undefined], ["renew", 20_000], ["refused", 20_000], ["retry", undefined]]);
  });

  it("with an asker, never asks the lesson's playback route", async () => {
    for (const reason of EVERY_REASON) {
      const { ask, answer } = heldAsker();
      const { fetchFn, held } = holdingFetch();
      runSessionRequest({ request: { id: 1, reason }, ask, fetchFn, now: clockAt(OPENED), dispatch: dispatcher() });
      answer(OK);
      await settle();
      expect(ask).toHaveBeenCalledTimes(1);
      // The asker is handed the fetch to use; the helper makes no request of its own with it.
      expect(held).toEqual([]);
    }
    expect(sessionRequests).not.toHaveBeenCalled();
  });

  it("drops an asker's answer once the effect has cleaned up, however good", async () => {
    // Cleaned up while out, then answered.
    const out = heldAsker();
    const now = clockAt(OPENED);
    const dispatch = dispatcher();
    const cleanup = runSessionRequest({ request: { id: 2, reason: "renew" }, ask: out.ask, fetchFn: holdingFetch().fetchFn, now, dispatch });
    const [signal] = out.ask.mock.calls[0];
    cleanup();
    expect(signal.aborted).toBe(true);
    out.answer(OK);
    await settle();
    // Answered just before the cleanup ran, but read after it: dropped too.
    const answered = heldAsker();
    const stop = runSessionRequest({ request: { id: 3, reason: "open" }, ask: answered.ask, fetchFn: holdingFetch().fetchFn, now, dispatch });
    answered.answer(OK);
    stop();
    await settle();
    expect(dispatch).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  // jest-circus listens for unhandled rejections on the real process and fails the test that left
  // one once the event loop has turned, as settle lets it: so this test fails on one, as it must.
  it("an asker that rejects ends as failed, with nothing left unhandled", async () => {
    const { ask, fail } = heldAsker();
    const now = clockAt(after(SECOND));
    const dispatch = dispatcher();
    runSessionRequest({ request: { id: 4, reason: "open" }, ask, fetchFn: holdingFetch().fetchFn, now, dispatch });
    fail(new TypeError("the asker broke"));
    await settle();
    await settle();
    expect(dispatched(dispatch)).toStrictEqual([{ type: "session", id: 4, result: { kind: "failed" }, at: after(SECOND) }]);
  });
});

describe("runSessionRequest without an asker", () => {
  it("without an asker, asks the lesson's playback route as before", async () => {
    const cases = [["open", undefined], ["renew", 20_000]] as const;
    for (const [index, [reason, limit]] of cases.entries()) {
      const { fetchFn, held } = holdingFetch();
      const dispatch = dispatcher();
      const cleanup = runSessionRequest({ request: { id: 5, reason }, lessonId: LESSON, fetchFn, now: clockAt(OPENED), dispatch });
      expect(sessionRequests).toHaveBeenCalledTimes(index + 1);
      const [lessonId, signal, sentFetch, limitMs] = sessionRequests.mock.calls[index];
      expect([lessonId, signal.aborted, sentFetch === fetchFn, limitMs]).toEqual([LESSON, false, true, limit]);
      expect(held.map(({ url }) => url)).toEqual(["/api/media/lessons/lesson-1/playback/"]);
      // The effect's own signal, which the cleanup aborts; the aborted answer reaches no one.
      cleanup();
      expect(signalOf(index).aborted).toBe(true);
      await settle();
      expect(dispatch).not.toHaveBeenCalled();
    }
  });
});

describe("standingMedia", () => {
  /** A stand-in video element that reads the time given. */
  const elementAt = (time: number): HTMLMediaElement => {
    const video = new FakeVideo();
    video.currentTime = time;
    return video.element;
  };

  it("standingMedia gives no element where there is none", () => {
    const carries = [null, { time: 0, paused: true, rate: 1 }, { time: 42, paused: false, rate: 1.5 }];
    const given = carries.flatMap((carry) => [false, true].map((isBuffered) => standingMedia({ media: null, carry }, isBuffered)));
    expect(given).toEqual([null, null, null, null, null, null]);
  });

  it.each([
    ["no carry", null],
    ["a carry from 0", 0],
    ["a carry from before 0", -1],
    ["a carry from a time that is not a number", Number.NaN],
  ] as const)("standingMedia gives the element at once after a start, with no carry, or after a carry from 0 (%s)", (_case, time) => {
    const media = elementAt(0);
    const carry = time === null ? null : { time, paused: true, rate: 1 };
    expect([standingMedia({ media, carry }, false), standingMedia({ media, carry }, true)]).toEqual([media, media]);
  });

  it("standingMedia gives none after a carry from past 0 until a fragment has buffered or the element reads past 0", () => {
    for (const time of [42, 0.001]) {
      const carry = { time, paused: true, rate: 1 };
      const rebuilt = elementAt(0);
      expect(standingMedia({ media: rebuilt, carry }, false)).toBeNull();
      // A fragment has buffered: the element stands where it reads, even at 0, where the tutor may drag.
      expect(standingMedia({ media: rebuilt, carry }, true)).toBe(rebuilt);
      // The element reads past 0: hls.js has moved it, or Safari's own path has seeked.
      const moved = elementAt(0.04);
      expect(standingMedia({ media: moved, carry }, false)).toBe(moved);
    }
  });

  it("through a real rebuild, the element is given again only once hls.js has put it back", () => {
    const heard: PlayerReport[] = [];
    const { video, link, steps, fire } = setup({ resume: "carry", carry: { time: 42, paused: true, rate: 1 }, report: (sent) => { heard.push(sent); } });
    const given = (): HTMLMediaElement | null => standingMedia(link, heard.some(({ kind }) => kind === "buffered"));
    // Attached: the element is the link's again, and reads 0.
    expect([link.media === video.element, video.currentTime]).toEqual([true, 0]);
    expect(given()).toBeNull();
    // The manifest is parsed: hls.js loads from 42, and the element still reads 0.
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([["startLoad", 42]]);
    expect(given()).toBeNull();
    // hls.js moves the element back in its own FRAG_BUFFERED listener (stream-controller.ts:1178),
    // which runs before the controller's, and then the link hears the fragment buffered.
    video.currentTime = 42;
    fire("FRAG_BUFFERED", buffered(42));
    expect(heard).toContainEqual({ kind: "buffered", start: 42 });
    expect(given()).toBe(video.element);
    // Once a fragment has buffered, a drag back to the start still gives the element.
    video.currentTime = 0;
    expect(given()).toBe(video.element);
  });
});
