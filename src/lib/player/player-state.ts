// The lesson player's state machine (plan task 4.2.12): every rule of decisions D2 to D7, D9 and
// D12 about what the uploaded video shows and when it asks for a new playback session, in one pure
// reducer, plus viewOf, which turns the state into what the container renders. Nothing here keeps
// time, fetches or touches the page: each action that needs the time carries its own clock reading,
// and the container's effects (task 4.2.13) run the requests and timers the state asks for. Since
// task 4.2.12a, only reports from the hls.js instance that plays the current playback count, and
// since 4.2.12b, a renewal that fell due before the first frame goes out at playing.
// Since 4.2.10b, P2 always dims, so its view carries no dim. Since 5.1d, the view hands the player
// the session's caption tracks. Since E1, a session that keeps its version and brings another edit
// is the tutor's edit of the same video: the player carries on and shows the edit's note (decision
// 24). Since E2f-1, an eager player, the editor's preview, loads its first session at once, paused
// at 0, through a carry from EAGER_CARRY. Since the owner's mock of 11 Dec (option B, P8), it keeps
// whether the whole player is in full screen, as the page reports it, and since the board's review
// of its step 2, whether the learner's control bar is the compact one, as the frame's width says,
// so the container keeps under the picture the room that bar takes. Since board row FBQ-MID (the
// owner's approved mock of 11 Dec, od-mocks-fbqmid-1211) it keeps which of the bar's three looks the
// frame's width gives, and whether the phone bar's buttons wrap onto a second row (barLayout,
// bar-width.ts), in place of the compact flag.
// It runs in the browser, Safari 15 included (package.json's browserslist): no lookbehind, no regex
// v flag, and none of .at, findLast, toSorted, Object.hasOwn or isWellFormed.
import type { BarLook } from "./bar-width";
import type { Carry, Playback, PlayerReport } from "./hls-controller";
import { posterUrl } from "./page-actions";
import { errorForStatus, type PlayerError } from "./playback-errors";
import type { PlaybackSession, SessionCaption, SessionResult } from "./playback-session";
import { PLAYER_WORDS } from "./player-words";
import { isDue, isExpired, rearmClock, renewalClock, type ClockReading, type RenewalClock } from "./renewal";

/**
 * What the overlay shows: nothing, P2 (with the slow line after 10 s), or P4 a to d. P2 always
 * dims, because the frame under its words is unknown: a poster, black, or a paused frame.
 */
export type OverlayView =
  | { readonly kind: "none" }
  | { readonly kind: "loading"; readonly slow: boolean }
  | { readonly kind: "error"; readonly error: PlayerError };

/**
 * Where the player stands: loading its first session or a new version (opening), waiting for play
 * (idle), between play and the first frame (starting), playing or paused after it (watching),
 * reading the lesson again after a refused session (rereading, D12), or showing P4 (error).
 */
export type PlayerPhase = "opening" | "idle" | "starting" | "watching" | "rereading" | "error";

/**
 * Why a session request went out: the first one (open), play after expiry (play), a renewal while
 * playing or on play inside the window (renew), a refused link (refused), or Try again (retry). Only
 * a renewal is a background request, whose failure can leave the video playing (D3).
 */
export type RequestReason = "open" | "play" | "renew" | "refused" | "retry";

/** A session request, by the id its answer must carry. */
export type SessionRequest = { readonly id: number; readonly reason: RequestReason };

/** How a player starts. eager: its first session loads at once, paused at 0 (the editor's preview); otherwise it waits for play (D1). */
export type PlayerStart = { readonly eager?: boolean };

/** Where an eager player's link starts, so carry mode loads from 0 and stays paused, at normal speed. */
export const EAGER_CARRY: Carry = Object.freeze({ time: 0, paused: true, rate: 1 });

