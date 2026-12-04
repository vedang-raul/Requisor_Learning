// The clock readings, stand-ins and watchers that the lesson player's effect tests share (plan tasks
// 4.2.13 and 4.2.13b): player-effects.test.ts and player-effects-time-limit.test.ts. Task 4.2.13b moved
// them here when its time-limit tests went to a file of their own, to keep player-effects.test.ts under
// 800 lines. sessionRequests, answerOf and signalOf read the watched requestPlaybackSession, so a test
// file that uses them must watch it with jest.mock, as both of those files do.
import { requestPlaybackSession, type FetchFn, type SessionResult } from "@/lib/player/playback-session";
import type { PlayerAction } from "@/lib/player/player-state";
import type { ClockReading } from "@/lib/player/renewal";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const LESSON = "lesson-1";
// The server's clock when the first answer left it, as its Date header gives it.
export const SERVER_NOW = Date.parse("2026-12-03T17:00:00.000Z");

// Frozen, so a helper that wrote into a reading would throw.
export const reading = (wall: number, mono: number): ClockReading => Object.freeze({ wall, mono });
// When the first answer arrived, on a computer whose wall clock agrees with the server's.
export const OPENED = reading(SERVER_NOW, 4_000);
// A reading the given milliseconds after another, on both clocks.
export const after = (ms: number, from: ClockReading = OPENED): ClockReading => reading(from.wall + ms, from.mono + ms);

export type Dispatch = jest.Mock<void, [action: PlayerAction]>;

export const dispatcher = (): Dispatch => jest.fn<void, [action: PlayerAction]>();
export const dispatched = (dispatch: Dispatch): readonly PlayerAction[] => dispatch.mock.calls.map(([action]) => action);

/** A stand-in for the container's clock: it reads the reading given, until the test sets another. */
export const clockAt = (at: ClockReading): jest.Mock<ClockReading, []> => jest.fn((): ClockReading => at);

export type HeldRequest = { readonly url: string; readonly init: RequestInit; readonly answer: (response: Response) => void };

/**
 * A stand-in for fetch that holds each request until the test answers it. Like the browser's
 * fetch, it rejects with the signal's reason once the signal aborts, unless it has answered already.
 */
export function holdingFetch(): { readonly fetchFn: FetchFn; readonly held: readonly HeldRequest[] } {
  const held: HeldRequest[] = [];
  const fetchFn: FetchFn = (url, init) => new Promise<Response>((resolve, reject) => {
    held.push({ url, init, answer: resolve });
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
  return { fetchFn, held };
}

/** The session request, watched: the test file's jest.mock wraps the real one in a jest.fn. */
export const sessionRequests = jest.mocked(requestPlaybackSession);

/** Checks the helper asked for that many sessions: a failed expectation, not a throw, when it asked for fewer. */
export const expectAsked = (count: number): void => expect(sessionRequests.mock.calls.length).toBeGreaterThanOrEqual(count);

/** What the watched session request at the index came back with, once it has. */
export function answerOf(index: number): Promise<SessionResult> {
  expectAsked(index + 1);
  return sessionRequests.mock.results[index].value;
}

/** The signal the helper handed the session request at the index. */
export function signalOf(index: number): AbortSignal {
  expectAsked(index + 1);
  return sessionRequests.mock.calls[index][1];
}
