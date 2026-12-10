"use client";

// The editing preview (plan task E2f-1): the lesson player's container, uploaded-video.tsx's shape,
// on the editor's own session route, so the tutor's editor plays the whole original through the
// Phase 4 player with the browser's own controls. Its player is eager: the first session loads at
// once, paused at 0 (EAGER_CARRY), so the length and the scrubber are there before the first play,
// and a frame where the first fragment's media starts at 0: hls.js moves the element up to the
// buffer's start only from a start past the element's time (its seekToStartPos). The parent gets a
// handle that gives the video element only while it stands where it reads (standingMedia), and
// only through the link: it passes HlsPlayer neither videoHandle nor preview, since a React ref
// would hand on the element while a renewal rebuilds it and it reads 0. It leaves out some of
// what the lesson page has. No re-read: the editor has no lesson to read again, and the window's
// event would reload the tutor's courses and could remount the open wizard, so a 404 ends at once
// in P4 a. No note under the video: the copy it plays doesn't change when an edit goes live. No
// full-screen exit: one comes only with a new version, and the version the editor's route gives
// is its video's own, which never changes. The session's src is a bearer link, so the parent
// hears only what an edit opens from. Nothing logs (D14).
import { useEffect, useReducer, useRef } from "react";
import { LazyHlsPlayer } from "@/components/lesson/lazy-hls-player";
import { requestEditorSession, type EditorSession } from "@/lib/player/editor-session";
import type { Playback, PlayerLink, PlayerReport } from "@/lib/player/hls-controller";
import { focusQuietly, reloadPage, signInAgain } from "@/lib/player/page-actions";
import type { PlaybackSession, SessionCaption, SessionResult } from "@/lib/player/playback-session";
import {
  runSessionRequest, scheduleRenewal, scheduleSlowLine, standingMedia, watchVisibility, type AskSession, type ReadClock, type TimerFns,
} from "@/lib/player/player-effects";
import {
  EAGER_CARRY, initialPlayerState, playerReducer, renewalDueOrExpired, viewOf, type OverlayView, type PlayerStart,
} from "@/lib/player/player-state";
import { PlayerErrorBoundary } from "./player-error-boundary";
import { VideoOverlay } from "./video-overlay";

/** The video element as the parent may read it: what the editor reads and moves, never src or currentSrc, which hold the bearer link. */
export type PreviewMedia = Pick<HTMLMediaElement, "currentTime" | "paused" | "ended" | "seeking" | "readyState" | "play" | "pause">;
/** What the preview hands its parent, once: the video element while it stands where it reads, else null. */
export type EditorVideoHandle = { readonly media: () => PreviewMedia | null };

export type EditorVideoProps = {
  /** The video the editor is open on: its editing sessions are asked for by this id. */
  readonly assetId: string;
  /** The lesson's title, the video's accessible name. */
  readonly title: string;
  /** A call made outside the player found the tutor signed out: P4 d shows, whatever the state. */
  readonly signedOut: boolean;
  /** Hears each session the route gives, the first and every renewed one, as what an edit opens from. */
  readonly onSession: (source: Pick<EditorSession, "originalMs" | "kept" | "editor">) => void;
  /** Handed the handle at mount and null at unmount. */
  readonly onHandle: (handle: EditorVideoHandle | null) => void;
  /** The route says the video can no longer be edited here (403, 404 or 409). */
  readonly onGone: () => void;
};

const FRAME = "overflow-hidden rounded-lg bg-black";
const EAGER: PlayerStart = Object.freeze({ eager: true });
const NO_CAPTIONS: readonly SessionCaption[] = Object.freeze([]);
const FAILED: SessionResult = Object.freeze({ kind: "failed" });
const SIGNED_OUT: OverlayView = Object.freeze({ kind: "error", error: "d" });
// 403: a lost permission, no longer this person's to edit. 404: no such video, or not this person's
// to manage. 409: no longer the lesson's live video, or no copy to play.
const GONE: readonly number[] = [403, 404, 409];
/** The one place the preview reads the real clocks, afresh for each action as it happens (D2). */
const now: ReadClock = () => ({ wall: Date.now(), mono: performance.now() });
/** The window's own timer functions, as they are, read only as an effect runs: a server render has no window. */
const windowTimers = (): TimerFns<number> => ({ setTimer: window.setTimeout, clearTimer: window.clearTimeout });