export type PlayerState = {
  readonly phase: PlayerPhase;
  /** P4 a to d, set exactly while the phase is error. */
  readonly error: PlayerError | null;
  /** The last session the route gave, kept through errors, so the player stays mounted (D5). */
  readonly session: PlaybackSession | null;
  /**
   * What hls.js plays, or null to stop it (D6). Only a new session makes a new object: HlsPlayer
   * rebuilds hls.js for each one, and each report names the one its instance plays (4.2.12a).
   */
  readonly playback: Playback | null;
  /** When the session's renewal is due and when its links run out (D2). */
  readonly clock: RenewalClock | null;
  /** The request out. Its effect's cleanup aborts the fetch once this changes. */
  readonly request: SessionRequest | null;
  readonly nextId: number;
  /** Whether the video plays: from playing until a pause, the end, a new version, an error or a re-read. */
  readonly playing: boolean;
  /** D4's budget is spent: a refusal asked for a new session, and no fragment has buffered since. */
  readonly refusedSinceProgress: boolean;
  /** The start, in seconds, of the last refused fragment, until a fragment from there on buffers or a new version comes (D4). */
  readonly lastRefusedAt: number | null;
  /** Whether hls.js stopped loading on a refusal that came while a request was out (D3). */
  readonly halted: boolean;
  /** The id of the request the route refused with 404, while the lesson is read again (D12). */
  readonly rereadOf: number | null;
  /** Whether the error boundary caught a throw from the player, after which Try again reloads (D9). */
  readonly caught: boolean;
  /** Whether a loading phase has lasted 10 s, which adds the slow line. */
  readonly slow: boolean;
  /**
   * Whether the replacement's note, "This video was updated", is up (D7). It shows under the video
   * unless the edit's note is up too, which then shows in its place.
   */
  readonly updatedNote: boolean;
  /**
   * Whether the edit's note, "The tutor edited this video", is up (task E1, decision 24): from a
   * session that keeps the version and brings another edit, until Dismiss or a new version.
   */
  readonly editedNote: boolean;
  /**
   * How many new versions have asked to take the page out of full screen (D7); the container acts on
   * each, and leaves the whole player's own full screen as it is, where the note shows over the
   * picture (option B of the owner's mock of 11 Dec, P8; exitFullscreenFor).
   */
  readonly fullscreenExits: number;
  /** The error boundary's key: Try again remounts the boundary and the video (D5). */
  readonly mountKey: number;
  /** Whether the first session loads at once, paused at 0 (EAGER_CARRY). Set at the start and never changed. */
  readonly eager: boolean;
  /**
   * Whether the whole player, its frame, is in full screen, as the page last said (option B of the
   * owner's mock of 11 Dec, P8): the container then lays the picture, the bar and the note out over
   * the whole screen.
   */
  readonly fullScreen: boolean;
  /**
   * Which of its three looks the learner's control bar takes, as the frame's width last said
   * (barLayout, bar-width.ts): P2's wide bar, M1's middle bar or P7 a's phone bar. Null until the
   * frame's width is first read, which comes before the first session and the player with it; until
   * then the room under the picture is the window's guess (barRoom), and the bar would be the wide one.
   */
  readonly look: BarLook | null;
  /** Whether the phone bar's buttons wrap onto a second row, where its row at its longest would be cut (M5 c); never on another look. */
  readonly wrap: boolean;
};

/**
 * What can happen to the player, each with the clocks' reading at that moment where the time
 * matters: session is a request's answer, player a report from the hls.js controller with the
 * playback its instance was started with, and tick the renewal timer or the tab coming back. slow
 * comes 10 s into a loading phase, rereadTimeout 15 s into a re-read, and mediaChanged with a fresh
 * media object for the lesson; retry is Try again, caught the error boundary's catch, and dismiss
 * the note's Dismiss. fullScreen is the page's news that the whole player went into full screen or
 * came out of it, by the bar's button, F, Escape or the browser's own exit (option B, P8), and
 * look the frame's width's news of the learner's bar's look and whether the phone bar wraps.
 */
