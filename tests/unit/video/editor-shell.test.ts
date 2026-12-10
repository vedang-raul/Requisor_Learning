// The editor's own rules (plan task E2f-2, decisions 10 to 14), as a pure module: what a version
// call's answer does, the Make the new version box, playing the edit and the playhead's poll. The
// module is generic over the edit's type and the body's type, so these tests need no other part's
// module: edits are stand-in frozen objects, and bodies are stand-in strings.
import type { RenderOutcome, RenderRefusal } from "@/lib/media/render-request";
import {
  EDITOR_POLL_MS, initialShellState, pollEditorVideo, shellReducer, versionStep, waitOf, type ShellAction, type ShellState, type VersionStep,
} from "@/lib/video/editor-shell";

type Edit = { readonly name: string };
type State = ShellState<Edit, string>;
type Action = ShellAction<Edit, string>;

const EDIT: Edit = Object.freeze({ name: "opened" });
const OTHER: Edit = Object.freeze({ name: "another session" });
const MARKED: Edit = Object.freeze({ name: "marked" });
const CHANGED: Edit = Object.freeze({ name: "cut" });
const BODY = "the kept parts";
const NEXT_BODY = "other kept parts";
const AT = Date.UTC(2026, 11, 9, 12, 14);
const WAIT_MS = 7_200_000;

const reduce = (state: State, action: Action): State => shellReducer(state, action);
const step = (state: State, ...actions: readonly Action[]): State => actions.reduce(reduce, state);
const start: State = initialShellState<Edit, string>();
const opened = step(start, { type: "opened", edit: EDIT });
const polled = (time: number | null, paused: boolean | null): Action => ({ type: "polled", time, paused });
const answered = (stepTaken: Exclude<VersionStep, "close">, retryAfterMs: number | null = null): Action => ({ type: "answered", step: stepTaken, retryAfterMs, at: AT });
const sending = step(opened, { type: "sending", body: BODY });
/** Playing the edit, with the video seen playing since the press, at 10 s. */
const playing = step(opened, { type: "playEdit" }, polled(10, false));
const failedCard = step(sending, answered("failed"));
const limitCard = step(sending, answered("limit", WAIT_MS));

// What each refusal does (decision 11, with the owner's defaults for Q8 and Q9): a video that is gone, replaced or
// removed, another version being made, and a lost permission close the editor; signed out shows the player's card;
// the rest keep the tutor's cuts under E4's Failed card.
const REFUSALS = {
  invalid: "failed",
  signed_out: "signedOut",
  forbidden: "close",
  not_found: "close",
  render_in_progress: "close",
  not_pending: "close",
  edit_not_available: "close",
  not_retryable: "failed",
  too_large: "failed",
  off: "failed",
  unexpected: "failed",
} satisfies Record<RenderRefusal, VersionStep>;

/** Every outcome kind but refused, with what it does. */
const OUTCOMES: ReadonlyArray<readonly [RenderOutcome, VersionStep]> = [
  [{ kind: "started" }, "close"],
  [{ kind: "failed" }, "close"],
  [{ kind: "version_limit", retryAfterMs: WAIT_MS }, "limit"],
  [{ kind: "version_limit", retryAfterMs: null }, "limit"],
  [{ kind: "rate_limited", retryAfterMs: 42_000 }, "failed"],
  [{ kind: "rate_limited", retryAfterMs: null }, "failed"],
  [{ kind: "offline" }, "failed"],
  [{ kind: "aborted" }, "none"],
];

const refusedWith = (reason: RenderRefusal): RenderOutcome => ({ kind: "refused", reason, httpStatus: 409 });

