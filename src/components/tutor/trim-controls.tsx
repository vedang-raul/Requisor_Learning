// The trim's controls (the save mock of 11 Dec, Open Design project requisor-feedback-1211, editor-save.html, frame
// S3, "A better trim"; the owner took every default that day): a handle over the timeline for each end, which drags
// and takes the arrow keys, and the Trim group's typed times, each with a nudge of a tenth either way and Set start
// here or Set end here. They replace the two sliders. Plain functions with no hook, as the editor's views are, so a
// test reads every handler from the tree they return: the text being typed is the shell's (the draft), and whether a
// handle is being dragged is the browser's own pointer capture, with the grab's offset and place kept beside it. Every
// word is editor-words.ts's, and every rule trim-input.ts's, through the shell's handlers. In a file of their own, so
// the recorder's trim (board row TK) can draw them too.
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactElement, ReactNode } from "react";
import type { TrimFrame, TrimPoint } from "@/lib/video/editor-frame";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import { formatTenths, handleMove, pointerTime, type HandleKey, type TimelineBox, type TrimSide, type TrimStep } from "@/lib/video/trim-input";

/** The text being typed in one of the time boxes. The shell holds it, so the views keep no state. */
export type TrimDraft = { readonly side: TrimSide; readonly text: string };

/** What the trim's controls call. The shell holds every move to the video, and the start half a second before the end. */
export type TrimHandlers = {
  /** A dragged handle: its end to a time on the timeline, in seconds. */
  readonly move: (side: TrimSide, seconds: number) => void;
  /** A key a handle takes (handleMove): an arrow, Home or End. */
  readonly key: (side: TrimSide, key: HandleKey) => void;
  /** A nudge: a tenth of a second either way. */
  readonly nudge: (side: TrimSide, step: TrimStep) => void;
  /** A typed time, committed by Enter. The shell drops the draft, whatever the time. */
  readonly type: (side: TrimSide, text: string) => void;
  /**
   * A typed time, committed by leaving the box: as type, but the video stays where it stands, since the click that
   * leaves a box may be Set ... here or a mark, which reads where the video stands (the review of 11 Dec).
   */
  readonly leave: (side: TrimSide, text: string) => void;
  /** Set start here or Set end here: where the video stands. */
  readonly here: (side: TrimSide) => void;
  /** The box's text as it is typed, or null to drop it (Escape). */
  readonly draft: (draft: TrimDraft | null) => void;
  /** A click on the timeline away from the handles: the video moves there, and the trim stays. */
  readonly seek: (seconds: number) => void;
};

export type TrimControlsProps = {
  /** The trim as the frame reads it: the video's length, and each end with its handle's place and its nudges. */
  readonly trim: TrimFrame;
  /** The playhead's left, in percent. */
  readonly playhead: number;
  readonly draft: TrimDraft | null;
  /** A version call is out: the trim waits, as the sliders did, so no change made meanwhile is dropped unseen. */
  readonly waiting: boolean;
  readonly on: TrimHandlers;
};

const SIDES: readonly TrimSide[] = ["start", "end"];
// Each end's words: its row's label, which is its handle's name too, its nudges' names and its Set ... here.
const SIDE_WORDS = Object.freeze({
  start: { name: EDITOR_WORDS.startAt, earlier: EDITOR_WORDS.startEarlier, later: EDITOR_WORDS.startLater, here: EDITOR_WORDS.setStartHere },
  end: { name: EDITOR_WORDS.endAt, earlier: EDITOR_WORDS.endEarlier, later: EDITOR_WORDS.endLater, here: EDITOR_WORDS.setEndHere },
});
// The ids that tie each row's label to its box. One editor is open at a time, so each is the page's only one.
const BOX_IDS = Object.freeze({ start: "trim-start-at", end: "trim-end-at" });

