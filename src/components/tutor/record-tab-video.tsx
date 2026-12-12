"use client";

// The lesson's recording on the lesson wizard's Record tab (plan task 3.3b), drawn in the launcher's place: R2's box
// while the take uploads from the recorder's tab, R3's box while it is processed (U4 for a recording), the ready
// recording (U5, C-R10), the tab's off state in a course that is still an unsaved AI draft (C-R17), and the card for a
// draft save that failed as the recorder opened (U6 j, C-R11). It only draws: the frame comes from record-tab-frame.ts,
// the words from record-tab-words.ts and upload-words.ts, and the look from the Upload video tab's own parts, so the
// two tabs show a video the same way. recordTabVideo is a plain function, not a component, and calls no hooks:
// RecordStudio calls it after an early return, and draws its launcher when it gets null, which an element that
// rendered nothing wouldn't be. The recorder's link comes in as a type only, so loading this module loads neither the
// recorder nor the store behind it. Since the owner's ask of 10 Dec (a trim for recorded video), the ready recording's
// box is the Upload tab's ready box, as frames E3 and C1 b draw it: Edit video, that tab's own version block (E3, E4),
// Record again in Replace video's place, Remove, and the Captions area the wizard hands in; with Remove chosen, that
// tab's own card stands in for the box until the save. Since the TK design's T13, while a take trimmed in the recorder
// waits for its full-length copy, Edit video is off with the owner's line under the buttons, as on that tab.
import type { ReactNode } from "react";
import { Camera, Film, Play, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { removingVideoCard } from "@/components/tutor/removing-video-card";
import {
  alertCard, fileHead, keptNote, primaryChip, progressBar, stepIcon, versionBlock, BOX, CHIP, STEP_PREFIX, THUMB,
} from "@/components/tutor/upload-video-tab";
import { editVideoButton, editWaitsLine } from "@/components/tutor/upload-version-views";
import type { RecorderLink } from "@/components/tutor/record-studio";
import type { KeptContent } from "@/lib/courses/lesson-video";
import { takePercent, type RecordTabFrame } from "@/lib/uploads/record-tab-frame";
import { recordingHead, RECORD_STALE_BODY, RECORDING_FRAME } from "@/lib/uploads/record-tab-words";
import { processingSteps, type LiveVideoFrame } from "@/lib/uploads/upload-tab-frame";
import {
  fileLine, COURSE_CHANGED_CARD, DRAFT_FAILED_CARD, KEPT_FRAME, PROCESSING_FRAME, READY_FRAME, REPLACEMENT_FRAME, UPLOADING_FRAME, VIDEO_BUTTONS,
} from "@/lib/uploads/upload-words";
import { makingLengthLine, VERSION_MAKING, type VersionLimit } from "@/lib/uploads/version-words";

export type RecordTabVideoProps = {
  readonly frame: RecordTabFrame;
  /** The recorder's link as the launcher writes it, which Record again opens the same way. */
  readonly link: RecorderLink;
  /** The automatic save made this lesson, so R2's box says so. */
  readonly draftMade: boolean;
  readonly lessonPublished: boolean;
  /** The save's line on what learners keep, as the Upload tab shows it (U4, U5). */
  readonly keeps: KeptContent | null;
  /** A pick prepares, the page saves or Try again's call is out, so Remove, the ready box's buttons and the cards' Try again wait. */
  readonly busy: boolean;
  /** A Remove's or a Cancel's DELETE is out, so Remove and the ready box's buttons wait for its answer. */
  readonly discarding: boolean;
  /** Date.now() from the wizard's render, for E3's started line and the Daily limit card's time. */
  readonly now: number;
  /** The Captions area for the ready recording's box (C1 b), the one the Upload tab's U5 gets: drawn last in the box. Null for none. */
  readonly captions: ReactNode;
  /** The day's limit a Try again on a failed new version met, for the video it was for (E4's Daily limit card); null for none. */
  readonly versionLimit: VersionLimit | null;
  /** Try again on E4's Failed card: the failed version is made again. */
  readonly onTryVersionAgain: (assetId: string) => void;
  /** Edit video on the ready recording: opens the editor on it. With no handler the button isn't drawn. */
  readonly onEditVideo?: (assetId: string) => void;
  /** Remove is chosen (plan task 3.2d4): the lines of the card that stands in for the ready box until the save, the first in bold; null otherwise. */
  readonly removing: readonly string[] | null;
  /** Remove on the ready recording (U5's): the wizard asks, then marks the save. Nothing is removed until then. */
  readonly onRemoveVideo: () => void;
  /** Keep the video on that card: the undo, which waits as the box's buttons do. */
  readonly onKeepVideo: () => void;
  /** R3's Remove, or U5b's Cancel in its place: the recording still processing is dropped at once. */
  readonly onRemove: (assetId: string) => void;
  /** Try again on the draft-failed card: the draft save again, with no second recorder tab. */
  readonly onRetryDraft: () => void;
  /** Reload course on the card's stale variant. */
  readonly onReload: () => void;
};

/** The off line's id, which the off button points at; the tab shows one frame at a time, so it is never repeated. */
const OFF_LINE_ID = "record-tab-off";
// Record again as a small outline button (ui/button.tsx's look), on a link: only a link opens the recorder's tab.
const OUTLINE_LINK = "focus-ring inline-flex h-8 items-center justify-center gap-2 rounded-xl border border-border px-3 text-xs font-medium text-zinc-800 "
  + "transition-all duration-200 hover:border-primary/60 hover:bg-primary/10 hover:text-zinc-900";
const LINE = "mt-2 text-xs text-zinc-500";

/** The thumbnail of a video with no picture yet, as U2 and U4 draw it. */
const emptyThumb = (): ReactNode => <div className={`${THUMB} bg-zinc-100 text-zinc-400`} aria-hidden="true"><Film className="h-6 w-6" /></div>;

/**
 * Record again (R3's note 655): the recorder's own link, opened as the launcher opens it, so the next take replaces
 * the video from the recorder's tab, after U6 m there. A link and never a button, which would open no tab; only while
 * a new version is made does a switched-off button stand in for it (recordAgainWaiting).
 */
function recordAgain({ href, onOpen }: RecorderLink): ReactNode {
  return <a href={href} target="_blank" rel="opener" onClick={onOpen} className={OUTLINE_LINK}>{RECORDING_FRAME.recordAgain}</a>;
}

/**
 * R2's lesson box (recorder.html:481-492), read out as a status: the take's day and size, and the bar at what the
 * server holds. The upload runs in the recorder's tab, so there is no button, progress line or keep-open note here,
 * and no length, which the status read doesn't carry (C-R9).
 */
function takeView({ createdAt, sizeBytes, uploadedBytes }: Extract<RecordTabFrame, { readonly kind: "take" }>, props: RecordTabVideoProps): ReactNode {
  const percent = takePercent(sizeBytes, uploadedBytes);
  return (
    <div role="status" className={BOX}>
      <div className="flex items-start gap-4">
        {emptyThumb()}
        <div className="min-w-0 flex-1">
          {fileHead(recordingHead(createdAt), primaryChip(RECORDING_FRAME.fromRecorder), fileLine(sizeBytes, null))}
          {percent !== null && progressBar(percent, "bg-primary", UPLOADING_FRAME.progressLabel)}
          <p className={LINE}>{RECORDING_FRAME.carryOn}</p>
          {props.draftMade && <p className={LINE}>{UPLOADING_FRAME.draftMade}</p>}
        </div>
      </div>
    </div>
  );
}

/**
 * R3's lesson box (recorder.html:626-647): U4 for a recording, with Record again where the Upload tab has Replace
 * video, and no "Started" line, which the status read doesn't carry (C-R9). Remove is for the recording's owner
 * (C23) and drops it at once. Beside a ready live video, an uploaded-video lesson gets U5b's line and its Remove
 * reads U5b's Cancel, as on the Upload tab, so it isn't read as removing the live video.
 */
function processingView(frame: Extract<RecordTabFrame, { readonly kind: "processing" }>, props: RecordTabVideoProps): ReactNode {
  const { step, assetId, createdAt, sizeBytes, canRemove, replacing } = frame;
  const switches = replacing && props.keeps === null;
  const waits = props.busy || props.discarding;
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        {emptyThumb()}
        <div className="min-w-0 flex-1">
          {fileHead(recordingHead(createdAt), primaryChip(PROCESSING_FRAME.chip), fileLine(sizeBytes, null))}
          <div role="status" className="mt-3 space-y-2">
            <ol className="space-y-1.5 text-sm">
              {processingSteps(step).map(({ label, state }) => (
                <li key={label} className={state === "todo" ? "flex items-center gap-2 text-zinc-500" : "flex items-center gap-2 text-zinc-900"}>
                  {stepIcon(state)}
                  <span className="sr-only">{STEP_PREFIX[state]}</span>{label}
                </li>
              ))}
            </ol>
            <p className="text-xs text-zinc-500">{PROCESSING_FRAME.takesAWhile}</p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {recordAgain(props.link)}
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

/**
 * Record again while a new version of the video is made (editor.html:534, :548): it waits, as Edit video does. A link
 * can't be switched off, so it is the small outline button the link is drawn as, switched off and read out so, with no
 * handler: nothing opens the recorder's tab, whose take would replace the video meanwhile.
 */
function recordAgainWaiting(): ReactNode {
  return <Button type="button" size="sm" variant="outline" disabled aria-disabled="true">{RECORDING_FRAME.recordAgain}</Button>;
}

/**
 * U5 for a recording (C-R10), and its box while a new version is made (E3) or after one failed or went live (E4): the
 * Upload tab's ready box (frames E3, editor.html:505-548, and C1 b), headed "Recording" with no date, as the read of a
 * live video carries none, and Record again in Replace video's place. The badge is for the eye, so the thumbnail is
 * hidden and the length line reads it out. Then the Upload tab's own version block; Edit video, for someone who may
 * edit and only once the wizard hands a handler; Record again, which waits with it while a version is made; and
 * Remove, which acts at the save after the wizard's question and stays on meanwhile (:535). While the take's full-length
 * copy is made (editWaits, T13), Edit video is off and the owner's line follows the buttons, only where Edit video is
 * drawn; Record again and Remove stay on. After the file block, the line asking for the save that switches a text or
 * code lesson; last, the Captions area the wizard hands in (C1 b).
 */
function readyView(frame: LiveVideoFrame, props: RecordTabVideoProps): ReactNode {
  const { assetId, durationMs, canEdit } = frame;
  const { onEditVideo } = props;
  const making = frame.kind === "versionMaking";
  const editWaits = frame.editWaits === true;
  const length = durationMs === null ? "" : fileLine(null, durationMs / 1000);
  const chip = making ? primaryChip(VERSION_MAKING.chip) : <span className={`${CHIP} bg-emerald-50 text-emerald-700`}>{READY_FRAME.chip}</span>;
  return (
    <div className={BOX}>
      <div className="flex items-start gap-4">
        <div className={`${THUMB} bg-zinc-900 text-white`} aria-hidden="true">
          <Play className="h-6 w-6" />
          {length !== "" && <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] font-medium leading-4">{length}</span>}
        </div>
        <div className="min-w-0 flex-1">
          {fileHead(RECORDING_FRAME.head, chip, frame.kind === "versionMaking" ? makingLengthLine(durationMs, frame.keptMs) : length)}
          {versionBlock(frame, props)}
          <div className="mt-3 flex flex-wrap gap-2">
            {canEdit && onEditVideo !== undefined && editVideoButton(making || editWaits || props.busy || props.discarding, () => onEditVideo(assetId))}
            {making ? recordAgainWaiting() : recordAgain(props.link)}
            <Button type="button" size="sm" variant="ghost" disabled={props.busy || props.discarding} onClick={() => props.onRemoveVideo()}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{VIDEO_BUTTONS.remove}
            </Button>
          </div>
          {canEdit && onEditVideo !== undefined && editWaits && editWaitsLine()}
          {!props.lessonPublished && <p className={LINE}>{READY_FRAME.whenPublished}</p>}
        </div>
      </div>
      {keptNote(props.keeps === "ready" ? KEPT_FRAME.ready : null)}
      {props.captions}
    </div>
  );
}

/**
 * C-R17: Open the recorder off, in the launcher's card, with the mock's line (recorder.html:423). Off as U6 i's button
 * is: still focusable, so a screen reader reaches the line it points at. No handler and no link, so nothing opens.
 */
function offView(): ReactNode {
  return (
    <div className="space-y-3 rounded-xl border border-border bg-white p-4">
      <Button type="button" className="cursor-not-allowed opacity-50 hover:bg-primary active:scale-100" aria-disabled="true" aria-describedby={OFF_LINE_ID}>
        <Camera className="h-4 w-4" aria-hidden="true" />{RECORDING_FRAME.open}
      </Button>
      <p id={OFF_LINE_ID} className="text-xs text-zinc-500">{RECORDING_FRAME.off}</p>
    </div>
  );
}

/**
 * U6 j on the Record tab (C-R11): the draft the recorder needs couldn't be saved. Try again saves it again and opens
 * no tab, as the recorder that opened keeps reading and finds the lesson; it waits while a save is out. When the
 * course changed in another tab a retry would be refused again, so only Reload course is offered; it starts nothing,
 * so it stays on. No Choose another file: there is no file.
 */
function cardView({ stale }: Extract<RecordTabFrame, { readonly kind: "card" }>, props: RecordTabVideoProps): ReactNode {
  if (stale) {
    return alertCard("amber", [COURSE_CHANGED_CARD.title, RECORD_STALE_BODY], (
      <Button type="button" size="sm" onClick={() => props.onReload()}>{COURSE_CHANGED_CARD.reload}</Button>
    ));
  }
  return alertCard("red", [DRAFT_FAILED_CARD.title, DRAFT_FAILED_CARD.body], (
    <Button type="button" size="sm" disabled={props.busy} onClick={() => props.onRetryDraft()}>{DRAFT_FAILED_CARD.tryAgain}</Button>
  ));
}

/** The frame's view for the launcher's place, or null for the launcher frame, which RecordStudio then draws itself. */
export function recordTabVideo(props: RecordTabVideoProps): ReactNode {
  const { frame } = props;
  switch (frame.kind) {
    case "launcher":
      return null;
    case "off":
      return offView();
    case "card":
      return cardView(frame, props);
    case "take":
      return takeView(frame, props);
    case "processing":
      return processingView(frame, props);
    // With Remove chosen, the Upload tab's card stands in for the box until the save, headed "Recording" as the box is
    // (C-R10). No approved frame draws it on this tab, so it is that tab's card and words, unchanged.
    case "ready":
    case "versionMaking":
    case "versionFailed":
      return props.removing === null
        ? readyView(frame, props)
        : removingVideoCard({ fileName: RECORDING_FRAME.head, durationMs: frame.durationMs }, props.removing, props.onKeepVideo, props.busy || props.discarding);
  }
}