/** The part of an editing session the player takes: the editor draws no poster and no captions. */
function playerSessionOf({ src, expiresAt, version, edit }: EditorSession): PlaybackSession {
  return { src, poster: null, captions: NO_CAPTIONS, expiresAt, version, edit };
}

export function EditorVideo({ assetId, title, signedOut, onSession, onHandle, onGone }: EditorVideoProps) {
  const [state, dispatch] = useReducer(playerReducer, EAGER, initialPlayerState);
  const { request, clock, phase, rereadOf, mountKey, playback } = state;
  const view = viewOf(state);
  const frame = useRef<HTMLDivElement>(null);
  // In a ref, so a new callback restarts nothing and an answer or the unmount reaches the newest one.
  const callbacks = useRef({ onSession, onHandle, onGone });
  // The playback whose instance has buffered a fragment, and this render's playback, for the handle.
  const buffered = useRef<Playback | null>(null);
  const current = useRef<Playback | null>(playback);
  current.current = playback;
  // Each report goes to the reducer with the playback it names, untouched, since the reducer drops a
  // replaced instance's by that very object (4.2.12a); only the current one's fragment counts here.
  const report = (sent: PlayerReport, from: Playback): void => {
    if (sent.kind === "buffered" && from === playback) buffered.current = from;
    dispatch({ type: "player", report: sent, from, at: now() });
  };
  const renewalDue = (): boolean => renewalDueOrExpired(state, now());
  // One object for the player's whole life, as in uploaded-video.tsx, started on EAGER_CARRY so the
  // first session's carry loads at once and stays paused.
  const link = useRef<PlayerLink>({ carry: EAGER_CARRY, media: null, report, renewalDue });
  link.current.report = report;
  link.current.renewalDue = renewalDue;
  const handle = useRef<EditorVideoHandle>({
    media: () => standingMedia(link.current, buffered.current !== null && buffered.current === current.current),
  });
  // The parent hears of a session or of a video that is gone only from an answer the effect still waits for.
  const ask: AskSession = (signal, fetchFn, limitMs) => requestEditorSession(assetId, signal, fetchFn, limitMs).then((result): SessionResult => {
    const heard = !signal.aborted;
    if (result.kind !== "ok") {
      if (heard && result.kind === "refused" && GONE.includes(result.status)) callbacks.current.onGone();
      return result.kind === "refused" ? { kind: "refused", status: result.status } : FAILED;
    }
    const { originalMs, kept, editor } = result.session;
    if (heard) callbacks.current.onSession({ originalMs, kept, editor });
    return { kind: "ok", session: playerSessionOf(result.session), serverNow: result.serverNow };
  });

  // The callbacks' ref first, so a helper that calls one in the same commit calls the new callback.
  useEffect(() => { callbacks.current = { onSession, onHandle, onGone }; }, [onSession, onHandle, onGone]);
  useEffect(() => { callbacks.current.onHandle(handle.current); return () => callbacks.current.onHandle(null); }, []);
  useEffect(() => runSessionRequest({ request, ask, fetchFn: fetch, now, dispatch }), [request?.id]);
  useEffect(() => scheduleRenewal({ clock, now, ...windowTimers(), dispatch }), [clock]);
  useEffect(() => watchVisibility({ doc: document, now, dispatch }), []);
  useEffect(() => scheduleSlowLine({ phase, ...windowTimers(), dispatch }), [phase]);
  // The editor has no lesson to read again, so a 404 ends at once in P4 a, and no event leaves for the page.
  useEffect(() => { if (rereadOf !== null) dispatch({ type: "rereadTimeout" }); }, [rereadOf]);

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
  const overlay = signedOut ? SIGNED_OUT : view.overlay;

  // While an error shows or the tutor is signed out, the box around the video is invisible, which
  // takes the video and its controls out of the tab order without unmounting them (D5).
  return (
    <div ref={frame} tabIndex={-1} className={FRAME}>
      <div className="relative aspect-video w-full">
        <div className={signedOut || view.videoHidden ? "invisible" : undefined}>
          {view.showPlayer ? (
            <PlayerErrorBoundary key={mountKey} onCatch={() => dispatch({ type: "caught" })}>
              <LazyHlsPlayer playback={playback} link={link.current} poster={view.poster} title={title} captions={view.captions} />
            </PlayerErrorBoundary>
          ) : (
            <div aria-hidden="true" className="aspect-video w-full bg-black" />
          )}
        </div>
        <VideoOverlay view={overlay} onTryAgain={tryAgain} onSignIn={() => signInAgain(window)} />
      </div>
    </div>
  );
}
