"use client";

// The uploaded lecture video (plan task 4.2.14): the thin container that puts the player together.
// The player's state lives in one reducer (player-state.ts), and viewOf says what shows: the video
// through LazyHlsPlayer, inside an error boundary keyed by mountKey, once a session exists, and a
// black box before; the overlay's P2 and P4 over it; and the note's P5 under the frame. Seven
// one-line effects hand the session requests, the timers and the page's events to their helpers
// (player-effects.ts), and the buttons do what D9, D13 and D16 say. Nothing here decides anything
// about playback, and nothing logs (D14). For the caption editor (plan task 5.2c) it hands the
// player the editor's handle and preview track, and a refused session then reloads nothing on the page.
// A learner's player gets our control bar in place of the browser's controls (the owner's mock of
// 11 Dec, option B), told whether the overlay covers the picture, and the frame keeps the bar's
// room under the picture from the start; the editor's keeps the browser's controls. The bar puts
// the frame in full screen, the whole player (P8): the frame then fills the screen, the bar sits
// over the picture, the note shows over the picture rather than under it, and a new version leaves
// the learner there (exitFullscreenFor). An eighth effect tells the reducer of each change. Since
// the board's review of option B's step 2, a last effect reads the frame's width for the player's
// life (watchPlayerWidth): the bar is the compact one, P7 a's look, while the player is narrower
// than the wide row needs, whatever the window, the container tells the bar so, and the frame keeps
// under the picture the room that very bar takes. Since the verify of that fix it is a layout
// effect, run again at each change of full screen, so its first read is rendered before the browser
// paints and the lesson under the player never moves: it hands over the page's document and window,
// whose root font size and full screen decide with the width. Since board row FBQ-MID (the owner's
// approved mock of 11 Dec, od-mocks-fbqmid-1211) the width gives one of the bar's three looks, the
// wide, the middle or the phone bar, and whether the phone bar's buttons wrap onto a second row; the
// container keeps both, tells the bar, and keeps the room of that very bar (bar-room.ts).
import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { barRoom } from "@/components/lesson/player-bar/bar-room";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import type { Playback, PlayerLink, PlayerReport } from "@/lib/player/hls-controller";
import { focusQuietly, reloadPage, signInAgain } from "@/lib/player/page-actions";
import type { SessionCaption } from "@/lib/player/playback-session";
import {
  exitFullscreenFor,
  noteMediaChange,
  runSessionRequest,
  scheduleRenewal,
  scheduleSlowLine,
  startReread,
  watchFullScreen,
  watchPlayerWidth,
  watchVisibility,
  type ReadClock,
  type TimerFns,
} from "@/lib/player/player-effects";
import { initialPlayerState, playerReducer, renewalDueOrExpired, viewOf } from "@/lib/player/player-state";
import { PlayerErrorBoundary } from "./player-error-boundary";
import { VideoNote } from "./video-note";
import { VideoOverlay } from "./video-overlay";

/** What the caption editor adds to the player (plan task 5.2c). A learner's page passes none of it. */
export type EditorPlayer = {
  /** Filled with the video element while it is mounted: React writes it, and clears it when the video goes. */
  readonly handle: { current: HTMLVideoElement | null };
  /** The preview track, listed alone in place of the session's tracks; null lists none. */
  readonly preview: SessionCaption | null;
};

type UploadedVideoProps = {
  /** The lesson whose playback sessions the player asks for. */
  readonly lessonId: string;
  /** The lesson's title, the video's accessible name. */
  readonly title: string;
  /** The lesson's media. A catalog reload brings a fresh object, which ends a re-read in P4 a (D12). */
  readonly media: LessonMedia;
  /** Called on each end of the video (D10). */
  readonly onEnded?: () => void;
  /** Called once per refused session, as the lesson is read again (D12). */
  readonly onRefused?: () => void;
  /** The caption editor's handle and preview track. With it, a refused session reloads nothing on the page. */
  readonly editor?: EditorPlayer;
};

