// The lesson video editor's own rules (plan task E2f-2, step 4; decisions 10 to 14), as a pure module
// the editor's shell drives through useReducer: what a version call's answer does, the Make the new
// version box, playing the edit, and the playhead's poll. It is generic over the edit's type and the
// body's type, so it loads nothing but render-request.ts's types, and its tests need no other part.
import type { RenderOutcome, RenderRefusal } from "@/lib/media/render-request";

/** What an answer does: close the editor, show the day's limit, show E4's Failed card, show the player's signed-out card, or nothing. */
export type VersionStep = "close" | "limit" | "failed" | "signedOut" | "none";

/** The make box: no call out, a call out with the body it sent, the day's limit until a time, or E4's Failed card with the body Try again sends. */
export type MakeBox<B> =
  | { readonly kind: "idle" }
  | { readonly kind: "sending"; readonly body: B }
  | { readonly kind: "limit"; readonly until: number }
  | { readonly kind: "failed"; readonly body: B };

export type ShellState<E, B> = {
  /** The edit, from the first session on; null before it. */
  readonly edit: E | null;
  readonly make: MakeBox<B>;
  /** A version call found the tutor signed out: the preview shows the player's card. */
  readonly signedOut: boolean;
  /** Play the edit was pressed and the play has not ended. */
  readonly playing: boolean;
  /** While playing: the video was seen playing since the press, so a pause seen now ends the play. */
  readonly played: boolean;
  /** The standing video's time in seconds at the last poll that read one; null before. */
  readonly position: number | null;
};

/** A poll of the standing video: its time and whether it is paused, or nulls while none stands. */
export type Polled = { readonly type: "polled"; readonly time: number | null; readonly paused: boolean | null };

/** A version call's answer, as versionStep read it: close is the shell's own, so it never comes here. */
export type Answered = {
  readonly type: "answered";
  readonly step: Exclude<VersionStep, "close">;
  /** The answer's wait, waitOf's. */
  readonly retryAfterMs: number | null;
  /** When the answer came, in epoch milliseconds. */
  readonly at: number;
};

export type ShellAction<E, B> =
  | { readonly type: "opened"; readonly edit: E }
  | { readonly type: "marked"; readonly edit: E }
  | { readonly type: "edited"; readonly edit: E }
  | { readonly type: "playEdit" }
  | { readonly type: "playOriginal" }
  | { readonly type: "ended" }
  | Polled
  | { readonly type: "sending"; readonly body: B }
  | Answered;

const IDLE: { readonly kind: "idle" } = Object.freeze({ kind: "idle" });
const STOPPED = Object.freeze({ playing: false, played: false });
const NO_VIDEO: Polled = Object.freeze({ type: "polled", time: null, paused: null });

export function initialShellState<E, B>(): ShellState<E, B> {
  return { edit: null, make: IDLE, signedOut: false, playing: false, played: false, position: null };
}

// What each refusal does (decision 11, with the owner's defaults for Q8 and Q9): a video that is gone, replaced
// or removed, another version being made and a lost permission close the editor, and the upload tab then shows
// the video as it is; signed out shows the player's card; the rest keep the tutor's cuts under E4's Failed card.
// not_retryable answers only the empty body, which the editor never sends.
const REFUSED: Readonly<Record<RenderRefusal, VersionStep>> = Object.freeze({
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
});

/**
 * What a version call's answer does. A version that started closes the editor, and so does a job that could not
 * start, which left a failed version the upload tab shows with its own Try again. The day's limit shows its card,
 * a call the editor dropped does nothing, a refusal does what REFUSED says, and every other answer shows E4's
 * Failed card.
 */
export function versionStep(outcome: RenderOutcome): VersionStep {
  switch (outcome.kind) {
    case "started":
    case "failed":
      return "close";
    case "version_limit":
      return "limit";
    case "aborted":
      return "none";
    case "refused":
      return REFUSED[outcome.reason];
    default:
      return "failed";
  }
}

/** An answer's wait in milliseconds: the day's limit's and the limiter's; null for any other answer, or a wait that didn't read. */
export function waitOf(outcome: RenderOutcome): number | null {
  return outcome.kind === "version_limit" || outcome.kind === "rate_limited" ? outcome.retryAfterMs : null;
}

