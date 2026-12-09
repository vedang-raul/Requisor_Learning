import {
  CAPTION_CALL_LIMIT_MS,
  CAPTION_SAVE_LIMIT_MS,
  captionBody,
  requestCaptionSave,
  requestCaptionText,
  type SaveOutcome,
  type TextOutcome,
} from "@/lib/captions/caption-requests";
import { sentenceName } from "@/lib/captions/caption-words";
import { MAX_TYPED_SECONDS } from "@/lib/media/caption-edits";
import type { EditorAction, EditorRequest, RowField } from "@/lib/captions/caption-editor";
import type { SaveFailure } from "@/lib/captions/caption-editor-words";
import type { FetchFn } from "@/lib/media/upload-answers";

// What the caption editor's shell does with the browser (plan task 5.2c): helpers that take
// everything they touch as an argument and hand back a cleanup, so the shell stays a list of
// one-line effects, as uploaded-video.tsx is over player-effects.ts. It decides nothing about
// captions: 5.2b's reducer does. Every request is 5.1e's call, and every answer becomes one of
// 5.2b's actions through the two tables here. It runs in the browser, Safari 15 included: no
// lookbehind, and none of .at, findLast, toSorted, Object.hasOwn or isWellFormed.

/**
 * What Edit opens the editor on: the language's code; the name learners see, which each save sends
 * again, since the route takes no body without one; the name the editor's sentences use; the length
 * ends are checked against, in ms; and whether that length is the video's own.
 */
export type CaptionEditTarget = {
  readonly language: string;
  readonly label: string;
  readonly languageName: string;
  readonly lengthMs: number;
  readonly lengthKnown: boolean;
};

// A length the editor can open on: initialEditorState throws for any other, and a throw there would
// take the editor down as it mounts.
const openable = (lengthMs: number | null): lengthMs is number =>
  typeof lengthMs === "number" && Number.isSafeInteger(lengthMs) && lengthMs > 0 && lengthMs < MAX_TYPED_SECONDS * 1000;

/**
 * What Edit on a row opens: the row's language and the name learners see (each row of the captions
 * area holds both), and the live video's two lengths: durationMs, one of today's four fields, and
 * captionLengthMs, which 5.1g added beside assetId, captions and canChangeCaptions. Null without a
 * live video, or without a length the editor can open on (an edit is live, or the caption part
 * didn't read). The server falls back to its own length for one it doesn't know, 0 included
 * (caption-text.ts), so the length is the video's own only when the two agree.
 */
export function editTargetOf(
  row: { readonly language: string; readonly name: string },
  live: { readonly captionLengthMs: number | null; readonly durationMs: number | null } | null,
): CaptionEditTarget | null {
  if (live === null || !openable(live.captionLengthMs)) return null;
  return {
    language: row.language,
    label: row.name,
    languageName: sentenceName(row.language, row.name),
    lengthMs: live.captionLengthMs,
    lengthKnown: live.durationMs === live.captionLengthMs,
  };
}

/**
 * The one table for a load: the text and its revision, or how the load ended. A signed-out read
 * shows the failed card, whose Try again works once signed in again: no frame draws that moment
 * yet. An aborted call gives nothing: the editor that asked has gone, or asked again.
 */
export function loadActionOf(request: number, outcome: TextOutcome): EditorAction | null {
  switch (outcome.kind) {
    case "ok":
      return { type: "loaded", request, text: outcome.text, revision: outcome.revision };
    case "gone":
      return { type: "loadFailed", request, why: "gone" };
    case "limited":
      return { type: "loadFailed", request, why: "limited" };
    case "signed_out":
    case "failed":
      return { type: "loadFailed", request, why: "failed" };
    case "aborted":
      return null;
  }
}

// The refusals with a card of their own. A changed video and an edit that went live meanwhile are
// both the changed video's card; no frame draws the second yet. Every other reason is a failed save:
// a file reason can't come from a list that passed the editor's checks, save for a pasted U+FFFD.
const REFUSED: Readonly<Record<string, SaveFailure>> = Object.freeze({
  stale: "stale",
  caption_not_uploader: "not_allowed",
  lesson_gone: "lesson_gone",
  wrong_state: "video_changed",
  caption_edited_video: "video_changed",
  captions_off: "captions_off",
  signed_out: "signed_out",
});

// An own key only, so a reason 5.1e adds later, or "constructor", is a failed save.
const saveFailureOf = (reason: string): SaveFailure =>
  Object.prototype.hasOwnProperty.call(REFUSED, reason) ? REFUSED[reason] : "failed";

