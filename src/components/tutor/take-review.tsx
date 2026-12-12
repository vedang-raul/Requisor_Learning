"use client";

// R1's take and its trim, the shell (board row TK; the trim mock of 11 Dec, recorder-trim.html, R1 and R2; the TK
// design's T12): it holds what changes four times a second, so VideoRecorder doesn't render that often: the playhead's
// poll, Play the edit's engine and the text typed in a time box. The trim itself is VideoRecorder's (useTakeTrim), kept
// beside the take, and every change goes through the trim's handle, so the press reads it at once (D9). Play the edit
// seeks the take to the start handle, then runs the editor's engine (D10); any change of the trim stops it, as the
// editor's changes do. A take whose length the browser doesn't know, as a recording made in a browser often is, is
// sought far past its end once so it can be sought at all; the timeline keeps the recorder's clock (D11). The editor's
// own reducer (editor-shell.ts) holds the play and the playhead: the trim isn't in it, so its edit is only the sign
// that there is one to play. The views are take-review-views.tsx's.
import { useEffect, useReducer, useRef, useState, type ReactElement, type ReactNode } from "react";
import { takeReviewView } from "@/components/tutor/take-review-views";
import type { TakeTrimHandle } from "@/components/tutor/take-trim-state";
import type { TrimDraft } from "@/components/tutor/trim-controls";
import { trimHandlersOf } from "@/components/tutor/trim-handlers";
import type { Edit } from "@/lib/video/edit-cuts";
import { initialShellState, pollEditorVideo, shellReducer, type ShellAction, type ShellState } from "@/lib/video/editor-shell";
import { playEdit } from "@/lib/video/play-edit";
import { takeTrimFrame } from "@/lib/video/take-trim-frame";

export type TakeReviewProps = {
  /** The take's object URL, which its video plays. */
  readonly url: string;
  /** The take's trim, from useTakeTrim. */
  readonly trim: TakeTrimHandle;
  /** The trim waits: a press is out, or the lesson can't be found (D16). */
  readonly waiting: boolean;
  /** "Put it in your lesson", as TakePanel draws it. */
  readonly put: ReactNode;
};

type State = ShellState<true, never>;
type Action = ShellAction<true, never>;

const reduce = (state: State, action: Action): State => shellReducer(state, action);
// Opened at once: the trim is always there to play, so the reducer's play needs no session.
const start = (): State => ({ ...initialShellState<true, never>(), edit: true });

// Far past any take's end: the browser then works the take's length out (video-editor.tsx's onMetadata).
const FAR_PAST_THE_END = 1e9;

/** A length the browser knows: a number of seconds above 0. A recording made in a browser often reads Infinity until sought. */
const knowsLength = (video: HTMLVideoElement): boolean => Number.isFinite(video.duration) && video.duration > 0;

/**
 * Makes a take of unknown length seekable: a seek far past its end has the browser work the length out, and once it
 * has, the take goes back to its start and the listener goes.
 */
function learnLength(video: HTMLVideoElement): void {
  const settle = (): void => {
    if (!Number.isFinite(video.duration)) return;
    video.removeEventListener("durationchange", settle);
    video.currentTime = 0;
  };
  video.addEventListener("durationchange", settle);
  video.currentTime = FAR_PAST_THE_END;
}

export function TakeReview({ url, trim, waiting, put }: TakeReviewProps): ReactElement {
  const video = useRef<HTMLVideoElement | null>(null);
  // The far seek ran on this take: it runs once.
  const sought = useRef(false);
  const [state, dispatch] = useReducer(reduce, undefined, start);
  // The text being typed in one of the time boxes, until Enter, leaving the box or Escape.
  const [draft, setDraft] = useState<TrimDraft | null>(null);
  // Whether the edit plays, written at every render and by every press, for a step taken before the next render.
  const playing = useRef(state.playing);
  playing.current = state.playing;
  const standing = (): HTMLVideoElement | null => video.current;
  const frame = takeTrimFrame(trim.edit, state.position ?? 0);
  useEffect(() => pollEditorVideo({ media: standing, every: window.setInterval, stop: window.clearInterval, dispatch }), []);
  // Keyed on the play alone: a change of the trim ends the play first (stop), so the parts it plays are always this render's.
  useEffect(() => (state.playing
    ? playEdit({ media: standing, kept: frame.keptSpans, setTimer: window.setTimeout, clearTimer: window.clearTimeout, onDone: () => dispatch({ type: "ended" }) })
    : undefined), [state.playing]);
  // A change of the trim stops the edit's play, whose parts it no longer is, pausing the take, as the editor's changes do.
  const stop = (): void => {
    if (!playing.current) return;
    playing.current = false;
    standing()?.pause();
    dispatch({ type: "ended" });
  };
  const change = (step: (current: Edit) => Edit): Edit | null => {
    const next = trim.change(step);
    if (next !== null) stop();
    return next;
  };
  // Play the edit: the take to the start handle first, since the engine plays from where the video stands (D10). Not
  // again while it plays, nor with no take on the page.
  const playTheEdit = (): void => {
    const element = standing();
    if (element === null || playing.current) return;
    element.currentTime = frame.trim.start.value;
    playing.current = true;
    dispatch({ type: "playEdit" });
  };
  const onMetadata = (): void => {
    const element = standing();
    if (element === null || sought.current || knowsLength(element)) return;
    sought.current = true;
    learnLength(element);
  };
  return takeReviewView({
    url, video, frame, draft, waiting, playing: state.playing, put, onMetadata,
    onTrim: trimHandlersOf({ change, standing, setDraft }),
    onPlayEdit: playTheEdit,
    onReset: () => {
      if (trim.reset() !== null) stop();
    },
  });
}
