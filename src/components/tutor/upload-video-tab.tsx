"use client";

// The Upload video tab in the lesson wizard's step 2 (plan task 3.2b2, decision 7). It only draws: the
// frame comes from upload-tab-frame.ts, the words from upload-words.ts, and a picked or dropped file goes
// to the wizard, which checks it, saves the draft and starts the upload. The look follows the approved
// mock's frames (U1, U2, U4, U5 and U6 a, b, c, f, i, j and j's variant) in Tailwind, with the brand as
// the primary colour, so university themes apply. The parts are plain functions rather than components,
// so a test can read every handler from the tree this returns. Being plain functions, they call no hooks:
// UploadVideoTab calls its two before its first return, so every frame calls the same hooks. 3.2c adds
// the line saying what learners keep until the video is ready (U4), and that a ready video waits for a
// save to switch a text or code lesson (U5). 3.2d1 adds U2's Cancel upload, U6 d and e for this tab's
// stopped upload, and the end cards (U6 h, U6 l and the composed cards C3 to C7), and draws the hidden
// picker in every frame but U6 i, so a button in any frame can open it. 3.2d2 adds U4's Replace video and
// Remove, U5's Replace video, which asks U6 m before the picker opens, U6 g, U6 b after processing and U6 k,
// and U5b's line and Cancel in U4 beside a ready live video; a ref holds what the picker's next file is for.
// 3.2d4 adds U5's Remove and the card that stands in for U5 until the save (removing-video-card.tsx).
// 5.1g adds a slot at the foot of U5's box for the Captions area, which the wizard mounts. E2e adds U5's Edit
// video, and draws U5's box while a new version of the video is made (E3) and after one failed or went live (E4).
// The block E3 and E4 draw in the box is exported for the Record tab's ready recording, which draws it too. The TK
// design's T13: while a take trimmed in the recorder waits for its full-length copy, Edit video is off, with a line.
import { useId, useRef, type ChangeEvent, type DragEvent, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Circle, Film, Loader2, Play, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { removingVideoCard } from "@/components/tutor/removing-video-card";
import type { KeptContent } from "@/lib/courses/lesson-video";
import { editVideoButton, editWaitsLine, versionDoneCard, versionProgress } from "@/components/tutor/upload-version-views";
import type { ChosenVideo } from "@/lib/uploads/choose-video";
import type { LiveVideoFrame, UploadTabFrame, StepState } from "@/lib/uploads/upload-tab-frame";
import { processingSteps } from "@/lib/uploads/upload-tab-frame";
import type { UploadEntry } from "@/lib/uploads/types";
import {
  conflictLine, fileLine, limitsLine, progressLine, retryLine, startedLine, tooBigLines, tooLongAfterLines, tooLongLines,
  uploadedPercent, wrongFileLines, CHOOSE_FRAME, CONFLICT_CARD, COURSE_CHANGED_CARD, DRAFT_FAILED_CARD, ENDED_CARD, EXPIRED_CARD, FAILED_FRAME,
  GONE_CARD, KEPT_FRAME, NOT_ALLOWED_CARD, NOT_SAVED_FRAME, NOT_VIDEO_CARD, OPEN_UPLOADS_DRAFT_LINE, PROCESSING_FRAME, READY_FRAME, REJECTED_CARD,
  REPLACED_CARD, REPLACEMENT_FRAME, SIGNED_OUT_LINES, STOPPED_FRAME, UPLOADING_FRAME, VIDEO_BUTTONS,
} from "@/lib/uploads/upload-words";
import { doneLine, makingLengthLine, standingLimitLines, VERSION_FAILED, VERSION_MAKING, type VersionLimit } from "@/lib/uploads/version-words";
import type { LectureVideoLimits, VideoRefusal } from "@/lib/uploads/video-file";

/** What the picker offers: the four containers by extension and by type, as containerOf takes them. */
export const VIDEO_ACCEPT = ".mp4,.mov,.webm,.mkv,video/mp4,video/quicktime,video/webm,video/x-matroska";

/** The first file of a drop or a pick, or null when there is none. */
export function firstFile(list: { readonly files: ArrayLike<File> | null } | null): File | null {
  return list !== null && list.files !== null && list.files.length > 0 ? list.files[0] : null;
}

export type UploadVideoTabProps = {
  readonly frame: UploadTabFrame;
  readonly limits: LectureVideoLimits;
  /** Date.now() from the wizard's render, which each progress event and status read repeats, so no timer is needed here. */
  readonly now: number;
  /** The automatic save made this lesson, so U2 and U6 f say so. */
  readonly draftMade: boolean;
  readonly lessonPublished: boolean;
  /** The save's line on what learners keep: U4's for a YouTube or a text or code lesson, U5's when its ready video waits for a save. */
  readonly keeps: KeptContent | null;
  /** The Captions area for the ready video's box (plan task 5.1g): drawn last in U5's box, after the save line. Null for none. */
  readonly captions: ReactNode;
  /** The length the browser read from the chosen file, or null when it states none. */
  readonly seconds: number | null;
  /** The day's limit a Try again on a failed new version met, for the video it was for (E4's Daily limit card); null for none. */
  readonly versionLimit: VersionLimit | null;
  /** Try again on E4's Failed card: the failed version is made again from the kept parts the server stored. Not U6 g's, which is onTryAgain. */
  readonly onTryVersionAgain: (assetId: string) => void;
  /** U5's Edit video: opens the editor on the live video. With no handler the button isn't drawn (the editor is E2f's). */
  readonly onEditVideo?: (assetId: string) => void;
  readonly onFile: (file: File) => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  /** Retry on U6 d or U6 e: this tab's stopped upload carries on. */
  readonly onRetryUpload: (assetId: string) => void;
  /** Cancel upload on U2 or U6 d. */
  readonly onCancelUpload: (assetId: string) => void;
  /** OK on an end card. */
  readonly onDismiss: (assetId: string) => void;
  /** A Cancel's DELETE is out, so Retry and Cancel upload wait for its answer. */
  readonly discarding: boolean;
  /** Remove is chosen (plan task 3.2d4): the lines of the card that stands in for U5 until the save, the first in bold; null otherwise. */
  readonly removing: readonly string[] | null;
  /** U5's Remove: the wizard asks, then marks the save. Nothing is removed until then. Not U4's Remove, which is onRemove. */
  readonly onRemoveVideo: () => void;
  /** Keep the video on that card: the undo, which waits as U5's buttons do. */
  readonly onKeepVideo: () => void;
  /** U6 m's question, which Replace video asks before the picker opens; true to replace. */
  readonly askReplace: () => Promise<boolean>;
  /** A file picked to replace the lesson's video: the pending upload it replaces, if any, and whether U6 m has asked. */
  readonly onReplaceFile: (file: File, replaces: string | null, asked: boolean) => void;
  /** U6 k's Replace it with this file: the file the card holds replaces the upload that waits. */
  readonly onReplaceOther: (chosen: ChosenVideo, otherAssetId: string) => void;
  /** U6 k's Keep the other one. */
  readonly onKeepOther: () => void;
  /** Try again on U6 g. */
  readonly onTryAgain: (assetId: string) => void;
  /** U4's Remove, or U5b's Cancel in its place: the upload still processing is dropped at once. */
  readonly onRemove: (assetId: string) => void;
  /** A pick prepares, the page saves or Try again's call is out, so U4's, U5's, U6 g's and U6 b's buttons wait. */
  readonly busy: boolean;
};

/**
 * What the picker's next file is for (decision 5): a plain pick, which the wizard words as U1's, or a replacement
 * of the pending upload it names, if any, with U6 m asked already or not.
 */
type PickFor = { readonly kind: "plain" } | { readonly kind: "replace"; readonly replaces: string | null; readonly asked: boolean };

const PLAIN_PICK: PickFor = Object.freeze({ kind: "plain" });

/** How a frame opens the hidden picker. */
type Picker = {
  /** U1's and the cards' picks. */
  readonly pick: () => void;
  /** U6 g's and U6 b's Choose another file, replacing the upload the frame shows. */
  readonly replace: (replaces: string) => void;
  /** Replace video: U6 m first, then the picker, for a pick that replaces the pending upload named, if any. */
  readonly replaceVideo: (replaces: string | null) => void;
};

type Tone = "red" | "amber";

const TONES: Readonly<Record<Tone, string>> = {
  red: "rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800",
  amber: "rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900",
};

export const STEP_PREFIX: Readonly<Record<StepState, string>> = {
  done: PROCESSING_FRAME.done,
  active: PROCESSING_FRAME.inProgress,
  todo: PROCESSING_FRAME.notStarted,
};

export const CHIP = "rounded-full px-2 py-0.5 text-xs font-medium";
export const BOX = "rounded-2xl border border-border bg-white p-4";
export const THUMB = "relative flex h-16 w-28 shrink-0 items-center justify-center rounded-lg";

/** A role=alert card: its first line in bold, then the others, then its buttons. */
export function alertCard(tone: Tone, [title, ...rest]: readonly string[], actions: ReactNode = null): ReactNode {
  return (
    <div role="alert" className={TONES[tone]}>
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">{title}</p>
          {rest.map((line) => <p key={line}>{line}</p>)}
          {actions !== null && <div className="flex flex-wrap gap-2 pt-2">{actions}</div>}
        </div>
      </div>
    </div>
  );
}

/** U6 a, b and c's lines. */
function refusalLines(refusal: VideoRefusal, limits: LectureVideoLimits): readonly string[] {
  if (refusal.kind === "too_long") return tooLongLines(refusal.seconds, limits);
  if (refusal.kind === "too_big") return tooBigLines(refusal.sizeBytes, limits);
  return [NOT_VIDEO_CARD.title, NOT_VIDEO_CARD.body];
}

/**
 * U6 a, b, c, j, j's variant and k. While the frame waits, its picks are off, as U1's button is; Reload course and
 * Keep the other one start nothing, so they stay on.
 */
function cardView({ card, waiting }: Extract<UploadTabFrame, { readonly kind: "card" }>, props: UploadVideoTabProps, pick: () => void): ReactNode {
  const chooseAnother = (
    <Button key="choose" type="button" size="sm" variant="outline" disabled={waiting} onClick={pick}>{DRAFT_FAILED_CARD.chooseAnother}</Button>
  );
  if (card.kind === "refused") return alertCard("red", refusalLines(card.refusal, props.limits), chooseAnother);
  // U6 k: Replace it with this file starts the file the card holds, replacing the upload that waits; Keep the other one drops it.
  if (card.kind === "conflict") {
    const { chosen, other } = card;
    return alertCard("amber", [conflictLine(other.createdAt, props.now)], [
      <Button key="replace" type="button" size="sm" disabled={waiting} onClick={() => props.onReplaceOther(chosen, other.assetId)}>
        {CONFLICT_CARD.replace}
      </Button>,
      <Button key="keep" type="button" size="sm" variant="outline" onClick={() => props.onKeepOther()}>{CONFLICT_CARD.keep}</Button>,
    ]);
  }
  // The course changed in another tab: a retry would be refused again, so only Reload course is offered.
  if (card.stale) {
    return alertCard("amber", [COURSE_CHANGED_CARD.title, COURSE_CHANGED_CARD.body], (
      <Button type="button" size="sm" onClick={() => props.onReload()}>{COURSE_CHANGED_CARD.reload}</Button>
    ));
  }
  return alertCard("red", [DRAFT_FAILED_CARD.title, DRAFT_FAILED_CARD.body], [
    <Button key="retry" type="button" size="sm" disabled={waiting} onClick={() => props.onRetry()}>{DRAFT_FAILED_CARD.tryAgain}</Button>,
    chooseAnother,
  ]);
}

/** U1, with U6 f above the drop zone after a too_many refusal. While waiting, a drop picks nothing and the button spins. */
function chooseView(
  { waiting, openUploads }: Extract<UploadTabFrame, { readonly kind: "choose" }>,
  props: UploadVideoTabProps,
  pick: () => void,
): ReactNode {
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    // Always, so the browser never opens a dropped file in place of the app.
    event.preventDefault();
    if (waiting) return;
    const file = firstFile(event.dataTransfer);
    if (file !== null) props.onFile(file);
  };
  return (
    <>
      {openUploads !== null && alertCard("amber", props.draftMade ? [...openUploads, OPEN_UPLOADS_DRAFT_LINE] : openUploads)}
      <div
        onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()}
        onDrop={onDrop}
        className="flex flex-col items-center rounded-2xl border-2 border-dashed border-primary/30 bg-primary/5 px-6 py-10 text-center"
      >
        <Upload className="h-10 w-10 text-primary" aria-hidden="true" />
        <p className="mt-3 text-sm font-semibold text-zinc-900">{CHOOSE_FRAME.dropHere}</p>
        <p className="mt-1 text-xs text-zinc-500">{CHOOSE_FRAME.or}</p>
        <Button type="button" className="mt-2" disabled={waiting} onClick={pick}>
          {waiting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {CHOOSE_FRAME.choose}
        </Button>
        <p className="mt-3 text-xs text-zinc-500">{limitsLine(props.limits)}</p>
      </div>
      <p className="text-xs text-zinc-500">{CHOOSE_FRAME.privacy}</p>
    </>
  );
}

