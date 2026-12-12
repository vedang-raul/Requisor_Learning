// The timers and requests behind the lesson player (plan task 4.2.13): the body of each of the
// container's effects (task 4.2.14), as a helper that returns its cleanup, so the container stays a
// list of one-line effects and what they do is tested here, in node. Each helper takes everything
// it touches as an argument: the clocks' reading, the timer functions, fetch, the document and the
// window. They decide nothing about the player: each turns time passing, an answer or a page event
// into one of the reducer's actions (player-state.ts), which decides what it means, except
// exitFullscreenFor, which carries out what the reducer decided for a new version. No React here,
// and nothing logs (D14). Since task 4.2.13b, the session request for a renewal or a refusal has a
// time limit, on a timer requestPlaybackSession sets with the global setTimeout. Since task E2f-1,
// the session request can be another route's, through an asker the editor's preview hands in, and
// standingMedia reads the link for the editor, which reads and moves the playhead. Since the board's
// review of option B's step 2 (the owner's mock of 11 Dec), watchPlayerWidth reads the frame's width,
// which says whether the learner's control bar is the compact one (bar-width.ts), and since the
// verify of that fix the root's font size and whether the frame is in full screen with it. Since
// board row FBQ-MID (the owner's approved mock of 11 Dec, od-mocks-fbqmid-1211) it tells the bar's
// look of three and the phone bar's wrap, reads whether the app's Larger text is on with each width,
// reads the frame's first width to the fraction (board row FBQ-L4), and never throws where a style
// can't be computed (the staged diff's security review, LOW).
import { barLayout } from "./bar-width";
import type { PlayerLink } from "./hls-controller";
import { requestLessonReread } from "./lesson-reread";
import { focusQuietly, isFullScreen, leaveFullscreen, type FullScreenDocument } from "./page-actions";
import { requestPlaybackSession, type FetchFn, type SessionResult } from "./playback-session";
import type { PlayerAction, PlayerPhase, RequestReason, SessionRequest } from "./player-state";
import type { ClockReading, RenewalClock } from "./renewal";

/** How a helper hands the reducer an action. useReducer's dispatch fits it. */
export type PlayerDispatch = (action: PlayerAction) => void;

/** Asks for a session on the helper's own signal, with its fetch and its time limit, and never rejects. */
export type AskSession = (signal: AbortSignal, fetchFn: FetchFn, limitMs: number | undefined) => Promise<SessionResult>;

/** Reads both of the browser's clocks; the container passes () => ({ wall: Date.now(), mono: performance.now() }). */
export type ReadClock = () => ClockReading;

/** What each helper returns, for React to run before the effect runs again and on unmount. */
export type Cleanup = () => void;

/**
 * The timer functions a helper uses: the window's setTimeout and clearTimeout fit. Each is called
 * bare, since the window's own throw when called on any other object.
 */
export type TimerFns<Id> = {
  readonly setTimer: (callback: () => void, ms: number) => Id;
  readonly clearTimer: (id: Id) => void;
};

export type SessionRequestInput = {
  /** The request out, or null when none is. */
  readonly request: SessionRequest | null;
  readonly fetchFn: FetchFn;
  readonly now: ReadClock;
  readonly dispatch: PlayerDispatch;
} & (
  /** The lesson's playback route, as every learner's player asks it. */
  | { readonly lessonId: string; readonly ask?: undefined }
  /** Another session route of this app's own: the editor's. */
  | { readonly ask: AskSession; readonly lessonId?: undefined }
);

export type RenewalInput<Id> = TimerFns<Id> & {
  /** When the session's renewal is due, or null before the first session. */
  readonly clock: RenewalClock | null;
  readonly now: ReadClock;
  readonly dispatch: PlayerDispatch;
};

/** The parts of the document watchVisibility uses. The page's document fits it. */
export type VisibilityDocument = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

export type VisibilityInput = { readonly doc: VisibilityDocument; readonly now: ReadClock; readonly dispatch: PlayerDispatch };

export type SlowLineInput<Id> = TimerFns<Id> & { readonly phase: PlayerPhase; readonly dispatch: PlayerDispatch };

/** The refusal the container last handled, in a ref that outlives each run of the effect, as useRef gives. */
export type HandledRefusal = { current: number | null };

export type RereadInput<Id> = TimerFns<Id> & {
  /** The id of the request the route refused with 404, or null outside a re-read (PlayerState.rereadOf). */
  readonly rereadOf: number | null;
  readonly handled: HandledRefusal;
  readonly win: Pick<EventTarget, "dispatchEvent">;
  readonly now: ReadClock;
  /** Tells the page around the player that the lesson is being read again. */
  readonly onRefused?: () => void;
  readonly dispatch: PlayerDispatch;
};

