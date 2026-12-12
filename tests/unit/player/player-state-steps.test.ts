// The rules every step of the lesson player's state machine keeps (plan task 4.2.12, decisions D4
// to D7, D9 and D12), checked for every kind of action from states across every phase, each state
// reached by running real actions through the reducer. Task 4.2.12a moved them here from
// player-state.test.ts, under the same describe names, so each test keeps its name, and added the
// rules that only a matching session answer makes a new playback object (security review F2c, note 2)
// and that a report from any hls.js instance but the current one changes nothing (4.2.12's review, S1).
// Task 4.2.12b added the rules that playing keeps a request already out and asks for a renewal
// exactly when a tick then would (4.2.13's review, S1), a sample with a play request out, and, from
// its own review (M1), the rule that names every kind of action that may ask for a session.
// Task 4.2.12f ties the samples to the unions (security review F2c part 3a, note 4): the lists of
// action types, report kinds, session result kinds and phases below fail tsc when one is added or
// removed, a test fails when sampleActions leaves a type or kind out, and the phase checks fail
// when no sample state is in a phase. Its review (M3) added a sweep of every failed status but 0.
// Task 4.3 adds Safari's own player's nativeError to the report kinds, the samples and mayAsk.
// Task E1 adds the tutor's edit (decision 24): answers that carry another edit, states with the edit
// note up, and the rule on what turns that note on and off. Its review added Try again's request
// out, with the notes off and with both up (T1), play pressed with both notes up, for the pause that
// acts only before the first frame (S1), a renewal out under the replacement's note (R3), and the
// rule that the view's note follows the two notes in every phase (R1).
import { isDeepStrictEqual } from "node:util";
import type { PlayerReport } from "@/lib/player/hls-controller";
import { errorForStatus } from "@/lib/player/playback-errors";
import type { SessionResult } from "@/lib/player/playback-session";
import {
  initialPlayerState, playerReducer, renewalDueOrExpired, viewOf, type PlayerAction, type PlayerPhase, type PlayerState,
} from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { isDue, renewalClock } from "@/lib/player/renewal";
import {
  DUE, EXPIRED, FAILED, NEW_EDIT, NEW_VERSION, OPENED, SECOND, after, answer, carriedOn, idle, okAt, reaching, refusal, refused,
  refusedOnce, renewing, report, reportFrom, rereading, run, tick, watching, zero,
} from "./fixtures/player-state-fixtures";

// Every action type, once each: tsc fails here when PlayerAction gains or loses one.
const ACTION_TYPES = Object.keys({
  session: true, player: true, tick: true, slow: true, rereadTimeout: true, mediaChanged: true, retry: true, caught: true, dismiss: true,
  fullScreen: true, look: true,
} satisfies Record<PlayerAction["type"], true>) as readonly PlayerAction["type"][];

// Every report kind, once each: tsc fails here when PlayerReport gains or loses one.
const REPORT_KINDS = Object.keys({
  ready: true, play: true, playing: true, pause: true, ended: true, unsupported: true, buffered: true, refused: true, failed: true,
  nativeError: true,
} satisfies Record<PlayerReport["kind"], true>) as readonly PlayerReport["kind"][];

// Every kind of session result, once each: tsc fails here when SessionResult gains or loses one.
const RESULT_KINDS = Object.keys({
  ok: true, refused: true, failed: true,
} satisfies Record<SessionResult["kind"], true>) as readonly SessionResult["kind"][];

