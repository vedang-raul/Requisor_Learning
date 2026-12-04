// The lesson player's state machine (plan task 4.2.12, decisions D2 to D7, D9 and D12). The
// reducer is pure and takes the time from its actions' clock readings, so these tests reach each
// state by running real actions through it, with frozen readings, and never fake Date, timers or
// fetch. Each test is named after the transition it pins. Two pin security review F2's fix to the
// play rule, and the last describe pins that src/lib/player takes nothing from src/components.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as ts from "typescript";
import type { PlayerReport } from "@/lib/player/hls-controller";
import { posterUrl } from "@/lib/player/page-actions";
import { errorForStatus, type PlayerError } from "@/lib/player/playback-errors";
import type { PlaybackSession, SessionResult } from "@/lib/player/playback-session";
import {
  initialPlayerState,
  playerReducer,
  renewalDueOrExpired,
  viewOf,
  type OverlayView,
  type PlayerAction,
  type PlayerState,
  type SessionRequest,
} from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { isDue, isExpired, renewalClock, type ClockReading } from "@/lib/player/renewal";
import { moduleReferences } from "../media/fixtures/module-references";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// The server's clock when the first answer left it, as its Date header gives it.
const SERVER_NOW = Date.parse("2026-12-03T17:00:00.000Z");

// Frozen, so a reducer that wrote into a reading would throw.
const reading = (wall: number, mono: number): ClockReading => Object.freeze({ wall, mono });
// When the first answer arrived, on a computer whose wall clock agrees with the server's.
const OPENED = reading(SERVER_NOW, 4_000);
// A reading the given milliseconds after another, on both clocks.
const after = (ms: number, from: ClockReading = OPENED): ClockReading => reading(from.wall + ms, from.mono + ms);
// A 600 s session renews 540 s after its answer and runs out at 600 s (renewal.ts).
const NOT_YET_DUE = after(540 * SECOND - 1);
const DUE = after(540 * SECOND);
const EXPIRED = after(600 * SECOND);

const VERSION = "0123456789abcdef";
const NEW_VERSION = "fedcba9876543210";
const THIRD_VERSION = "00112233445566ab";
const POSTER = "/api/media/lessons/lesson-1/poster/";
// The master playlist under a later session's token.
const RENEWED_SRC = "/api/media/play/eyJ2IjoyfQ.c2lnbmF0dXJl/master.m3u8";

type SessionSettings = {
  readonly src?: string;
  readonly version?: string;
  readonly poster?: string | null;
  /** When the server issued it, on the server's clock. */
  readonly issued?: number;
  /** How long its token lasts, in seconds. */
  readonly lasts?: number;
};

/** A session as readPlaybackSession lets it through, with expiresAt written as the route writes it. */
const session = ({ src = PLAYLIST_SRC, version = VERSION, poster = POSTER, issued = SERVER_NOW, lasts = 600 }: SessionSettings = {}): PlaybackSession =>
  Object.freeze({ src, poster, version, expiresAt: new Date(issued + lasts * SECOND).toISOString() });

const ok = (answered: PlaybackSession, serverNow: number | null): SessionResult => ({ kind: "ok", session: answered, serverNow });
/** The route's answer at the reading given, from a server whose clock agrees with the learner's. */
const okAt = (at: ClockReading, settings: SessionSettings = {}): SessionResult => ok(session({ issued: at.wall, ...settings }), at.wall);
const refused = (status: number): SessionResult => ({ kind: "refused", status });
const FAILED: SessionResult = { kind: "failed" };

const answer = (id: number, result: SessionResult, at: ClockReading = OPENED): PlayerAction => ({ type: "session", id, result, at });
const report = (sent: PlayerReport, at: ClockReading = OPENED): PlayerAction => ({ type: "player", report: sent, at });
const tick = (at: ClockReading): PlayerAction => ({ type: "tick", at });
const refusal = (at: number | null, status: 401 | 403 | 429 = 403): PlayerReport => ({ kind: "refused", status, at });
const zero = (at: number | null): PlayerReport => ({ kind: "failed", status: 0, at });

const run = (state: PlayerState, ...actions: readonly PlayerAction[]): PlayerState => actions.reduce(playerReducer, state);

/** The request the state has out: a failed expectation, not a throw, when there is none. */
function requestOf(state: PlayerState): SessionRequest {
  expect(state.request).not.toBeNull();
  return state.request as SessionRequest;
}