/** U6 i: off, yet focusable, so a screen reader reaches the hint the button points at. No handler, no picker. */
function offView(hintId: string): ReactNode {
  return (
    <div className="flex flex-col items-center rounded-2xl border-2 border-dashed border-zinc-200 bg-zinc-50 px-6 py-10 text-center">
      <Upload className="h-10 w-10 text-zinc-300" aria-hidden="true" />
      <Button type="button" className="mt-4 cursor-not-allowed opacity-50 hover:bg-primary active:scale-100" aria-disabled="true" aria-describedby={hintId}>
        {NOT_SAVED_FRAME.choose}
      </Button>
      <p id={hintId} className="mt-3 text-xs text-zinc-500">{NOT_SAVED_FRAME.hint}</p>
    </div>
  );
}

/** The file's name, when known, beside the frame's chip, and its size and length line, when either is known. */
export function fileHead(fileName: string | null, chip: ReactNode, line: string): ReactNode {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {fileName !== null && <p className="min-w-0 truncate text-sm font-semibold text-zinc-900">{fileName}</p>}
        {chip}
      </div>
      {line !== "" && <p className="mt-1 text-xs text-zinc-500">{line}</p>}
    </>
  );
}

export const primaryChip = (text: string): ReactNode => <span className={`${CHIP} bg-primary/10 text-primary`}>{text}</span>;

