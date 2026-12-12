// What frame E2 reads for an edit (plan task E2c): the timeline's pieces in percent of the original,
// its tags, ruler and label, the length line, the trim's two ends, the mark buttons, the cut list and
// which of the save bar's buttons are on, with the bar's line (the save mock of 11 Dec, S1 and S2).
// Since its S3 the trim's ends are drawn as handles on the timeline and typed times with nudges, not
// as two sliders: each end carries its handle's place and bounds, and whether each of its nudges
// moves it. Fixed words are the view's own, from editor-words.ts; this module holds none. It is the
// lesson's frame only: what a take's rows read is still to be drawn (decision 10). The recorder's
// trim (board row TK, take-trim-frame.ts) draws its timeline with the pieces exported here, the
// scale, a piece, the trim's two ends and the ruler, so a take's trim reads as the lesson's does.
// Places are whole hundredths of a percent, so every number of the approved frames comes out
// exactly, with no floating sum to drift (decision 13).
import { editBody, sameKept, wholeBody } from "@/lib/media/edit-request";
import { canCut, cutHeldAtLimit, cutHeldTooShort, keptOf, openEdit, type Edit } from "@/lib/video/edit-cuts";
import {
  cutLinkLabel, cutName, cutRowText, EDITOR_WORDS, editorClock, lengthLine, markLabel, PAUSE_WORDS, summaryLine, timelineLabel,
} from "@/lib/video/editor-words";
import { canNudgeTrim, trimAt, trimBounds, type TrimSide } from "@/lib/video/trim-input";
import type { Span } from "@/lib/video/video-editing";

export type TimelinePiece = { readonly kind: "kept" | "cut" | "selected"; readonly left: number; readonly width: number };
export type TimelineTag = { readonly text: string; readonly left: number; readonly selected: boolean };
export type RulerTick = { readonly text: string; readonly left: number };
/** One end of the trim, as its handle and its row draw it (the save mock's S3). */
export type TrimPoint = {
  /** Where it stands, in seconds of the original. */
  readonly value: number;
  /** The earliest it can go with the other end where it stands (trimBounds): its handle's aria-valuemin. */
  readonly min: number;
  /** The latest it can go with the other end where it stands (trimBounds): its handle's aria-valuemax. */
  readonly max: number;
  /** Its handle's left, in percent, on the scale the timeline's pieces use, so a handle meets its kept piece's edge. */
  readonly left: number;
  /** Its -0.1 s nudge moves it (canNudgeTrim): off at the video's start, or half a second after the start for the end. */
  readonly earlier: boolean;
  /** Its +0.1 s nudge moves it: off at the video's end, or half a second before the end for the start. */
  readonly later: boolean;
};
/** The trim: the original's length, which the handles' places and a drag read, and its two ends. */
export type TrimFrame = { readonly max: number; readonly start: TrimPoint; readonly end: TrimPoint };
export type CutRow = {
  /** The cut's id, for bringBack or undoCut. */
  readonly id: number;
  /** "Cut 1, DOT, 3:12 to 4:05, DOT, 53 s": without the word "new", which the view adds after DOT for a new cut. */
  readonly text: string;
  readonly isNew: boolean;
  readonly link: "bringBack" | "undo";
  readonly linkText: string;
  readonly linkLabel: string;
};
export type EditorFrame = {
  /** Kept and cut pieces by their left edge, a kept one first where two share it; then the marked part. Percent of the original. */
  readonly pieces: readonly TimelinePiece[];
  /** The playhead's left, in percent. */
  readonly playhead: number;
  readonly tags: readonly TimelineTag[];
  readonly ruler: readonly RulerTick[];
  /** The timeline's text alternative (editor.html:415). */
  readonly label: string;
  readonly lengthLine: string;
  /** The trim's two ends, each within its own bounds, from 0 to max at most, in seconds. */
  readonly trim: TrimFrame;
  readonly markStart: string;
  readonly markEnd: string;
  readonly canCut: boolean;
  /** Cut this part is off only because the cut would take the parts past the 100-part limit, so the line under it says why (O6). */
  readonly cutAtLimit: boolean;
  /** Cut this part is off only because the marks stand less than half a second apart, or the end before the start, so the line under it says why (the save mock's S5). */
  readonly cutTooShort: boolean;
  readonly rows: readonly CutRow[];
  readonly keepsAnything: boolean;
  /**
   * The box is ticked and no pauses are found yet, so Save new version waits for them (O1), only
   * when it would be on otherwise: unticking turns it on then, as its line says (review S1 of PTd-w).
   * A reopened version reading for a new level keeps its stored list meanwhile, so nothing waits then.
   */
  readonly makeHeld: boolean;
  /** Save new version is on. Off while makeHeld, whatever the kept parts. */
  readonly canMake: boolean;
  readonly canGoBack: boolean;
  /**
   * The save bar's line while no call is out (the save mock's S1 and S2): while Save waits for the
   * pauses, the Pauses group's line for that (O1); while it is on, what it makes (summaryLine); while
   * it is off, why: an edit that keeps nothing says so (S1's notes), any other what turns Save on.
   */
  readonly saveLine: string;
};

