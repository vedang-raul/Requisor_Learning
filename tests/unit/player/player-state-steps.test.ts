// The rules every step of the lesson player's state machine keeps (plan task 4.2.12, decisions D4
// to D7, D9 and D12), checked for every kind of action from states across every phase, each state
// reached by running real actions through the reducer. Task 4.2.12a moved them here from
// player-state.test.ts, under the same describe names, so each test keeps its name, and added the
// rules that only a matching session answer makes a new playback object (security review F2c, note 2)
// and that a report from any hls.js instance but the current one changes nothing (4.2.12's review, S1).
import { isDeepStrictEqual } from "node:util";
import type { PlayerReport } from "@/lib/player/hls-controller";
import type { SessionResult } from "@/lib/player/playback-session";
import { initialPlayerState, playerReducer, type PlayerAction, type PlayerState } from "@/lib/player/player-state";
import { renewalClock } from "@/lib/player/renewal";
import {
  DUE, EXPIRED, FAILED, NEW_VERSION, OPENED, SECOND, after, answer, carriedOn, idle, okAt, reaching, refusal, refused,
  refusedOnce, renewing, report, reportFrom, rereading, run, tick, watching, zero,
} from "./fixtures/player-state-fixtures";

describe("the player's state machine", () => {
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
      const startingOut = run(idle(), report({ kind: "play" }, inside));
      return [
        opening,
        playerReducer(opening, { type: "slow" }),
        playerReducer(opening, answer(1, okAt(OPENED))),
        run(opening, answer(1, okAt(OPENED)), { type: "slow" }),
        idle(),
        run(idle(), report({ kind: "play" })),
        run(idle(), report({ kind: "play" }), { type: "slow" }),
        startingOut,
        run(startingOut, report({ kind: "pause" }, inside)),
        watching(),
        run(watching(), report({ kind: "pause" })),
        out,
        run(out, report(refusal(534), DUE)),
        refusedOnce(),
        carriedOn(),
        rereading(),
        playerReducer(rereading(), { type: "slow" }),
        // A renewal refused with 404 while the video played.
        playerReducer(out, answer(2, refused(404), DUE)),
        run(watching(), report(refusal(12, 401))),
        playerReducer(watching(), { type: "caught" }),
        replaced,
        // The new video's playlist refused while it opened: the note shows, with a request out.
        run(replaced, report(refusal(null), DUE)),
      ];
    }

    /**
     * Every kind of action, as the state might get it, at three readings: answers to its own request
     * and to one it never made, and reports from the instance that plays its playback and from one
     * started with a copy of it, equal field for field but another object, as a replaced one's is.
     */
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
      const current = state.playback;
      const fromReplaced = current === null ? [] : readings.flatMap((at) => reports.map((sent) => reportFrom({ ...current }, sent, at)));
      return [
        ...readings.flatMap((at) => ids.flatMap((id) => results.map((result) => answer(id, result, at)))),
        ...readings.flatMap((at) => reports.map((sent) => reaching(state, report(sent, at)))),
        ...fromReplaced,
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

    // Security review F2c, note 2: HlsPlayer's one effect runs on [playback], so a new playback
    // object rebuilds hls.js on the video and fetches its playlists again. Reports name the very
    // object too (4.2.12a), so a needless copy would also drop the current instance's reports.
    it("only a matching session answer creates a new playback object", () => {
      const steps = everyStep();
      const matching = ({ state, action }: Step): boolean => action.type === "session" && action.id === state.request?.id && action.result.kind === "ok";
      expect(new Set(steps.map(({ state }) => state.phase))).toEqual(new Set(["opening", "idle", "starting", "watching", "rereading", "error"]));
      expect(steps.some((step) => matching(step) && step.next.playback !== step.state.playback)).toBe(true);
      // Every other step keeps the very object, or stops hls.js with null as it moves into error or rereading.
      const made = steps.filter(({ state, next }) => next.playback !== state.playback && !(next.playback === null && isStopped(next)));
      expect(shown(made.filter((step) => !matching(step)))).toEqual([]);
    });

    // 4.2.12's review, S1: until React runs a replaced instance's cleanup, that instance still
    // reports, so only a report naming the state's own playback counts, whatever its kind and phase.
    // A pause it drops is told again: the instance that carries on reports the pause it restores
    // (hls-controller.ts, resume). With nothing to play, no report names the state's playback.
    it("a report naming any playback but the state's own changes nothing", () => {
      type ReportStep = Step & { readonly action: Extract<PlayerAction, { readonly type: "player" }> };
      const foreign = everyStep().filter((step): step is ReportStep => step.action.type === "player" && step.action.from !== step.state.playback);
      expect(new Set(foreign.map(({ action }) => action.report.kind))).toEqual(
        new Set(["ready", "play", "playing", "pause", "ended", "unsupported", "buffered", "refused", "failed"]));
      expect(new Set(foreign.map(({ state }) => state.phase))).toEqual(new Set(["opening", "idle", "starting", "watching", "rereading", "error"]));
      // Among them a fragment buffered while the budget is spent, which only the new links may restore (D4).
      expect(foreign.some(({ state, action }) => state.refusedSinceProgress && action.report.kind === "buffered")).toBe(true);
      expect(shown(foreign.filter(({ state, next }) => next !== state))).toEqual([]);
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
});