/** U2's bar, read out as the upload's progress under the frame's label; U6 d draws it amber, at what the server holds. */
export function progressBar(percent: number, fill: string, label: string): ReactNode {
  return (
    <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label} className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-100">
      <div className={`h-full rounded-full ${fill}`} style={{ width: `${percent}%` }} />
    </div>
  );
}

/** A line on what learners keep, at the foot of the video's box, read out as a status; nothing for none. */
export function keptNote(line: string | null): ReactNode {
  if (line === null) return null;
  return <p role="status" className="mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800">{line}</p>;
}

/** U2, with Cancel upload beside the progress line, off while a cancel is out. */
function uploadingView(upload: UploadEntry, props: UploadVideoTabProps): ReactNode {
  const percent = uploadedPercent(upload);
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          {fileHead(upload.fileName, primaryChip(UPLOADING_FRAME.chip), fileLine(upload.sizeBytes, props.seconds))}
          {progressBar(percent, "bg-primary", UPLOADING_FRAME.progressLabel)}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-zinc-600">{progressLine(upload, props.now)}</p>
            <Button type="button" size="sm" variant="outline" disabled={props.discarding} onClick={() => props.onCancelUpload(upload.assetId)}>
              {UPLOADING_FRAME.cancel}
            </Button>
          </div>
          {props.draftMade && <p className="mt-2 text-xs text-zinc-500">{UPLOADING_FRAME.draftMade}</p>}
          <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{UPLOADING_FRAME.keepOpen}</p>
        </div>
      </div>
    </div>
  );
}