export type MediaChangeInput = { readonly dispatch: PlayerDispatch };

export type FullscreenExitInput = {
  /** How many new versions have asked to take the page out of full screen (PlayerState.fullscreenExits). */
  readonly count: number;
  readonly doc: Document;
  readonly link: Pick<PlayerLink, "media">;
  /**
   * The player's frame, which takes focus when there is no video to take it (D16). It is also what
   * the learner's control bar puts in full screen, the whole player, which a new version leaves there.
   */
  readonly frame: Pick<HTMLElement, "focus"> | null;
};

/** The parts of the document watchFullScreen uses. The page's document fits it. */
export type FullScreenWatchDocument = FullScreenDocument & Pick<Document, "addEventListener" | "removeEventListener">;

export type FullScreenWatchInput = {
  readonly doc: FullScreenWatchDocument;
  /** The player's frame: the whole player, which the learner's control bar puts in full screen. */
  readonly frame: object | null;
  readonly dispatch: PlayerDispatch;
};

/** What watchPlayerWidth reads of a ResizeObserver's entry: the width of the box it observes, its content box, without its border or padding. */
export type WidthEntry = { readonly contentRect: { readonly width: number } };

/** The parts of a ResizeObserver watchPlayerWidth uses. */
export type WidthObserver = { observe(target: Element): void; disconnect(): void };

/** A ResizeObserver class: the window's fits it. */
export type WidthObserverClass = new (callback: (entries: readonly WidthEntry[]) => void) => WidthObserver;

/** The page's document as the width rule reads it: its root element, with its classes, and the element in full screen. The page's document fits it. */
export type WidthDocument = FullScreenDocument & { readonly documentElement: Element };

/**
 * The window as the width rule reads it: the computed font size of the page's root element, and the
 * frame's sides, its border and padding, for its first width. The page's window fits it.
 */
export type WidthView = {
  readonly getComputedStyle: (element: Element) => Pick<CSSStyleDeclaration, "fontSize" | "borderLeftWidth" | "borderRightWidth" | "paddingLeft" | "paddingRight">;
};

export type PlayerWidthInput = {
  /** The player's frame, the whole player in the page and in full screen, or null before React has attached it. */
  readonly frame: Element | null;
  /** The window's ResizeObserver, read only as the effect runs; without one, as on a server, nothing is read. */
  readonly Observer: WidthObserverClass | undefined;
  /** The page's document: its root, whose font size the bar's rem sizes follow and whose class says Larger text is on, and whether the frame is in full screen. */
  readonly doc: WidthDocument;
  /** The page's window, which computes the root's font size and the frame's sides. */
  readonly view: WidthView;
  readonly dispatch: PlayerDispatch;
};

// setTimeout keeps its delay in a signed 32-bit integer and fires a longer one at once.
const LONGEST_TIMER_MS = 2_147_483_647;
// P2 adds its slow line 10 s into a loading phase (the plan's error and status table).
const SLOW_LINE_MS = 10_000;
// A re-read that brings nothing new in 15 s ends in P4 a (D12).
const REREAD_TIMEOUT_MS = 15_000;
// The phases P2 shows in. player-state.ts keeps the same set unexported, and
// player-effects.test.ts checks the two agree, through viewOf and the reducer's slow.
const LOADING_PHASES: ReadonlySet<PlayerPhase> = new Set<PlayerPhase>(["opening", "starting", "rereading"]);
// A renewal's request, and the one a refusal sends (Y18, task 4.2.13b). While one is out nothing
// else asks, and a refusal only marks hls.js halted, so one a held connection never answered would
// leave the video spinning with no Try again. After 20 s it ends as failed, which the reducer maps
// as any failure: a renewal tries again 30 s on while hls.js still plays, and otherwise P4 a shows.
// Mostly they go out with no P2 on screen, while the video plays or waits for play, but one can go
// out while P2 shows: a refusal's in opening or starting, or a renewal sent on a play before the
// first frame. One never answered then ends P2 in P4 a after 20 s, a refusal's always and a
// renewal's once a refusal has halted hls.js: the one exception to decision 24's rule of no hard
// limit on loading. Open, play and retry keep that rule: after 10 s, P2 says it is still loading.
const BACKGROUND_REQUEST_LIMIT_MS = 20_000;
const BACKGROUND_REASONS: ReadonlySet<RequestReason> = new Set<RequestReason>(["renew", "refused"]);