/**
 * The one table for a save: its revision with the time the answer came, or why it was refused. The
 * two left-out counts are not read: no frame draws them for an editor's save, and the captions area
 * tells them only for its own uploads.
 */
export function saveActionOf(request: number, outcome: SaveOutcome, at: number): EditorAction | null {
  switch (outcome.kind) {
    case "saved":
      return { type: "saved", request, revision: outcome.revision, at };
    case "refused":
      return { type: "saveFailed", request, why: saveFailureOf(outcome.reason) };
    case "limited":
      return { type: "saveFailed", request, why: "limited" };
    case "failed":
      return { type: "saveFailed", request, why: "failed" };
    case "aborted":
      return null;
  }
}

export type RequestRun = {
  readonly request: EditorRequest | null;
  readonly lessonId: string;
  readonly language: string;
  readonly label: string;
  readonly fetchFn: FetchFn;
  readonly now: () => number;
  readonly dispatch: (action: EditorAction) => void;
};

/**
 * Makes the one request the state names, and hands its answer to the reducer under the request's
 * id. The cleanup aborts it, and an answer that comes after is dropped: in Strict Mode the effect
 * runs twice for the first request, and the first run's answer must not reach the reducer. A save's
 * time is read as its answer arrives. The calls never reject, so nothing is caught.
 */
export function runEditorRequest(input: RequestRun): () => void {
  const { request, lessonId, language, label, fetchFn, now, dispatch } = input;
  if (request === null) return () => undefined;
  const controller = new AbortController();
  const { signal } = controller;
  const answer: Promise<EditorAction | null> = request.kind === "load"
    ? requestCaptionText(lessonId, language, signal, fetchFn, CAPTION_CALL_LIMIT_MS).then((outcome) => loadActionOf(request.id, outcome))
    : requestCaptionSave(lessonId, language, captionBody(label, request.vtt, request.revision), signal, fetchFn, CAPTION_SAVE_LIMIT_MS)
      .then((outcome) => saveActionOf(request.id, outcome, now()));
  void answer.then((action) => {
    if (action !== null && !signal.aborted) dispatch(action);
  });
  return () => controller.abort();
}

/** The column headings' ids, which name each field with its row's number. One editor shows at a time, so no id repeats. */
export const HEAD_IDS = Object.freeze({ start: "caption-head-start", end: "caption-head-end", text: "caption-head-text" });

/** A row's element, for following the video. */
export const rowDomId = (row: number): string => `caption-row-${row}`;
/** A row's number, which names its fields and buttons for screen readers. */
export const numberDomId = (row: number): string => `${rowDomId(row)}-number`;
/** A row's field, for moving to it. */
export const fieldDomId = (row: number, field: RowField): string => `${rowDomId(row)}-${field}`;

/**
 * Escape is Close. Not while text is being composed, and not while one of the editor's own
 * questions is open: the confirm box listens on the document too, after this listener, and answers
 * the question alone. The cleanup removes exactly this listener.
 */
export function closeOnEscape({ doc, asking, onClose }: {
  readonly doc: Pick<Document, "addEventListener" | "removeEventListener">;
  readonly asking: { readonly current: boolean };
  readonly onClose: () => void;
}): () => void {
  const listener = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.isComposing || asking.current) return;
    event.preventDefault();
    onClose();
  };
  doc.addEventListener("keydown", listener);
  return () => doc.removeEventListener("keydown", listener);
}

/** Moves to the field the reducer names. The browser scrolls a focused field into view itself. */
export function focusField({ doc, target }: {
  readonly doc: Pick<Document, "getElementById">;
  readonly target: { readonly row: number; readonly field: RowField } | null;
}): void {
  if (target === null) return;
  doc.getElementById(fieldDomId(target.row, target.field))?.focus();
}

// The fields a tutor types in: the list must not move under them.
const TYPING = new Set(["INPUT", "TEXTAREA"]);

/**
 * Brings the row the video shows into view while it plays, only where the video stays on screen
 * beside the list (wide), and never while the tutor is in a field.
 */
export function followRow({ doc, row, video, wide }: {
  readonly doc: Pick<Document, "getElementById" | "activeElement">;
  readonly row: number | null;
  readonly video: Pick<HTMLMediaElement, "paused"> | null;
  readonly wide: boolean;
}): void {
  if (row === null || video === null || video.paused || !wide) return;
  const active = doc.activeElement;
  if (active !== null && TYPING.has(active.tagName)) return;
  doc.getElementById(rowDomId(row))?.scrollIntoView({ block: "nearest" });
}
