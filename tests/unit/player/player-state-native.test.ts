// Safari's own HLS in the lesson player's state machine (plan task 4.3, decisions D3 and D4). The
// element gives a MediaError code, never an HTTP status, so its first error reaches the reducer as
// nativeError, which takes hls.js's 403 path: one new session, D4's budget and same-place rule, and
// only a halt while a request is out. That session's answer then tells the causes apart, by the
// rules every answer follows. A file of its own, since player-state.test.ts is near its 800-line
// cap; each state is reached with player-state-fixtures.ts's builders, as there.
import type { PlayerReport } from "@/lib/player/hls-controller";
import type { SessionResult } from "@/lib/player/playback-session";
import { playerReducer, type PlayerState } from "@/lib/player/player-state";
import {
  CARRIED_AT, DUE, FAILED, NEW_VERSION, REFUSED_AT, RENEWED_SRC, SECOND, after, answer, okAt, refused, renewing, report, run, watching,
  type CurrentReport,
} from "./fixtures/player-state-fixtures";

const nativeError = (at: number | null): PlayerReport => ({ kind: "nativeError", at });

// The element erred with playback at 12 s, a minute in: a new session is out as request 2.
const erredOnce = (): PlayerState => run(watching(), report(nativeError(12), REFUSED_AT));
// That session came back with the same version, so the player carries on, with no progress reported yet.
const carriedOn = (): PlayerState => playerReducer(erredOnce(), answer(2, okAt(CARRIED_AT, { src: RENEWED_SRC }), CARRIED_AT));
// When the reports after the carry come.
const LATER = after(SECOND, CARRIED_AT);

describe("the player's state machine", () => {
  describe("native errors", () => {
    it("a native error with nothing out asks for one new session, for the refused reason", () => {
      expect(erredOnce()).toMatchObject({
        phase: "watching", error: null, request: { id: 2, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 12, halted: false,
      });
    });

    // A signed-out learner sees d, a replaced video P5, a lesson without it P7, and so on, as if
    // hls.js had been refused: the element can't say which, but the route's answer can.
    it("the new session's answer tells the causes apart", () => {
      const asked = erredOnce();
      const answered = (result: SessionResult): PlayerState => playerReducer(asked, answer(2, result, CARRIED_AT));
      expect(answered(okAt(CARRIED_AT, { src: RENEWED_SRC }))).toMatchObject({
        phase: "watching", request: null, playback: { src: RENEWED_SRC, resume: "carry" }, updatedNote: false, fullscreenExits: 0,
      });
      expect(answered(okAt(CARRIED_AT, { src: RENEWED_SRC, version: NEW_VERSION }))).toMatchObject({
        phase: "opening", request: null, playback: { src: RENEWED_SRC, resume: "start" }, updatedNote: true, fullscreenExits: 1,
      });
      expect(answered(refused(404))).toMatchObject({ phase: "rereading", rereadOf: 2, playback: null });
      const errors = [refused(401), refused(429), refused(503), refused(500), FAILED].map((result) => answered(result));
      expect(errors.map(({ phase, error }) => [phase, error]))
        .toEqual([["error", "d"], ["error", "c"], ["error", "b"], ["error", "a"], ["error", "a"]]);
    });

    // As player-state.test.ts holds for hls.js's refusals: the same place (:359-368), and a buffered
    // start from 11 on clearing a place at 12 (:378-380). The native controller reports no progress
    // within 30 s of where a carry began (native-controller.test.ts), so Safari's path never sends
    // the last case's report: it pins the reducer's rule alone.
    it("a second native error before progress, or at the same place, shows a; one after the place is passed asks again", () => {
      const buffered = (start: number): CurrentReport => report({ kind: "buffered", start }, LATER);
      expect(run(carriedOn(), report(nativeError(30), LATER))).toMatchObject({ phase: "error", error: "a", request: null, playback: null });
      expect(run(carriedOn(), buffered(6), report(nativeError(12.5), LATER))).toMatchObject({ phase: "error", error: "a" });
      expect(run(carriedOn(), buffered(20), report(nativeError(40), LATER))).toMatchObject({
        phase: "watching", request: { id: 3, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 40,
      });
      expect(run(carriedOn(), buffered(12), report(nativeError(12.5), LATER))).toMatchObject({
        phase: "watching", request: { id: 3, reason: "refused" }, refusedSinceProgress: true, lastRefusedAt: 12.5,
      });
    });

    // D3: the session out brings new links, but if it fails, a video that has stopped must show P4.
    it("with a request out, a native error only marks the video halted, so a failed renewal shows P4 instead of spinning", () => {
      const out = renewing();
      const halted = run(out, report(nativeError(534), after(SECOND, DUE)));
      expect(halted).toEqual({ ...out, halted: true });
      expect(halted.request).toBe(out.request);
      const failedAt = after(2 * SECOND, DUE);
      expect(playerReducer(halted, answer(2, refused(500), failedAt)))
        .toMatchObject({ phase: "error", error: "a", request: null, playback: null });
      // Without the error, the same answer leaves the video playing and arms the renewal again in 30 s.
      expect(playerReducer(out, answer(2, refused(500), failedAt))).toEqual({
        ...out, request: null, clock: { due: after(30 * SECOND, failedAt), expires: out.clock?.expires },
      });
    });

    // The sequence Safari's own path makes: the carry seeks back to where playback stood and plays,
    // and a fault there, or just ahead, comes back before the native controller reports progress,
    // 30 s on. Neither the answer nor playing gives the budget back, so 15, past the same-place
    // window, shows a too.
    it("a fault that comes back right after a carry plays shows a", () => {
      const playing = run(carriedOn(), report({ kind: "playing" }, LATER));
      expect(playing).toMatchObject({ phase: "watching", playing: true, request: null, refusedSinceProgress: true, lastRefusedAt: 12 });
      const again = [12.5, 15].map((at) => run(playing, report(nativeError(at), after(2 * SECOND, CARRIED_AT))));
      expect(again.map(({ phase, error, request }) => [phase, error, request])).toEqual([["error", "a", null], ["error", "a", null]]);
    });
  });
});