const NOTHING: Cleanup = () => undefined;
const FAILED: SessionResult = Object.freeze({ kind: "failed" });

/** The page's full-screen changes: the standard event, and WebKit's, which Safari before 16.4 alone sends. */
export const FULL_SCREEN_EVENTS = Object.freeze(["fullscreenchange", "webkitfullscreenchange"] as const);

/**
 * The time from the reading until either clock reaches the mark, in whole milliseconds, never below
 * 0 nor past setTimeout's limit: 0 once either clock has reached it, as for isDue. It rounds up,
 * since setTimeout drops a fraction, and a timer that fired just short of the mark would have to
 * be set again.
 */
function delayUntil(mark: ClockReading, at: ClockReading): number {
  const ms = Math.ceil(Math.min(mark.mono - at.mono, mark.wall - at.wall));
  return Math.min(Math.max(ms, 0), LONGEST_TIMER_MS);
}

/**
 * Sends the request out, if there is one, and dispatches its answer, whatever it says, with the
 * clocks read as it arrives, which is when the renewal counts from (D2). The cleanup aborts it.
 * An aborted request comes back as failed, and must not reach the reducer: in Strict Mode the effect
 * runs twice for one request, so the aborted first run's answer carries the live request's id. So
 * once the signal has aborted, the answer is dropped, however good. A renewal's or a refusal's
 * request also ends as failed after BACKGROUND_REQUEST_LIMIT_MS; that leaves this signal as it was,
 * so the failure goes on to the reducer. With an asker (task E2f-1) the asker is asked instead of
 * the lesson's playback route, on the same signal, fetch and limit, and its answer goes on alike.
 */
export function runSessionRequest(input: SessionRequestInput): Cleanup {
  const { request, fetchFn, now, dispatch } = input;
  if (request === null) return NOTHING;
  const controller = new AbortController();
  const { signal } = controller;
  const limitMs = BACKGROUND_REASONS.has(request.reason) ? BACKGROUND_REQUEST_LIMIT_MS : undefined;
  const answer = input.ask === undefined ? requestPlaybackSession(input.lessonId, signal, fetchFn, limitMs) : input.ask(signal, fetchFn, limitMs);
  const pass = (result: SessionResult): void => {
    if (!signal.aborted) dispatch({ type: "session", id: request.id, result, at: now() });
  };
  // An asker never rejects; one that did ends as any failure does, never as an unhandled rejection.
  void answer.then(pass, () => pass(FAILED));
  return () => controller.abort();
}

/**
 * Sets a timer for when the renewal falls due on either clock (D2), which then dispatches tick
 * with the clocks read as it fires. Whether that renews is the reducer's call: only while the video
 * plays. A paused video renews on play instead, and a tab that comes back ticks too
 * (watchVisibility), since a background tab or a sleeping computer holds timers back. A timer can
 * fire before the clocks read the mark: Firefox runs a timeout early when the system's timer fires
 * early, and a browser that rounds its clocks can read them short on a timer that fired on time. A
 * tick then would find nothing due and leave the clock as it was, so nothing would run this again:
 * the timer sets itself again for the time left instead. A new clock runs this again, and the
 * cleanup clears the newest timer.
 */
export function scheduleRenewal<Id>({ clock, now, setTimer, clearTimer, dispatch }: RenewalInput<Id>): Cleanup {
  if (clock === null) return NOTHING;
  let timer: Id;
  const wait = (ms: number): void => {
    timer = setTimer(() => {
      const at = now();
      const left = delayUntil(clock.due, at);
      // The time left rather than isDue: a reading that isn't a number leaves none, so it ticks
      // instead of setting timers without end.
      if (left > 0) wait(left);
      else dispatch({ type: "tick", at });
    }, ms);
  };
  wait(delayUntil(clock.due, now()));
  return () => clearTimer(timer);
}

/**
 * Dispatches tick each time the tab comes back into view (D2), with the clocks read then: a
 * background tab's timers fire late, and a sleeping computer's monotonic clock stops, so the renewal
 * timer can't be counted on alone. The cleanup removes exactly this listener.
 */
export function watchVisibility({ doc, now, dispatch }: VisibilityInput): Cleanup {
  const onVisibilityChange = (): void => {
    if (doc.visibilityState === "visible") dispatch({ type: "tick", at: now() });
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);
  return () => doc.removeEventListener("visibilitychange", onVisibilityChange);
}

/**
 * In a loading phase, sets one 10 s timer that dispatches slow, which adds P2's slow line. Every
 * phase change clears the line in the reducer, so the container runs this for each new phase, and
 * the cleanup clears the last phase's timer.
 */
