"use client";

// The recorder's review panel with lecture video on (plan task 3.3a, decision 12): R1 after Stop, R2 while the take
// uploads from this tab, R3 once it is uploaded, and the cards for another upload, a newer video, the limit of 3 and
// any other end (C-R4). 3.3c adds R4 with Retry for a stopped upload, R2's Cancel upload with a refused cancel's red
// line (C-R14), and the card for a take over a cap (C-R15). It only draws: the frame comes from take-frame.ts, the
// words from take-words.ts and upload-words.ts, and every button calls back into VideoRecorder, which keeps
// video-recorder.tsx to its wiring. The look follows the approved recorder mock (requisor-lecture-video-1119b) in
// Tailwind, as today's review card does, with the brand as the primary colour. The parts are plain functions that call
// no hooks, so a test can call TakePanel itself and read every handler from the tree it returns.
import type { ReactNode } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, RotateCcw, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LessonFind, TakeFrame } from "@/lib/uploads/take-frame";
import {
  lessonLine, r4Line, uploadedTo, uploadingTo, DOT, TAKE_CONFLICT_CARD, TAKE_ENDED_CARD, TAKE_FRAME, TAKE_REPLACED_CARD, TAKE_SIGNED_OUT_LINES,
  TAKE_TRY_AGAIN,
} from "@/lib/uploads/take-words";
import { progressLine, uploadedPercent, STOPPED_FRAME, UPLOADING_FRAME } from "@/lib/uploads/upload-words";

/** The take as the panel shows it: its object URL and file name, for Download a copy, and its length and size line. */
export type TakeShown = { readonly url: string; readonly fileName: string; readonly line: string };

export type TakePanelProps = {
  readonly frame: TakeFrame;
  readonly take: TakeShown;
  /** Date.now() from the recorder's render, which each progress event repeats, so R2's time left needs no timer. */
  readonly now: number;
  /** A refused start's red line (C-R3), or null. */
  readonly refusal: string | null;
  /** A refused cancel's red line (C-R14), which only R2 shows, or null. */
  readonly cancelRefusal: string | null;
  /** A Cancel's DELETE is out, so R2's Cancel upload is off. */
  readonly discarding: boolean;
  /** Use this take for the lesson, and the limit card's Try again, which repeats it. */
  readonly onUse: () => void;
  /** R2's first card's Use this take: the take replaces the upload that waits. */
  readonly onUseInstead: (otherAssetId: string) => void;
  /** R2's first card's Keep the other one: back to R1 with the take (C-R6). */
  readonly onKeepOther: () => void;
  /** The ended card's Try again: a new upload, replacing the upload the latest read names, else the one that ended. */
  readonly onTryAgain: (assetId: string) => void;
  /** R4's Retry: the take's stopped upload carries on from what the server holds. */
  readonly onRetry: (assetId: string) => void;
  /** R2's Cancel upload: the take's upload is discarded. */
  readonly onCancelUpload: (assetId: string) => void;
  readonly onBack: () => void;
  readonly onRecordAgain: () => void;
  readonly onClose: () => void;
};

/** The note's id, which R1's off buttons point at; one panel or first screen shows at a time, so it is never repeated. */
const NO_LESSON_ID = "take-no-lesson";
const PUT = "rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-zinc-800";
const AMBER_NOTE = "rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900";
// Download a copy: a small link while the take may still be used (Decision 3), or an outline button where the frame draws one.
const LINK = "focus-ring rounded text-xs font-medium text-primary hover:underline";
const OUTLINE = "focus-ring inline-flex items-center justify-center gap-2 rounded-xl border border-border font-medium text-zinc-800 hover:border-primary/60 hover:bg-primary/10";
const OUTLINE_SIZE = { sm: "h-8 px-3 text-xs", md: "h-10 px-4 text-sm" } as const;

/** "Getting the lesson ready", read out as a status, with a spinner (recorder.html:373). */
function findingLine(): ReactNode {
  return (
    <p role="status" className="flex items-center gap-1.5 text-sm text-zinc-600">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{TAKE_FRAME.findingLesson}
    </p>
  );
}

/** The amber note when the lesson can't be found (recorder.html:401), with the id R1's off buttons point at. */
function noLessonNote(): ReactNode {
  return <p id={NO_LESSON_ID} role="status" className={AMBER_NOTE}>{TAKE_FRAME.noLesson}</p>;
}

/** The first screen's line under its heading with lecture video on: the lesson being found, the note once it can't be, or nothing once found (recorder.html:373, :430). */
export function firstScreenNote(find: LessonFind): ReactNode {
  if (find.kind === "finding") return findingLine();
  return find.kind === "missing" ? noLessonNote() : null;
}

/** Download a copy of the take itself. */
function downloadCopy(take: TakeShown, look: "link" | keyof typeof OUTLINE_SIZE): ReactNode {
  return (
    <a href={take.url} download={take.fileName} className={look === "link" ? LINK : `${OUTLINE} ${OUTLINE_SIZE[look]}`}>{TAKE_FRAME.downloadCopy}</a>
  );
}