export function stepIcon(state: StepState): ReactNode {
  if (state === "done") return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />;
  if (state === "active") return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />;
  return <Circle className="h-4 w-4 shrink-0 text-zinc-300" aria-hidden="true" />;
}

/**
 * U4. "Started N minutes ago." shows for an upload this tab sent, or a Try again's render (startedAt known); the
 * length only for an upload this tab sent: the length the wizard holds is that file's, not one another tab chose.
 * Under the steps, Replace video, and Remove for the upload's owner (C23), which drops it at once; then, after the
 * file block, what learners keep until the video is ready. Beside a ready live video, an uploaded-video lesson gets
 * U5b's line instead, and its Remove reads U5b's Cancel, so it isn't read as removing the live video (U5b waits).
 */
function processingView(frame: Extract<UploadTabFrame, { readonly kind: "processing" }>, props: UploadVideoTabProps, picker: Picker): ReactNode {
  const { assetId, step, fileName, sizeBytes, startedAt, sent, canRemove, replacing } = frame;
  const switches = replacing && props.keeps === null;
  const waits = props.busy || props.discarding;
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          {fileHead(fileName, primaryChip(PROCESSING_FRAME.chip), fileLine(sizeBytes, sent ? props.seconds : null))}
          <div role="status" className="mt-3 space-y-2">
            <ol className="space-y-1.5 text-sm">
              {processingSteps(step).map(({ label, state }) => (
                <li key={label} className={state === "todo" ? "flex items-center gap-2 text-zinc-500" : "flex items-center gap-2 text-zinc-900"}>
                  {stepIcon(state)}
                  <span className="sr-only">{STEP_PREFIX[state]}</span>{label}
                </li>
              ))}
            </ol>
            <p className="text-xs text-zinc-500">
              {startedAt !== null ? `${startedLine(startedAt, props.now)} ${PROCESSING_FRAME.takesAWhile}` : PROCESSING_FRAME.takesAWhile}
            </p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={waits} onClick={() => picker.replaceVideo(assetId)}>{VIDEO_BUTTONS.replace}</Button>
            {canRemove && (
              <Button type="button" size="sm" variant="ghost" disabled={waits} onClick={() => props.onRemove(assetId)}>
                {!switches && <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                {switches ? REPLACEMENT_FRAME.cancel : VIDEO_BUTTONS.remove}
              </Button>
            )}
          </div>
        </div>
      </div>
      {keptNote(props.keeps !== null ? KEPT_FRAME[props.keeps] : switches ? REPLACEMENT_FRAME.switches : null)}
    </div>
  );
}