export function scheduleSlowLine<Id>({ phase, setTimer, clearTimer, dispatch }: SlowLineInput<Id>): Cleanup {
  if (!LOADING_PHASES.has(phase)) return NOTHING;
  const timer = setTimer(() => dispatch({ type: "slow" }), SLOW_LINE_MS);
  return () => clearTimer(timer);
}

/**
 * While the lesson is read again after a refused session (D12): once per refusal, it asks the store
 * to reload the catalog and tells the page, and in every run it sets the 15 s timer that ends the
 * re-read in P4 a when nothing new comes. The store reloads on every event (fact 17), so the ref is
 * set first: a second run for the same refusal, as Strict Mode makes in dev, never asks again, nor
 * does any run after a throw from onRefused. A remount empties the ref, so requestLessonReread's
 * own guard also holds back a reload within 30 s of the last; the page is told and the timer set
 * either way. The cleanup clears the timer.
 */
export function startReread<Id>({ rereadOf, handled, win, now, onRefused, setTimer, clearTimer, dispatch }: RereadInput<Id>): Cleanup {
  if (rereadOf === null) return NOTHING;
  if (handled.current !== rereadOf) {
    handled.current = rereadOf;
    requestLessonReread(win, now().mono);
    onRefused?.();
  }
  const timer = setTimer(() => dispatch({ type: "rereadTimeout" }), REREAD_TIMEOUT_MS);
  return () => clearTimer(timer);
}

/**
 * Dispatches mediaChanged. The container runs it for each new media object the lesson brings: a
 * catalog reload brings one when the lesson still has its uploaded video, which ends a re-read in
 * P4 a (D12). Outside a re-read the reducer ignores it, so the run at mount changes nothing.
 */
export function noteMediaChange({ dispatch }: MediaChangeInput): Cleanup {
  dispatch({ type: "mediaChanged" });
  return NOTHING;
}

/**
 * Tells the reducer, on each full-screen change the page reports, whether the whole player's frame
 * is the element in full screen (option B of the owner's mock of 11 Dec, P8), so the container lays
 * its parts out for it. Every way out counts alike, the bar's button, F, Escape and the browser's
 * own exit, since the page reports each one. A frame just mounted is never in full screen, so
 * nothing is told at mount. Safari 16.4 and later may send both events for one change; the reducer
 * gives back the very same state for news it has, so React skips the render. The cleanup takes
 * exactly these listeners off.
 */
export function watchFullScreen({ doc, frame, dispatch }: FullScreenWatchInput): Cleanup {
  const onChange = (): void => dispatch({ type: "fullScreen", on: isFullScreen(doc, frame) });
  FULL_SCREEN_EVENTS.forEach((type) => doc.addEventListener(type, onChange));
  return () => FULL_SCREEN_EVENTS.forEach((type) => doc.removeEventListener(type, onChange));
}

/**
 * The class AccessibilityProvider puts on the page's root element while the app's Larger text is on
 * (accessibilityClasses, preferences.ts), which globals.css's rules read: the bar's 13 px words are
 * 0.875 rem then. A browser's own bigger default grows the root but leaves them at 13 px.
 */
export const LARGER_TEXT_CLASS = "a11y-large-text";

/**
 * The root element's font size in CSS pixels, as the page computes it now: NaN where it can't be
 * read, which barLayout takes as 16 px. The container's layout effect runs this outside the player's
 * error boundary, so a window that can't compute the style must not throw here.
 */
function rootFontPx(doc: WidthDocument, view: WidthView): number {
  try {
    return Number.parseFloat(view.getComputedStyle(doc.documentElement).fontSize);
  } catch {
    return Number.NaN;
  }
}

/** Whether the app's Larger text is on, by the root element's class: off where the class can't be read. */
function largerTextOn(doc: WidthDocument): boolean {
  try {
    return doc.documentElement.classList.contains(LARGER_TEXT_CLASS);
  } catch {
    return false;
  }
}

/**
 * The frame's width as the observer's entries give it (contentRect), its content box, to the
 * fraction: its border box less its border and padding at each side (board row FBQ-L4). clientWidth
 * rounds to the whole pixel, so a player within a pixel of a look's start read one look at once and
 * flipped to the other at the observer's first report, after the first paint. Where the frame's
 * sides can't be read, clientWidth stands in, to the whole pixel.
 */
function firstWidth(frame: Element, view: WidthView): number {
  try {
    const { borderLeftWidth, borderRightWidth, paddingLeft, paddingRight } = view.getComputedStyle(frame);
    const sides = [borderLeftWidth, borderRightWidth, paddingLeft, paddingRight].reduce((sum, side) => sum + Number.parseFloat(side), 0);
    const width = frame.getBoundingClientRect().width - sides;
    return Number.isFinite(width) ? width : frame.clientWidth;
  } catch {
    return frame.clientWidth;
  }
}

