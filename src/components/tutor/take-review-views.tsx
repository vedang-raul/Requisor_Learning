// R1's take and its trim (board row TK; the trim mock of 11 Dec, Open Design project requisor-feedback-1211,
// recorder-trim.html, R1 and R2; the owner took every default that day): the take's video, the timeline under it and
// the ruler on the left; the Trim before upload box, then the put box TakePanel hands in, on the right, in a column as
// wide as the editor's (380 px), so the trim lays out as the editor's does. One column under 900 px (the design's
// section 5, item 5 a): the take and its timeline, the trim box, then the put box. The trim's controls are the
// editor's (trim-controls.tsx); the recorder adds only Reset and reuses the editor's Play the edit. Plain functions with
// no hook, as the editor's views are, so a test reads every handler from the tree they return: take-review.tsx is the
// shell. Every word is take-words.ts's or editor-words.ts's.
import type { ReactElement, ReactNode, RefObject } from "react";
import { Play } from "lucide-react";
import { trimGroupOf, trimTimelineOf, type TrimControlsProps, type TrimDraft, type TrimHandlers } from "@/components/tutor/trim-controls";
import { Button } from "@/components/ui/button";
import { TAKE_TRIM } from "@/lib/uploads/take-words";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import type { TakeTrimFrame } from "@/lib/video/take-trim-frame";

export type TakeReviewViewProps = {
  /** The take's object URL, which its video plays. */
  readonly url: string;
  /** The shell's ref on the take's video, which the poll, Play the edit and the trim's handlers read. */
  readonly video: RefObject<HTMLVideoElement>;
  /** The trim as takeTrimFrame reads it, with the playhead where the take stands. */
  readonly frame: TakeTrimFrame;
  /** The text being typed in one of the time boxes, which the shell holds; null while none is. */
  readonly draft: TrimDraft | null;
  /** The trim waits: a press is out, or the lesson can't be found (D16). */
  readonly waiting: boolean;
  /** Play the edit is playing. */
  readonly playing: boolean;
  /** "Put it in your lesson", as TakePanel draws it. */
  readonly put: ReactNode;
  /** The take's length is read: the shell makes a take of unknown length seekable. */
  readonly onMetadata: () => void;
  /** The trim's handles, typed times, nudges and Set ... here, and a click on the timeline. */
  readonly onTrim: TrimHandlers;
  readonly onPlayEdit: () => void;
  readonly onReset: () => void;
};

// The mock's rv-grid: the take beside the editor's 380 px column from 900 px, one column under it.
const GRID = "grid items-start gap-4 min-[900px]:grid-cols-[minmax(0,1fr)_380px]";
// The track: the editor's (lesson-video-editor-views.tsx), 28 px of zinc-200, with the take's one kept part on it.
const TRACK = "relative h-7 overflow-hidden rounded-lg border border-border bg-zinc-200";
const KEPT = "absolute inset-y-0 bg-primary/70";
// The mock's box tbox: the wizard's white box, 14 px by 16 px.
const BOX = "rounded-xl border border-border bg-white px-4 py-3.5";
// Play the edit, the mock's btn-sm btn-dark: the editor's dark button at the small size. Off by aria-disabled, as the
// trim's nudges are (the review of 11 Dec), so the press that turns it off keeps its focus; disabled dims it too while
// the fieldset waits.
const PLAY = "focus-ring inline-flex h-8 items-center gap-2 rounded-lg bg-zinc-900 px-3 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
// Reset, the mock's btn-sm btn-ghost, which the app's ghost Button draws; off by aria-disabled too, with no hover.
const RESET = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-zinc-700";
// A held line's row, in tabular digits for both of its cells (heldLine), and its two cells, one over the other: the
// room, invisible and hidden from screen readers; and the line.
const HELD_ROW = "grid tabular-nums";
const ROOM = "invisible col-start-1 row-start-1";
const OVER_ROOM = "col-start-1 row-start-1";

/**
 * A line whose room is held before it shows, so its first showing moves nothing on the page (D9). The room and the
 * line share one grid cell, as tall as the taller of the two. The room is the widest line the place can show: the
 * same words, its times in their longest shape. The row sets both cells in the same tabular digits, all one width, so
 * the line's words are never wider than the room's and wherever the line wraps the room wraps no later: the cell keeps
 * the room's height at every window width and text size, with the line or without it. The digits are the row's, not
 * the room's alone: in Inter, tabular figures change more than the digits, and a room set in them over a plain line
 * wrapped later than the line at some phone widths (TKFIX-5, Chrome and Edge, 15 Dec). The room neither shows
 * (invisible) nor reads (aria-hidden); the line reads as a plain line. Holding only its room, the row is hidden from
 * screen readers too, so the accessibility tree gets no empty paragraph.
 */
