// An eager player (plan task E2f-1, decisions 2 and 3): the editor's preview loads its first session
// at once, paused at 0, so its length, a frame and the scrubber are there before the first play. No
// new resume mode and no controller change: the reducer answers an eager player's first session with
// resume "carry", and the container starts its link on EAGER_CARRY, from which the controller loads
// at once and stays paused. A learner's player still waits for play (D1). Each state is reached by
// running real actions through the reducer with player-state-fixtures.ts's builders, and the
// controller is the real one on fake-hls.ts's fake, through hls-controller-fixtures.ts's setup.
import type { PlayerReport } from "@/lib/player/hls-controller";
import {
  EAGER_CARRY, initialPlayerState, playerReducer, viewOf, type PlayerAction, type PlayerStart, type PlayerState,
} from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";
import { PARSED, loads, setup } from "./fixtures/hls-controller-fixtures";
import {
  DUE, FAILED, NEW_EDIT, NEW_VERSION, OPENED, RENEWED_SRC, STOPPED_INSTANCE, answer, okAt, refusal, refused, report, reportFrom, run,
  tick, zero,
} from "./fixtures/player-state-fixtures";

const EAGER: PlayerStart = Object.freeze({ eager: true });

// An eager player's states, each reached by real actions, as the fixtures reach a learner's.
const eagerOpened = (): PlayerState => run(initialPlayerState(EAGER), answer(1, okAt(OPENED)));
const eagerWatching = (): PlayerState => run(eagerOpened(), report({ kind: "ready" }), report({ kind: "play" }), report({ kind: "playing" }));
// Playing, with a background renewal out as request 2: the timer found the renewal due.
const eagerRenewing = (): PlayerState => playerReducer(eagerWatching(), tick(DUE));

// Every action type, once each: tsc fails here when PlayerAction gains or loses one.
const ACTION_TYPES = Object.keys({
  session: true, player: true, tick: true, slow: true, rereadTimeout: true, mediaChanged: true, retry: true, caught: true, dismiss: true,
  fullScreen: true, look: true,
} satisfies Record<PlayerAction["type"], true>) as readonly PlayerAction["type"][];

// Every report kind, once each: tsc fails here when PlayerReport gains or loses one.
const REPORTS = Object.values({
  ready: { kind: "ready" }, play: { kind: "play" }, playing: { kind: "playing" }, pause: { kind: "pause" }, ended: { kind: "ended" },
  unsupported: { kind: "unsupported" }, buffered: { kind: "buffered", start: 0 }, refused: refusal(12),
  failed: { kind: "failed", status: 503, at: null }, nativeError: { kind: "nativeError", at: 12 },
} satisfies Record<PlayerReport["kind"], PlayerReport>) as readonly PlayerReport[];

/** States a player passes through, from the start given, each reached by real actions. */
function sampleStates(start: PlayerStart): readonly PlayerState[] {
  const opening = initialPlayerState(start);
  const opened = run(opening, answer(1, okAt(OPENED)));
  const idle = run(opened, report({ kind: "ready" }));
  const watching = run(idle, report({ kind: "play" }), report({ kind: "playing" }));
  const renewing = playerReducer(watching, tick(DUE));
  const replaced = playerReducer(renewing, answer(2, okAt(DUE, { version: NEW_VERSION }), DUE));
  const edited = playerReducer(renewing, answer(2, okAt(DUE, { edit: NEW_EDIT }), DUE));
  const rereading = playerReducer(opening, answer(1, refused(404)));
  const failed = run(idle, report(refusal(null, 429)));
  const caught = playerReducer(idle, { type: "caught" });
  return [opening, opened, idle, watching, renewing, replaced, edited, rereading, failed, caught];
}

/** Every kind of action, aimed at the state: answers to its request, reports from its playback, and the rest. */
function actionsFor(state: PlayerState): readonly PlayerAction[] {
  const id = state.request?.id ?? 1;
  const from = state.playback ?? STOPPED_INSTANCE;
  return [
    answer(id, okAt(DUE), DUE),
    answer(id, okAt(DUE, { version: NEW_VERSION }), DUE),
    answer(id, okAt(DUE, { edit: NEW_EDIT }), DUE),
    answer(id, refused(404), DUE),
    answer(id, refused(503), DUE),
    answer(id, FAILED, DUE),
    ...[...REPORTS, zero(12)].map((sent) => reportFrom(from, sent, DUE)),
    tick(DUE),
    { type: "slow" },
    { type: "rereadTimeout" },
    { type: "mediaChanged" },
    { type: "retry" },
    { type: "caught" },
    { type: "dismiss" },
    // The page's full screen (option B of the owner's mock of 11 Dec, P8), both ways.
    { type: "fullScreen", on: true },
    { type: "fullScreen", on: false },
    // Whether the frame's width makes the learner's bar compact (the board's review of step 2), both
    // ways. Changed on purpose for FBQ-MID: which of the three looks it takes, and the phone bar's wrap.
    { type: "look", look: "phone", wrap: true },
    { type: "look", look: "phone", wrap: false },
    { type: "look", look: "middle", wrap: false },
    { type: "look", look: "wide", wrap: false },
  ];
}