// The ruler's steps in seconds (decision 14): the first that leaves at most MAX_TICKS marks inside
// the video, or the last for a video of over ten hours.
const RULER_STEPS: readonly number[] = [1, 2, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200];
const LAST_STEP = 7200;
const MAX_TICKS = 4;
const WHOLE = 10_000;

/** A time in whole hundredths of a percent of the video. */
export type Scale = (seconds: number) => number;

/** The scale of a video of the duration, in seconds: a time's place, held to the video; 0 for a video of no length. */
export const scaleOf = (duration: number): Scale => (seconds) =>
  (duration > 0 ? Math.min(WHOLE, Math.max(0, Math.round((seconds * WHOLE) / duration))) : 0);

/** A part of the video as a piece of the timeline, its left and its width in percent on the scale. */
export const pieceOf = (scale: Scale, kind: TimelinePiece["kind"], { start, end }: Span): TimelinePiece =>
  ({ kind, left: scale(start) / 100, width: scale(end - start) / 100 });

// A tag sits at the middle of its piece, rounded in hundredths, as the frames place theirs.
const tagOf = (scale: Scale, text: string, { start, end }: Span, selected: boolean): TimelineTag =>
  ({ text, left: Math.round(scale(start) + scale(end - start) / 2) / 100, selected });

// The marked part when both marks are set and the end is after the start; one mark alone draws nothing.
function selectionOf(edit: Edit): Span | null {
  const { startMark, endMark } = edit;
  return startMark !== null && endMark !== null && endMark > startMark ? { start: startMark, end: endMark } : null;
}

// Each cut held to the trim with its place, counted from 1, or null when the trim has swallowed it:
// it keeps its row and its number, and moving the trim back shows it again (decision 8).
function drawnCuts(edit: Edit): ReadonlyArray<{ readonly place: number; readonly part: Span } | null> {
  return edit.cuts.map((cut, index) => {
    const part = { start: Math.max(cut.start, edit.trimStart), end: Math.min(cut.end, edit.trimEnd) };
    return part.end > part.start ? { place: index + 1, part } : null;
  });
}

function timelineOf(edit: Edit, kept: readonly Span[], scale: Scale): Pick<EditorFrame, "pieces" | "tags"> {
  const drawn = drawnCuts(edit).filter((cut): cut is { readonly place: number; readonly part: Span } => cut !== null);
  const selection = selectionOf(edit);
  // A stable sort with the kept pieces listed first keeps a kept piece ahead of a cut at the same left.
  const pieces = [...kept.map((part) => pieceOf(scale, "kept", part)), ...drawn.map(({ part }) => pieceOf(scale, "cut", part))]
    .sort((one, other) => one.left - other.left);
  const tags = drawn.map(({ place, part }) => tagOf(scale, cutName(place), part, false));
  return selection === null
    ? { pieces, tags }
    : { pieces: [...pieces, pieceOf(scale, "selected", selection)], tags: [...tags, tagOf(scale, EDITOR_WORDS.selected, selection, true)] };
}

// One end of the trim: its bounds, its place on the timeline's scale, and its nudges as canNudgeTrim reads them, the
// 100-part limit included, so the rule is trim-input.ts's and edit-cuts.ts's alone.
function trimPointOf(edit: Edit, side: TrimSide, scale: Scale): TrimPoint {
  const value = trimAt(edit, side);
  return {
    value, ...trimBounds(edit, side), left: scale(value) / 100, earlier: canNudgeTrim(edit, side, -0.1), later: canNudgeTrim(edit, side, 0.1),
  };
}

/** The trim as its handles and typed times read it: the video's length, and each end on the scale. */
export function trimFrameOf(edit: Edit, scale: Scale): TrimFrame {
  return { max: edit.duration, start: trimPointOf(edit, "start", scale), end: trimPointOf(edit, "end", scale) };
}