describe("the editor's state", () => {
  it("S1 starts with no edit, nothing sent, nothing playing and no position", () => {
    expect(start).toEqual({ edit: null, make: { kind: "idle" }, signedOut: false, playing: false, played: false, position: null });
    expect(Object.keys(start).sort()).toEqual(["edit", "make", "played", "playing", "position", "signedOut"]);
  });

  it("S2 the first session opens the edit, and a later one changes nothing", () => {
    expect(opened).toEqual({ ...start, edit: EDIT });
    expect(opened.edit).toBe(EDIT);
    expect(reduce(opened, { type: "opened", edit: OTHER })).toBe(opened);
    // A renewal during an edit keeps the tutor's cuts too.
    const cut = reduce(opened, { type: "edited", edit: CHANGED });
    expect(reduce(cut, { type: "opened", edit: OTHER })).toBe(cut);
  });

  it("S3 a mark keeps the edit playing, and any other change to the edit stops it", () => {
    expect([playing.playing, playing.played]).toEqual([true, true]);
    const marked = reduce(playing, { type: "marked", edit: MARKED });
    expect(marked).toEqual({ ...playing, edit: MARKED });
    const edited = reduce(playing, { type: "edited", edit: CHANGED });
    expect(edited).toEqual({ ...playing, edit: CHANGED, playing: false, played: false });
    // Before the first session there is no edit to mark or change.
    expect(reduce(start, { type: "marked", edit: MARKED })).toBe(start);
    expect(reduce(start, { type: "edited", edit: CHANGED })).toBe(start);
  });

  it("S4 a change to the edit clears a Failed card, and leaves the limit's card and a call that is out", () => {
    expect(failedCard.make).toEqual({ kind: "failed", body: BODY });
    expect(reduce(failedCard, { type: "edited", edit: CHANGED }).make).toEqual({ kind: "idle" });
    // A mark leaves the card: the body Try again sends is the same.
    expect(reduce(failedCard, { type: "marked", edit: MARKED }).make).toBe(failedCard.make);
    expect(reduce(limitCard, { type: "edited", edit: CHANGED }).make).toBe(limitCard.make);
    expect(reduce(sending, { type: "edited", edit: CHANGED }).make).toBe(sending.make);
  });

  it("S5 Play the edit plays only once there is an edit; Play the original and the engine's end stop it", () => {
    expect(reduce(start, { type: "playEdit" })).toBe(start);
    expect(reduce(opened, { type: "playEdit" })).toEqual({ ...opened, playing: true, played: false });
    expect(reduce(playing, { type: "playOriginal" })).toEqual({ ...playing, playing: false, played: false });
    expect(reduce(playing, { type: "ended" })).toEqual({ ...playing, playing: false, played: false });
  });

  it("S6 playing the edit ends when the video is seen paused after it was seen playing, and not before", () => {
    const pressed = reduce(opened, { type: "playEdit" });
    // Still paused from before the press: the engine has not started it yet.
    const early = reduce(pressed, polled(0, true));
    expect([early.playing, early.played]).toEqual([true, false]);
    const seen = reduce(early, polled(0.25, false));
    expect([seen.playing, seen.played]).toEqual([true, true]);
    const paused = reduce(seen, polled(0.5, true));
    expect([paused.playing, paused.played, paused.position]).toEqual([false, false, 0.5]);
    // While not playing the edit, the video's own play and pause change nothing but the position.
    expect(reduce(opened, polled(3, false))).toEqual({ ...opened, position: 3 });
  });

  it("S7 a poll with no standing video keeps the position and the play", () => {
    expect(reduce(playing, polled(null, null))).toBe(playing);
    const pressed = reduce(opened, { type: "playEdit" });
    expect(reduce(pressed, polled(null, null))).toBe(pressed);
  });

  it.each([NaN, -1, Infinity, null])("S8 the position follows the video's time, and ignores a time that is not a number of seconds from 0 (%p)", (time) => {
    const at = reduce(opened, polled(12.5, true));
    expect(at.position).toBe(12.5);
    expect(reduce(at, polled(0, true)).position).toBe(0);
    expect(reduce(at, polled(time, true))).toBe(at);
  });

  it("S9 one call at a time: sending is taken from idle, a limit card or a Failed card, never from sending", () => {
    expect(sending.make).toEqual({ kind: "sending", body: BODY });
    expect(reduce(sending, { type: "sending", body: NEXT_BODY })).toBe(sending);
    expect(reduce(limitCard, { type: "sending", body: NEXT_BODY }).make).toEqual({ kind: "sending", body: NEXT_BODY });
    expect(reduce(failedCard, { type: "sending", body: NEXT_BODY }).make).toEqual({ kind: "sending", body: NEXT_BODY });
  });

  it("S10 an answer counts only while a call is out: the limit's card with its time, the Failed card with the body sent, signed out, or nothing", () => {
    for (const answer of [answered("limit", WAIT_MS), answered("failed"), answered("signedOut"), answered("none")]) {
      expect(reduce(opened, answer)).toBe(opened);
      expect(reduce(failedCard, answer)).toBe(failedCard);
    }
    expect(limitCard.make).toEqual({ kind: "limit", until: AT + WAIT_MS });
    // A limit whose wait can't be read names no time, so it is E4's Failed card (E2e's rule).
    expect(step(sending, answered("limit", null)).make).toEqual({ kind: "failed", body: BODY });
    expect(failedCard.make).toEqual({ kind: "failed", body: BODY });
    const playingSent = step(playing, { type: "sending", body: BODY });
    expect(reduce(playingSent, answered("signedOut"))).toEqual({ ...playingSent, make: { kind: "idle" }, signedOut: true, playing: false, played: false });
    expect(reduce(playingSent, answered("none"))).toEqual({ ...playingSent, make: { kind: "idle" } });
  });
});