/** Every frame's head: "Your recording", its length and its size, as today's review card writes it. */
function head(take: TakeShown): ReactNode {
  return <p className="text-sm font-semibold">{TAKE_FRAME.yourRecording}<span className="font-normal text-zinc-500">{DOT}{take.line}</span></p>;
}

/** The take, which R1 and R2 show. */
function video(take: TakeShown): ReactNode {
  return <video src={take.url} controls preload="metadata" className="aspect-video w-full rounded-xl bg-black" />;
}

/** An amber role=alert card, as the Upload tab draws its cards: its first line in bold, then the others. */
function alertCard([title, ...rest]: readonly string[]): ReactNode {
  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">{title}</p>
          {rest.map((line) => <p key={line}>{line}</p>)}
        </div>
      </div>
    </div>
  );
}

/** A refused start's or cancel's red line (C-R3, C-R14), read out as an alert; nothing for none. */
function refusalLine(refusal: string | null): ReactNode {
  return refusal === null ? null : <p role="alert" className="mt-2 text-sm text-red-700">{refusal}</p>;
}

/**
 * Use this take for the lesson: on once the lesson is found, and off and spinning while busy, with no words of its own
 * (C-R7). While the lesson is being found, or once it can't be, it is off yet focusable, with no handler (C-R1), and
 * points at the note when there is one.
 */
function useButton(find: LessonFind, busy: boolean, onUse: () => void): ReactNode {
  if (find.kind !== "found") {
    return (
      <Button
        type="button" className="cursor-not-allowed opacity-50 hover:bg-primary active:scale-100" aria-disabled="true"
        aria-describedby={find.kind === "missing" ? NO_LESSON_ID : undefined}
      >
        <Upload className="h-4 w-4" aria-hidden="true" />{TAKE_FRAME.use}
      </Button>
    );
  }
  return (
    <Button type="button" disabled={busy} onClick={onUse}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}{TAKE_FRAME.use}
    </Button>
  );
}