// The YouTube frame's look (video-embed.tsx). It is always rendered, so Try again can focus it (D16).
// A learner's keeps the room the control bar takes under the picture, so nothing jumps when it comes.
const FRAME = "overflow-hidden rounded-2xl border border-zinc-200 bg-black shadow-soft";
// P8: the whole screen is the player. The browser's own rules for an element in full screen make
// the frame fixed over the whole screen; these take the page's edge, corners, shadow and the bar's
// room away, and the aspect box and the wrapper fill it, so the picture is letterboxed in it.
const FULL_SCREEN_FRAME = "h-full w-full overflow-hidden bg-black";
const BOX = "relative aspect-video w-full";
const FULL_SCREEN_BOX = "relative h-full w-full";

/**
 * The frame's look: the whole screen in full screen; else the editor's, or a learner's with the room
 * given, of the bar the player's width draws, or the window's guess before it is read (barRoom).
 */
function frameLook(fullScreen: boolean, editor: boolean, room: string): string {
  if (fullScreen) return FULL_SCREEN_FRAME;
  return editor ? FRAME : `${FRAME} ${room}`;
}

/** The box around the video: invisible during an error (D5), and filling the screen in full screen. */
function wrapperLook(hidden: boolean, fullScreen: boolean): string | undefined {
  if (fullScreen) return hidden ? "invisible h-full" : "h-full";
  return hidden ? "invisible" : undefined;
}

/** The one place the player reads the real clocks, afresh for each action as it happens (D2). */
const now: ReadClock = () => ({ wall: Date.now(), mono: performance.now() });

/**
 * The window's own timer functions, as they are, since the helpers call them bare, as the window's
 * own must be called. Read only as an effect runs: a server render has no window.
 */
const windowTimers = (): TimerFns<number> => ({ setTimer: window.setTimeout, clearTimer: window.clearTimeout });

// What the editor's player hands the re-read in the window's place (D12). The tutor page answers the
// catalog's event by loading its courses again, and remounts the open course editor when the course
// changed, which would drop the caption editor's unsaved changes without a word. The refusal still
// spends the page's one 30 s re-read guard (lesson-reread.ts), which this stand-in can't reach.
const NO_PAGE: Pick<EventTarget, "dispatchEvent"> = Object.freeze({ dispatchEvent: () => true });