/** The ready video's box: U5, or the same box while a new version of the video is made (E3) or after one failed (E4). */
type VideoBoxFrame = LiveVideoFrame;

/** What the version block reads of a tab's props, which the Record tab's carry too. */
export type VersionBlockProps = Pick<UploadVideoTabProps, "now" | "versionLimit" | "busy" | "onTryVersionAgain">;

/**
 * What the box draws between its file head and its buttons, where Done and Failed replace E3's progress
 * (editor.html:612): E3's block; E4's Failed card with Try again, or its Daily limit card in that place while a
 * limit this tab met for the video stands; E4's Done; nothing for plain U5. Exported for the Record tab's ready
 * recording (record-tab-video.tsx), which draws this very block, never a copy of it.
 */
export function versionBlock(frame: VideoBoxFrame, props: VersionBlockProps): ReactNode {
  if (frame.kind === "versionMaking") return versionProgress(frame.startedAt, props.now);
  if (frame.kind === "ready") return frame.done === null ? null : versionDoneCard(doneLine(frame.done.afterMs, frame.done.beforeMs));
  const limit = standingLimitLines(props.versionLimit, frame.assetId, props.now);
  const tryAgain = (
    <Button type="button" size="sm" disabled={props.busy} onClick={() => props.onTryVersionAgain(frame.assetId)}>{VERSION_FAILED.tryAgain}</Button>
  );
  return <div className="mt-3">{limit === null ? alertCard("red", [VERSION_FAILED.title, VERSION_FAILED.body], tryAgain) : alertCard("amber", limit)}</div>;
}