/** The ruler under the timeline (decision 14): 0:00, at most MAX_TICKS marks a whole step apart, and the video's length. */
export function rulerOf(duration: number, scale: Scale): readonly RulerTick[] {
  const step = RULER_STEPS.find((each) => Math.ceil(duration / each) - 1 <= MAX_TICKS) ?? LAST_STEP;
  const ticks: RulerTick[] = [];
  // A mark closer to the end than half a step is dropped, so it never sits under the end's own label.
  for (let tick = step; tick <= duration - step / 2; tick += step) ticks.push({ text: editorClock(tick), left: scale(tick) / 100 });
  return [{ text: editorClock(0), left: 0 }, ...ticks, { text: editorClock(duration), left: 100 }];
}

function rowsOf(edit: Edit): readonly CutRow[] {
  return edit.cuts.map(({ id, start, end, earlier }, index) => {
    const link = earlier ? "bringBack" : "undo";
    return {
      id, text: cutRowText(index + 1, start, end), isNew: !earlier, link,
      linkText: earlier ? EDITOR_WORDS.bringBack : EDITOR_WORDS.undo, linkLabel: cutLinkLabel(link, index + 1),
    };
  });
}

// Decision 7. Save new version is on when something is kept and the body differs from the one
// the live version's own edit would send; both come from the same code, so opening and closing
// never reads as a change. With the box ticked and nothing found, a Save that would be on waits for
// the pauses instead (O1); one that would be off stays off with no wait, since unticking would not
// turn it on. Go back to the original is on when the live version's body differs from the whole
// original's, so it is off for a video never edited and again after a Go back.
function buttonsOf(edit: Edit, kept: readonly Span[]): Pick<EditorFrame, "makeHeld" | "canMake" | "canGoBack"> {
  const { originalMs, capSeconds } = edit;
  const mine = editBody(kept, originalMs, capSeconds);
  const lives = editBody(keptOf(openEdit({ originalMs, kept: edit.live }, capSeconds)), originalMs, capSeconds);
  const whole = wholeBody(originalMs, capSeconds);
  const changed = mine !== null && (lives === null || !sameKept(mine.kept, lives.kept));
  const makeHeld = changed && edit.pauses.on && edit.pauses.found === null;
  return {
    makeHeld,
    canMake: changed && !makeHeld,
    canGoBack: lives !== null && whole !== null && !sameKept(lives.kept, whole.kept),
  };
}

// The save bar's line (the save mock's S1, S2 and S1's notes), from the numbers the length line reads, so the two
// never disagree.
function saveLineOf(edit: Edit, keptSeconds: number, pauses: number, keeps: boolean, { makeHeld, canMake }: Pick<EditorFrame, "makeHeld" | "canMake">): string {
  if (makeHeld) return PAUSE_WORDS.makeHeld;
  if (canMake) return summaryLine(edit.trimStart, edit.trimEnd, pauses, edit.cuts.length, keptSeconds);
  return keeps ? EDITOR_WORDS.saveWhy : EDITOR_WORDS.keepsNothing;
}

/** What frame E2 shows for the edit, with the pauses taken out and the playhead at position, in seconds. */
export function editorFrame(edit: Edit, pauses: readonly Span[], position: number): EditorFrame {
  const { duration, cuts } = edit;
  const scale = scaleOf(duration);
  const kept = keptOf(edit, pauses);
  // The parts are whole milliseconds, so they are summed in those: a sum in seconds can fall just
  // under a half and round a second short (decision 12).
  const keptSeconds = kept.reduce((sum, { start, end }) => sum + Math.round(end * 1000) - Math.round(start * 1000), 0) / 1000;
  const at = Number.isFinite(position) ? Math.min(duration, Math.max(0, position)) : 0;
  const label = timelineLabel({
    source: "lesson", originalSeconds: duration, cuts: cuts.map(({ start, end }, index) => ({ place: index + 1, start, end })),
    selection: selectionOf(edit), playhead: at, keptSeconds,
  });
  const keepsAnything = kept.length > 0;
  const buttons = buttonsOf(edit, kept);
  return {
    ...timelineOf(edit, kept, scale),
    playhead: scale(at) / 100,
    ruler: rulerOf(duration, scale),
    label,
    lengthLine: lengthLine("lesson", keptSeconds, duration, pauses.length, cuts.length),
    trim: trimFrameOf(edit, scale),
    markStart: markLabel("start", edit.startMark),
    markEnd: markLabel("end", edit.endMark),
    canCut: canCut(edit),
    cutAtLimit: cutHeldAtLimit(edit),
    cutTooShort: cutHeldTooShort(edit),
    rows: rowsOf(edit),
    keepsAnything,
    ...buttons,
    saveLine: saveLineOf(edit, keptSeconds, pauses.length, keepsAnything, buttons),
  };
}
