// The readings, sessions, answers, reports and states that the lesson player's state machine tests
// share (plan tasks 4.2.12 and 4.2.12a): player-state.test.ts and player-state-steps.test.ts. The
// reducer takes the time from its actions' clock readings, so every reading here is frozen, and
// each state is reached by running real actions through the reducer. Since 4.2.12a a report names
// the playback its hls.js instance was started with: report() leaves that to run, which names the
// playback of the state the report reaches, and reportFrom names one outright. Task 4.2.12b moved
// security review F2's skewed clocks here from player-state.test.ts, to keep it under 800 lines.
// Task 5.1d gave sessions their caption tracks, none unless a test lists some. Task E1 gave them
// the live render's edit, the same one unless a test names another, as after a tutor's edit.
import type { Playback, PlayerReport } from "@/lib/player/hls-controller";
import type { PlaybackSession, SessionCaption, SessionResult } from "@/lib/player/playback-session";
import { initialPlayerState, playerReducer, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import type { ClockReading } from "@/lib/player/renewal";
import { PLAYLIST_SRC } from "./fake-hls";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
// The server's clock when the first answer left it, as its Date header gives it.
export const SERVER_NOW = Date.parse("2026-12-03T17:00:00.000Z");

// Frozen, so a reducer that wrote into a reading would throw.
export const reading = (wall: number, mono: number): ClockReading => Object.freeze({ wall, mono });
// When the first answer arrived, on a computer whose wall clock agrees with the server's.
export const OPENED = reading(SERVER_NOW, 4_000);
// A reading the given milliseconds after another, on both clocks.
export const after = (ms: number, from: ClockReading = OPENED): ClockReading => reading(from.wall + ms, from.mono + ms);
// A 600 s session renews 540 s after its answer and runs out at 600 s (renewal.ts).
export const NOT_YET_DUE = after(540 * SECOND - 1);
export const DUE = after(540 * SECOND);
export const EXPIRED = after(600 * SECOND);

export const VERSION = "0123456789abcdef";
export const NEW_VERSION = "fedcba9876543210";
export const THIRD_VERSION = "00112233445566ab";
// The session's edit while the first render is live, and once the tutor's edit of the same video is (task E1).
export const EDIT = "a1b2c3d4e5f60718";
export const NEW_EDIT = "8171605f4e3d2c1b";
export const POSTER = "/api/media/lessons/lesson-1/poster/";
// The master playlist under a later session's token.
export const RENEWED_SRC = "/api/media/play/eyJ2IjoyfQ.c2lnbmF0dXJl/master.m3u8";
/** Two caption tracks as readPlaybackSession lets them through: each at the caption route, with a ?v=. */
export const CAPTIONS: readonly SessionCaption[] = Object.freeze([
  Object.freeze({ language: "en", label: "English", src: "/api/media/lessons/lesson-1/captions/en/?v=0123456789abcdef" }),
  Object.freeze({ language: "fr", label: "French", src: "/api/media/lessons/lesson-1/captions/fr/?v=fedcba9876543210" }),
]);

export type SessionSettings = {
  readonly src?: string;
  readonly version?: string;
  /** Its live render's edit; EDIT unless a test names another. */
  readonly edit?: string;
  readonly poster?: string | null;
  /** Its caption tracks; none unless a test lists some. */
  readonly captions?: readonly SessionCaption[];
  /** When the server issued it, on the server's clock. */
  readonly issued?: number;
  /** How long its token lasts, in seconds. */
  readonly lasts?: number;
};

/** A session as readPlaybackSession lets it through, with expiresAt written as the route writes it. */
export const session = ({
  src = PLAYLIST_SRC, version = VERSION, edit = EDIT, poster = POSTER, captions = [], issued = SERVER_NOW, lasts = 600,
}: SessionSettings = {}): PlaybackSession =>
  Object.freeze({ src, poster, captions, version, edit, expiresAt: new Date(issued + lasts * SECOND).toISOString() });

export const ok = (answered: PlaybackSession, serverNow: number | null): SessionResult => ({ kind: "ok", session: answered, serverNow });
/** The route's answer at the reading given, from a server whose clock agrees with the learner's. */
export const okAt = (at: ClockReading, settings: SessionSettings = {}): SessionResult => ok(session({ issued: at.wall, ...settings }), at.wall);
export const refused = (status: number): SessionResult => ({ kind: "refused", status });
export const FAILED: SessionResult = { kind: "failed" };

export const answer = (id: number, result: SessionResult, at: ClockReading = OPENED): PlayerAction => ({ type: "session", id, result, at });
/** A report as the container passes it on (task 4.2.14), from the hls.js instance started with the playback given. */
export const reportFrom = (from: Playback, sent: PlayerReport, at: ClockReading = OPENED): PlayerAction => ({ type: "player", report: sent, from, at });
// With nothing to play, every hls.js instance has been stopped, so a report then can only come from
// one whose cleanup hasn't run yet, started with a playback that no state holds any more.
export const STOPPED_INSTANCE: Playback = Object.freeze({ src: PLAYLIST_SRC, resume: "start" });
/** A report from the instance that plays the state's playback when the report reaches it: run names that playback. */
export type CurrentReport = Omit<Extract<PlayerAction, { readonly type: "player" }>, "from">;
export const report = (sent: PlayerReport, at: ClockReading = OPENED): CurrentReport => ({ type: "player", report: sent, at });
export const tick = (at: ClockReading): PlayerAction => ({ type: "tick", at });
export const refusal = (at: number | null, status: 401 | 403 | 429 = 403): PlayerReport => ({ kind: "refused", status, at });
export const zero = (at: number | null): PlayerReport => ({ kind: "failed", status: 0, at });

/** What run takes: an action, or a report that names the playback of the state it reaches. */
export type ActionToRun = PlayerAction | CurrentReport;

/** The action as it reaches the state: a current report names the state's playback, or STOPPED_INSTANCE with none. */
export function reaching(state: PlayerState, action: ActionToRun): PlayerAction {
  if (action.type !== "player" || "from" in action) return action;
  return reportFrom(state.playback ?? STOPPED_INSTANCE, action.report, action.at);
}

export const run = (state: PlayerState, ...actions: readonly ActionToRun[]): PlayerState =>
  actions.reduce((reached, action) => playerReducer(reached, reaching(reached, action)), state);

// P1: the first session arrived, hls.js parsed its playlist, and the player waits for play.
export const idle = (): PlayerState => run(initialPlayerState(), answer(1, okAt(OPENED)), report({ kind: "ready" }));
export const watching = (): PlayerState => run(idle(), report({ kind: "play" }), report({ kind: "playing" }));
// Playing, with a background renewal out as request 2: the timer found the renewal due.
export const renewing = (): PlayerState => playerReducer(watching(), tick(DUE));
// The session route refused the first request with 404, so the lesson is being read again.
export const rereading = (): PlayerState => playerReducer(initialPlayerState(), answer(1, refused(404)));
// hls.js was refused at the fragment starting at 12 s, a minute in: a new session is out as request 2.
export const REFUSED_AT = after(MINUTE);
export const refusedOnce = (): PlayerState => run(watching(), report(refusal(12), REFUSED_AT));
// That session came back with the same version, so the player carries on, with no fragment buffered yet.
export const CARRIED_AT = after(SECOND, REFUSED_AT);
export const carriedOn = (): PlayerState => playerReducer(refusedOnce(), answer(2, okAt(CARRIED_AT, { src: RENEWED_SRC }), CARRIED_AT));

// Security review F2: a session can arrive with no time left as this computer counts it, with
// no usable Date header and a learner's clock fast by more than the token's life, or with a
// proxy's Date that far ahead. Its links still work: only the count is wrong. Asking on every
// play would loop at the speed of a round trip, until the route's 30 a minute showed P4 c.
export type Skew = { readonly dateHeader: (serverTime: number) => number | null; readonly wall: (serverTime: number) => number };
export const ALREADY_EXPIRED: readonly Skew[] = [
  { dateHeader: () => null, wall: (serverTime) => serverTime + 15 * MINUTE },
  { dateHeader: (serverTime) => serverTime + 15 * MINUTE, wall: (serverTime) => serverTime },
];

/** A skewed page view: its clocks' reading so long after the first answer, an answer sent then, and the state once hls.js is ready. */
export type SkewedView = {
  readonly at: (elapsed: number) => ClockReading;
  readonly answerAt: (id: number, elapsed: number) => PlayerAction;
  readonly opened: PlayerState;
};

/** The readings and answers of a page view whose clocks are skewed so, counted from its first answer. */
export function skewed({ dateHeader, wall }: Skew): SkewedView {
  const at = (elapsed: number): ClockReading => reading(wall(SERVER_NOW + elapsed), OPENED.mono + elapsed);
  const answerAt = (id: number, elapsed: number): PlayerAction =>
    answer(id, ok(session({ issued: SERVER_NOW + elapsed }), dateHeader(SERVER_NOW + elapsed)), at(elapsed));
  return { at, answerAt, opened: run(initialPlayerState(), answerAt(1, 0), report({ kind: "ready" }, at(100))) };
}
