"use client";

// The Upload video tab in the lesson wizard's step 2 (plan task 3.2b2, decision 7). It only draws: the
// frame comes from upload-tab-frame.ts, the words from upload-words.ts, and a picked or dropped file goes
// to the wizard, which checks it, saves the draft and starts the upload. The look follows the approved
// mock's frames (U1, U2, U4, U5 and U6 a, b, c, f, i, j and j's variant) in Tailwind, with the brand as
// the primary colour, so university themes apply. The parts are plain functions rather than components,
// so a test can read every handler from the tree this returns. Being plain functions, they call no hooks:
// UploadVideoTab calls its two before its first return, so every frame calls the same hooks. 3.2c adds
// the line saying what learners keep until the video is ready (U4), and that a ready video waits for a
// save to switch a text or code lesson (U5).
import { useId, useRef, type ChangeEvent, type DragEvent, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Circle, Film, Loader2, Play, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { KeptContent } from "@/lib/courses/lesson-video";
import type { UploadTabFrame, ProcessingStep, StepState } from "@/lib/uploads/upload-tab-frame";
import { processingSteps } from "@/lib/uploads/upload-tab-frame";
import type { UploadEntry } from "@/lib/uploads/types";
import {
  fileLine, limitsLine, progressLine, startedLine, tooBigLines, tooLongLines, uploadedPercent, CHOOSE_FRAME, COURSE_CHANGED_CARD,
  DRAFT_FAILED_CARD, KEPT_FRAME, NOT_SAVED_FRAME, NOT_VIDEO_CARD, OPEN_UPLOADS_DRAFT_LINE, PROCESSING_FRAME, READY_FRAME, UPLOADING_FRAME,
} from "@/lib/uploads/upload-words";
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
  /** The length the browser read from the chosen file, or null when it states none. */
  readonly seconds: number | null;
  readonly onFile: (file: File) => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
};

type Tone = "red" | "amber";

const TONES: Readonly<Record<Tone, string>> = {
  red: "rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800",
  amber: "rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900",
};

const STEP_PREFIX: Readonly<Record<StepState, string>> = {
  done: PROCESSING_FRAME.done,
  active: PROCESSING_FRAME.inProgress,
  todo: PROCESSING_FRAME.notStarted,
};

const CHIP = "rounded-full px-2 py-0.5 text-xs font-medium";
const BOX = "rounded-2xl border border-border bg-white p-4";
const THUMB = "relative flex h-16 w-28 shrink-0 items-center justify-center rounded-lg";