/**
 * U5, and its box while a new version of the video is made (E3) or after one failed (E4). No frame draws those on
 * this tab, so the box stays U5's, with E3's chip and length line and the block above the buttons (plan task
 * E2e). The badge is for the eye, so the thumbnail is hidden and the length line reads it out. Edit video, for
 * someone who may edit and only once the wizard hands a handler, then Replace video, for a new upload that
 * replaces the live video once ready; both wait while a version is made (editor.html:548). Then Remove, which
 * acts at the save, after the wizard's question, and stays on while a version is made (editor.html:535); after
 * the file block, the line asking for the save that switches a text or code lesson. Last in the box comes the
 * Captions area the wizard hands in (5.1g), which draws its own top border, or nothing. No Preview yet. While a take
 * trimmed in the recorder waits for its full-length copy (editWaits, T13), Edit video is off and the owner's line
 * follows the buttons, only where Edit video is drawn; Replace video and Remove stay on.
 */
function readyView(frame: VideoBoxFrame, props: UploadVideoTabProps, picker: Picker): ReactNode {
  const { assetId, fileName, durationMs, canEdit } = frame;
  const { onEditVideo } = props;
  const making = frame.kind === "versionMaking";
  const length = durationMs === null ? "" : fileLine(null, durationMs / 1000);
  const waits = making || props.busy || props.discarding;
  const editWaits = frame.editWaits === true;
  const chip = making ? primaryChip(VERSION_MAKING.chip) : <span className={`${CHIP} bg-emerald-50 text-emerald-700`}>{READY_FRAME.chip}</span>;
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-900 text-white`} aria-hidden="true">
          <Play className="h-6 w-6" />
          {length !== "" && <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] font-medium leading-4">{length}</span>}
        </div>
        <div className="min-w-0 flex-1">
          {fileHead(fileName, chip, frame.kind === "versionMaking" ? makingLengthLine(durationMs, frame.keptMs) : length)}
          {versionBlock(frame, props)}
          <div className="mt-3 flex flex-wrap gap-2">
            {canEdit && onEditVideo !== undefined && editVideoButton(waits || editWaits, () => onEditVideo(assetId))}
            <Button type="button" size="sm" variant="outline" disabled={waits} onClick={() => picker.replaceVideo(null)}>
              {VIDEO_BUTTONS.replace}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={props.busy || props.discarding} onClick={() => props.onRemoveVideo()}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{VIDEO_BUTTONS.remove}
            </Button>
          </div>
          {canEdit && onEditVideo !== undefined && editWaits && editWaitsLine()}
          {!props.lessonPublished && <p className="mt-2 text-xs text-zinc-500">{READY_FRAME.whenPublished}</p>}
        </div>
      </div>
      {keptNote(props.keeps === "ready" ? KEPT_FRAME.ready : null)}
      {props.captions}
    </div>
  );
}

/**
 * U6 g: the file's box with a red chip, then a red alert with Try again, which processes the same upload again,
 * and Choose another file, which replaces it. Both wait while the tab is busy.
 */
function failedView({ assetId, fileName, sizeBytes }: Extract<UploadTabFrame, { readonly kind: "failed" }>, props: UploadVideoTabProps, picker: Picker): ReactNode {
  const tryAgain = <Button key="again" type="button" size="sm" disabled={props.busy} onClick={() => props.onTryAgain(assetId)}>{FAILED_FRAME.tryAgain}</Button>;
  const chooseAnother = (
    <Button key="choose" type="button" size="sm" variant="outline" disabled={props.busy} onClick={() => picker.replace(assetId)}>{FAILED_FRAME.chooseAnother}</Button>
  );
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">{fileHead(fileName, <span className={`${CHIP} bg-red-50 text-red-700`}>{FAILED_FRAME.chip}</span>, fileLine(sizeBytes, null))}</div>
      </div>
      <div className="mt-3">{alertCard("red", [FAILED_FRAME.title, FAILED_FRAME.body], [tryAgain, chooseAnother])}</div>
    </div>
  );
}

/** U6 b after processing: C18 and U6 b's second line from the limits, with Choose another file replacing the upload. */
function tooLongView({ assetId }: Extract<UploadTabFrame, { readonly kind: "tooLong" }>, props: UploadVideoTabProps, picker: Picker): ReactNode {
  return alertCard("red", tooLongAfterLines(props.limits), (
    <Button type="button" size="sm" variant="outline" disabled={props.busy} onClick={() => picker.replace(assetId)}>{DRAFT_FAILED_CARD.chooseAnother}</Button>
  ));
}

/**
 * U6 d, or U6 e for a sign-out (C2): U2's box with an amber chip and an amber bar at what the server holds,
 * then an amber alert with Retry, and Cancel upload after a network stop only, since a DELETE would be
 * refused while signed out. Both wait while a cancel is out.
 */
function stoppedView(frame: Extract<UploadTabFrame, { readonly kind: "stopped" }>, props: UploadVideoTabProps): ReactNode {
  const { assetId, fileName, sizeBytes, why, server, percent } = frame;
  const retry = (
    <Button key="retry" type="button" size="sm" disabled={props.discarding} onClick={() => props.onRetryUpload(assetId)}>{STOPPED_FRAME.retry}</Button>
  );
  const cancel = (
    <Button key="cancel" type="button" size="sm" variant="ghost" disabled={props.discarding} onClick={() => props.onCancelUpload(assetId)}>
      {STOPPED_FRAME.cancel}
    </Button>
  );
  const note = why === "signed_out"
    ? alertCard("amber", SIGNED_OUT_LINES, [retry])
    : alertCard("amber", [server ? STOPPED_FRAME.server : STOPPED_FRAME.connection, retryLine(percent)], [retry, cancel]);
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          {fileHead(fileName, <span className={`${CHIP} bg-amber-100 text-amber-800`}>{STOPPED_FRAME.chip}</span>, fileLine(sizeBytes, props.seconds))}
          {progressBar(percent, "bg-amber-400", STOPPED_FRAME.progressLabel)}
        </div>
      </div>
      <div className="mt-3">{note}</div>
    </div>
  );
}

/**
 * The end cards: U6 l, U6 h and C3 to C7. OK drops the card; Choose file or Choose another file opens the
 * picker, and waits while the frame does, as U1's button does.
 */
function endedView({ assetId, fileName, end, waiting }: Extract<UploadTabFrame, { readonly kind: "ended" }>, props: UploadVideoTabProps, pick: () => void): ReactNode {
  const ok = (label: string): ReactNode => <Button type="button" size="sm" variant="outline" onClick={() => props.onDismiss(assetId)}>{label}</Button>;
  const choose = (label: string, variant?: "outline"): ReactNode => (
    <Button type="button" size="sm" variant={variant} disabled={waiting} onClick={pick}>{label}</Button>
  );
  switch (end) {
    case "replaced":
      return alertCard("amber", [REPLACED_CARD.title], ok(REPLACED_CARD.ok));
    case "wrong_file":
      return alertCard("red", wrongFileLines(fileName), choose(DRAFT_FAILED_CARD.chooseAnother, "outline"));
    case "rejected":
      return alertCard("red", [REJECTED_CARD.title, REJECTED_CARD.body], choose(REJECTED_CARD.choose));
    case "expired":
      return alertCard("amber", [EXPIRED_CARD.title, EXPIRED_CARD.body], choose(EXPIRED_CARD.choose));
    case "gone":
      return alertCard("red", [GONE_CARD.title, GONE_CARD.body], choose(GONE_CARD.choose));
    case "not_allowed":
      return alertCard("red", [NOT_ALLOWED_CARD.title, NOT_ALLOWED_CARD.body], ok(NOT_ALLOWED_CARD.ok));
    case "other":
      return alertCard("red", [ENDED_CARD.title, ENDED_CARD.body], choose(ENDED_CARD.choose));
  }
}

/** Every frame but U6 i, which has no picker. */
function frameView(frame: Exclude<UploadTabFrame, { readonly kind: "off" }>, props: UploadVideoTabProps, picker: Picker): ReactNode {
  switch (frame.kind) {
    case "uploading":
      return uploadingView(frame.upload, props);
    case "processing":
      return processingView(frame, props, picker);
    case "ready":
      return props.removing === null ? readyView(frame, props, picker) : removingVideoCard(frame, props.removing, props.onKeepVideo, props.busy || props.discarding);
    case "failed":
      return failedView(frame, props, picker);
    case "tooLong":
      return tooLongView(frame, props, picker);
    // E3 and E4's Failed are the ready video's box too (plan task E2e), and give way to the removing card as U5 does.
    case "versionMaking":
    case "versionFailed":
      return props.removing === null ? readyView(frame, props, picker) : removingVideoCard(frame, props.removing, props.onKeepVideo, props.busy || props.discarding);
    case "stopped":
      return stoppedView(frame, props);
    case "ended":
      return endedView(frame, props, picker.pick);
    case "card":
      return <div className="space-y-3">{cardView(frame, props, picker.pick)}</div>;
    case "choose":
      return <div className="space-y-3">{chooseView(frame, props, picker.pick)}</div>;
  }
}

/** The frame for the wizard's lesson. Every frame but U6 i carries the hidden picker, so a button in any frame can open it. */
export function UploadVideoTab(props: UploadVideoTabProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<PickFor>(PLAIN_PICK);
  const hintId = useId();
  const { frame } = props;
  if (frame.kind === "off") return offView(hintId);
  // Outside a browser there is no input behind the ref, and the button does nothing. Every picker button says what
  // its pick is for first, so a replacement's purpose never outlives a picker the tutor closed.
  const openPicker = (purpose: PickFor): void => {
    pickRef.current = purpose;
    inputRef.current?.click();
  };
  const picker: Picker = {
    pick: () => openPicker(PLAIN_PICK),
    replace: (replaces) => openPicker({ kind: "replace", replaces, asked: false }),
    // askConfirm answers in its button's click handler, so the picker opens in the same user action (decision 5).
    replaceVideo: (replaces) => {
      void props.askReplace().then((replace) => {
        if (replace) openPicker({ kind: "replace", replaces, asked: true });
      });
    },
  };
  const onPicked = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = firstFile(event.target);
    // Emptied after each pick, so choosing the same file again still fires a change.
    event.target.value = "";
    if (file === null) return;
    const purpose = pickRef.current;
    if (purpose.kind === "plain") props.onFile(file);
    else props.onReplaceFile(file, purpose.replaces, purpose.asked);
  };
  // The picker comes first: it is hidden, so the frame's own spacing and its last line stay as they were.
  return (
    <>
      <input ref={inputRef} type="file" accept={VIDEO_ACCEPT} className="hidden" onChange={onPicked} />
      {frameView(frame, props, picker)}
    </>
  );
}
