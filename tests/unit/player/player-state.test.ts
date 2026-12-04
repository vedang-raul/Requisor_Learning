// The lesson player's state machine (plan task 4.2.12, decisions D2 to D7, D9 and D12). The
// reducer is pure and takes the time from its actions' clock readings, so these tests reach each
// state by running real actions through it, with frozen readings, and never fake Date, timers or
// fetch. Each test is named after the transition it pins. Two pin security review F2's fix to the
// play rule. Task 4.2.12a split the file, moving the readings and builders to
// fixtures/player-state-fixtures.ts, the rules every step keeps to player-state-steps.test.ts and
// the pin that src/lib/player takes nothing from src/components to player-lib-imports.test.ts. It
// added the tests that only the current hls.js instance's reports count (4.2.12's review, S1) and
// that a re-read never asks for a session without the learner (security review F2b, NOTE 1).
import type { Playback, PlayerReport } from "@/lib/player/hls-controller";
import { posterUrl } from "@/lib/player/page-actions";
import { errorForStatus, type PlayerError } from "@/lib/player/playback-errors";
import type { SessionResult } from "@/lib/player/playback-session";
import {
  initialPlayerState, playerReducer, renewalDueOrExpired, viewOf, type OverlayView, type PlayerAction, type PlayerState, type SessionRequest,
} from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { isDue, isExpired, renewalClock, type ClockReading } from "@/lib/player/renewal";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";
import {
  CARRIED_AT, DUE, EXPIRED, FAILED, MINUTE, NEW_VERSION, NOT_YET_DUE, OPENED, POSTER, REFUSED_AT, RENEWED_SRC, SECOND,
  SERVER_NOW, THIRD_VERSION, VERSION, after, answer, carriedOn, idle, ok, okAt, reading, refusal, refused, refusedOnce, renewing,
  report, reportFrom, rereading, run, session, tick, watching, zero, type ActionToRun,
} from "./fixtures/player-state-fixtures";

/** The request the state has out: a failed expectation, not a throw, when there is none. */
function requestOf(state: PlayerState): SessionRequest {
  expect(state.request).not.toBeNull();
  return state.request as SessionRequest;
}

/** The playback the state plays: a failed expectation, not a throw, when there is none. */
function playbackOf(state: PlayerState): Playback {
  expect(state.playback).not.toBeNull();
  return state.playback as Playback;
}