// The timeline's box (the mock's tl-wrap): the track with 6 px above and below it, where the handles and the
// playhead's knob stand, and which a click moves the video along.
const WRAP = "relative cursor-pointer select-none py-1.5";
// The playhead over the track, its knob above it (the mock's tl-play), never in a click's way.
const PLAYHEAD = "pointer-events-none absolute bottom-0 top-0.5 -ml-px w-0.5 bg-zinc-900 before:absolute before:-left-1 before:-top-0.5 before:h-2.5 before:w-2.5 before:rounded-full before:bg-zinc-900";
// A handle: 24 px wide over the box's 40 px, the WCAG 2.5.8 target, with the app's focus ring and no page pan under a
// finger; dimmed while it waits.
const HANDLE = "focus-ring absolute inset-y-0 -ml-3 w-6 cursor-ew-resize touch-none rounded-md aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
// The one with the keyboard's focus is drawn over the other (the review of 11 Dec) where it can move away from it: the
// start earlier, the end later. One that can't stays where ON_TOP and the page's order put it: a start at 0 with the
// end held half a second after it stays under that end, which can (the verify of 11 Dec).
const LIFT = "focus-visible:z-[2]";
// The end's handle comes later in the page, so it is drawn over the start's and takes any press where the two overlap.
// Past the timeline's middle (HALF_WAY, in percent) the start's is drawn over it: two handles together there may be a
// start held half a second before an end at the video's end, which can move neither way, and the start on top can
// always move away (the review of 11 Dec). Before the middle the end on top can.
const ON_TOP = "z-[1]";
const HALF_WAY = 50;
// The mock's tl-handle, drawn in the middle of the hit area: 14 px of the brand colour, a white edge and two grip lines.
const BAR = "absolute inset-y-0 left-[5px] w-3.5 rounded-md border-2 border-white bg-primary shadow-[0_0_0_1px_rgba(17,24,39,0.3),0_1px_3px_rgba(17,24,39,0.3)] before:absolute before:inset-y-2.5 before:left-0.5 before:w-0.5 before:rounded-[1px] before:bg-white/85 after:absolute after:inset-y-2.5 after:right-0.5 after:w-0.5 after:rounded-[1px] after:bg-white/85";
// A row's label over its controls (the mock's trow lbl), and the controls, which wrap on a narrow screen.
const ROW_LABEL = "mb-1.5 block text-xs text-zinc-500";
const ROW = "flex flex-wrap items-center gap-1.5";
// The mock's tfield, wide enough for 1:02:41.0 in any font and at the large-text setting: nine of the font's digits
// (ch), its padding and its border.
const TIME_BOX = "focus-ring h-8 w-[calc(9ch_+_22px)] rounded-lg border border-border bg-white px-2.5 text-[13px] tabular-nums text-zinc-900 disabled:opacity-50";
// The mock's btn-sm btn-outline, as Mark start's, a nudge's narrower (its nudge). One that can't move is off by
// aria-disabled, dimmed and with no hover (NUDGE_HOVER is left off), so the press that reaches a limit keeps its focus:
// a disabled button drops it to the page (the review of 11 Dec). disabled: dims them all while the fieldset waits.
const NUDGE = "focus-ring inline-flex h-8 items-center rounded-lg border border-border px-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
const NUDGE_HOVER = "enabled:hover:bg-zinc-100";
const HERE = "focus-ring inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs font-medium enabled:hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50";

// A drag's hold on a handle: the pointer's distance from the handle's middle, so the handle follows the pointer as it
// was held and never jumps its middle to it; where the press was; and whether the pointer has gone DRAG_SLOP_PX from
// there yet. Whether a drag is on is the browser's own pointer capture.
type Grab = { readonly offset: number; readonly from: number; readonly moving: boolean };
const GRABS = new WeakMap<Element, Grab>();
// How far the pointer goes from the press, in pixels, before the handle follows it. A pen's pressure or a finger's
// contact changing sends a pointermove on the spot (Pointer Events), which would read the handle's own place rounded to
// the tenth, and so move a time off the tenths, such as 62.437 s from Set start here (the review of 11 Dec).
const DRAG_SLOP_PX = 3;

// The timeline's box on the page: the box the handle sits in (trimTimelineOf's), which spans the track. null for a
// handle outside one.
const boxOf = (handle: Element): TimelineBox | null => handle.parentElement?.getBoundingClientRect() ?? null;

// The main button takes a handle, and nothing moves until the pointer has gone DRAG_SLOP_PX from the press, so a press
// alone never shifts the trim.
function grab({ trim }: TrimControlsProps, side: TrimSide, event: PointerEvent<HTMLElement>): void {
  const handle = event.currentTarget;
  const box = boxOf(handle);
  if (event.button !== 0 || box === null) return;
  const offset = event.clientX - (box.left + (box.width * trim[side].value) / trim.max);
  GRABS.set(handle, { offset, from: event.clientX, moving: false });
  handle.setPointerCapture(event.pointerId);
}