/** R1, with the lesson's line once found, the note above the button once it can't be found, and the find's line under it while it is being found. */
function chooseView({ find, busy }: Extract<TakeFrame, { readonly kind: "choose" }>, props: TakePanelProps): ReactNode {
  const { take } = props;
  return (
    <>
      {video(take)}
      <div className={PUT}>
        <p className="font-semibold">{TAKE_FRAME.putInLesson}</p>
        {find.kind === "found" && <p className="mt-1 text-sm text-zinc-600">{lessonLine(find.status.lesson.title, find.status.lesson.courseTitle)}</p>}
        {find.kind === "missing" && <div className="mt-2">{noLessonNote()}</div>}
        <div className="mt-3 flex flex-wrap gap-2">{useButton(find, busy, props.onUse)}</div>
        {refusalLine(props.refusal)}
        {find.kind === "finding" && <div className="mt-2">{findingLine()}</div>}
        {find.kind === "found" && <p className="mt-2 text-xs text-zinc-600">{TAKE_FRAME.uploadsFromTab}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={props.onBack}><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />{TAKE_FRAME.back}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={props.onRecordAgain}><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />{TAKE_FRAME.recordAgain}</Button>
        </div>
        {downloadCopy(take, find.kind === "missing" ? "sm" : "link")}
      </div>
      {find.kind !== "missing" && <p className="text-xs text-zinc-500">{TAKE_FRAME.onlyHere}</p>}
    </>
  );
}

/**
 * R2: the take uploading, with U2's bar, its progress line and Cancel upload, off while a Cancel's DELETE is out, a
 * refused cancel's red line under them (C-R14), and the keep-open note.
 */
function uploadingView({ upload, title }: Extract<TakeFrame, { readonly kind: "uploading" }>, props: TakePanelProps): ReactNode {
  const percent = uploadedPercent(upload);
  return (
    <>
      {video(props.take)}
      <div className={PUT}>
        <p className="font-semibold">{uploadingTo(title)}</p>
        <div
          role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={UPLOADING_FRAME.progressLabel}
          className="mt-3 h-2 overflow-hidden rounded-full bg-white"
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-zinc-600">{progressLine(upload, props.now)}</p>
          <Button type="button" size="sm" variant="outline" disabled={props.discarding} onClick={() => props.onCancelUpload(upload.assetId)}>
            {UPLOADING_FRAME.cancel}
          </Button>
        </div>
        {refusalLine(props.cancelRefusal)}
      </div>
      <p role="status" className={AMBER_NOTE}>{TAKE_FRAME.keepOpen}</p>
      <p>{downloadCopy(props.take, "link")}</p>
    </>
  );
}

/** R3: the take uploaded, in today's green box, with Close this tab and Back to the lesson, which both close the tab. */
function uploadedView({ title }: Extract<TakeFrame, { readonly kind: "uploaded" }>, props: TakePanelProps): ReactNode {
  return (
    <>
      <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold">{uploadedTo(title)}</p>
            <p>{TAKE_FRAME.preparing}</p>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={props.onClose}>{TAKE_FRAME.closeTab}</Button>
        <Button type="button" variant="outline" onClick={props.onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{TAKE_FRAME.back}</Button>
      </div>
      <p className="text-xs text-zinc-500">{TAKE_FRAME.closeYourself}</p>
    </>
  );
}

/** Try again on the limit's card and the ended card, or R4's Retry, off and spinning while its press is out. */
function tryAgainButton(busy: boolean, onClick: () => void, label: string): ReactNode {
  return (
    <Button type="button" disabled={busy} onClick={onClick}>
      {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{label}
    </Button>
  );
}

/**
 * R4 (recorder.html:662-679): the take's upload stopped, in an amber card with the connection's or the server's line
 * (C-R13) and R4's line, or the take's own two lines for a sign-out (C-R12, Y26), which put Download a copy first.
 * Retry carries it on, off and spinning while its fallback press is out (C-R16), and a refused start's red line shows
 * under the buttons, as the frame stays R4.
 */
function stoppedView({ assetId, why, server, percent, busy }: Extract<TakeFrame, { readonly kind: "stopped" }>, props: TakePanelProps): ReactNode {
  const lines = why === "signed_out" ? TAKE_SIGNED_OUT_LINES : [server ? STOPPED_FRAME.server : STOPPED_FRAME.connection, r4Line(percent)];
  return (
    <>
      {alertCard(lines)}
      <div className="flex flex-wrap gap-2">{tryAgainButton(busy, () => props.onRetry(assetId), STOPPED_FRAME.retry)}{downloadCopy(props.take, "md")}</div>
      {refusalLine(props.refusal)}
    </>
  );
}

/** R2's three cards, the cap's card (C-R15) and the ended card (C-R4), each with Download a copy. */
function cardView(frame: Extract<TakeFrame, { readonly kind: "conflict" | "too_many" | "over_cap" | "replaced" | "ended" }>, props: TakePanelProps): ReactNode {
  const { take } = props;
  switch (frame.kind) {
    case "conflict":
      return (
        <>
          {alertCard([TAKE_CONFLICT_CARD.title, TAKE_CONFLICT_CARD.question])}
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => props.onUseInstead(frame.otherAssetId)}>{TAKE_CONFLICT_CARD.use}</Button>
            <Button type="button" variant="outline" onClick={props.onKeepOther}>{TAKE_CONFLICT_CARD.keep}</Button>
          </div>
          <p>{downloadCopy(take, "link")}</p>
        </>
      );
    case "replaced":
      return (
        <>
          {alertCard([TAKE_REPLACED_CARD.title])}
          <div className="flex flex-wrap gap-2">{downloadCopy(take, "md")}</div>
        </>
      );
    case "too_many":
      // U6 f's lines without its draft line: the recorder can't tell whether the lesson tab made the draft (C-R5).
      return (
        <>
          {alertCard(frame.lines)}
          <div className="flex flex-wrap gap-2">{tryAgainButton(false, props.onUse, TAKE_TRY_AGAIN)}{downloadCopy(take, "md")}</div>
        </>
      );
    case "over_cap":
      // U6 b's or U6 c's lines: nothing started, and the take can't go as it is, so Download a copy is all the card offers.
      return (
        <>
          {alertCard(frame.lines)}
          <div className="flex flex-wrap gap-2">{downloadCopy(take, "md")}</div>
        </>
      );
    case "ended":
      // A failed Try again leaves this card up, so its red line shows here.
      return (
        <>
          {alertCard([TAKE_ENDED_CARD.title, TAKE_ENDED_CARD.body])}
          <div className="flex flex-wrap gap-2">{tryAgainButton(frame.busy, () => props.onTryAgain(frame.assetId), TAKE_TRY_AGAIN)}{downloadCopy(take, "md")}</div>
          {refusalLine(props.refusal)}
        </>
      );
  }
}

/** The frame's view under the head. */
function frameView(frame: TakeFrame, props: TakePanelProps): ReactNode {
  if (frame.kind === "choose") return chooseView(frame, props);
  if (frame.kind === "uploading") return uploadingView(frame, props);
  if (frame.kind === "uploaded") return uploadedView(frame, props);
  if (frame.kind === "stopped") return stoppedView(frame, props);
  return cardView(frame, props);
}

/** The panel, in today's review card. */
export function TakePanel(props: TakePanelProps) {
  return (
    <div className="flex flex-1 items-center justify-center overflow-y-auto p-4">
      <div className="w-full max-w-3xl space-y-3 rounded-2xl bg-white p-6 text-zinc-900 shadow-xl">
        {head(props.take)}
        {frameView(props.frame, props)}
      </div>
    </div>
  );
}