describe("the player's state machine", () => {
  it("starts opening and asks for the first session", () => {
    expect(initialPlayerState()).toEqual({
      phase: "opening",
      error: null,
      session: null,
      playback: null,
      clock: null,
      request: { id: 1, reason: "open" },
      nextId: 2,
      playing: false,
      refusedSinceProgress: false,
      lastRefusedAt: null,
      halted: false,
      rereadOf: null,
      caught: false,
      slow: false,
      updatedNote: false,
      fullscreenExits: 0,
      mountKey: 0,
    });
  });

  describe("session answers", () => {
    it("ignores a stale answer", () => {
      const opening = initialPlayerState();
      // An id the player never asked for.
      expect(playerReducer(opening, answer(2, okAt(OPENED)))).toBe(opening);
      // The first request's id, answered long ago, while a renewal is out.
      const out = renewing();
      expect(requestOf(out).id).toBe(2);
      expect(playerReducer(out, answer(1, okAt(DUE, { src: RENEWED_SRC }), DUE))).toBe(out);
      // With no request out, every answer is stale.
      const playing = watching();
      expect(playing.request).toBeNull();
      expect(playerReducer(playing, answer(1, refused(401), DUE))).toBe(playing);
    });

    it("every answer clears the request", () => {
      const results: readonly SessionResult[] = [
        okAt(DUE),
        okAt(DUE, { version: NEW_VERSION }),
        ...[400, 401, 403, 404, 429, 500, 503].map(refused),
        FAILED,
      ];
      // A foreground request, the first, and a background one, a renewal while playing.
      const left = [initialPlayerState(), renewing()].flatMap((state) =>
        results.map((result) => playerReducer(state, answer(requestOf(state).id, result, DUE)).request));
      expect(left).toEqual(results.flatMap(() => [null, null]));
    });

    it("an answer after an error starts nothing", () => {
      // hls.js is refused for a signed-out learner while a renewal is out: d shows, and the
      // renewal's answer, whatever it is, changes nothing.
      const out = renewing();
      const signedOut = run(out, report(refusal(534, 401), after(SECOND, DUE)));
      expect(signedOut).toMatchObject({ phase: "error", error: "d", request: null, playback: null });
      const late: readonly SessionResult[] = [okAt(DUE, { src: RENEWED_SRC }), okAt(DUE, { version: NEW_VERSION }), refused(404), FAILED];
      for (const result of late) {
        expect(playerReducer(signedOut, answer(requestOf(out).id, result, after(2 * SECOND, DUE)))).toBe(signedOut);
      }
    });

    it("the first session starts from the beginning and waits for play", () => {
      const first = session();
      const answered = playerReducer(initialPlayerState(), answer(1, ok(first, SERVER_NOW), OPENED));
      expect(answered).toEqual({
        ...initialPlayerState(),
        session: first,
        playback: { src: PLAYLIST_SRC, resume: "start" },
        clock: renewalClock(first.expiresAt, SERVER_NOW, OPENED),
        request: null,
      });
      // It stays loading until hls.js has parsed the playlist, then waits for play.
      expect(run(answered, report({ kind: "ready" }))).toMatchObject({ phase: "idle", playing: false, request: null });
    });

    it("the same version carries on and keeps full screen", () => {
      const renewed = session({ src: RENEWED_SRC, issued: DUE.wall });
      // hls.js still plays, and also once a refusal while the renewal was out has halted it.
      const out = renewing();
      for (const before of [out, run(out, report(refusal(534), after(SECOND, DUE)))]) {
        const answeredAt = after(2 * SECOND, DUE);
        const carried = playerReducer(before, answer(2, ok(renewed, DUE.wall), answeredAt));
        expect(carried).toEqual({
          ...out,
          session: renewed,
          playback: { src: RENEWED_SRC, resume: "carry" },
          clock: renewalClock(renewed.expiresAt, DUE.wall, answeredAt),
          request: null,
          halted: false,
        });
        expect(carried).toMatchObject({ phase: "watching", playing: true, fullscreenExits: 0, updatedNote: false });
      }
    });

    it("a play answer after playback began keeps watching", () => {
      // Paused past the expiry, then play: P2 a, and a session request with reason play.
      const paused = run(watching(), report({ kind: "pause" }, after(MINUTE)));
      const pressed = run(paused, report({ kind: "play" }, EXPIRED));
      expect(pressed).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
      // What hls.js still holds starts playing before the answer comes.
      const playing = run(pressed, report({ kind: "playing" }, after(SECOND, EXPIRED)));
      expect(playing.phase).toBe("watching");
      const answeredAt = after(2 * SECOND, EXPIRED);
      const carried = playerReducer(playing, answer(2, okAt(answeredAt, { src: RENEWED_SRC }), answeredAt));
      expect(carried).toMatchObject({ phase: "watching", playing: true, request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
    });

    it("a new version starts at 0, shows the note, leaves full screen and waits for play", () => {
      const out = renewing();
      const replacement = session({ src: RENEWED_SRC, version: NEW_VERSION, issued: DUE.wall });
      // Whether hls.js still plays or a refusal while the renewal was out has halted it.
      for (const before of [out, run(out, report(refusal(534), after(SECOND, DUE)))]) {
        const replaced = playerReducer(before, answer(2, ok(replacement, DUE.wall), DUE));
        expect(replaced).toMatchObject({
          phase: "opening",
          playing: false,
          halted: false,
          updatedNote: true,
          fullscreenExits: 1,
          request: null,
          playback: { src: RENEWED_SRC, resume: "start" },
          session: replacement,
          // Timed from the new session's own expiry (D2), never the old one's.
          clock: renewalClock(replacement.expiresAt, DUE.wall, DUE),
        });
        expect(viewOf(replaced).note).toBe(PLAYER_WORDS.videoUpdated);
        // hls.js parses the new playlist, and the player waits for play.
        expect(run(replaced, report({ kind: "ready" }, DUE)).phase).toBe("idle");
      }
    });

    it("a second new version keeps one note", () => {
      const first = playerReducer(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION }), DUE));
      const playingAgain = run(first, report({ kind: "ready" }, DUE), report({ kind: "play" }, DUE), report({ kind: "playing" }, DUE));
      // The new session's renewal is 540 s away, so the first play asks for nothing.
      expect(playingAgain.request).toBeNull();
      const dueAgain = after(540 * SECOND, DUE);
      const renewingAgain = playerReducer(playingAgain, tick(dueAgain));
      const second = playerReducer(renewingAgain, answer(requestOf(renewingAgain).id, okAt(dueAgain, { version: THIRD_VERSION }), dueAgain));
      expect(second).toMatchObject({ updatedNote: true, fullscreenExits: 2, session: { version: THIRD_VERSION } });
      expect(viewOf(second).note).toBe(PLAYER_WORDS.videoUpdated);
    });

    it("a new version forgets the refused place, which was on the old video", () => {
      // Refused at 12, and the session that refusal asked for brings a new video.
      const replaced = playerReducer(refusedOnce(), answer(2, okAt(CARRIED_AT, { version: NEW_VERSION }), CARRIED_AT));
      const started = run(replaced, report({ kind: "ready" }, CARRIED_AT), report({ kind: "play" }, CARRIED_AT));
      // Its first fragment buffers, then the new video is refused at 12: a new problem, so it asks once (D4).
      const buffered = run(started, report({ kind: "buffered", start: 0 }, after(SECOND, CARRIED_AT)));
      expect(run(buffered, report(refusal(12), after(2 * SECOND, CARRIED_AT))).request).toEqual({ id: 3, reason: "refused" });
      // That session was the refusal's one new session, so a refusal before anything buffers still shows a.
      expect(replaced).toMatchObject({ lastRefusedAt: null, refusedSinceProgress: true });
      expect(run(started, report(refusal(30), after(SECOND, CARRIED_AT)))).toMatchObject({ phase: "error", error: "a" });
    });

    it("a failed background renewal keeps playing and arms again in 30 s", () => {
      const out = renewing();
      const failedAt = after(SECOND, DUE);
      // The current links still work: a network failure, a body that fails the check, 400, 403, 429 and 5xx.
      const kept = [refused(400), refused(403), refused(429), refused(500), refused(503), FAILED].map((result) =>
        playerReducer(out, answer(2, result, failedAt)));
      for (const state of kept) {
        expect(state).toEqual({ ...out, request: null, clock: { due: after(30 * SECOND, failedAt), expires: out.clock?.expires } });
        expect(playerReducer(state, tick(after(30 * SECOND - 1, failedAt)))).toBe(state);
        expect(playerReducer(state, tick(after(30 * SECOND, failedAt))).request).toEqual({ id: 3, reason: "renew" });
      }
    });

    it("a background renewal that fails after hls.js stopped shows P4", () => {
      // The links ran out before the renewal came back: hls.js was refused, and has stopped loading.
      const halted = run(renewing(), report(refusal(534), after(SECOND, DUE)));
      expect(halted.halted).toBe(true);
      const results: readonly SessionResult[] = [refused(503), refused(429), refused(403), refused(500), FAILED];
      const shown = results.map((result) => playerReducer(halted, answer(2, result, after(2 * SECOND, DUE))));
      expect(shown.map(({ phase, error }) => [phase, error])).toEqual([["error", "b"], ["error", "c"], ["error", "a"], ["error", "a"], ["error", "a"]]);
    });

    it("a background 401 shows d and a background 404 re-reads", () => {
      const out = renewing();
      expect(playerReducer(out, answer(2, refused(401), after(SECOND, DUE)))).toMatchObject({
        phase: "error", error: "d", playback: null, request: null,
      });
      const reread = playerReducer(out, answer(2, refused(404), after(SECOND, DUE)));
      expect(reread).toMatchObject({ phase: "rereading", error: null, rereadOf: 2, playback: null, request: null, playing: false });
      // Nothing plays any more, so the tab coming back asks for nothing while the lesson is read again.
      expect(playerReducer(reread, tick(after(5 * SECOND, DUE)))).toBe(reread);
    });

    it("404 re-reads, sets rereadOf, and a fresh media object or 15 s shows a", () => {
      const reread = rereading();
      expect(reread).toMatchObject({ phase: "rereading", error: null, rereadOf: 1, playback: null, request: null });
      expect(viewOf(reread).overlay).toEqual({ kind: "loading", dim: false, slow: false });
      // The lesson still has its uploaded video (a fresh media object), or nothing new came in 15 s.
      const ends: readonly PlayerAction[] = [{ type: "mediaChanged" }, { type: "rereadTimeout" }];
      for (const ended of ends) {
        expect(playerReducer(reread, ended)).toMatchObject({ phase: "error", error: "a", rereadOf: null });
      }
      // Outside a re-read, neither means anything.
      const playing = watching();
      for (const ended of ends) expect(playerReducer(playing, ended)).toBe(playing);
    });

    // Security review F2b, NOTE 1 (board F2bN): the session route answers its 404 before its rate
    // limit, and the catalog reload a re-read sets off has none, so only the player keeps a 404, a
    // re-read and a remount from looping. Nothing that comes without the learner may ask then.
    it("rereading, and the error a after it, never ask for a session without the learner", () => {
      // The first request refused with 404, and a renewal refused with 404 while the video played,
      // whose instance still reports until its cleanup runs.
      const out = renewing();
      const rereads: ReadonlyArray<readonly [PlayerState, Playback | null]> = [[rereading(), null], [run(out, answer(2, refused(404), DUE)), playbackOf(out)]];
      const starts = rereads.flatMap(([reread, before]) =>
        [reread, run(reread, { type: "rereadTimeout" }), run(reread, { type: "mediaChanged" })].map((state) => [state, before] as const));
      expect(starts.map(([{ phase, error, request }]) => [phase, error, request])).toEqual([
        ["rereading", null, null], ["error", "a", null], ["error", "a", null],
        ["rereading", null, null], ["error", "a", null], ["error", "a", null],
      ]);
      const due = after(SECOND, DUE);
      const reports: readonly PlayerReport[] = [
        { kind: "ready" }, { kind: "play" }, { kind: "playing" }, { kind: "pause" }, { kind: "ended" }, { kind: "unsupported" },
        { kind: "buffered", start: 0 }, refusal(12), refusal(null), refusal(12, 401), refusal(12, 429), zero(12), { kind: "failed", status: 503, at: 12 },
      ];
      const results: readonly SessionResult[] = [okAt(due), okAt(due, { version: NEW_VERSION }), refused(404), FAILED];
      for (const [state, before] of starts) {
        // Every report, naming the current playback (with none, run names a stopped instance's) and
        // the one before the 404; stale answers; the slow line; ticks with the renewal due; and the
        // re-read's two ends. The ticks come after the reports, so a report that played again shows.
        const actions: readonly ActionToRun[] = [
          ...reports.map((sent) => report(sent, due)),
          ...(before === null ? [] : reports.map((sent) => reportFrom(before, sent, due))),
          ...[...new Set([1, 2, state.nextId])].flatMap((id) => results.map((result) => answer(id, result, due))),
          { type: "slow" }, tick(due), tick(EXPIRED), { type: "rereadTimeout" }, { type: "mediaChanged" },
        ];
        // Each on its own, and all of them one after another.
        expect(actions.filter((action) => run(state, action).request !== null)).toEqual([]);
        const passed = actions.reduce<readonly PlayerState[]>((states, action) => [...states, run(states.at(-1) ?? state, action)], [state]);
        expect(passed.filter(({ request }) => request !== null)).toEqual([]);
      }
    });
  });

  describe("player reports", () => {
    it("ready turns opening into idle and changes nothing elsewhere", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(run(answered, report({ kind: "ready" })).phase).toBe("idle");
      // A carry instance parses its playlist while the learner starts or watches.
      for (const state of [idle(), run(idle(), report({ kind: "play" })), watching()]) {
        expect(run(state, report({ kind: "ready" }))).toBe(state);
      }
      // Before the first session no hls.js runs, so a report then is stale too.
      const opening = initialPlayerState();
      expect(run(opening, report({ kind: "ready" }))).toBe(opening);
    });

    it("play from opening or idle shows starting", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(run(answered, report({ kind: "play" }))).toMatchObject({ phase: "starting", request: null });
      expect(run(idle(), report({ kind: "play" }))).toMatchObject({ phase: "starting", request: null });
      // Play after a pause, before the renewal time, changes nothing.
      const paused = run(watching(), report({ kind: "pause" }));
      expect(run(paused, report({ kind: "play" }, NOT_YET_DUE))).toBe(paused);
    });

    it("playing shows watching", () => {
      const starting = run(idle(), report({ kind: "play" }));
      expect(run(starting, report({ kind: "playing" }))).toMatchObject({ phase: "watching", playing: true });
      const playing = watching();
      expect(run(playing, report({ kind: "playing" }))).toBe(playing);
    });

    it("pause stops playing, and starting goes back to idle", () => {
      expect(run(watching(), report({ kind: "pause" }))).toMatchObject({ phase: "watching", playing: false });
      // A play() the browser refused counts as a pause (D6).
      const starting = run(idle(), report({ kind: "play" }));
      expect(run(starting, report({ kind: "pause" }))).toMatchObject({ phase: "idle", playing: false });
    });

    it("ended stops playing", () => {
      const ended = run(watching(), report({ kind: "ended" }));
      expect(ended).toMatchObject({ phase: "watching", playing: false });
      expect(run(ended, report({ kind: "ended" }))).toBe(ended);
    });

    it("one refusal asks once; a second before any fragment buffers shows a", () => {
      // A refused fragment, at another place the second time, and a refused playlist, which has none.
      const places: ReadonlyArray<readonly [first: number | null, second: number | null]> = [[12, 40], [null, null]];
      for (const [first, second] of places) {
        const asked = run(watching(), report(refusal(first), REFUSED_AT));
        expect(asked).toMatchObject({
          phase: "watching", request: { id: 2, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: first, halted: false,
        });
        const carried = playerReducer(asked, answer(2, okAt(CARRIED_AT, { src: RENEWED_SRC }), CARRIED_AT));
        expect(carried).toMatchObject({ request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
        expect(run(carried, report(refusal(second), after(SECOND, CARRIED_AT)))).toMatchObject({
          phase: "error", error: "a", request: null, playback: null,
        });
      }
    });

    it("a buffered fragment restores the budget", () => {
      const restored = run(carriedOn(), report({ kind: "buffered", start: 18 }, after(SECOND, CARRIED_AT)));
      expect(restored).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: null });
      // So a refusal somewhere else asks again.
      const askedAgain = run(restored, report(refusal(40), after(10 * SECOND, CARRIED_AT)));
      expect(askedAgain).toMatchObject({ request: { id: 3, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 40 });
      // A report that changes nothing returns the same state, so React skips the render.
      expect(run(restored, report({ kind: "buffered", start: 24 }))).toBe(restored);
      const playing = watching();
      expect(run(playing, report({ kind: "buffered", start: 6 }))).toBe(playing);
    });

    it("a fragment at or after the refused place, less 1 s, clears it", () => {
      // Refused at 12: a fragment from 10.99 restores the budget but keeps the place.
      const before = run(carriedOn(), report({ kind: "buffered", start: 10.99 }));
      expect(before).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: 12 });
      expect(run(before, report({ kind: "buffered", start: 11 }))).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: null });
    });

    it("a second refusal at the same place after a new session shows P4 a", () => {
      // A fragment before the refused one buffers with the new links: the budget comes back, but
      // the same fragment refused again is the same problem, not a new one (D4).
      const progressed = run(carriedOn(), report({ kind: "buffered", start: 6 }));
      expect(progressed).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: 12 });
      // Within 1 s either side, edges included.
      for (const at of [12, 11, 13, 12.5]) {
        expect(run(progressed, report(refusal(at), after(10 * SECOND, CARRIED_AT)))).toMatchObject({ phase: "error", error: "a" });
      }
    });

    it("a refusal at another place after a buffered fragment asks once more", () => {
      const progressed = run(carriedOn(), report({ kind: "buffered", start: 6 }));
      // More than 1 s from the refused place, either side, or a playlist, which has no place.
      for (const at of [13.01, 10.99, 30, null]) {
        expect(run(progressed, report(refusal(at), after(10 * SECOND, CARRIED_AT)))).toMatchObject({
          phase: "watching", request: { id: 3, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: at,
        });
      }
      // And the same place too, once a fragment at or after it (less 1 s) has buffered.
      const pastIt = run(progressed, report({ kind: "buffered", start: 11 }));
      expect(run(pastIt, report(refusal(12), after(10 * SECOND, CARRIED_AT))).request).toEqual({ id: 3, reason: "refused" });
    });

    it("a refusal while a request is out is ignored and marks hls.js halted", () => {
      // A background renewal is out, or the new session a first refusal asked for.
      for (const out of [renewing(), refusedOnce()]) {
        const halted = run(out, report(refusal(36), after(2 * SECOND, DUE)));
        expect(halted).toEqual({ ...out, halted: true });
        // A second one changes nothing more.
        expect(run(halted, report(refusal(42), after(3 * SECOND, DUE)))).toBe(halted);
      }
    });

    it("status 0 after the renewal time asks once, and before it shows a", () => {
      const playing = watching();
      const asked = run(playing, report(zero(534), DUE));
      expect(asked).toMatchObject({ phase: "watching", request: { id: 2, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 534 });
      // Once: another 0 before the answer asks for nothing more.
      const again = run(asked, report(zero(534), after(SECOND, DUE)));
      expect(again.request).toEqual({ id: 2, reason: "refused" });
      expect(again.nextId).toBe(asked.nextId);
      // A session that arrives with 10 s left has run out before its renewal is due (30 s at the soonest).
      const short = run(initialPlayerState(), answer(1, okAt(OPENED, { lasts: 10 })), report({ kind: "ready" }), report({ kind: "play" }));
      expect(run(short, report(zero(6), after(10 * SECOND))).request).toEqual({ id: 2, reason: "refused" });
      // Before the renewal time, a 0 is the network failing: P4 a.
      expect(run(playing, report(zero(534), NOT_YET_DUE))).toMatchObject({ phase: "error", error: "a", request: null });
      expect(run(short, report(zero(6), after(10 * SECOND - 1)))).toMatchObject({ phase: "error", error: "a" });
    });

    it("status 0 while a session request is out is ignored when the renewal is due", () => {
      const out = renewing();
      expect(run(out, report(zero(534), after(SECOND, DUE)))).toEqual({ ...out, halted: true });
    });

    it("statuses map to d, c, b and a", () => {
      // Every foreground answer: to the first request, to play after expiry, to a refusal's request
      // and to Try again. Only a renewal's failure can leave the video playing (D3).
      const answers: ReadonlyArray<readonly [result: SessionResult, error: PlayerError]> = [
        [refused(401), "d"], [refused(429), "c"], [refused(503), "b"], [refused(400), "a"], [refused(403), "a"], [refused(500), "a"], [FAILED, "a"],
      ];
      const paused = run(watching(), report({ kind: "pause" }, after(MINUTE)));
      const foreground = [
        initialPlayerState(),
        run(paused, report({ kind: "play" }, EXPIRED)),
        refusedOnce(),
        run(watching(), report(refusal(12, 429)), { type: "retry" }),
      ];
      expect(foreground.map((state) => requestOf(state).reason)).toEqual(["open", "play", "refused", "retry"]);
      for (const state of foreground) {
        const fromAnswers = answers.map(([result]) => playerReducer(state, answer(requestOf(state).id, result, after(SECOND, EXPIRED))));
        expect(fromAnswers.map(({ phase, error }) => [phase, error])).toEqual(answers.map(([, error]) => ["error", error]));
      }
      // hls.js's reports, before the renewal time.
      const reports: ReadonlyArray<readonly [sent: PlayerReport, error: PlayerError]> = [
        [refusal(12, 401), "d"],
        [refusal(12, 429), "c"],
        [{ kind: "failed", status: 503, at: 12 }, "b"],
        [{ kind: "failed", status: 404, at: null }, "a"],
        [{ kind: "failed", status: 500, at: 12 }, "a"],
        [{ kind: "failed", status: null, at: 12 }, "a"],
      ];
      const fromReports = reports.map(([sent]) => run(watching(), report(sent, NOT_YET_DUE)));
      expect(fromReports.map(({ phase, error }) => [phase, error])).toEqual(reports.map(([, error]) => ["error", error]));
      // Every status maps as errorForStatus maps it, so the reducer and playback-errors.ts can never
      // disagree: an answer's, but for 404, which re-reads, and an hls.js failure's, before the renewal time.
      const statuses = Array.from({ length: 600 }, (_, status) => status);
      const answered = statuses.filter((status) => status !== 404)
        .filter((status) => playerReducer(initialPlayerState(), answer(1, refused(status))).error !== errorForStatus(status));
      const playing = watching();
      const reported = statuses
        .filter((status) => run(playing, report({ kind: "failed", status, at: 12 }, NOT_YET_DUE)).error !== errorForStatus(status));
      expect([answered, reported]).toEqual([[], []]);
    });

    it("unsupported shows a", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(run(answered, report({ kind: "unsupported" }))).toMatchObject({ phase: "error", error: "a", playback: null });
    });

    it("errors stop hls.js but keep the player mounted", () => {
      const failed = run(watching(), report({ kind: "failed", status: 500, at: 30 }));
      // It neither leaves full screen nor remounts the video: only a new version and Try again do (D5).
      expect(failed).toMatchObject({ phase: "error", error: "a", playback: null, request: null, playing: false, fullscreenExits: 0, mountKey: 0 });
      expect(viewOf(failed)).toMatchObject({ showPlayer: true, videoHidden: true });
      // What the stopped instance still sends before its cleanup runs changes nothing.
      const late: readonly PlayerReport[] = [
        { kind: "playing" }, { kind: "play" }, { kind: "buffered", start: 36 }, refusal(36), zero(36), { kind: "ended" }, { kind: "ready" },
      ];
      for (const sent of late) expect(run(failed, report(sent, EXPIRED))).toBe(failed);
    });

    // 4.2.12's review, S1: React runs the replaced instance's cleanup only once it has committed the
    // new playback, so until then that instance still reports, naming the playback it started with.
    // The swaps: play after expiry answered with the same version, so the player carries on, and a
    // renewal answered with a new version. Each report comes a second after the answer.
    function swaps(): ReadonlyArray<{ readonly replaced: Playback; readonly swapped: PlayerState; readonly at: ClockReading }> {
      const pressed = run(watching(), report({ kind: "pause" }, after(MINUTE)), report({ kind: "play" }, EXPIRED));
      const carriedAt = after(SECOND, EXPIRED);
      const carried = playerReducer(pressed, answer(2, okAt(carriedAt, { src: RENEWED_SRC }), carriedAt));
      const out = renewing();
      const updated = playerReducer(out, answer(2, okAt(DUE, { src: RENEWED_SRC, version: NEW_VERSION }), DUE));
      return [
        { replaced: playbackOf(pressed), swapped: carried, at: after(SECOND, carriedAt) },
        { replaced: playbackOf(out), swapped: updated, at: after(SECOND, DUE) },
      ];
    }
    // A refusal, a 0 that the replaced instance counted by its own clock (the review's second variant), another failure and a first frame.
    const SWAP_REPORTS: readonly PlayerReport[] = [refusal(36), zero(36), { kind: "failed", status: 500, at: 36 }, { kind: "playing" }];

    it("a report from a replaced instance changes nothing", () => {
      for (const { replaced, swapped, at } of swaps()) {
        expect(swapped.playback).not.toBe(replaced);
        // Only the very object counts: a copy of the current playback, equal field for field, is another instance's.
        for (const from of [replaced, { ...playbackOf(swapped) }]) {
          for (const sent of SWAP_REPORTS) expect(playerReducer(swapped, reportFrom(from, sent, at))).toBe(swapped);
        }
      }
    });

    it("a report from the current instance acts as before", () => {
      const all = swaps();
      expect(all.map(({ swapped }) => [swapped.phase, swapped.playback?.resume])).toEqual([["starting", "carry"], ["opening", "start"]]);
      for (const { swapped, at } of all) {
        const acted = SWAP_REPORTS.map((sent) => playerReducer(swapped, reportFrom(playbackOf(swapped), sent, at)));
        // The budget is whole, so a refusal asks once; the new session's renewal is far off, so a 0 is the network failing.
        expect(acted.map(({ phase, error, request, playing }) => ({ phase, error, request, playing }))).toEqual([
          { phase: swapped.phase, error: null, request: { id: 3, reason: "refused" }, playing: false },
          { phase: "error", error: "a", request: null, playing: false },
          { phase: "error", error: "a", request: null, playing: false },
          { phase: "watching", error: null, request: null, playing: true },
        ]);
      }
    });
  });

  describe("renewals", () => {
    it("due while playing renews with no overlay", () => {
      const playing = watching();
      expect(playerReducer(playing, tick(NOT_YET_DUE))).toBe(playing);
      const renewal = playerReducer(playing, tick(DUE));
      expect(renewal).toMatchObject({ phase: "watching", playing: true, request: { id: 2, reason: "renew" } });
      expect(viewOf(renewal).overlay).toEqual({ kind: "none" });
      // One request at a time, whether a tick comes while it is out or a pause and a play.
      expect(playerReducer(renewal, tick(after(SECOND, DUE)))).toBe(renewal);
      const paused = run(renewal, report({ kind: "pause" }, after(SECOND, DUE)));
      expect(run(paused, report({ kind: "play" }, after(2 * SECOND, DUE)))).toBe(paused);
      // While paused or ended, nothing happens until play.
      for (const stopped of [report({ kind: "pause" }), report({ kind: "ended" })]) {
        const still = run(playing, stopped);
        expect(playerReducer(still, tick(EXPIRED))).toBe(still);
      }
      // A session with 10 s left runs out before its renewal is due, and a tick still waits for the
      // renewal time, so timed renewals keep their 30 s floor (security review F2).
      const short = run(initialPlayerState(), answer(1, okAt(OPENED, { lasts: 10 })), report({ kind: "ready" }), report({ kind: "play" }), report({ kind: "playing" }));
      expect(playerReducer(short, tick(after(10 * SECOND)))).toBe(short);
      expect(playerReducer(short, tick(after(30 * SECOND))).request).toEqual({ id: 2, reason: "renew" });
    });

    it("play after expiry shows P2 a and renews", () => {
      const paused = run(watching(), report({ kind: "pause" }, after(MINUTE)));
      const pressed = run(paused, report({ kind: "play" }, EXPIRED));
      expect(pressed).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
      expect(viewOf(pressed).overlay).toEqual({ kind: "loading", dim: true, slow: false });
      // Pausing and pressing play again while that request is out asks for nothing more.
      const pausedAgain = run(pressed, report({ kind: "pause" }, after(SECOND, EXPIRED)));
      expect(run(pausedAgain, report({ kind: "play" }, after(2 * SECOND, EXPIRED)))).toMatchObject({
        phase: "starting", request: { id: 2, reason: "play" }, nextId: 3,
      });
      // The answer carries on from where the learner was.
      const carried = playerReducer(pressed, answer(2, okAt(EXPIRED, { src: RENEWED_SRC }), EXPIRED));
      expect(carried).toMatchObject({ phase: "starting", request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
      // From idle too: the page was opened, and play pressed after the session ran out.
      expect(run(idle(), report({ kind: "play" }, EXPIRED))).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
    });

    it("play inside the window renews in the background", () => {
      const inside = after(545 * SECOND);
      const paused = run(watching(), report({ kind: "pause" }, after(MINUTE)));
      const pressed = run(paused, report({ kind: "play" }, inside));
      expect(pressed).toMatchObject({ phase: "watching", request: { id: 2, reason: "renew" } });
      expect(viewOf(pressed).overlay).toEqual({ kind: "none" });
      // From idle, play shows starting as always, and the renewal still goes in the background.
      const starting = run(idle(), report({ kind: "play" }, inside));
      expect(starting).toMatchObject({ phase: "starting", request: { id: 2, reason: "renew" } });
      // A failure leaves the video playing, as for any background renewal.
      const playing = run(pressed, report({ kind: "playing" }, inside));
      expect(playerReducer(playing, answer(2, refused(503), after(SECOND, inside)))).toMatchObject({
        phase: "watching", playing: true, error: null, request: null,
      });
      // So does one before the first frame, while nothing plays yet: the links still work, so it tries again in 30 s.
      const failedAt = after(SECOND, inside);
      expect(playerReducer(starting, answer(2, refused(503), failedAt))).toEqual({
        ...starting, request: null, clock: { due: after(30 * SECOND, failedAt), expires: starting.clock?.expires },
      });
    });

    // Security review F2: a session can arrive with no time left as this computer counts it, with
    // no usable Date header and a learner's clock fast by more than the token's life, or with a
    // proxy's Date that far ahead. Its links still work: only the count is wrong. Asking on every
    // play would loop at the speed of a round trip, until the route's 30 a minute showed P4 c.
    type Skew = { readonly dateHeader: (serverTime: number) => number | null; readonly wall: (serverTime: number) => number };
    const ALREADY_EXPIRED: readonly Skew[] = [
      { dateHeader: () => null, wall: (serverTime) => serverTime + 15 * MINUTE },
      { dateHeader: (serverTime) => serverTime + 15 * MINUTE, wall: (serverTime) => serverTime },
    ];

    /** The readings and answers of a page view whose clocks are skewed so, counted from its first answer. */
    function skewed({ dateHeader, wall }: Skew) {
      const at = (elapsed: number): ClockReading => reading(wall(SERVER_NOW + elapsed), OPENED.mono + elapsed);
      const answerAt = (id: number, elapsed: number): PlayerAction =>
        answer(id, ok(session({ issued: SERVER_NOW + elapsed }), dateHeader(SERVER_NOW + elapsed)), at(elapsed));
      return { at, answerAt, opened: run(initialPlayerState(), answerAt(1, 0), report({ kind: "ready" }, at(100))) };
    }

    it("a session that arrives already expired does not ask again on the play its carry starts", () => {
      for (const skew of ALREADY_EXPIRED) {
        const { at, answerAt, opened } = skewed(skew);
        expect(opened.clock !== null && isExpired(opened.clock, at(100))).toBe(true);
        // The first play doesn't ask either: the renewal is due only 30 s after the answer.
        const paused = run(opened, report({ kind: "play" }, at(SECOND)), report({ kind: "playing" }, at(1_500)), report({ kind: "pause" }, at(39 * SECOND)));
        expect(paused).toMatchObject({ phase: "watching", request: null, nextId: 2 });
        // 40 s in, play: expired, and the renewal is due. One request, with reason play.
        const pressed = run(paused, report({ kind: "play" }, at(40 * SECOND)));
        expect(pressed).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
        const carried = playerReducer(pressed, answerAt(2, 40_200));
        expect(carried).toMatchObject({ request: null, playback: { resume: "carry" } });
        // The new session has no time left either, so the play its carry starts asks for nothing.
        const resumed = run(carried, report({ kind: "play" }, at(40_300)));
        expect(resumed).toMatchObject({ request: null, nextId: carried.nextId });
      }
    });

    it("play after expiry asks at most once per 30 s whatever the clocks say", () => {
      for (const skew of ALREADY_EXPIRED) {
        const { at, answerAt, opened } = skewed(skew);
        const asked: number[] = [];
        const step = (state: PlayerState, action: ActionToRun, elapsed: number): PlayerState => {
          const next = run(state, action);
          if (next.nextId > state.nextId) asked.push(elapsed);
          return next;
        };
        // For three minutes the learner presses play every second, pausing first. Each request is
        // answered 200 ms later with another session that has no time left, whose carry plays at once.
        let state = opened;
        for (let elapsed = SECOND; elapsed <= 3 * MINUTE; elapsed += SECOND) {
          state = step(step(state, report({ kind: "pause" }, at(elapsed - 500)), elapsed - 500), report({ kind: "play" }, at(elapsed)), elapsed);
          if (state.request !== null) {
            state = step(step(state, answerAt(state.request.id, elapsed + 200), elapsed + 200), report({ kind: "play" }, at(elapsed + 300)), elapsed + 300);
          }
        }
        const gaps = asked.slice(1).map((time, index) => time - asked[index]);
        expect(asked.length).toBeGreaterThan(1);
        expect(gaps.filter((gap) => gap < 30 * SECOND)).toEqual([]);
      }
    });

    it("renewalDueOrExpired answers link.renewalDue: due or expired, and false without a session", () => {
      const playing = watching();
      expect(renewalDueOrExpired(playing, NOT_YET_DUE)).toBe(false);
      expect(renewalDueOrExpired(playing, DUE)).toBe(true);
      expect(renewalDueOrExpired(playing, EXPIRED)).toBe(true);
      // A session with 10 s left runs out before its renewal is due, and that counts too.
      const short = playerReducer(initialPlayerState(), answer(1, okAt(OPENED, { lasts: 10 })));
      expect(short.clock !== null && isDue(short.clock, after(10 * SECOND))).toBe(false);
      expect(renewalDueOrExpired(short, after(10 * SECOND - 1))).toBe(false);
      expect(renewalDueOrExpired(short, after(10 * SECOND))).toBe(true);
      // Without a session, or without a clock, nothing is due.
      expect(renewalDueOrExpired(initialPlayerState(), EXPIRED)).toBe(false);
      expect(renewalDueOrExpired({ session: null, clock: playing.clock }, EXPIRED)).toBe(false);
      expect(renewalDueOrExpired({ session: playing.session, clock: null }, EXPIRED)).toBe(false);
    });
  });

  describe("other actions", () => {
    it("the slow line only in loading phases", () => {
      const slowOpening = playerReducer(initialPlayerState(), { type: "slow" });
      expect(slowOpening.slow).toBe(true);
      expect(viewOf(slowOpening).overlay).toEqual({ kind: "loading", dim: false, slow: true });
      expect(playerReducer(slowOpening, { type: "slow" })).toBe(slowOpening);
      expect(playerReducer(run(idle(), report({ kind: "play" })), { type: "slow" }).slow).toBe(true);
      expect(playerReducer(rereading(), { type: "slow" }).slow).toBe(true);
      for (const state of [idle(), watching(), playerReducer(initialPlayerState(), answer(1, refused(503)))]) {
        expect(playerReducer(state, { type: "slow" })).toBe(state);
      }
      // Every phase change clears it: the first answer keeps the phase, and ready changes it.
      const answered = playerReducer(slowOpening, answer(1, okAt(OPENED)));
      expect(answered.slow).toBe(true);
      expect(run(answered, report({ kind: "ready" })).slow).toBe(false);
    });

    it("Try again carries, remounts and resets the budget", () => {
      // Refused at 12, so a new session is asked for; refused again while it is out, so hls.js has
      // halted; then that session fails: P4 a, with the budget spent, the place kept and hls.js halted.
      const halted = run(refusedOnce(), report(refusal(18), after(500, REFUSED_AT)));
      const failed = playerReducer(halted, answer(2, refused(500), CARRIED_AT));
      expect(failed).toMatchObject({ phase: "error", error: "a", refusedSinceProgress: true, lastRefusedAt: 12, halted: true, mountKey: 0 });
      const retried = playerReducer(failed, { type: "retry" });
      expect(retried).toEqual({
        ...failed,
        phase: "opening",
        error: null,
        request: { id: 3, reason: "retry" },
        nextId: 4,
        mountKey: 1,
        refusedSinceProgress: false,
        lastRefusedAt: null,
        halted: false,
      });
      expect(viewOf(retried)).toMatchObject({ overlay: { kind: "loading", dim: true, slow: false }, videoHidden: false, showPlayer: true, retryReloads: false });
      // The same version carries on from where the learner was, still opening until hls.js is ready.
      const answeredAt = after(5 * SECOND, CARRIED_AT);
      expect(playerReducer(retried, answer(3, okAt(answeredAt, { src: RENEWED_SRC }), answeredAt))).toMatchObject({
        phase: "opening", request: null, playback: { src: RENEWED_SRC, resume: "carry" },
      });
    });

    it("retry after a caught error changes nothing, and viewOf says Try again reloads", () => {
      const caught = playerReducer(watching(), { type: "caught" });
      expect(playerReducer(caught, { type: "retry" })).toBe(caught);
      expect(viewOf(caught).retryReloads).toBe(true);
      expect(viewOf(watching()).retryReloads).toBe(false);
    });

    // Try again shows only under an error, so a retry anywhere else is a stale click: asking again
    // would only spend a session request and remount the video.
    it("retry outside an error changes nothing", () => {
      for (const state of [initialPlayerState(), idle(), watching(), renewing(), rereading()]) {
        expect(playerReducer(state, { type: "retry" })).toBe(state);
      }
    });

    it("a caught error shows a", () => {
      for (const state of [initialPlayerState(), watching(), renewing(), rereading(), run(watching(), report(refusal(12, 401)))]) {
        const caught = playerReducer(state, { type: "caught" });
        // No remount: a failed chunk would throw again at once and be caught again (D9).
        expect(caught).toMatchObject({ phase: "error", error: "a", caught: true, playback: null, request: null, rereadOf: null, mountKey: state.mountKey });
        expect(viewOf(caught).overlay).toEqual({ kind: "error", error: "a" });
      }
    });

    it("Dismiss hides the note", () => {
      const replaced = playerReducer(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION }), DUE));
      const dismissed = playerReducer(replaced, { type: "dismiss" });
      expect(dismissed).toEqual({ ...replaced, updatedNote: false });
      expect(viewOf(dismissed).note).toBeNull();
      expect(playerReducer(dismissed, { type: "dismiss" })).toBe(dismissed);
    });
  });

  describe("viewOf", () => {
    it("shows loading in opening, starting and rereading, dimmed over a known poster", () => {
      const opening = viewOf(initialPlayerState());
      expect(opening).toEqual({
        overlay: { kind: "loading", dim: false, slow: false },
        videoHidden: false,
        showPlayer: false,
        poster: undefined,
        note: null,
        retryReloads: false,
      });
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(viewOf(answered).overlay).toEqual({ kind: "loading", dim: true, slow: false });
      expect(viewOf(run(idle(), report({ kind: "play" }))).overlay).toEqual({ kind: "loading", dim: true, slow: false });
      // A render with no poster dims nothing.
      const noPoster = run(initialPlayerState(), answer(1, okAt(OPENED, { poster: null })), { type: "slow" });
      expect(viewOf(noPoster).overlay).toEqual({ kind: "loading", dim: false, slow: true });
      // A renewal refused with 404 re-reads over the poster the player already has, with the player
      // still mounted and its box on show, so a re-read doesn't take the learner out of full screen (D5).
      const reread = playerReducer(renewing(), answer(2, refused(404), DUE));
      expect(viewOf(reread)).toEqual({
        overlay: { kind: "loading", dim: true, slow: false },
        videoHidden: false,
        showPlayer: true,
        poster: `${POSTER}?v=${VERSION}`,
        note: null,
        retryReloads: false,
      });
    });

    it("shows the error kind in error, with the video box hidden", () => {
      const errors: ReadonlyArray<readonly [status: number, error: PlayerError]> = [[401, "d"], [429, "c"], [503, "b"], [500, "a"]];
      for (const [status, error] of errors) {
        const overlay: OverlayView = { kind: "error", error };
        expect(viewOf(playerReducer(initialPlayerState(), answer(1, refused(status))))).toMatchObject({ overlay, videoHidden: true });
      }
      // hls.js's errors too, with the player still mounted under the overlay.
      expect(viewOf(run(idle(), report({ kind: "failed", status: null, at: null })))).toMatchObject({
        overlay: { kind: "error", error: "a" }, videoHidden: true, showPlayer: true,
      });
    });

    it("shows nothing over the video in idle and watching", () => {
      for (const state of [idle(), watching(), renewing(), run(watching(), report({ kind: "pause" }))]) {
        expect(viewOf(state)).toMatchObject({ overlay: { kind: "none" }, videoHidden: false, showPlayer: true });
      }
    });

    it("mounts the player once a session exists, with the poster from posterUrl", () => {
      const first = session();
      const answered = viewOf(playerReducer(initialPlayerState(), answer(1, ok(first, SERVER_NOW))));
      expect(answered).toMatchObject({ showPlayer: true, poster: posterUrl(first) });
      expect(answered.poster).toBe(`${POSTER}?v=${VERSION}`);
      // A render with no poster gives none.
      const noPoster = viewOf(playerReducer(initialPlayerState(), answer(1, okAt(OPENED, { poster: null }))));
      expect(noPoster).toMatchObject({ showPlayer: true, poster: undefined });
      // A new version's poster comes with its own version.
      const replaced = viewOf(playerReducer(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION }), DUE)));
      expect(replaced.poster).toBe(`${POSTER}?v=${NEW_VERSION}`);
    });
  });
});