export type PlayerAction =
  | { readonly type: "session"; readonly id: number; readonly result: SessionResult; readonly at: ClockReading }
  | { readonly type: "player"; readonly report: PlayerReport; readonly from: Playback; readonly at: ClockReading }
  | { readonly type: "tick"; readonly at: ClockReading }
  | { readonly type: "slow" | "rereadTimeout" | "mediaChanged" | "retry" | "caught" | "dismiss" }
  | { readonly type: "fullScreen"; readonly on: boolean }
  | { readonly type: "look"; readonly look: BarLook; readonly wrap: boolean };

/** What the container renders for a state. */
export type PlayerView = {
  readonly overlay: OverlayView;
  /** The video box is invisible while an error shows (D5). */
  readonly videoHidden: boolean;
  /** The player mounts once a session exists, and stays mounted after errors (D5). */
  readonly showPlayer: boolean;
  readonly poster: string | undefined;
  /** The session's caption tracks, for the video's <track> children, or none before a session (task 5.1d). */
  readonly captions: readonly SessionCaption[];
  /**
   * The words of the note under the video, or null while it is hidden (D7): one note at a time,
   * the edit's while it is up, else the replacement's.
   */
  readonly note: string | null;
  /** Try again reloads the page after an error the boundary caught (D9). */
  readonly retryReloads: boolean;
};

type SessionAnswer = Extract<PlayerAction, { readonly type: "session" }>;
type PlayerReportAction = Extract<PlayerAction, { readonly type: "player" }>;
type Changes = Partial<PlayerState>;

// A refusal within 1 s of the last refused fragment's start is at the same place (D4).
const SAME_PLACE_S = 1;
const LOADING: ReadonlySet<PlayerPhase> = new Set<PlayerPhase>(["opening", "starting", "rereading"]);
const NO_OVERLAY: OverlayView = Object.freeze({ kind: "none" });
// Before the first session there are no caption tracks: one frozen list, so every view hands the
// player the very same one.
const NO_CAPTIONS: readonly SessionCaption[] = Object.freeze([]);
// Every move into error or rereading stops hls.js, so the video no longer plays, and drops the
// request, whose effect's cleanup then aborts the fetch.
const STOPPED: Changes = Object.freeze({ playback: null, request: null, playing: false });

/** The state with the changes made, or the very same state when they change nothing, so React skips the render. */
function update(state: PlayerState, changes: Changes): PlayerState {
  const keys = Object.keys(changes) as (keyof PlayerState)[];
  return keys.every((key) => Object.is(changes[key], state[key])) ? state : { ...state, ...changes };
}

/** A move to the phase, with the changes: every phase change clears the slow line, and leaving rereading forgets the refusal. */
function moveTo(state: PlayerState, phase: PlayerPhase, changes: Changes = {}): PlayerState {
  return update(state, phase === state.phase ? changes : { phase, slow: false, rereadOf: null, ...changes });
}

function toError(state: PlayerState, error: PlayerError, changes: Changes = {}): PlayerState {
  return moveTo(state, "error", { ...STOPPED, error, ...changes });
}

function toRereading(state: PlayerState, refused: number): PlayerState {
  return moveTo(state, "rereading", { ...STOPPED, rereadOf: refused });
}

/** The changes that send a new request, under the next id. */
const ask = (state: PlayerState, reason: RequestReason): Changes => ({ request: { id: state.nextId, reason }, nextId: state.nextId + 1 });

/**
 * The changes that send a renewal in the background when none is out and it is due at the reading
 * given (D2), or none. A tick and a playing report both ask through this one check, so the two
 * can't come to weigh a renewal differently.
 */
function renewIfDue(state: PlayerState, at: ClockReading): Changes {
  const { clock } = state;
  return state.request === null && clock !== null && isDue(clock, at) ? ask(state, "renew") : {};
}