// Every phase, once each, as player-effects.test.ts lists them: tsc fails here when PlayerPhase
// gains or loses one. The rules below run only from the phases the sample states are in, so the
// phase checks compare those with this list (the task's review, M2).
const PHASES = Object.keys({
  opening: true, idle: true, starting: true, watching: true, rereading: true, error: true,
} satisfies Record<PlayerPhase, true>) as readonly PlayerPhase[];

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
      // The new video's playlist refused while it opened: the note shows, with a request out.
      const replacedOut = run(replaced, report(refusal(null), DUE));
      // Task E1. The renewal brought the tutor's edit of the same video: the edit note shows.
      const edited = playerReducer(out, answer(2, okAt(DUE, { edit: NEW_EDIT }), DUE));
      // A link refused after the edit: a request is out, so a new version is seen turning the edit note off.
      const editedOut = run(edited, report(refusal(12), DUE));
      // The replacement edited while its own note is still up: both notes are on.
      const bothNotes = playerReducer(replacedOut, answer(3, okAt(DUE, { version: NEW_VERSION, edit: NEW_EDIT }), DUE));
      // The edit came early instead, with the session a link refused at the start asked for, and a
      // fragment has buffered since. So its renewal falls due and its links run out at the readings
      // sampled, with D4's budget whole: each kind of step that asks for a session asks with the note up.
      const editedEarly = run(watching(), report(refusal(12)), answer(2, okAt(OPENED, { edit: NEW_EDIT })), report({ kind: "buffered", start: 20 }));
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
        // Play pressed after the expiry: starting, with a session asked for with reason play (D2).
        run(watching(), report({ kind: "pause" }), report({ kind: "play" }, EXPIRED)),
        out,
        run(out, report(refusal(534), DUE)),
        refusedOnce(),
        carriedOn(),
        rereading(),
        playerReducer(rereading(), { type: "slow" }),
        // A renewal refused with 404 while the video played.
        playerReducer(out, answer(2, refused(404), DUE)),
        run(watching(), report(refusal(12, 401))),
        // Try again under that error (the task's review, T1): its request is out and nothing plays,
        // so its answer is the one that comes to a state with no playback.
        run(watching(), report(refusal(12, 401)), { type: "retry" }),
        playerReducer(watching(), { type: "caught" }),
        replaced,
        replacedOut,
        // The new video played until its own renewal fell due (the review, R3): a renewal is out
        // under the replacement's note. One that fails only arms again and must keep that note, and
        // one that brings the tutor's edit finds the replaced video playing.
        playerReducer(run(replaced, report({ kind: "play" }, DUE), report({ kind: "playing" }, DUE)), tick(after(540 * SECOND, DUE))),
        edited,
        editedOut,
        bothNotes,
        // Play pressed with both notes up (the review, S1): a pause before the first frame acts only then.
        run(bothNotes, report({ kind: "play" }, DUE)),
        // An error with both notes up: Try again acts only on an error, and must keep both.
        run(bothNotes, report({ kind: "unsupported" }, DUE)),
        // Try again under it (the review, T1): its request is out with both notes up, so a new version
        // and the same edit each come to a state with the edit note on and no playback.
        run(bothNotes, report({ kind: "unsupported" }, DUE), { type: "retry" }),
        // A re-read with the edit note up: its timeout and a fresh media object act only then.
        playerReducer(editedOut, answer(3, refused(404), DUE)),
        editedEarly,
        // Its renewal out, with the edit note up: one that fails only arms again, and must keep the note.
        playerReducer(editedEarly, tick(DUE)),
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
      // An ok answer comes with each pair of version and edit (task E1). To a state on the first
      // video, another edit alone is the tutor's edit, and both new is a real replacement, whose
      // render is new too. To a state on the replacement, both new is an edit of the replacement.
      const results: readonly SessionResult[] = [
        okAt(OPENED), okAt(OPENED, { version: NEW_VERSION }), okAt(OPENED, { edit: NEW_EDIT }),
        okAt(OPENED, { version: NEW_VERSION, edit: NEW_EDIT }), ...[401, 403, 404, 429, 500, 503].map(refused), FAILED,
      ];
      const reports: readonly PlayerReport[] = [
        { kind: "ready" }, { kind: "play" }, { kind: "playing" }, { kind: "pause" }, { kind: "ended" }, { kind: "unsupported" },
        { kind: "buffered", start: 0 }, { kind: "buffered", start: 600 },
        refusal(12), refusal(null), refusal(12, 401), refusal(12, 429),
        zero(12), { kind: "failed", status: 503, at: 12 }, { kind: "failed", status: null, at: null },
        { kind: "nativeError", at: 12 }, { kind: "nativeError", at: null },
      ];
      // One of each plain type, read from ACTION_TYPES, so a new plain type is sampled once it is
      // listed there. A new type that carries data fails tsc on { type } until it joins these four.
      // The page's full screen (option B of the owner's mock of 11 Dec, P8) is sampled both ways, and
      // so, since the board's review of step 2, is whether the frame's width makes the bar compact.
      // Changed on purpose for FBQ-MID: each of the bar's three looks, and the phone bar wrapped.
      const others = ACTION_TYPES.flatMap((type): PlayerAction[] => {
        if (type === "session" || type === "player" || type === "tick") return [];
        if (type === "look") {
          return [{ type, look: "wide", wrap: false }, { type, look: "middle", wrap: false }, { type, look: "phone", wrap: false }, { type, look: "phone", wrap: true }];
        }
        return type === "fullScreen" ? [{ type, on: true }, { type, on: false }] : [{ type }];
      });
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

    /** Whether the step is an ok answer to the request out with the session's version and another edit: the tutor's edit went live. */
    const edits = ({ state, action }: Step): boolean => action.type === "session" && action.id === state.request?.id
      && action.result.kind === "ok" && state.session !== null && action.result.session.version === state.session.version
      && action.result.session.edit !== state.session.edit;

    /**
     * The state an ok answer to the request out leaves when its version is the session's, or null for
     * any other step (D6). Another edit also turns the edit note on, and the same edit leaves it as it was.
     */
    function carried({ state, action }: Step): PlayerState | null {
      if (action.type !== "session" || action.id !== state.request?.id || action.result.kind !== "ok") return null;
      const { session: answered, serverNow } = action.result;
      if (answered.version !== state.session?.version) return null;
      const clock = renewalClock(answered.expiresAt, serverNow, action.at);
      return {
        ...state, session: answered, clock, playback: { src: answered.src, resume: "carry" }, request: null, halted: false,
        editedNote: state.editedNote || answered.edit !== state.session?.edit,
      };
    }

    type PlayingStep = Step & { readonly action: Extract<PlayerAction, { readonly type: "player" }> };

    /** Whether the step is a playing report from the hls.js instance that plays the state's playback. */
    const isPlayingNow = (step: Step): step is PlayingStep =>
      step.action.type === "player" && step.action.report.kind === "playing" && step.action.from === step.state.playback;

    /** Whether the state's renewal is due at the step's reading, as a tick weighs it. */
    const renewalDue = ({ state, action }: PlayingStep): boolean => state.clock !== null && isDue(state.clock, action.at);

    /** The step's action by its kind: a report by the report's kind, any other action by its type. */
    const kindOf = ({ action }: Step): string => (action.type === "player" ? action.report.kind : action.type);

    /**
     * Whether the step's action may ask for a session: a tick, play or playing, which ask once the
     * renewal is due (D2); a refused 403, a 0 that counts as a refusal (D3, D4), or a native error
     * from Safari's own player, which always counts as one (task 4.3); or Try again (D9).
     */
    function mayAsk({ action }: Step): boolean {
      if (action.type !== "player") return action.type === "tick" || action.type === "retry";
      const { report } = action;
      return report.kind === "play" || report.kind === "playing" || report.kind === "nativeError"
        || (report.kind === "refused" && report.status === 403) || (report.kind === "failed" && report.status === 0);
    }

    // Security review F2c part 3a, note 4: each rule below checks only the steps sampleActions makes,
    // so a type or kind it never made would pass them all unchecked. A report from the current
    // instance and one from a replaced instance take different paths through the reducer, so each
    // must come in every kind. So must a session answer (the task's review, S1 and M1): its result's
    // kind picks its path, and one never sampled could ask again at once, a loop no rule would see.
    it("the samples hold every action type and every report kind", () => {
      type ReportAction = Extract<PlayerAction, { readonly type: "player" }>;
      const kinds = (reports: readonly ReportAction[]): ReadonlySet<PlayerReport["kind"]> => new Set(reports.map(({ report }) => report.kind));
      const withPlayback = sampleStates().filter(({ playback }) => playback !== null);
      expect(withPlayback.length).toBeGreaterThan(0);
      const held = withPlayback.map((state) => {
        const actions = sampleActions(state);
        const reports = actions.filter((action): action is ReportAction => action.type === "player");
        // A replaced instance's playback, as sampleActions copies it: equal field for field, but another object.
        const replaced = reports.filter(({ from }) => from !== state.playback && isDeepStrictEqual(from, state.playback));
        return {
          phase: state.phase,
          types: new Set(actions.map(({ type }) => type)),
          answers: new Set(actions.flatMap((action) => (action.type === "session" ? [action.result.kind] : []))),
          current: kinds(reports.filter(({ from }) => from === state.playback)),
          replaced: kinds(replaced),
        };
      });
      const every = { types: new Set(ACTION_TYPES), answers: new Set(RESULT_KINDS), current: new Set(REPORT_KINDS), replaced: new Set(REPORT_KINDS) };
      expect(held).toEqual(withPlayback.map(({ phase }) => ({ phase, ...every })));
    });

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

    it("the same version keeps the phase and changes only the session, its clock, links and a new edit's note", () => {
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

    // Decision 24 (task E1): the tutor's edit keeps the video, so the player carries on where it
    // stood, in full screen if it was, and says so in a note that stays until Dismiss or a new video.
    it("only a new edit of the same version turns the edit note on, only Dismiss and a new version turn it off, and an edit never leaves full screen", () => {
      const steps = everyStep();
      const reasons = (among: readonly Step[]): ReadonlySet<string | undefined> => new Set(among.map(({ state }) => state.request?.reason));
      // Each case is among the samples, so the rule never passes with nothing to check. An edit with
      // the note off comes with the answer to every kind of request but the first, which has no
      // session to differ from: the note shows whenever such an edit arrives. An edit while the
      // replacement's note is up, and a new version while the edit note is on, each come with a
      // renewal's answer, a refused link's and Try again's (the task's review, T1 and R3).
      expect(reasons(steps.filter((step) => edits(step) && !step.state.editedNote))).toEqual(new Set(["play", "renew", "refused", "retry"]));
      expect(reasons(steps.filter((step) => edits(step) && step.state.updatedNote))).toEqual(new Set(["renew", "refused", "retry"]));
      expect(reasons(steps.filter((step) => replaces(step) && step.state.editedNote))).toEqual(new Set(["renew", "refused", "retry"]));
      // So are a Dismiss with the edit note on, one with both notes on, and a Try again that acts.
      expect(steps.some(({ state, action, next }) => action.type === "dismiss" && state.editedNote && !next.editedNote)).toBe(true);
      expect(steps.some(({ state, action }) => action.type === "dismiss" && state.editedNote && state.updatedNote)).toBe(true);
      expect(steps.some(({ state, action, next }) => action.type === "retry" && state.editedNote && next !== state)).toBe(true);
      // So are the other steps that act only in a state of their own, each from one with the edit note
      // on: a renewal that fails and only arms again, which is the one refused or failed answer that
      // changes the state and keeps its phase, the end of a re-read, a pause before the first frame
      // (the review, T2 and S1), and every kind of step that asks for a session.
      const noted = steps.filter(({ state }) => state.editedNote);
      const armsAgain = ({ state, action, next }: Step): boolean =>
        action.type === "session" && action.result.kind !== "ok" && next !== state && next.phase === state.phase;
      expect(noted.some(armsAgain)).toBe(true);
      expect(noted.some(({ state, action, next }) => (action.type === "rereadTimeout" || action.type === "mediaChanged") && next !== state)).toBe(true);
      expect(noted.some((step) => kindOf(step) === "pause" && step.state.phase === "starting" && step.next.phase === "idle")).toBe(true);
      expect(new Set(noted.filter(({ state, next }) => next.request !== null && next.request !== state.request).map(kindOf)))
        .toEqual(new Set(["tick", "play", "playing", "refused", "failed", "nativeError", "retry"]));
      // On after an edit, off after a new version or Dismiss, and as it was after any other step: an
      // error, Try again, a re-read and its end, a failed renewal, a stale answer, a tick or a report.
      const noteAfter = (step: Step): boolean => edits(step) || (!replaces(step) && step.action.type !== "dismiss" && step.state.editedNote);
      const notes = steps.filter((step) => step.next.editedNote !== noteAfter(step));
      // One Dismiss hides both notes (the review, R2): the replacement's must not come up in the edit's place.
      const left = steps.filter(({ action, next }) => action.type === "dismiss" && (next.editedNote || next.updatedNote));
      // The same video plays on: an edit neither takes the page out of full screen nor remounts the player.
      const moved = steps.filter((step) => edits(step)
        && (step.next.fullscreenExits !== step.state.fullscreenExits || step.next.mountKey !== step.state.mountKey));
      expect([shown(notes), shown(left), shown(moved)]).toEqual([[], [], []]);
    });

    // The task's review, R1. The note is the learner's only word of an edit or a new video, and it
    // sits under the frame, which P2 and P4 only cover. So an error, a re-read or a wait for play
    // hides neither note: the view reads the two notes and nothing else.
    it("shows the edit's note while it is up, else the replacement's, in every phase", () => {
      const steps = everyStep();
      const phasesWith = (up: (state: PlayerState) => boolean): ReadonlySet<PlayerPhase> =>
        new Set(steps.filter(({ next }) => up(next)).map(({ next }) => next.phase));
      // Each note is up after some step in every phase, the replacement's on its own too.
      expect(phasesWith(({ editedNote }) => editedNote)).toEqual(new Set(PHASES));
      expect(phasesWith(({ editedNote, updatedNote }) => updatedNote && !editedNote)).toEqual(new Set(PHASES));
      const words = ({ editedNote, updatedNote }: PlayerState): string | null => {
        if (editedNote) return PLAYER_WORDS.videoEdited;
        return updatedNote ? PLAYER_WORDS.videoUpdated : null;
      };
      // A wrong view is shown once for its phase and notes, not once for every step that led there.
      const wrong = steps.filter(({ next }) => viewOf(next).note !== words(next))
        .map(({ next }) => `${next.phase}, edit note ${next.editedNote}, replacement's ${next.updatedNote}: ${viewOf(next).note}`);
      expect(Array.from(new Set(wrong))).toEqual([]);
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
      expect(new Set(steps.map(({ state }) => state.phase))).toEqual(new Set(PHASES));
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
      expect(new Set(foreign.map(({ action }) => action.report.kind))).toEqual(new Set(REPORT_KINDS));
      expect(new Set(foreign.map(({ state }) => state.phase))).toEqual(new Set(PHASES));
      // Among them a fragment buffered while the budget is spent, which only the new links may restore (D4).
      expect(foreign.some(({ state, action }) => state.refusedSinceProgress && action.report.kind === "buffered")).toBe(true);
      expect(shown(foreign.filter(({ state, next }) => next !== state))).toEqual([]);
    });

    // Task 4.2.12b: playing asks for a renewal only when no request is out, so whatever the reason of
    // one out, and with the renewal due or not, it keeps that very request: a replaced one would abort
    // a fetch the learner may be waiting on and spend another session request.
    it("playing keeps a request already out", () => {
      const kept = everyStep().filter((step): step is PlayingStep => isPlayingNow(step) && step.state.request !== null);
      expect(new Set(kept.map(({ state }) => state.request?.reason))).toEqual(new Set(["renew", "play", "refused"]));
      expect(kept.some(renewalDue)).toBe(true);
      expect(shown(kept.filter(({ state, next }) => next.request !== state.request || next.nextId !== state.nextId))).toEqual([]);
    });

    // 4.2.13's review, S1 (task 4.2.12b): the renewal timer fires once for each clock, and a tick
    // between play and the first frame finds nothing playing, so a renewal that fell due then goes out
    // at playing. That report makes the very check a tick makes, in every phase hls.js can play in:
    // a tick at its reading right after it finds nothing left to ask, and it asks for nothing more.
    it("a playing report asks for a renewal exactly when a tick then would", () => {
      const playing = everyStep().filter(isPlayingNow);
      const asks = ({ state, next }: Step): boolean => next.request !== state.request;
      expect(new Set(playing.filter(asks).map(({ state }) => state.phase))).toEqual(new Set(["opening", "idle", "starting", "watching"]));
      expect(playing.some((step) => !asks(step) && step.state.request === null)).toBe(true);
      expect(shown(playing.filter(({ action, next }) => playerReducer(next, tick(action.at)) !== next))).toEqual([]);
      // What it asks for is a renewal under the next id, and only when none is out and the renewal is due.
      const wrong = playing.filter((step) => asks(step) && !(step.state.request === null && renewalDue(step)
        && isDeepStrictEqual(step.next.request, { id: step.state.nextId, reason: "renew" })));
      expect(shown(wrong)).toEqual([]);
    });

    // 4.2.12b's review, M1: while paused or ended nothing happens until play (D2), and only these
    // actions ask at all. The renewal check copied into ready, pause, ended or buffered would spend a
    // session request and rebuild hls.js (D2's known cost), and no other rule would notice.
    it("only play, playing, a tick, a counted refusal and Try again ask for a session", () => {
      const asking = everyStep().filter(({ state, next }) => next.request !== null && next.request !== state.request);
      // Each of them asks somewhere among the samples, so the rule never passes with nothing to check.
      expect(new Set(asking.filter(mayAsk).map(kindOf))).toEqual(new Set(["tick", "play", "playing", "refused", "failed", "nativeError", "retry"]));
      expect(shown(asking.filter((step) => !mayAsk(step)))).toEqual([]);
    });

    // The task's review, M3: a failed report counts as a refusal only with status 0, and only once
    // the renewal is due or the session has expired (D3). The samples above hold just 0, 503 and
    // none, so every other status is swept here, from each state with a playback, at each reading,
    // among them those where a 0 would count: each shows the error errorForStatus gives it.
    it("a failed report of any status but 0 maps through errorForStatus, even with the renewal due or expired", () => {
      const statuses = [null, ...Array.from({ length: 599 }, (_, index) => index + 1)];
      const sweep = sampleStates().filter(({ playback }) => playback !== null)
        .flatMap((state) => [OPENED, DUE, EXPIRED].flatMap((at) => statuses.map((status) => ({ state, status, at }))));
      expect(sweep.some(({ state, at }) => renewalDueOrExpired(state, at))).toBe(true);
      const wrong = sweep.filter(({ state, status, at }) => {
        const next = run(state, report({ kind: "failed", status, at: 12 }, at));
        return next.phase !== "error" || next.error !== errorForStatus(status);
      });
      expect(wrong.map(({ state, status, at }) => [state.phase, status, at])).toEqual([]);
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