/**
 * Tells the reducer which of its three looks the learner's control bar takes, and whether the phone
 * bar's buttons wrap (barLayout, bar-width.ts), from the frame's width: at once, and then from a
 * ResizeObserver on each change of it, until the cleanup (the board's review of option B's step 2;
 * board row FBQ-MID). The frame's content box is the player box's width, in the page and in full
 * screen, where the frame is the screen: read now from its border box less its sides, to the
 * fraction, as the observer's entries give it, so the two agree (FBQ-L4). With each width it reads
 * the root's font size, which the bar's rem sizes follow, whether the app's Larger text is on, which
 * the bar's words follow, and whether the frame is the element in full screen, where the bar's sides
 * are wider. So the bar's look, and the room the frame keeps for it under the picture, follow the
 * player, never the window's breakpoints. The container runs this in a layout effect, whose news
 * React renders before the browser paints, so the first paint, and the first after each change of
 * full screen, already has the bar and the room the width draws. The layout effect runs outside the
 * player's error boundary, so a style that can't be read throws nothing out of here (the staged
 * diff's security review). A width that isn't one, as a frame hidden with display: none reads, tells
 * nothing. The reducer gives back the very same state for news it has, so React skips the render
 * while the player grows or shrinks within one look. Changing the room changes no width, so nothing
 * here feeds back into the observer. A new root font size moves main's rem sides in the page, so the
 * frame reports again, as it does when Larger text is turned on or off.
 */
export function watchPlayerWidth({ frame, Observer, doc, view, dispatch }: PlayerWidthInput): Cleanup {
  if (frame === null || Observer === undefined) return NOTHING;
  const tell = (width: number): void => {
    const layout = barLayout(width, { rootPx: rootFontPx(doc, view), largerText: largerTextOn(doc), fullScreen: isFullScreen(doc, frame) });
    if (layout !== null) dispatch({ type: "look", look: layout.look, wrap: layout.wrap });
  };
  tell(firstWidth(frame, view));
  const observer = new Observer((entries) => entries.forEach(({ contentRect }) => tell(contentRect.width)));
  observer.observe(frame);
  return () => observer.disconnect();
}

/**
 * Takes the page out of full screen for a new version (D7), unless the whole player's frame is the
 * element in full screen: there the note shows over the picture (option B of the owner's mock of 11
 * Dec, P8, and its approved default that the player stays in full screen when the tutor replaces the
 * video), so the learner stays, and focus stays where it is. The video's own full screen, an
 * iPhone's or the one the editors' browser controls give, shows no note, so it is still left. The
 * count goes up once for each new version, so nothing happens at 0, the count at mount. Leaving
 * full screen can drop focus to the page, which leaves keyboard and screen-reader users nowhere,
 * so once leaveFullscreen has called an exit, even
 * one the browser refuses, focus from the page goes to the video, or to the frame when there is no
 * video (D16). Only then (task 4.2.13a): a new version watched in the page drops no focus, so focus
 * on the page there is the learner's own, as a click on the lesson text puts it there, and moving it
 * would pull a screen reader away from the lesson to the video. Focus anywhere else was put there by
 * the learner, and stays. Focus is read straight after the call, before the exit has finished, so a
 * drop the exit itself makes goes unseen here; task 4.2.17 checks for one in a browser.
 */
export function exitFullscreenFor({ count, doc, link, frame }: FullscreenExitInput): Cleanup {
  if (count > 0 && !isFullScreen(doc, frame)) {
    const calledExit = leaveFullscreen(doc, link.media);
    if (calledExit && (doc.activeElement === null || doc.activeElement === doc.body)) focusQuietly(link.media ?? frame);
  }
  return NOTHING;
}

/**
 * The video element while it stands where it reads, for a parent that reads or moves the playhead (the
 * editor). Null with no element. A carry rebuilds the player on the element, which then reads 0 until
 * the first fragment has buffered and hls.js has moved it back (hls-controller.ts's position), so until
 * then it is null too, unless the element already reads past 0 or carried on from 0.
 */
export function standingMedia(link: Pick<PlayerLink, "media" | "carry">, buffered: boolean): HTMLMediaElement | null {
  const { media, carry } = link;
  if (media === null) return null;
  const carriedFrom = carry === null ? 0 : carry.time;
  return buffered || media.currentTime > 0 || !(carriedFrom > 0) ? media : null;
}