const samePlace = (last: number | null, at: number | null): boolean => last !== null && at !== null && Math.abs(at - last) <= SAME_PLACE_S;

/**
 * Whether the session's renewal is due or its links have run out, at the reading given; false
 * before the first session. The reducer counts a 0 from hls.js as a refusal by this rule (D3), and
 * the container answers link.renewalDue from it, so the controller and the reducer weigh a 0 alike.
 */
export function renewalDueOrExpired({ session, clock }: Pick<PlayerState, "session" | "clock">, at: ClockReading): boolean {
  return session !== null && clock !== null && (isDue(clock, at) || isExpired(clock, at));
}

/**
 * A session the route gave. The first starts from the beginning and waits for play. The same
 * version carries on from where the element stood, in whatever phase, so full screen stays. With
 * another edit, it is the tutor's edit of the same video (task E1, decision 24): it carries on in
 * just that way, with D4's budget and place as they were, and shows the edit's note, since the
 * same time may now be another part of the talk. A new version starts from 0 and waits for play,
 * shows its own note in place of the edit's and leaves full screen (D6, D7). It forgets the
 * refused place, which was on the old video's timeline, but a spent budget stays spent until the
 * new video buffers a fragment (D4). The version is weighed before the edit: a new video is a new
 * render too, so its edit differs as well, and it must still start over. An eager player's first
 * session carries on from its link's EAGER_CARRY instead, so it loads at once, paused at 0 (E2f-1).
 */
function onSession(state: PlayerState, session: PlaybackSession, clock: RenewalClock): PlayerState {
  const answered: Changes = { session, clock, request: null, halted: false };
  if (state.session === null) return update(state, { ...answered, playback: { src: session.src, resume: state.eager ? "carry" : "start" } });
  if (state.session.version === session.version) {
    return update(state, {
      ...answered,
      playback: { src: session.src, resume: "carry" },
      // On once the edit differs. A later renewal brings that same edit, and must leave the note up.
      editedNote: state.editedNote || state.session.edit !== session.edit,
    });
  }
  return moveTo(state, "opening", {
    ...answered,
    playback: { src: session.src, resume: "start" },
    playing: false,
    lastRefusedAt: null,
    updatedNote: true,
    editedNote: false,
    fullscreenExits: state.fullscreenExits + 1,
  });
}

/**
 * A session request's answer (D2, D3, D12). Only the answer to the request out counts, and it
 * clears that request. 401 shows d and 404 re-reads the lesson, always. A renewal that fails while
 * hls.js still plays tries again in 30 s, since the current links still work; once hls.js has
 * halted, its answer maps like any other, so a stopped video shows P4 instead of spinning.
 */
function onSessionAnswer(state: PlayerState, { id, result, at }: SessionAnswer): PlayerState {
  const { request } = state;
  if (request === null || request.id !== id) return state;
  if (result.kind === "ok") return onSession(state, result.session, renewalClock(result.session.expiresAt, result.serverNow, at));
  const status = result.kind === "refused" ? result.status : null;
  if (status === 404) return toRereading(state, id);
  if (request.reason === "renew" && !state.halted && status !== 401 && state.clock !== null) {
    return update(state, { request: null, clock: rearmClock(state.clock, at) });
  }
  return toError(state, errorForStatus(status));
}

/**
 * Play (D2). From opening or idle it shows starting. With no request out and the renewal due, it
 * asks for a session: after expiry with reason play, showing P2 a, and inside the window with
 * reason renew, in the background. Expired but not yet due asks nothing: a session can arrive with
 * no time left as the learner's clocks count it, and its carry's own play would then ask again at
 * once, in a loop (security review F2). The renewal's 30 s floor spaces the requests out instead.
 */
