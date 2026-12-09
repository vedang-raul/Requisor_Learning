"use client";

// The caption editor (plan task 5.2c): a full-screen dialog over the lesson wizard where a tutor
// edits one language's captions beside the lesson's video. This is the thin shell: 5.2b's reducer
// holds every rule and editorView every word (caption-editor.ts, caption-editor-words.ts), the
// helpers do what touches the browser (caption-editor-effects.ts, caption-preview.ts), and the views
// draw it (caption-editor-views.tsx). The video plays through the learner's own container, which
// for the editor shows the preview track in place of the session's and reloads nothing on the page.
// Nothing reaches learners until Save captions. Close and Discard changes ask first when changes
// aren't saved, and the browser's own leave box is on meanwhile, with the session held, since a
// typing tutor sends nothing that renews it.
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { UploadedVideo } from "@/components/lesson/uploaded-video/uploaded-video";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { captionEditorTree, type CaptionEditorActions, type CaptionRowActions } from "@/components/tutor/caption-editor-views";
import { editorReducer, editorView, initialEditorState } from "@/lib/captions/caption-editor";
import { closeOnEscape, focusField, followRow, runEditorRequest, type CaptionEditTarget } from "@/lib/captions/caption-editor-effects";
import type { CardDoes, Question } from "@/lib/captions/caption-editor-words";
import { browserUrls, playFrom, playheadReader, previewVtt, startPreview, watchPlayhead } from "@/lib/captions/caption-preview";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import { PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { useSessionHold } from "@/lib/session/session-holds";
import { warnWhile } from "@/lib/uploads/leave-warning";

export type CaptionEditorProps = {
  /** The wizard's lesson, which the caption calls and the player's sessions name. */
  readonly lessonId: string;
  /** The lesson's title: the end of the editor's title, and the video's accessible name. */
  readonly lessonTitle: string;
  /** What Edit opened the editor on. The wizard keeps it, so a status read never changes it. */
  readonly target: CaptionEditTarget;
  readonly onClose: () => void;
};

// One object for the editor's whole life: a new media object tells the player the lesson was read
// again (uploaded-video.tsx's noteMediaChange).
const EDITOR_MEDIA: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
// Tailwind's lg, where the video's column is sticky beside the list, so following the video keeps both on screen.
const WIDE = "(min-width: 1024px)";

export function CaptionEditor({ lessonId, lessonTitle, target, onClose }: CaptionEditorProps) {
  const [state, dispatch] = useReducer(editorReducer, { lengthMs: target.lengthMs, lengthKnown: target.lengthKnown }, initialEditorState);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const handle = useRef<HTMLVideoElement | null>(null);
  const read = useRef(playheadReader());
  const open = useRef(false);
  // True while one of the editor's own questions is open, so Escape answers the question alone.
  const asking = useRef(false);
  const closing = useRef<() => void>(() => undefined);
  // One object for the editor's whole life: dispatch and the handle never change, so no row is drawn again for it.
  const rowActions = useRef<CaptionRowActions>({
    edit: (row, field, value) => dispatch({ type: "edit", row, field, value }),
    settle: (row) => dispatch({ type: "settle", row }),
    play: (seconds) => playFrom(handle.current, seconds),
    remove: (row) => dispatch({ type: "delete", row }),
  });
  const view = editorView(state, { languageName: target.languageName, lessonTitle }, playhead);
  // The file the preview track plays: the rows a browser can show, edits included. Made again only for new rows.
  const vtt = useMemo(() => previewVtt(state.rows.map((row) => ({ start: row.check.start, end: row.check.end, text: row.text }))), [state.rows]);
  const followId = view.list.kind === "rows" ? view.list.followId : null;
  // Something is unsaved, a save that is out included: what Close asks about, the leave box and the session hold all read it.
  const unsaved = view.leaveQuestion !== null;
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => runEditorRequest({ request: state.request, lessonId, language: target.language, label: target.label, fetchFn: fetch, now: Date.now, dispatch }), [state.request]);
  useEffect(() => startPreview({ vtt, urls: browserUrls(), show: setPreviewUrl }), [vtt]);
  useEffect(() => watchPlayhead({ video: () => handle.current, read: read.current, every: window.setInterval, stop: window.clearInterval, onTime: setPlayhead }), []);
  useEffect(() => (unsaved ? warnWhile(window) : undefined), [unsaved]);
  useEffect(() => closeOnEscape({ doc: document, asking, onClose: () => closing.current() }), []);
  useEffect(() => followRow({ doc: document, row: followId, video: handle.current, wide: window.matchMedia(WIDE).matches }), [followId]);
  useEffect(() => focusField({ doc: document, target: state.goTo }), [state.goTo]);
  // The session lasts an hour from its last renewal, and typing here renews nothing: held while
  // something is unsaved, for an hour after the last input, as a paused take is (plan task 3.4-L3).
  useSessionHold(unsaved ? PAUSED_HOLD_MS : null);

  const ask = async (question: Question): Promise<boolean> => {
    asking.current = true;
    try {
      return await askConfirm(question.message, { title: question.title, confirmLabel: question.confirm, cancelLabel: question.cancel, danger: true });
    } finally {
      asking.current = false;
    }
  };
  // Nothing is closed or put back after the editor has gone: a question answered then changes nothing.
  const close = async (): Promise<void> => {
    if (asking.current) return;
    if (view.leaveQuestion !== null && !(await ask(view.leaveQuestion))) return;
    if (open.current) onClose();
  };
  const discard = async (): Promise<void> => {
    if (asking.current || view.discardQuestion === null) return;
    if ((await ask(view.discardQuestion)) && open.current) dispatch({ type: "discard" });
  };
  // Set on every render, as uploaded-video.tsx sets its link's two functions, so Escape runs this render's close.
  closing.current = () => void close();
  const on: CaptionEditorActions = {
    close: () => void close(),
    add: () => dispatch({ type: "add", at: playhead }),
    save: () => dispatch({ type: "save" }),
    discard: () => void discard(),
    does: (what: CardDoes) => (what === "close" ? void close() : dispatch({ type: what })),
    row: rowActions.current,
  };

  return captionEditorTree({
    view,
    lengthMs: state.lengthMs,
    lengthKnown: state.lengthKnown,
    on,
    video: (
      <UploadedVideo
        lessonId={lessonId}
        title={lessonTitle}
        media={EDITOR_MEDIA}
        editor={{ handle, preview: previewUrl === null ? null : { language: target.language, label: target.label, src: previewUrl } }}
      />
    ),
  });
}