export function heldLine(className: string, room: string, line: string | null): ReactElement {
  return (
    <p aria-hidden={line === null ? "true" : undefined} className={`${HELD_ROW} ${className}`}>
      <span aria-hidden="true" className={ROOM}>{room}</span>
      {line === null ? null : <span className={OVER_ROOM}>{line}</span>}
    </p>
  );
}

// The first tick starts at its place and the last ends there, so neither runs past the timeline, as the editor's views
// place theirs (lesson-video-editor-views.tsx).
const tickClass = (index: number, count: number): string =>
  index === 0 ? "absolute top-0" : index === count - 1 ? "absolute top-0 -translate-x-full" : "absolute top-0 -translate-x-1/2";

// The trim's controls from the frame and the shell. They wait while a press is out or the lesson can't be found.
const controlsOf = (props: TakeReviewViewProps): TrimControlsProps =>
  ({ trim: props.frame.trim, playhead: props.frame.playhead, draft: props.draft, waiting: props.waiting, on: props.onTrim });

// The track (the mock's tbar): its text alternative in a take's words, and the kept part, none when the trim keeps
// nothing within the cap.
function trackOf({ label, kept }: TakeTrimFrame): ReactElement {
  return (
    <div role="img" aria-label={label} className={TRACK}>
      {kept === null ? null : <span className={KEPT} style={{ left: `${kept.left}%`, width: `${kept.width}%` }} />}
    </div>
  );
}

// The ruler under the timeline (the mock's ruler at), which the track's label reads out, so hidden from screen readers.
const rulerOf = ({ ruler }: TakeTrimFrame): ReactElement => (
  <div aria-hidden="true" className="relative h-3.5 text-[11px] text-zinc-600">
    {ruler.map((tick, index) => <span key={index} className={tickClass(index, ruler.length)} style={{ left: `${tick.left}%` }}>{tick.text}</span>)}
  </div>
);

// The left column: the take, then the timeline and the ruler, inset 7 px so the end handles stay inside the column. No
// gap of its own: the mock's tbar margins override its stack-sm, 6 px above and below the track, which the timeline's
// box keeps for the handles, so they stand up to the take's bottom edge as the mock draws them.
function takeOf(props: TakeReviewViewProps): ReactElement {
  return (
    <div>
      <video ref={props.video} src={props.url} controls preload="metadata" onLoadedMetadata={props.onMetadata} className="aspect-video w-full rounded-xl bg-black" />
      <div className="mx-[7px]">
        {trimTimelineOf(controlsOf(props), trackOf(props.frame))}
        {rulerOf(props.frame)}
      </div>
    </div>
  );
}

// Play the edit and Reset (the mock's row mt-12), then the length line (t-xs c-500 mt-8), whose words show once
// something is trimmed. Play the edit is off while it plays, as the editor's is, and when the trim keeps nothing; Reset
// until something is trimmed. Off, neither has a handler. The length line's row is always drawn, holding the room of
// the take's widest length line (heldLine), so the first trim changes only its text: a time typed and committed by the
// blur of the click on Use this take, below this box, would otherwise move that button down between the mousedown and
// the mouseup, and the click would press nothing (D9). The room, not one line's height, since under Larger text at
// phone widths the line can need two (TK-L7).
function afterRowsOf({ frame, playing, onPlayEdit, onReset }: TakeReviewViewProps): ReactElement {
  const playOff = playing || frame.keptSpans.length === 0;
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" aria-disabled={playOff ? true : undefined} onClick={playOff ? undefined : onPlayEdit} className={PLAY}>
          <Play className="h-3.5 w-3.5" aria-hidden="true" />{EDITOR_WORDS.playEdit}
        </button>
        <Button
          type="button" size="sm" variant="ghost" aria-disabled={frame.canReset ? undefined : true} onClick={frame.canReset ? onReset : undefined}
          className={RESET}
        >
          {TAKE_TRIM.reset}
        </Button>
      </div>
      {heldLine("mt-2 text-xs text-zinc-500", frame.lengthRoom, frame.lengthLine)}
    </>
  );
}

/** R1 with the take's trim (recorder-trim.html R1 and R2): the take and its timeline beside the Trim before upload box and the put box. */
export function takeReviewView(props: TakeReviewViewProps): ReactElement {
  return (
    <div className={GRID}>
      {takeOf(props)}
      <div className="space-y-3">
        <div className={BOX}>{trimGroupOf(controlsOf(props), { legend: TAKE_TRIM.legend, after: afterRowsOf(props) })}</div>
        {props.put}
      </div>
    </div>
  );
}