function onPlay(state: PlayerState, at: ClockReading): PlayerState {
  const phase = state.phase === "opening" || state.phase === "idle" ? "starting" : state.phase;
  const { clock } = state;
  if (state.request !== null || clock === null || !isDue(clock, at)) return moveTo(state, phase);
  return isExpired(clock, at) ? moveTo(state, "starting", ask(state, "play")) : moveTo(state, phase, ask(state, "renew"));
}

/**
 * A main-playlist fragment buffered, which proves the links work, so the budget comes back (D4).
 * It forgets the refused place only once a fragment from there on, less 1 s, has buffered.
 */
function onBuffered(state: PlayerState, start: number): PlayerState {
  const { lastRefusedAt } = state;
  const passed = lastRefusedAt !== null && start >= lastRefusedAt - SAME_PLACE_S;
  return update(state, { refusedSinceProgress: false, lastRefusedAt: passed ? null : lastRefusedAt });
}

/**
 * A refused link, or a 0 counted as one (D3, D4); either way that hls.js instance has stopped
 * loading. While a request is out, its answer brings new links, so the refusal only marks hls.js
 * halted. Otherwise it asks for one new session, unless a refusal already asked since the last
 * buffered fragment, or this one is at the same place: then P4 a, instead of a loop. Safari's own
 * player's error counts as one too (task 4.3), with where playback stood as its place.
 */
function onRefusal(state: PlayerState, at: number | null): PlayerState {
  if (state.request !== null) return update(state, { halted: true });
  if (state.refusedSinceProgress || samePlace(state.lastRefusedAt, at)) return toError(state, "a");
  return update(state, { ...ask(state, "refused"), refusedSinceProgress: true, lastRefusedAt: at });
}

/**
 * A report from the hls.js controller, which names the playback its instance was started with.
 * Only a report from the instance that plays the current playback counts. React runs a replaced
 * instance's cleanup only once it has committed the new playback, so until then that instance
 * still reports, and its refusal or failure must not count as the new one's (4.2.12's review, S1).
 * Dropping its pause or end loses nothing: a new version stops playing anyway, and on the same
 * version the carry it leaves says paused, which the instance that carries on reports (resume in
 * hls-controller.ts). The check is on the very object, which the reducer keeps through every step
 * but a new session's answer; with nothing to play, hls.js has been stopped, and null matches no
 * report at all. A 403 goes through the refusal rule, and so does a 0, but only when the renewal is
 * due or the session has expired (D3); every other refusal or failure maps through errorForStatus,
 * as the session's answers do. A native error always goes through the refusal rule (task 4.3): it
 * carries no status, so the one new session's answer tells the causes apart.
 */
function onReport(state: PlayerState, { report, from, at }: PlayerReportAction): PlayerState {
  if (from !== state.playback) return state;
  switch (report.kind) {
    case "ready":
      return state.phase === "opening" ? moveTo(state, "idle") : state;
    case "play":
      return onPlay(state, at);
    case "playing":
      // The renewal timer fires once for each clock, so a renewal that fell due since play, when its
      // tick found nothing playing, goes out now. Otherwise it would wait for the tab to come back, a
      // play, or a refusal, and a refusal spends D4's budget (4.2.13's review, S1; task 4.2.12b).
      return moveTo(state, "watching", { playing: true, ...renewIfDue(state, at) });
    case "pause":
      return moveTo(state, state.phase === "starting" ? "idle" : state.phase, { playing: false });
    case "ended":
      return update(state, { playing: false });
    case "buffered":
      return onBuffered(state, report.start);
    case "refused":
      return report.status === 403 ? onRefusal(state, report.at) : toError(state, errorForStatus(report.status));
    case "failed":
      return report.status === 0 && renewalDueOrExpired(state, at) ? onRefusal(state, report.at) : toError(state, errorForStatus(report.status));
    case "unsupported":
      return toError(state, "a");
    case "nativeError":
      return onRefusal(state, report.at);
  }
}