// While the handle holds the pointer, its end goes to where the pointer is, less the grab's offset, once the pointer
// has gone DRAG_SLOP_PX from the press; from then on every move counts, back on the spot too.
function drag(props: TrimControlsProps, side: TrimSide, event: PointerEvent<HTMLElement>): void {
  const handle = event.currentTarget;
  const held = GRABS.get(handle);
  const box = boxOf(handle);
  if (held === undefined || box === null || !handle.hasPointerCapture(event.pointerId)) return;
  if (!held.moving && Math.abs(event.clientX - held.from) < DRAG_SLOP_PX) return;
  if (!held.moving) GRABS.set(handle, { ...held, moving: true });
  const time = pointerTime(event.clientX - held.offset, box, props.trim.max);
  if (time !== null) props.on.move(side, time);
}

// The pointer let go of, or taken away by the browser (pointercancel).
function letGo(event: PointerEvent<HTMLElement>): void {
  const handle = event.currentTarget;
  GRABS.delete(handle);
  if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
}

// A key the handle takes goes to the shell, and the page doesn't scroll; any other stays the browser's.
function handleKey(props: TrimControlsProps, side: TrimSide, event: KeyboardEvent<HTMLElement>): void {
  if (handleMove(event) === null) return;
  event.preventDefault();
  props.on.key(side, event);
}

// The click that ends a drag lands on the handle: it stops there, so it never moves the video to the pointer.
const stopAtHandle = (event: MouseEvent<HTMLElement>): void => event.stopPropagation();

// A click on the timeline moves the video to that spot.
function seekAt(props: TrimControlsProps, event: MouseEvent<HTMLElement>): void {
  const time = pointerTime(event.clientX, event.currentTarget.getBoundingClientRect(), props.trim.max);
  if (time !== null) props.on.seek(time);
}

// What a handle does while the trim can move: it drags, and takes its keys.
const handleEvents = (props: TrimControlsProps, side: TrimSide) => ({
  onPointerDown: (event: PointerEvent<HTMLElement>) => grab(props, side, event),
  onPointerMove: (event: PointerEvent<HTMLElement>) => drag(props, side, event),
  onPointerUp: letGo,
  onPointerCancel: letGo,
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => handleKey(props, side, event),
});

// A handle's class: lifted with the keyboard's focus where it can move away from the other end, as its nudge away from
// it can (canNudgeTrim, so the 100-part limit too), and the start drawn over the end past the timeline's middle.
function handleClass(side: TrimSide, { left, earlier, later }: TrimPoint): string {
  const lifts = side === "start" ? earlier : later;
  const onTop = side === "start" && left > HALF_WAY;
  return [HANDLE, ...(lifts ? [LIFT] : []), ...(onTop ? [ON_TOP] : [])].join(" ");
}

// A slider for one end (the mock's tl-handle, editor-save.html:861, :862): named as its row is, valued in seconds and
// read out in tenths, within the bounds the other end leaves it, as the ARIA multi-thumb slider's thumbs are (the
// review of 11 Dec; the mock drew 0 and the length), at its place on the timeline. While a call is out it says it is
// off and does nothing.
function handleOf(props: TrimControlsProps, side: TrimSide): ReactElement {
  const point = props.trim[side];
  const { value, min, max, left } = point;
  return (
    <span
      key={side} role="slider" tabIndex={0} aria-label={SIDE_WORDS[side].name} aria-valuemin={min} aria-valuemax={max}
      aria-valuenow={value} aria-valuetext={formatTenths(value)} aria-disabled={props.waiting ? true : undefined}
      {...(props.waiting ? {} : handleEvents(props, side))} onClick={stopAtHandle} className={handleClass(side, point)}
      style={{ left: `${left}%` }}
    >
      <span className={BAR} />
    </span>
  );
}

/**
 * The timeline's box (the mock's tl-wrap, editor-save.html:856-863): the views' track, the playhead over it, and a
 * handle for each end, in that order. A click away from the handles moves the video to that spot.
 */