// P1: the first session arrived, hls.js parsed its playlist, and the player waits for play.
const idle = (): PlayerState => run(initialPlayerState(), answer(1, okAt(OPENED)), report({ kind: "ready" }));
const watching = (): PlayerState => run(idle(), report({ kind: "play" }), report({ kind: "playing" }));
// Playing, with a background renewal out as request 2: the timer found the renewal due.
const renewing = (): PlayerState => playerReducer(watching(), tick(DUE));
// The session route refused the first request with 404, so the lesson is being read again.
const rereading = (): PlayerState => playerReducer(initialPlayerState(), answer(1, refused(404)));
// hls.js was refused at the fragment starting at 12 s, a minute in: a new session is out as request 2.
const REFUSED_AT = after(MINUTE);
const refusedOnce = (): PlayerState => playerReducer(watching(), report(refusal(12), REFUSED_AT));
// That session came back with the same version, so the player carries on, with no fragment buffered yet.
const CARRIED_AT = after(SECOND, REFUSED_AT);
const carriedOn = (): PlayerState => playerReducer(refusedOnce(), answer(2, okAt(CARRIED_AT, { src: RENEWED_SRC }), CARRIED_AT));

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
      const signedOut = playerReducer(out, report(refusal(534, 401), after(SECOND, DUE)));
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
      expect(playerReducer(answered, report({ kind: "ready" }))).toMatchObject({ phase: "idle", playing: false, request: null });
    });

    it("the same version carries on and keeps full screen", () => {
      const renewed = session({ src: RENEWED_SRC, issued: DUE.wall });
      // hls.js still plays, and also once a refusal while the renewal was out has halted it.
      const out = renewing();
      for (const before of [out, playerReducer(out, report(refusal(534), after(SECOND, DUE)))]) {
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
      const paused = playerReducer(watching(), report({ kind: "pause" }, after(MINUTE)));
      const pressed = playerReducer(paused, report({ kind: "play" }, EXPIRED));
      expect(pressed).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
      // What hls.js still holds starts playing before the answer comes.
      const playing = playerReducer(pressed, report({ kind: "playing" }, after(SECOND, EXPIRED)));
      expect(playing.phase).toBe("watching");
      const answeredAt = after(2 * SECOND, EXPIRED);
      const carried = playerReducer(playing, answer(2, okAt(answeredAt, { src: RENEWED_SRC }), answeredAt));
      expect(carried).toMatchObject({ phase: "watching", playing: true, request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
    });

    it("a new version starts at 0, shows the note, leaves full screen and waits for play", () => {
      const out = renewing();
      const replacement = session({ src: RENEWED_SRC, version: NEW_VERSION, issued: DUE.wall });
      // Whether hls.js still plays or a refusal while the renewal was out has halted it.
      for (const before of [out, playerReducer(out, report(refusal(534), after(SECOND, DUE)))]) {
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
        expect(playerReducer(replaced, report({ kind: "ready" }, DUE)).phase).toBe("idle");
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
      const buffered = playerReducer(started, report({ kind: "buffered", start: 0 }, after(SECOND, CARRIED_AT)));
      expect(playerReducer(buffered, report(refusal(12), after(2 * SECOND, CARRIED_AT))).request).toEqual({ id: 3, reason: "refused" });
      // That session was the refusal's one new session, so a refusal before anything buffers still shows a.
      expect(replaced).toMatchObject({ lastRefusedAt: null, refusedSinceProgress: true });
      expect(playerReducer(started, report(refusal(30), after(SECOND, CARRIED_AT)))).toMatchObject({ phase: "error", error: "a" });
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
      const halted = playerReducer(renewing(), report(refusal(534), after(SECOND, DUE)));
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
  });

  describe("player reports", () => {
    it("ready turns opening into idle and changes nothing elsewhere", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(playerReducer(answered, report({ kind: "ready" })).phase).toBe("idle");
      // A carry instance parses its playlist while the learner starts or watches.
      for (const state of [idle(), playerReducer(idle(), report({ kind: "play" })), watching()]) {
        expect(playerReducer(state, report({ kind: "ready" }))).toBe(state);
      }
      // Before the first session no hls.js runs, so a report then is stale too.
      const opening = initialPlayerState();
      expect(playerReducer(opening, report({ kind: "ready" }))).toBe(opening);
    });

    it("play from opening or idle shows starting", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(playerReducer(answered, report({ kind: "play" }))).toMatchObject({ phase: "starting", request: null });
      expect(playerReducer(idle(), report({ kind: "play" }))).toMatchObject({ phase: "starting", request: null });
      // Play after a pause, before the renewal time, changes nothing.
      const paused = playerReducer(watching(), report({ kind: "pause" }));
      expect(playerReducer(paused, report({ kind: "play" }, NOT_YET_DUE))).toBe(paused);
    });

    it("playing shows watching", () => {
      const starting = playerReducer(idle(), report({ kind: "play" }));
      expect(playerReducer(starting, report({ kind: "playing" }))).toMatchObject({ phase: "watching", playing: true });
      const playing = watching();
      expect(playerReducer(playing, report({ kind: "playing" }))).toBe(playing);
    });

    it("pause stops playing, and starting goes back to idle", () => {
      expect(playerReducer(watching(), report({ kind: "pause" }))).toMatchObject({ phase: "watching", playing: false });
      // A play() the browser refused counts as a pause (D6).
      const starting = playerReducer(idle(), report({ kind: "play" }));
      expect(playerReducer(starting, report({ kind: "pause" }))).toMatchObject({ phase: "idle", playing: false });
    });

    it("ended stops playing", () => {
      const ended = playerReducer(watching(), report({ kind: "ended" }));
      expect(ended).toMatchObject({ phase: "watching", playing: false });
      expect(playerReducer(ended, report({ kind: "ended" }))).toBe(ended);
    });

    it("one refusal asks once; a second before any fragment buffers shows a", () => {
      // A refused fragment, at another place the second time, and a refused playlist, which has none.
      const places: ReadonlyArray<readonly [first: number | null, second: number | null]> = [[12, 40], [null, null]];
      for (const [first, second] of places) {
        const asked = playerReducer(watching(), report(refusal(first), REFUSED_AT));
        expect(asked).toMatchObject({
          phase: "watching", request: { id: 2, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: first, halted: false,
        });
        const carried = playerReducer(asked, answer(2, okAt(CARRIED_AT, { src: RENEWED_SRC }), CARRIED_AT));
        expect(carried).toMatchObject({ request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
        expect(playerReducer(carried, report(refusal(second), after(SECOND, CARRIED_AT)))).toMatchObject({
          phase: "error", error: "a", request: null, playback: null,
        });
      }
    });

    it("a buffered fragment restores the budget", () => {
      const restored = playerReducer(carriedOn(), report({ kind: "buffered", start: 18 }, after(SECOND, CARRIED_AT)));
      expect(restored).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: null });
      // So a refusal somewhere else asks again.
      const askedAgain = playerReducer(restored, report(refusal(40), after(10 * SECOND, CARRIED_AT)));
      expect(askedAgain).toMatchObject({ request: { id: 3, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 40 });
      // A report that changes nothing returns the same state, so React skips the render.
      expect(playerReducer(restored, report({ kind: "buffered", start: 24 }))).toBe(restored);
      const playing = watching();
      expect(playerReducer(playing, report({ kind: "buffered", start: 6 }))).toBe(playing);
    });

    it("a fragment at or after the refused place, less 1 s, clears it", () => {
      // Refused at 12: a fragment from 10.99 restores the budget but keeps the place.
      const before = playerReducer(carriedOn(), report({ kind: "buffered", start: 10.99 }));
      expect(before).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: 12 });
      expect(playerReducer(before, report({ kind: "buffered", start: 11 }))).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: null });
    });

    it("a second refusal at the same place after a new session shows P4 a", () => {
      // A fragment before the refused one buffers with the new links: the budget comes back, but
      // the same fragment refused again is the same problem, not a new one (D4).
      const progressed = playerReducer(carriedOn(), report({ kind: "buffered", start: 6 }));
      expect(progressed).toMatchObject({ refusedSinceProgress: false, lastRefusedAt: 12 });
      // Within 1 s either side, edges included.
      for (const at of [12, 11, 13, 12.5]) {
        expect(playerReducer(progressed, report(refusal(at), after(10 * SECOND, CARRIED_AT)))).toMatchObject({ phase: "error", error: "a" });
      }
    });

    it("a refusal at another place after a buffered fragment asks once more", () => {
      const progressed = playerReducer(carriedOn(), report({ kind: "buffered", start: 6 }));
      // More than 1 s from the refused place, either side, or a playlist, which has no place.
      for (const at of [13.01, 10.99, 30, null]) {
        expect(playerReducer(progressed, report(refusal(at), after(10 * SECOND, CARRIED_AT)))).toMatchObject({
          phase: "watching", request: { id: 3, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: at,
        });
      }
      // And the same place too, once a fragment at or after it (less 1 s) has buffered.
      const pastIt = playerReducer(progressed, report({ kind: "buffered", start: 11 }));
      expect(playerReducer(pastIt, report(refusal(12), after(10 * SECOND, CARRIED_AT))).request).toEqual({ id: 3, reason: "refused" });
    });

    it("a refusal while a request is out is ignored and marks hls.js halted", () => {
      // A background renewal is out, or the new session a first refusal asked for.
      for (const out of [renewing(), refusedOnce()]) {
        const halted = playerReducer(out, report(refusal(36), after(2 * SECOND, DUE)));
        expect(halted).toEqual({ ...out, halted: true });
        // A second one changes nothing more.
        expect(playerReducer(halted, report(refusal(42), after(3 * SECOND, DUE)))).toBe(halted);
      }
    });

    it("status 0 after the renewal time asks once, and before it shows a", () => {
      const playing = watching();
      const asked = playerReducer(playing, report(zero(534), DUE));
      expect(asked).toMatchObject({ phase: "watching", request: { id: 2, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 534 });
      // Once: another 0 before the answer asks for nothing more.
      const again = playerReducer(asked, report(zero(534), after(SECOND, DUE)));
      expect(again.request).toEqual({ id: 2, reason: "refused" });
      expect(again.nextId).toBe(asked.nextId);
      // A session that arrives with 10 s left has run out before its renewal is due (30 s at the soonest).
      const short = run(initialPlayerState(), answer(1, okAt(OPENED, { lasts: 10 })), report({ kind: "ready" }), report({ kind: "play" }));
      expect(playerReducer(short, report(zero(6), after(10 * SECOND))).request).toEqual({ id: 2, reason: "refused" });
      // Before the renewal time, a 0 is the network failing: P4 a.
      expect(playerReducer(playing, report(zero(534), NOT_YET_DUE))).toMatchObject({ phase: "error", error: "a", request: null });
      expect(playerReducer(short, report(zero(6), after(10 * SECOND - 1)))).toMatchObject({ phase: "error", error: "a" });
    });

    it("status 0 while a session request is out is ignored when the renewal is due", () => {
      const out = renewing();
      expect(playerReducer(out, report(zero(534), after(SECOND, DUE)))).toEqual({ ...out, halted: true });
    });

    it("statuses map to d, c, b and a", () => {
      // Every foreground answer: to the first request, to play after expiry, to a refusal's request
      // and to Try again. Only a renewal's failure can leave the video playing (D3).
      const answers: ReadonlyArray<readonly [result: SessionResult, error: PlayerError]> = [
        [refused(401), "d"], [refused(429), "c"], [refused(503), "b"], [refused(400), "a"], [refused(403), "a"], [refused(500), "a"], [FAILED, "a"],
      ];
      const paused = playerReducer(watching(), report({ kind: "pause" }, after(MINUTE)));
      const foreground = [
        initialPlayerState(),
        playerReducer(paused, report({ kind: "play" }, EXPIRED)),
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
      const fromReports = reports.map(([sent]) => playerReducer(watching(), report(sent, NOT_YET_DUE)));
      expect(fromReports.map(({ phase, error }) => [phase, error])).toEqual(reports.map(([, error]) => ["error", error]));
      // Every status maps as errorForStatus maps it, so the reducer and playback-errors.ts can never
      // disagree: an answer's, but for 404, which re-reads, and an hls.js failure's, before the renewal time.
      const statuses = Array.from({ length: 600 }, (_, status) => status);
      const answered = statuses.filter((status) => status !== 404)
        .filter((status) => playerReducer(initialPlayerState(), answer(1, refused(status))).error !== errorForStatus(status));
      const playing = watching();
      const reported = statuses
        .filter((status) => playerReducer(playing, report({ kind: "failed", status, at: 12 }, NOT_YET_DUE)).error !== errorForStatus(status));
      expect([answered, reported]).toEqual([[], []]);
    });

    it("unsupported shows a", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(playerReducer(answered, report({ kind: "unsupported" }))).toMatchObject({ phase: "error", error: "a", playback: null });
    });

    it("errors stop hls.js but keep the player mounted", () => {
      const failed = playerReducer(watching(), report({ kind: "failed", status: 500, at: 30 }));
      // It neither leaves full screen nor remounts the video: only a new version and Try again do (D5).
      expect(failed).toMatchObject({ phase: "error", error: "a", playback: null, request: null, playing: false, fullscreenExits: 0, mountKey: 0 });
      expect(viewOf(failed)).toMatchObject({ showPlayer: true, videoHidden: true });
      // What the stopped instance still sends before its cleanup runs changes nothing.
      const late: readonly PlayerReport[] = [
        { kind: "playing" }, { kind: "play" }, { kind: "buffered", start: 36 }, refusal(36), zero(36), { kind: "ended" }, { kind: "ready" },
      ];
      for (const sent of late) expect(playerReducer(failed, report(sent, EXPIRED))).toBe(failed);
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
      const paused = playerReducer(renewal, report({ kind: "pause" }, after(SECOND, DUE)));
      expect(playerReducer(paused, report({ kind: "play" }, after(2 * SECOND, DUE)))).toBe(paused);
      // While paused or ended, nothing happens until play.
      for (const stopped of [report({ kind: "pause" }), report({ kind: "ended" })]) {
        const still = playerReducer(playing, stopped);
        expect(playerReducer(still, tick(EXPIRED))).toBe(still);
      }
      // A session with 10 s left runs out before its renewal is due, and a tick still waits for the
      // renewal time, so timed renewals keep their 30 s floor (security review F2).
      const short = run(initialPlayerState(), answer(1, okAt(OPENED, { lasts: 10 })), report({ kind: "ready" }), report({ kind: "play" }), report({ kind: "playing" }));
      expect(playerReducer(short, tick(after(10 * SECOND)))).toBe(short);
      expect(playerReducer(short, tick(after(30 * SECOND))).request).toEqual({ id: 2, reason: "renew" });
    });

    it("play after expiry shows P2 a and renews", () => {
      const paused = playerReducer(watching(), report({ kind: "pause" }, after(MINUTE)));
      const pressed = playerReducer(paused, report({ kind: "play" }, EXPIRED));
      expect(pressed).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
      expect(viewOf(pressed).overlay).toEqual({ kind: "loading", dim: true, slow: false });
      // Pausing and pressing play again while that request is out asks for nothing more.
      const pausedAgain = playerReducer(pressed, report({ kind: "pause" }, after(SECOND, EXPIRED)));
      expect(playerReducer(pausedAgain, report({ kind: "play" }, after(2 * SECOND, EXPIRED)))).toMatchObject({
        phase: "starting", request: { id: 2, reason: "play" }, nextId: 3,
      });
      // The answer carries on from where the learner was.
      const carried = playerReducer(pressed, answer(2, okAt(EXPIRED, { src: RENEWED_SRC }), EXPIRED));
      expect(carried).toMatchObject({ phase: "starting", request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
      // From idle too: the page was opened, and play pressed after the session ran out.
      expect(playerReducer(idle(), report({ kind: "play" }, EXPIRED))).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
    });

    it("play inside the window renews in the background", () => {
      const inside = after(545 * SECOND);
      const paused = playerReducer(watching(), report({ kind: "pause" }, after(MINUTE)));
      const pressed = playerReducer(paused, report({ kind: "play" }, inside));
      expect(pressed).toMatchObject({ phase: "watching", request: { id: 2, reason: "renew" } });
      expect(viewOf(pressed).overlay).toEqual({ kind: "none" });
      // From idle, play shows starting as always, and the renewal still goes in the background.
      const starting = playerReducer(idle(), report({ kind: "play" }, inside));
      expect(starting).toMatchObject({ phase: "starting", request: { id: 2, reason: "renew" } });
      // A failure leaves the video playing, as for any background renewal.
      const playing = playerReducer(pressed, report({ kind: "playing" }, inside));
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
        const pressed = playerReducer(paused, report({ kind: "play" }, at(40 * SECOND)));
        expect(pressed).toMatchObject({ phase: "starting", request: { id: 2, reason: "play" } });
        const carried = playerReducer(pressed, answerAt(2, 40_200));
        expect(carried).toMatchObject({ request: null, playback: { resume: "carry" } });
        // The new session has no time left either, so the play its carry starts asks for nothing.
        const resumed = playerReducer(carried, report({ kind: "play" }, at(40_300)));
        expect(resumed).toMatchObject({ request: null, nextId: carried.nextId });
      }
    });

    it("play after expiry asks at most once per 30 s whatever the clocks say", () => {
      for (const skew of ALREADY_EXPIRED) {
        const { at, answerAt, opened } = skewed(skew);
        const asked: number[] = [];
        const step = (state: PlayerState, action: PlayerAction, elapsed: number): PlayerState => {
          const next = playerReducer(state, action);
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
      expect(playerReducer(playerReducer(idle(), report({ kind: "play" })), { type: "slow" }).slow).toBe(true);
      expect(playerReducer(rereading(), { type: "slow" }).slow).toBe(true);
      for (const state of [idle(), watching(), playerReducer(initialPlayerState(), answer(1, refused(503)))]) {
        expect(playerReducer(state, { type: "slow" })).toBe(state);
      }
      // Every phase change clears it: the first answer keeps the phase, and ready changes it.
      const answered = playerReducer(slowOpening, answer(1, okAt(OPENED)));
      expect(answered.slow).toBe(true);
      expect(playerReducer(answered, report({ kind: "ready" })).slow).toBe(false);
    });

    it("Try again carries, remounts and resets the budget", () => {
      // Refused at 12, so a new session is asked for; refused again while it is out, so hls.js has
      // halted; then that session fails: P4 a, with the budget spent, the place kept and hls.js halted.
      const halted = playerReducer(refusedOnce(), report(refusal(18), after(500, REFUSED_AT)));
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
      for (const state of [initialPlayerState(), watching(), renewing(), rereading(), playerReducer(watching(), report(refusal(12, 401)))]) {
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

  describe("every step", () => {
    type Step = {
      readonly state: PlayerState;
      readonly action: PlayerAction;
      readonly next: PlayerState;
      /** JSON copies of the state and the action, taken before the step. */
      readonly before: readonly [state: unknown, action: unknown];
    };

    // Frozen all the way down, so a reducer that wrote into its state or action would throw.
    function deepFreeze<T>(value: T): T {
      if (typeof value === "object" && value !== null) {
        Object.values(value).forEach((child) => deepFreeze(child));
        Object.freeze(value);
      }
      return value;
    }

    const copy = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

    /** States the player passes through, each reached by real actions. */
    function sampleStates(): readonly PlayerState[] {
      const opening = initialPlayerState();
      const out = renewing();
      const replaced = playerReducer(out, answer(2, okAt(DUE, { version: NEW_VERSION }), DUE));
      // Play inside the renewal window before the first frame: starting with a renewal out, and idle after a pause.
      const inside = after(545 * SECOND);
      const startingOut = playerReducer(idle(), report({ kind: "play" }, inside));
      return [
        opening,
        playerReducer(opening, { type: "slow" }),
        playerReducer(opening, answer(1, okAt(OPENED))),
        run(opening, answer(1, okAt(OPENED)), { type: "slow" }),
        idle(),
        playerReducer(idle(), report({ kind: "play" })),
        run(idle(), report({ kind: "play" }), { type: "slow" }),
        startingOut,
        playerReducer(startingOut, report({ kind: "pause" }, inside)),
        watching(),
        playerReducer(watching(), report({ kind: "pause" })),
        out,
        playerReducer(out, report(refusal(534), DUE)),
        refusedOnce(),
        carriedOn(),
        rereading(),
        playerReducer(rereading(), { type: "slow" }),
        // A renewal refused with 404 while the video played.
        playerReducer(out, answer(2, refused(404), DUE)),
        playerReducer(watching(), report(refusal(12, 401))),
        playerReducer(watching(), { type: "caught" }),
        replaced,
        // The new video's playlist refused while it opened: the note shows, with a request out.
        playerReducer(replaced, report(refusal(null), DUE)),
      ];
    }

    /** Every kind of action, as the state might get it, at three readings: answers to its own request and to one it never made. */
    function sampleActions(state: PlayerState): readonly PlayerAction[] {
      const readings = [OPENED, DUE, EXPIRED];
      const ids = [state.request?.id ?? 1, state.nextId];
      const results: readonly SessionResult[] = [
        okAt(OPENED), okAt(OPENED, { version: NEW_VERSION }), ...[401, 403, 404, 429, 500, 503].map(refused), FAILED,
      ];
      const reports: readonly PlayerReport[] = [
        { kind: "ready" }, { kind: "play" }, { kind: "playing" }, { kind: "pause" }, { kind: "ended" }, { kind: "unsupported" },
        { kind: "buffered", start: 0 }, { kind: "buffered", start: 600 },
        refusal(12), refusal(null), refusal(12, 401), refusal(12, 429),
        zero(12), { kind: "failed", status: 503, at: 12 }, { kind: "failed", status: null, at: null },
      ];
      const others = (["slow", "rereadTimeout", "mediaChanged", "retry", "caught", "dismiss"] as const).map((type): PlayerAction => ({ type }));
      return [
        ...readings.flatMap((at) => ids.flatMap((id) => results.map((result) => answer(id, result, at)))),
        ...readings.flatMap((at) => reports.map((sent) => report(sent, at))),
        ...readings.map(tick),
        ...others,
      ];
    }

    function everyStep(): readonly Step[] {
      return sampleStates().flatMap((sample) => {
        const state = deepFreeze(sample);
        return sampleActions(state).map((sampled): Step => {
          const action = deepFreeze(sampled);
          const before = [copy(state), copy(action)] as const;
          return { state, action, next: playerReducer(state, action), before };
        });
      });
    }

    const isStopped = (state: PlayerState): boolean => state.phase === "error" || state.phase === "rereading";

    // A failing step is shown by the phase it started in and its action, not the whole state.
    const shown = (steps: readonly Step[]): unknown[] => steps.map(({ state, action }) => [state.phase, action]);

    /** Whether the step is an ok answer to the request out whose version differs from the session's: a new video. */
    const replaces = ({ state, action }: Step): boolean => action.type === "session" && action.id === state.request?.id
      && action.result.kind === "ok" && state.session !== null && action.result.session.version !== state.session.version;

    /** The state an ok answer to the request out leaves when its version is the session's, or null for any other step (D6). */
    function carried({ state, action }: Step): PlayerState | null {
      if (action.type !== "session" || action.id !== state.request?.id || action.result.kind !== "ok") return null;
      const { session: answered, serverNow } = action.result;
      if (answered.version !== state.session?.version) return null;
      const clock = renewalClock(answered.expiresAt, serverNow, action.at);
      return { ...state, session: answered, clock, playback: { src: answered.src, resume: "carry" }, request: null, halted: false };
    }

    it("every move into error or rereading sets playback and request to null", () => {
      const steps = everyStep();
      const moves = steps.filter(({ state, next }) => isStopped(next) && next.phase !== state.phase);
      expect(new Set(moves.map(({ next }) => next.phase))).toEqual(new Set(["error", "rereading"]));
      expect(steps.filter(({ next }) => isStopped(next) && (next.playback !== null || next.request !== null))).toEqual([]);
    });

    it("entering rereading sets rereadOf to the refused request's id; leaving it sets rereadOf to null", () => {
      const steps = everyStep();
      const entering = steps.filter(({ state, next }) => state.phase !== "rereading" && next.phase === "rereading");
      const leaving = steps.filter(({ state, next }) => state.phase === "rereading" && next.phase !== "rereading");
      expect(entering.length).toBeGreaterThan(0);
      expect(leaving.length).toBeGreaterThan(0);
      expect(entering.filter(({ action, next }) => action.type !== "session" || next.rereadOf !== action.id)).toEqual([]);
      expect(steps.filter(({ next }) => (next.phase === "rereading") !== (next.rereadOf !== null))).toEqual([]);
    });

    it("every phase change clears slow", () => {
      const moves = everyStep().filter(({ state, next }) => next.phase !== state.phase);
      expect(moves.some(({ state }) => state.slow)).toBe(true);
      expect(moves.filter(({ next }) => next.slow)).toEqual([]);
    });

    // viewOf reads the error kind from error, so it must be set exactly while the phase is error.
    it("keeps an error exactly while the phase is error", () => {
      expect(everyStep().filter(({ next }) => (next.phase === "error") !== (next.error !== null))).toEqual([]);
    });

    // A replaced request would abort the fetch out and spend another session request (F2's loop).
    it("a request out is kept or cleared, never replaced", () => {
      const withRequest = everyStep().filter(({ state }) => state.request !== null);
      expect(withRequest.some(({ next }) => next.request === null)).toBe(true);
      expect(shown(withRequest.filter(({ state, next }) => next.request !== null && next.request !== state.request))).toEqual([]);
    });

    // A re-read ends in a or a new lesson, never a new request (D12), and P4 waits for Try again.
    it("in error or rereading, only Try again asks for a session", () => {
      const fromStopped = everyStep().filter(({ state }) => isStopped(state));
      expect(fromStopped.some(({ action, next }) => action.type === "retry" && next.request !== null)).toBe(true);
      expect(shown(fromStopped.filter(({ action, next }) => next.request !== null && action.type !== "retry"))).toEqual([]);
    });

    it("the same version keeps the phase and changes only the session, its clock and links", () => {
      const carries = everyStep().filter((step) => carried(step) !== null);
      expect(new Set(carries.map(({ state }) => state.phase))).toEqual(new Set(["opening", "idle", "starting", "watching"]));
      expect(shown(carries.filter((step) => !isDeepStrictEqual(step.next, carried(step))))).toEqual([]);
    });

    // Decision 24 and D7: only a replacement leaves full screen, and its note stays until Dismiss.
    it("only a new version leaves full screen and shows the note, and only Dismiss hides it", () => {
      const steps = everyStep();
      expect(steps.some(replaces)).toBe(true);
      expect(steps.some(({ state, action, next }) => action.type === "dismiss" && state.updatedNote && !next.updatedNote)).toBe(true);
      const exits = steps.filter((step) => step.next.fullscreenExits !== step.state.fullscreenExits + (replaces(step) ? 1 : 0));
      // A replacement leaves the note on; any other change to it must be Dismiss turning it off.
      const notes = steps.filter((step) => (replaces(step) ? !step.next.updatedNote
        : step.next.updatedNote !== step.state.updatedNote && (step.action.type !== "dismiss" || step.next.updatedNote)));
      expect([shown(exits), shown(notes)]).toEqual([[], []]);
    });

    // D5 and D9: only Try again remounts; a caught error remounting would be caught again, in a loop.
    it("only Try again changes mountKey, by one", () => {
      const remounts = everyStep().filter(({ state, next }) => next.mountKey !== state.mountKey);
      expect(remounts.length).toBeGreaterThan(0);
      expect(shown(remounts.filter(({ state, action, next }) => action.type !== "retry" || next.mountKey !== state.mountKey + 1))).toEqual([]);
    });

    it("returns new objects and never mutates", () => {
      const steps = everyStep();
      expect(steps.length).toBeGreaterThan(1000);
      // The frozen inputs would have thrown on a write; this also catches a write that didn't throw.
      expect(steps.filter(({ state, action, before }) => !isDeepStrictEqual([copy(state), copy(action)], before))).toEqual([]);
      // A step that changes nothing gives back the very same object, so React skips the render;
      // any other step gives a new one.
      const wrong = steps.filter(({ state, next }) => (next === state) !== isDeepStrictEqual(next, state));
      expect(wrong.map(({ state, action }) => [state.phase, action])).toEqual([]);
      expect(steps.some(({ state, next }) => next === state)).toBe(true);
      expect(steps.some(({ state, next }) => next !== state)).toBe(true);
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
      expect(viewOf(playerReducer(idle(), report({ kind: "play" }))).overlay).toEqual({ kind: "loading", dim: true, slow: false });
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
      expect(viewOf(playerReducer(idle(), report({ kind: "failed", status: null, at: null })))).toMatchObject({
        overlay: { kind: "error", error: "a" }, videoHidden: true, showPlayer: true,
      });
    });

    it("shows nothing over the video in idle and watching", () => {
      for (const state of [idle(), watching(), renewing(), playerReducer(watching(), report({ kind: "pause" }))]) {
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

describe("src/lib/player", () => {
  const ROOT = resolve(__dirname, "..", "..", "..");
  const SRC = join(ROOT, "src");
  const PLAYER_DIR = join(SRC, "lib", "player");
  const COMPONENTS = join(SRC, "components");
  const STATE_MODULE = join(PLAYER_DIR, "player-state.ts");
  const CODE_FILE = /\.[cm]?[jt]sx?$/;

  function codeFilesIn(dir: string): readonly string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return codeFilesIn(path);
      return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
    });
  }

  /** Whether a specifier in the given file names something under src/components: "@/" is src/, and "./" or "../" start at the file's folder. */
  function intoComponents(fromFile: string, specifier: string): boolean {
    const target = specifier.startsWith("@/") ? join(SRC, specifier.slice(2))
      : specifier.startsWith("./") || specifier.startsWith("../") ? resolve(dirname(fromFile), specifier) : null;
    return target !== null && (target === COMPONENTS || target.startsWith(COMPONENTS + sep));
  }

  it.each(["@/components/lesson/uploaded-video/video-overlay", "@/components", "../../components/ui/button", "./../../components/lesson/hls-player"])(
    "the check takes %s, from a player module, for src/components",
    (specifier) => {
      expect(intoComponents(STATE_MODULE, specifier)).toBe(true);
    },
  );

  it.each(["@/lib/player/renewal", "./renewal", "../utils", "@/components-extra/x", "components/lesson/x", "react"])(
    "the check does not take %s for src/components",
    (specifier) => {
      expect(intoComponents(STATE_MODULE, specifier)).toBe(false);
    },
  );

  // A component may use the player's types, never the other way round, so the pure helpers stay
  // free of React and of the components' own imports (4.2.10's review).
  it("imports nothing from src/components", () => {
    const files = codeFilesIn(PLAYER_DIR);
    expect(files).toContain(STATE_MODULE);
    const naming = files.flatMap((file) => {
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      return moduleReferences(source).filter((specifier) => intoComponents(file, specifier)).map((specifier) => `${relative(ROOT, file)}: ${specifier}`);
    });
    expect(naming).toEqual([]);
  });
});