/** A role=alert card: its first line in bold, then the others, then its buttons. */
function alertCard(tone: Tone, [title, ...rest]: readonly string[], actions: ReactNode = null): ReactNode {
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

/** U6 a, b, c, j and j's variant. While the frame waits, its picks are off, as U1's button is; Reload course starts no save. */
function cardView({ card, waiting }: Extract<UploadTabFrame, { readonly kind: "card" }>, props: UploadVideoTabProps, pick: () => void): ReactNode {
  const chooseAnother = (
    <Button key="choose" type="button" size="sm" variant="outline" disabled={waiting} onClick={pick}>{DRAFT_FAILED_CARD.chooseAnother}</Button>
  );
  if (card.kind === "refused") return alertCard("red", refusalLines(card.refusal, props.limits), chooseAnother);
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
function fileHead(fileName: string | null, chip: ReactNode, line: string): ReactNode {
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

const primaryChip = (text: string): ReactNode => <span className={`${CHIP} bg-primary/10 text-primary`}>{text}</span>;

/** A line on what learners keep, at the foot of the video's box, read out as a status; nothing for none. */
function keptNote(line: string | null): ReactNode {
  if (line === null) return null;
  return <p role="status" className="mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800">{line}</p>;
}

/** U2. No Cancel upload until 3.2d. */
function uploadingView(upload: UploadEntry, props: UploadVideoTabProps): ReactNode {
  const percent = uploadedPercent(upload);
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          {fileHead(upload.fileName, primaryChip(UPLOADING_FRAME.chip), fileLine(upload.sizeBytes, props.seconds))}
          <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={UPLOADING_FRAME.progressLabel} className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-100">
            <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-2 text-xs text-zinc-600">{progressLine(upload, props.now)}</p>
          {props.draftMade && <p className="mt-2 text-xs text-zinc-500">{UPLOADING_FRAME.draftMade}</p>}
          <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{UPLOADING_FRAME.keepOpen}</p>
        </div>
      </div>
    </div>
  );
}

function stepIcon(state: StepState): ReactNode {
  if (state === "done") return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />;
  if (state === "active") return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />;
  return <Circle className="h-4 w-4 shrink-0 text-zinc-300" aria-hidden="true" />;
}

/**
 * U4. The length and "Started N minutes ago." show only for an upload this tab sent (startedAt known):
 * the length the wizard holds is that file's, not one another tab chose. Under the steps, what learners
 * keep until the video is ready. No Replace or Remove until 3.2d.
 */
function processingView(
  { step, fileName, sizeBytes, startedAt }: { readonly step: ProcessingStep; readonly fileName: string | null; readonly sizeBytes: number | null; readonly startedAt: number | null },
  props: UploadVideoTabProps,
): ReactNode {
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>
        <div className="min-w-0 flex-1">
          {fileHead(fileName, primaryChip(PROCESSING_FRAME.chip), fileLine(sizeBytes, startedAt !== null ? props.seconds : null))}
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
        </div>
      </div>
      {keptNote(props.keeps === "youtube" || props.keeps === "text" ? KEPT_FRAME[props.keeps] : null)}
    </div>
  );
}

/**
 * U5. The badge is for the eye, so the thumbnail is hidden and the length line reads it out. After the
 * file block, the line asking for the save that switches a text or code lesson. No Preview, Edit video,
 * Replace or Remove yet.
 */
function readyView({ fileName, durationMs }: { readonly fileName: string | null; readonly durationMs: number | null }, props: UploadVideoTabProps): ReactNode {
  const length = durationMs === null ? "" : fileLine(null, durationMs / 1000);
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-900 text-white`} aria-hidden="true">
          <Play className="h-6 w-6" />
          {length !== "" && <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] font-medium leading-4">{length}</span>}
        </div>
        <div className="min-w-0 flex-1">
          {fileHead(fileName, <span className={`${CHIP} bg-emerald-50 text-emerald-700`}>{READY_FRAME.chip}</span>, length)}
          {!props.lessonPublished && <p className="mt-2 text-xs text-zinc-500">{READY_FRAME.whenPublished}</p>}
        </div>
      </div>
      {keptNote(props.keeps === "ready" ? KEPT_FRAME.ready : null)}
    </div>
  );
}

/** The frame for the wizard's lesson. Only U1 and the cards carry the hidden picker their buttons open. */
export function UploadVideoTab(props: UploadVideoTabProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const { frame } = props;
  if (frame.kind === "off") return offView(hintId);
  if (frame.kind === "uploading") return uploadingView(frame.upload, props);
  if (frame.kind === "processing") return processingView(frame, props);
  if (frame.kind === "ready") return readyView(frame, props);
  // Outside a browser there is no input behind the ref, and the button does nothing.
  const pick = (): void => inputRef.current?.click();
  const onPicked = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = firstFile(event.target);
    // Emptied after each pick, so choosing the same file again still fires a change.
    event.target.value = "";
    if (file !== null) props.onFile(file);
  };
  return (
    <div className="space-y-3">
      {frame.kind === "card" ? cardView(frame, props, pick) : chooseView(frame, props, pick)}
      <input ref={inputRef} type="file" accept={VIDEO_ACCEPT} className="hidden" onChange={onPicked} />
    </div>
  );
}