export function trimTimelineOf(props: TrimControlsProps, track: ReactNode): ReactElement {
  return (
    <div onClick={(event) => seekAt(props, event)} className={WRAP}>
      {track}
      <span aria-hidden="true" className={PLAYHEAD} style={{ left: `${props.playhead}%` }} />
      {SIDES.map((side) => handleOf(props, side))}
    </div>
  );
}

// The text typed in this end's box, or null while nothing is.
const typedIn = (props: TrimControlsProps, side: TrimSide): string | null => (props.draft?.side === side ? props.draft.text : null);

// Enter commits what was typed. Escape drops it, so the last good time shows, and the editor stays open; from a box
// with nothing typed, Escape is the editor's Close.
function boxKey(props: TrimControlsProps, side: TrimSide, event: KeyboardEvent<HTMLInputElement>): void {
  const text = typedIn(props, side);
  if (text === null) return;
  if (event.key === "Enter") {
    event.preventDefault();
    props.on.type(side, text);
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    props.on.draft(null);
  }
}

// Leaving the box commits what was typed in it, through leave, which leaves the video where it stands for the click
// that left the box, such as Set ... here or a mark.
function boxLeft(props: TrimControlsProps, side: TrimSide): void {
  const text = typedIn(props, side);
  if (text !== null) props.on.leave(side, text);
}

// A nudge of a tenth either way (the mock's nudge), named for what it does. Off where it can't move, it keeps its focus
// and its press, which the shell's nudgeTrim turns into the very same edit there, so nothing moves.
function nudgeOf(props: TrimControlsProps, side: TrimSide, step: TrimStep, moves: boolean): ReactElement {
  const earlier = step < 0;
  return (
    <button
      type="button" aria-label={earlier ? SIDE_WORDS[side].earlier : SIDE_WORDS[side].later} aria-disabled={moves ? undefined : true}
      onClick={() => props.on.nudge(side, step)} className={moves ? `${NUDGE} ${NUDGE_HOVER}` : NUDGE}
    >
      {earlier ? EDITOR_WORDS.nudgeEarlier : EDITOR_WORDS.nudgeLater}
    </button>
  );
}

// One end's row (the mock's trow, editor-save.html:881-898): its label over -0.1 s, its time, +0.1 s and Set ... here.
// The box shows the time in tenths, or what is being typed; each nudge is off where it can't move.
function rowOf(props: TrimControlsProps, side: TrimSide): ReactElement {
  const point = props.trim[side];
  const words = SIDE_WORDS[side];
  return (
    <div key={side} className="mt-3">
      <label htmlFor={BOX_IDS[side]} className={ROW_LABEL}>{words.name}</label>
      <div className={ROW}>
        {nudgeOf(props, side, -0.1, point.earlier)}
        <input
          type="text" id={BOX_IDS[side]} value={typedIn(props, side) ?? formatTenths(point.value)} spellCheck={false}
          onChange={(event) => props.on.draft({ side, text: event.target.value })} onKeyDown={(event) => boxKey(props, side, event)}
          onBlur={() => boxLeft(props, side)} className={TIME_BOX}
        />
        {nudgeOf(props, side, 0.1, point.later)}
        <button type="button" onClick={() => props.on.here(side)} className={HERE}>{words.here}</button>
      </div>
    </div>
  );
}

/**
 * What a place that draws the Trim group adds to it: the recorder's trim (board row TK, recorder-trim.html R1) names
 * its own legend, "Trim before upload", and draws Play the edit, Reset and the length line after the rows, inside the
 * fieldset, so they wait with it. The editor names neither.
 */
export type TrimGroupParts = {
  /** The legend; the editor's "Trim" when none is named. */
  readonly legend?: string;
  /** Drawn after the two rows, inside the fieldset; nothing when none is named. */
  readonly after?: ReactNode;
};

/** The Trim group (the mock's lines 878-899): its legend, the help line, a row for the start and one for the end, then the parts after them. */
export function trimGroupOf(props: TrimControlsProps, { legend = EDITOR_WORDS.trim, after = null }: TrimGroupParts = {}): ReactElement {
  return (
    <fieldset disabled={props.waiting}>
      <legend className="text-sm font-semibold">{legend}</legend>
      <p className="mt-2 text-xs text-zinc-600">{EDITOR_WORDS.trimHelp}</p>
      {SIDES.map((side) => rowOf(props, side))}
      {after}
    </fieldset>
  );
}