describe("what a version call's answer does", () => {
  it("S11 a version that started, a job that could not start and a video that is gone close the editor", () => {
    expect(versionStep({ kind: "started" })).toBe("close");
    expect(versionStep({ kind: "failed" })).toBe("close");
    const closing: readonly RenderRefusal[] = ["not_found", "not_pending", "edit_not_available", "render_in_progress", "forbidden"];
    expect(closing.map((reason) => versionStep(refusedWith(reason)))).toEqual(closing.map(() => "close"));
  });

  it.each(Object.entries(REFUSALS) as ReadonlyArray<readonly [RenderRefusal, VersionStep]>)(
    "S12 the daily limit shows its card, signed out the player's, a gone or busy video or a lost permission closes, and the rest show Failed: refused %s",
    (reason, expected) => {
      expect(versionStep(refusedWith(reason))).toBe(expected);
    },
  );

  it.each(OUTCOMES)("S12 the daily limit shows its card, a version started or its job not started closes, a dropped call does nothing, and the rest show Failed: %o", (outcome, expected) => {
    expect(versionStep(outcome)).toBe(expected);
  });

  it("S13 a step that changes nothing gives back the very same state", () => {
    expect(reduce(opened, { type: "playOriginal" })).toBe(opened);
    expect(reduce(opened, { type: "ended" })).toBe(opened);
    expect(reduce(opened, { type: "marked", edit: EDIT })).toBe(opened);
    expect(reduce(opened, { type: "edited", edit: EDIT })).toBe(opened);
    const at = reduce(opened, polled(4, true));
    expect(reduce(at, polled(4, true))).toBe(at);
    expect(reduce(at, polled(4, false))).toBe(at);
    expect(reduce(playing, polled(10, false))).toBe(playing);
  });

  it("S15 waitOf gives an answer's wait, or null", () => {
    expect(waitOf({ kind: "version_limit", retryAfterMs: WAIT_MS })).toBe(WAIT_MS);
    expect(waitOf({ kind: "rate_limited", retryAfterMs: 42_000 })).toBe(42_000);
    expect(waitOf({ kind: "version_limit", retryAfterMs: null })).toBeNull();
    const none: readonly RenderOutcome[] = [{ kind: "started" }, { kind: "failed" }, { kind: "offline" }, { kind: "aborted" }, refusedWith("unexpected")];
    expect(none.map(waitOf)).toEqual([null, null, null, null, null]);
  });
});

describe("the playhead's poll", () => {
  it("S14 pollEditorVideo reads the video every 250 ms through bare timer calls, and its cleanup stops exactly its timer", () => {
    const every = jest.fn((_run: () => void, _ms: number): number => 7);
    const stop = jest.fn((_id: number): void => undefined);
    const dispatch = jest.fn();
    let video: { currentTime: number; paused: boolean } | null = { currentTime: 12.5, paused: false };
    const cleanup = pollEditorVideo({ media: () => video, every, stop, dispatch });
    expect(EDITOR_POLL_MS).toBe(250);
    expect(every.mock.calls).toEqual([[expect.any(Function), 250]]);
    // The window's own timer functions throw when called on another object.
    expect(every.mock.contexts).toEqual([undefined]);
    const run = every.mock.calls[0][0];
    run();
    video = { currentTime: 13, paused: true };
    run();
    video = null;
    run();
    expect(dispatch.mock.calls).toEqual([
      [{ type: "polled", time: 12.5, paused: false }], [{ type: "polled", time: 13, paused: true }], [{ type: "polled", time: null, paused: null }],
    ]);
    expect(stop).not.toHaveBeenCalled();
    cleanup();
    expect(stop.mock.calls).toEqual([[7]]);
    expect(stop.mock.contexts).toEqual([undefined]);
  });
});