export function UploadedVideo({ lessonId, title, media, onEnded, onRefused, editor }: UploadedVideoProps) {
  const [state, dispatch] = useReducer(playerReducer, undefined, initialPlayerState);
  const { request, clock, phase, rereadOf, fullscreenExits, mountKey, playback, fullScreen, look, wrap } = state;
  const view = viewOf(state);
  const frame = useRef<HTMLDivElement>(null);
  // The refusal startReread last handled, kept across renders, so a re-run never re-reads twice (D12).
  const handled = useRef<number | null>(null);
  // In refs, as VideoEmbed keeps its onEnded, so a new callback restarts nothing.
  const onEndedRef = useRef(onEnded);
  const onRefusedRef = useRef(onRefused);

  // Each report goes to the reducer with the playback it names, untouched, since the reducer drops a
  // replaced instance's by that very object (4.2.12a). Every end also goes to onEnded, whatever the
  // state: the element ended, whichever instance saw it. The reducer hears first, so a throw from
  // onEnded, which the controller drops, can't keep the end from it.
  const report = (sent: PlayerReport, from: Playback): void => {
    dispatch({ type: "player", report: sent, from, at: now() });
    if (sent.kind === "ended") onEndedRef.current?.();
  };
  const renewalDue = (): boolean => renewalDueOrExpired(state, now());
  // One object for the player's whole life: HlsPlayer's effect runs again only for a new playback,
  // so the controller keeps the link it was handed and reads report and renewalDue from it as it
  // uses them. They are set here on each render, for this render's state; the controller writes
  // carry and media.
  const link = useRef<PlayerLink>({ carry: null, media: null, report, renewalDue });
  link.current.report = report;
  link.current.renewalDue = renewalDue;

  // The callback refs first, so a helper that calls one in the same commit calls the new callback.
  useEffect(() => { onEndedRef.current = onEnded; }, [onEnded]);
  useEffect(() => { onRefusedRef.current = onRefused; }, [onRefused]);
  useEffect(() => runSessionRequest({ request, lessonId, fetchFn: fetch, now, dispatch }), [request?.id]);
  useEffect(() => scheduleRenewal({ clock, now, ...windowTimers(), dispatch }), [clock]);
  useEffect(() => watchVisibility({ doc: document, now, dispatch }), []);
  useEffect(() => scheduleSlowLine({ phase, ...windowTimers(), dispatch }), [phase]);
  useEffect(() => startReread({ rereadOf, handled, win: editor === undefined ? window : NO_PAGE, now, onRefused: () => onRefusedRef.current?.(), ...windowTimers(), dispatch }), [rereadOf]);
  useEffect(() => noteMediaChange({ dispatch }), [media]);
  useEffect(() => exitFullscreenFor({ count: fullscreenExits, doc: document, link: link.current, frame: frame.current }), [fullscreenExits]);
  useEffect(() => watchFullScreen({ doc: document, frame: frame.current, dispatch }), []);
  useLayoutEffect(() => watchPlayerWidth({ frame: frame.current, Observer: window.ResizeObserver, doc: document, view: window, dispatch }), [fullScreen]);

  // After an error the boundary caught, only a page load can retry the player (D9). Otherwise a new
  // session and a remount, and focus goes to the frame, since the button that had it goes (D16).
  const tryAgain = (): void => {
    if (view.retryReloads) {
      reloadPage(window);
      return;
    }
    dispatch({ type: "retry" });
    focusQuietly(frame.current);
  };
  // The button that had focus goes with the note, so focus goes to the video, or the frame without one (D16).
  const dismiss = (): void => {
    dispatch({ type: "dismiss" });
    focusQuietly(link.current.media ?? frame.current);
  };

  // While an error shows, the box around the video is invisible, which takes the video and its
  // controls out of the tab order without unmounting them (D5). The overlay covers it. In the whole
  // player's full screen the note sits in the frame, over the picture, and none shows under it (P8).
  return (
    <div>
      <div ref={frame} tabIndex={-1} className={frameLook(fullScreen, editor !== undefined, barRoom(look, wrap))}>
        <div className={fullScreen ? FULL_SCREEN_BOX : BOX}>
          <div className={wrapperLook(view.videoHidden, fullScreen)}>
            {view.showPlayer ? (
              <PlayerErrorBoundary key={mountKey} onCatch={() => dispatch({ type: "caught" })}>
                {editor === undefined ? (
                  <LazyHlsPlayer
                    playback={playback}
                    link={link.current}
                    poster={view.poster}
                    title={title}
                    captions={view.captions}
                    bar={{ covered: view.overlay.kind !== "none", fullScreen, look: look ?? "wide", wrap, frame }}
                  />
                ) : (
                  <LazyHlsPlayer playback={playback} link={link.current} poster={view.poster} title={title} captions={view.captions} preview={editor.preview} videoHandle={editor.handle} />
                )}
              </PlayerErrorBoundary>
            ) : (
              <div aria-hidden="true" className="aspect-video w-full bg-black" />
            )}
          </div>
          <VideoOverlay view={view.overlay} onTryAgain={tryAgain} onSignIn={() => signInAgain(window)} />
        </div>
        {fullScreen ? <VideoNote message={view.note} onDismiss={dismiss} overPicture /> : null}
      </div>
      {fullScreen ? null : <VideoNote message={view.note} onDismiss={dismiss} className="mt-3" />}
    </div>
  );
}