// The state with the changes, or the very same state when none changes anything (player-state.ts's update).
function update<E, B>(state: ShellState<E, B>, changes: Partial<ShellState<E, B>>): ShellState<E, B> {
  const keys = Object.keys(changes) as (keyof ShellState<E, B>)[];
  return keys.every((key) => Object.is(changes[key], state[key])) ? state : { ...state, ...changes };
}

// The position follows a time that is a number of seconds from 0, and a poll with no video keeps it. While the
// edit plays, the video seen playing shows the engine has started it, and seen paused after that ends the play:
// the engine leaves a pause alone (play-edit.ts), so a pause on the browser's own bar is the tutor's.
function polledState<E, B>(state: ShellState<E, B>, { time, paused }: Polled): ShellState<E, B> {
  const position = time !== null && Number.isFinite(time) && time >= 0 ? time : state.position;
  if (!state.playing || paused === null) return update(state, { position });
  if (!paused) return update(state, { position, played: true });
  return update(state, state.played ? { position, ...STOPPED } : { position });
}

// An answer counts only while a call is out. The limit's card names its time, so a wait that didn't read shows
// E4's Failed card (E2e's rule). The Failed card keeps the body sent, which Try again sends again. Signed out ends
// the edit's play, since the shell has paused the video.
function answeredState<E, B>(state: ShellState<E, B>, { step, retryAfterMs, at }: Answered): ShellState<E, B> {
  const { make } = state;
  if (make.kind !== "sending") return state;
  switch (step) {
    case "limit":
      return { ...state, make: retryAfterMs === null ? { kind: "failed", body: make.body } : { kind: "limit", until: at + retryAfterMs } };
    case "failed":
      return { ...state, make: { kind: "failed", body: make.body } };
    case "signedOut":
      return { ...state, make: IDLE, signedOut: true, ...STOPPED };
    case "none":
      return { ...state, make: IDLE };
  }
}

/**
 * The editor's state after an action. The first session opens the edit and a later one changes nothing, so a
 * renewal keeps the tutor's cuts. A mark keeps the edit playing; any other change stops it, since the engine
 * plays the parts it started on, and drops a Failed card, whose body is no longer the edit's. One call is out
 * at a time. A step that changes nothing gives back the very same state.
 */
export function shellReducer<E, B>(state: ShellState<E, B>, action: ShellAction<E, B>): ShellState<E, B> {
  switch (action.type) {
    case "opened":
      return state.edit === null ? { ...state, edit: action.edit } : state;
    case "marked":
      return state.edit === null ? state : update(state, { edit: action.edit });
    case "edited":
      if (state.edit === null || action.edit === state.edit) return state;
      return { ...state, edit: action.edit, ...STOPPED, make: state.make.kind === "failed" ? IDLE : state.make };
    case "playEdit":
      return state.edit === null ? state : update(state, { playing: true, played: false });
    case "playOriginal":
    case "ended":
      return update(state, STOPPED);
    case "polled":
      return polledState(state, action);
    case "sending":
      return state.make.kind === "sending" ? state : { ...state, make: { kind: "sending", body: action.body } };
    case "answered":
      return answeredState(state, action);
  }
}

/** The playhead's poll: four times a second. */
export const EDITOR_POLL_MS = 250;

export type EditorPollInput<Id> = {
  /** The standing video now, or null while the preview has none to hand out. */
  readonly media: () => { readonly currentTime: number; readonly paused: boolean } | null;
  /** The window's setInterval and clearInterval fit; each is called bare, since the window's own throw when called on another object. */
  readonly every: (run: () => void, ms: number) => Id;
  readonly stop: (id: Id) => void;
  readonly dispatch: (action: Polled) => void;
};

// caption-preview.ts's watchPlayhead reads the time alone and skips a repeat; this reads paused too, which ends the edit's play, and the reducer skips a repeat.
/** Reads the standing video every EDITOR_POLL_MS and dispatches what it reads; the cleanup stops exactly its timer. */
export function pollEditorVideo<Id>({ media, every, stop, dispatch }: EditorPollInput<Id>): () => void {
  const id = every(() => {
    const element = media();
    dispatch(element === null ? NO_VIDEO : { type: "polled", time: element.currentTime, paused: element.paused });
  }, EDITOR_POLL_MS);
  return () => stop(id);
}