/**
 * The renewal timer, or the tab coming back (D2): while playing, a due renewal goes out in the
 * background. A paused video renews on play instead. Between play and the first frame nothing plays
 * yet, so a tick then changes nothing, and since the timer fires only once for each clock, the
 * playing report makes this same check when the frame comes (task 4.2.12b).
 */
function onTick(state: PlayerState, at: ClockReading): PlayerState {
  return state.playing ? update(state, renewIfDue(state, at)) : state;
}

/**
 * Try again (D4, D5, D9): a new session with reason retry, a remount, and the budget back. After an
 * error the boundary caught, the button reloads the page instead, so nothing changes here. It shows
 * only under an error, so a retry from anywhere else is a stale click and changes nothing either.
 */
function onRetry(state: PlayerState): PlayerState {
  if (state.phase !== "error" || state.caught) return state;
  return moveTo(state, "opening", {
    ...ask(state, "retry"),
    error: null,
    mountKey: state.mountKey + 1,
    refusedSinceProgress: false,
    lastRefusedAt: null,
    halted: false,
  });
}

const NOT_EAGER: PlayerStart = Object.freeze({});

/** The state the player starts in: opening, with the first session request out. */
export function initialPlayerState(start: PlayerStart = NOT_EAGER): PlayerState {
  return {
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
    editedNote: false,
    fullscreenExits: 0,
    mountKey: 0,
    eager: start.eager === true,
    fullScreen: false,
    look: null,
    wrap: false,
  };
}

/** The player's next state, for useReducer. A step that changes nothing gives back the very same state. */
export function playerReducer(state: PlayerState, action: PlayerAction): PlayerState {
  switch (action.type) {
    case "session":
      return onSessionAnswer(state, action);
    case "player":
      return onReport(state, action);
    case "tick":
      return onTick(state, action.at);
    case "slow":
      return LOADING.has(state.phase) ? update(state, { slow: true }) : state;
    case "rereadTimeout":
    case "mediaChanged":
      return state.phase === "rereading" ? toError(state, "a") : state;
    case "retry":
      return onRetry(state);
    case "caught":
      return toError(state, "a", { caught: true });
    case "dismiss":
      // Both notes: only one shows at a time, and the other must not come up in its place.
      return update(state, { updatedNote: false, editedNote: false });
    case "fullScreen":
      return update(state, { fullScreen: action.on });
    case "look":
      // The wrap is the phone bar's alone: the middle and wide bars keep one row.
      return update(state, { look: action.look, wrap: action.look === "phone" && action.wrap });
  }
}

// P2 always dims, because the frame under its words is unknown: a poster, black, or a paused frame,
// after a play on an expired session or a re-read while watching. P4 is solid (video-overlay.tsx).
function overlayOf(state: PlayerState): OverlayView {
  if (state.error !== null) return { kind: "error", error: state.error };
  return LOADING.has(state.phase) ? { kind: "loading", slow: state.slow } : NO_OVERLAY;
}

// One note at a time. The edit's shows over the replacement's when both are up, being the newer
// news: the replacement's can only be the older, since a new version takes the edit's down.
function noteOf(state: PlayerState): string | null {
  if (state.editedNote) return PLAYER_WORDS.videoEdited;
  return state.updatedNote ? PLAYER_WORDS.videoUpdated : null;
}

/**
 * What the container renders for the state: the overlay, whether the video box is hidden, whether
 * the player is mounted, its poster and caption tracks, the note and what Try again does. The
 * video box hides exactly when an error shows, since error is set exactly in the error phase.
 */
export function viewOf(state: PlayerState): PlayerView {
  const poster = state.session === null ? undefined : posterUrl(state.session);
  return {
    overlay: overlayOf(state),
    videoHidden: state.error !== null,
    showPlayer: state.session !== null,
    poster,
    captions: state.session === null ? NO_CAPTIONS : state.session.captions,
    note: noteOf(state),
    retryReloads: state.caught,
  };
}
