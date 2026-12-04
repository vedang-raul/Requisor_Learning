// The time limit on the lesson player's session request for a renewal or a refusal (plan task 4.2.13b,
// from Y18): runSessionRequest passes 20 s for those two reasons, and requestPlaybackSession ends such a
// request as failed once the limit passes. These tests moved here from player-effects.test.ts to keep
// that file under 800 lines; the helpers both files use are in fixtures/effects-fixtures.ts.
import { runSessionRequest } from "@/lib/player/player-effects";
import { HOUR, LESSON, MINUTE, OPENED, SECOND, after, clockAt, dispatched, dispatcher, holdingFetch, signalOf, sessionRequests } from "./fixtures/effects-fixtures";

// The real session request, watched, so a test can read the signal each request was handed.
jest.mock("@/lib/player/playback-session", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/playback-session")>("@/lib/player/playback-session");
  return { ...actual, requestPlaybackSession: jest.fn(actual.requestPlaybackSession) };
});

beforeEach(() => {
  sessionRequests.mockClear();
});

/** Lets every promise callback run, on Jest's fake timers, without moving their clock. */
const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);

// Task 4.2.13b (Y18): a renewal's request or a refusal's ends as failed after 20 s.
// requestPlaybackSession sets the limit with the global setTimeout, so these tests run on Jest's
// fake timers and count the live ones with jest.getTimerCount().
describe("runSessionRequest's time limit", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("a background session request that never answers is dispatched as failed after 20 s", async () => {
    const reasons = ["renew", "refused"] as const;
    for (const [index, reason] of reasons.entries()) {
      const { fetchFn } = holdingFetch();
      const dispatch = dispatcher();
      runSessionRequest({ request: { id: 7, reason }, lessonId: LESSON, fetchFn, now: clockAt(after(MINUTE)), dispatch });
      await jest.advanceTimersByTimeAsync(20 * SECOND - 1);
      expect(dispatch).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(dispatched(dispatch)).toStrictEqual([{ type: "session", id: 7, result: { kind: "failed" }, at: after(MINUTE) }]);
      // The limit ended it, not the cleanup: the effect's own signal never aborted, so the answer went on.
      expect(signalOf(index).aborted).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    }
  });

  // Decision 24: no hard limit on loading. After 10 s, P2 says it is still loading.
  it("open, play and retry session requests have no time limit", async () => {
    const reasons = ["open", "play", "retry"] as const;
    for (const [index, reason] of reasons.entries()) {
      const { fetchFn, held } = holdingFetch();
      const dispatch = dispatcher();
      const cleanup = runSessionRequest({ request: { id: 1, reason }, lessonId: LESSON, fetchFn, now: clockAt(OPENED), dispatch });
      expect(jest.getTimerCount()).toBe(0);
      // As before the limit, fetch gets the effect's own signal.
      expect(held[0].init.signal === signalOf(index)).toBe(true);
      await jest.advanceTimersByTimeAsync(10 * MINUTE);
      expect(dispatch).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("a cleanup before the limit dispatches nothing and leaves no timer", async () => {
    for (const reason of ["renew", "refused"] as const) {
      const { fetchFn } = holdingFetch();
      const dispatch = dispatcher();
      const cleanup = runSessionRequest({ request: { id: 2, reason }, lessonId: LESSON, fetchFn, now: clockAt(OPENED), dispatch });
      // While it is out, its limit is the one live timer.
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(10 * SECOND);
      cleanup();
      await settle();
      expect(jest.getTimerCount()).toBe(0);
      await jest.advanceTimersByTimeAsync(HOUR);
      expect(dispatch).not.toHaveBeenCalled();
    }
  });

  // In Strict Mode the effect runs, cleans up and runs again for one request. The first run's
  // request settles a microtask after the second run has set its limit, so each request must clear
  // its own timer: one that cleared the newest would leave the second run with no limit at all.
  it("a background session request run, cleaned up and run again (Strict Mode) still ends as failed after 20 s", async () => {
    for (const [index, reason] of (["renew", "refused"] as const).entries()) {
      const { fetchFn } = holdingFetch();
      const dispatch = dispatcher();
      const run = (): (() => void) => runSessionRequest({ request: { id: 5, reason }, lessonId: LESSON, fetchFn, now: clockAt(OPENED), dispatch });
      run()();
      run();
      await settle();
      expect([signalOf(2 * index).aborted, signalOf(2 * index + 1).aborted]).toEqual([true, false]);
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(20 * SECOND - 1);
      expect(dispatch).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(dispatched(dispatch)).toStrictEqual([{ type: "session", id: 5, result: { kind: "failed" }, at: OPENED }]);
      expect(jest.getTimerCount()).toBe(0);
    }
  });
});