describe("an eager player", () => {
  it("an editor's first session loads at once, paused at 0", () => {
    const first = eagerOpened();
    expect(first.playback).toEqual({ src: PLAYLIST_SRC, resume: "carry" });
    expect(EAGER_CARRY).toEqual({ time: 0, paused: true, rate: 1 });
    expect(Object.isFrozen(EAGER_CARRY)).toBe(true);
    // The real controller in carry mode on that carry: it loads from 0 once the manifest is parsed,
    // never plays, and reports ready, then the pause the carry puts back.
    const { steps, video, reports, fire } = setup({ resume: "carry", carry: EAGER_CARRY });
    expect(loads(steps)).toEqual([]);
    fire("MANIFEST_PARSED", PARSED);
    expect(loads(steps)).toEqual([["startLoad", 0]]);
    expect([video.plays, video.paused, video.playbackRate]).toEqual([0, true, 1]);
    expect(reports).toEqual([{ kind: "ready" }, { kind: "pause" }]);
    // The reducer fed those two reports waits for play, with nothing over the video.
    const ready = run(first, report({ kind: "ready" }), report({ kind: "pause" }));
    expect(ready).toMatchObject({ phase: "idle", playing: false, error: null });
    expect(viewOf(ready).overlay).toEqual({ kind: "none" });
  });

  it("a learner's first session still waits for play", () => {
    const starts = [initialPlayerState(), initialPlayerState({}), initialPlayerState({ eager: false })];
    const first = { src: PLAYLIST_SRC, resume: "start" };
    expect(starts.map((state) => run(state, answer(1, okAt(OPENED))).playback)).toEqual([first, first, first]);
    // The controller in start mode loads nothing once the manifest is parsed: it waits for play.
    const { steps, video, fire } = setup({ resume: "start" });
    fire("MANIFEST_PARSED", PARSED);
    expect([loads(steps), video.plays]).toEqual([[], 0]);
  });

  it.each([
    ["nothing", undefined, false],
    ["{}", {}, false],
    ["{ eager: false }", { eager: false }, false],
    ["{ eager: 1 }", { eager: 1 } as unknown as PlayerStart, false],
    ['{ eager: "true" }', { eager: "true" } as unknown as PlayerStart, false],
    ["{ eager: null }", { eager: null } as unknown as PlayerStart, false],
    ["{ eager: true }", { eager: true }, true],
  ] as const)("eager is on only for the literal true (%s)", (_case, start, eager) => {
    expect(initialPlayerState(start).eager).toBe(eager);
  });

  it("an eager player's first answer differs from a learner's only in eager and in its playback's resume", () => {
    expect(initialPlayerState(EAGER)).toEqual({ ...initialPlayerState(), eager: true });
    const learner = run(initialPlayerState(), answer(1, okAt(OPENED)));
    const editor = eagerOpened();
    expect([learner.eager, learner.playback]).toEqual([false, { src: PLAYLIST_SRC, resume: "start" }]);
    expect(editor).toEqual({ ...learner, eager: true, playback: { src: PLAYLIST_SRC, resume: "carry" } });
  });

  it("Try again before any session came is still eager; with a session it carries on as any same version does", () => {
    // The first request was refused with 503: P4 b, with no session yet.
    const failedFirst = run(initialPlayerState(EAGER), answer(1, refused(503)));
    expect(failedFirst).toMatchObject({ phase: "error", error: "b", session: null, eager: true });
    const retried = playerReducer(failedFirst, { type: "retry" });
    expect(retried).toMatchObject({ phase: "opening", request: { id: 2, reason: "retry" }, eager: true });
    // Its answer is still the first session, so it loads at once, paused at 0.
    expect(run(retried, answer(2, okAt(OPENED))).playback).toEqual({ src: PLAYLIST_SRC, resume: "carry" });
    // With a session: an error, Try again, and the same version carries on, as for a learner's player.
    for (const start of [EAGER, {}]) {
      const failed = run(initialPlayerState(start), answer(1, okAt(OPENED)), report({ kind: "ready" }), report({ kind: "unsupported" }));
      expect(failed).toMatchObject({ phase: "error", playback: null });
      const again = run(failed, { type: "retry" }, answer(2, okAt(OPENED, { src: RENEWED_SRC })));
      expect([again.playback, again.eager]).toEqual([{ src: RENEWED_SRC, resume: "carry" }, start.eager === true]);
    }
  });

  it("a new version in an eager player still starts from 0 and waits for play", () => {
    const out = eagerRenewing();
    expect(out.request).toEqual({ id: 2, reason: "renew" });
    const replaced = playerReducer(out, answer(2, okAt(DUE, { version: NEW_VERSION, src: RENEWED_SRC }), DUE));
    expect(replaced).toMatchObject({
      phase: "opening", playing: false, updatedNote: true, eager: true, playback: { src: RENEWED_SRC, resume: "start" },
    });
  });

  // E1c-2's edit of the same video carries on in an eager player too (player-state.ts's onSession).
  it("an eager player carries on through another edit under the same version, and raises the edit's note", () => {
    const edited = playerReducer(eagerRenewing(), answer(2, okAt(DUE, { edit: NEW_EDIT, src: RENEWED_SRC }), DUE));
    expect(edited).toMatchObject({
      phase: "watching", playing: true, editedNote: true, eager: true, playback: { src: RENEWED_SRC, resume: "carry" },
    });
    expect(viewOf(edited).note).toBe(PLAYER_WORDS.videoEdited);
  });

  it("no step changes eager", () => {
    const samples = [...sampleStates({}), ...sampleStates(EAGER)];
    // Both kinds of player, and every kind of action, so the check can't pass by sampling too little.
    expect([samples.filter(({ eager }) => !eager).length, samples.filter(({ eager }) => eager).length]).toEqual([10, 10]);
    expect([...new Set(samples.flatMap(actionsFor).map(({ type }) => type))].sort()).toEqual([...ACTION_TYPES].sort());
    const changed = samples.flatMap((state) =>
      actionsFor(state).filter((action) => playerReducer(state, action).eager !== state.eager).map((action) => `${state.phase}: ${action.type}`));
    expect(changed).toEqual([]);
  });
});
