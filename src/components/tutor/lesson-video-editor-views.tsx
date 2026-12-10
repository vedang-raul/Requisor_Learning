// The lesson video editor's views (plan task E2f-2, step 5): frame E2 of the approved editor mock
// (editor.html:397-479), with E4's Failed and Daily limit cards (:576-601) in the make box, drawn
// from E2c's frame. Plain functions with no hook, as upload-video-tab.tsx's parts are, so a test
// reads every handler from the tree they return. Every word comes from E2c's and E2e's words
// modules: the views hold none of their own. The right column ends with the Pauses group
// (editor.html:480-485), its state lines as the approved pauses states mock draws them (Open Design
// project 'Requisor: removing pauses, the states (9 Dec)'). No text controls, no export, no Stop.
import type { ReactElement, ReactNode } from "react";
import { AlertCircle, Info, Loader2, Play, Scissors, X } from "lucide-react";
import { FullWindow } from "@/components/ui/full-window";
import { PAUSE_LEVEL_MAX } from "@/lib/media/editor-state";
import { VERSION_FAILED, versionLimitLines } from "@/lib/uploads/version-words";
import type { PausesView } from "@/lib/video/edit-pauses";
import type { CutRow, EditorFrame, TimelinePiece, TrimPoint } from "@/lib/video/editor-frame";
import type { MakeBox } from "@/lib/video/editor-shell";
import { DOT, EDITOR_WORDS, PAUSE_WORDS, titlePart } from "@/lib/video/editor-words";

export type EditorViewProps = {
  readonly title: string;
  /** The edit's frame; null before the first session, which carries the original's length (decision 9). */
  readonly frame: EditorFrame | null;
  readonly make: MakeBox<unknown>;
  /** Play the edit is playing. */
  readonly playing: boolean;
  /** The time the view is drawn, which the Daily limit card names its time from. */
  readonly now: number;
  /** The editing preview. */
  readonly preview: ReactNode;
  readonly onClose: () => void;
  readonly onPlayEdit: () => void;
  readonly onPlayOriginal: () => void;
  readonly onMake: () => void;
  readonly onGoBack: () => void;
  readonly onTryAgain: () => void;
  readonly onTrimStart: (seconds: number) => void;
  readonly onTrimEnd: (seconds: number) => void;
  readonly onMarkStart: () => void;
  readonly onMarkEnd: () => void;
  readonly onCut: () => void;
  /** Called with the row's id (CutRow.id). */
  readonly onBringBack: (id: number) => void;
  readonly onUndo: (id: number) => void;
  /** The Pauses group: the box, the level, the found line and the note under it, and whether the video is long (pausesView). */
  readonly pauses: PausesView;
  /** The shell's reading of the copy's audio is out: while the box is ticked the group is busy, with its listening line (P2). */
  readonly analysing: boolean;
  /** The line of the last reading that failed, until the next try (pausesFailedLine; O3); null otherwise. */
  readonly failedLine: string | null;
  /** Called with the box's new state. */
  readonly onPausesOn: (on: boolean) => void;
  /** Called with the slider's level, a whole number from 0 to PAUSE_LEVEL_MAX. */
  readonly onPauseLevel: (level: number) => void;
};

const PIECE: Readonly<Record<TimelinePiece["kind"], string>> = {
  kept: "absolute inset-y-0 bg-primary/70",
  cut: "absolute inset-y-0 bg-[repeating-linear-gradient(135deg,theme(colors.zinc.600)_0_4px,theme(colors.zinc.500)_4px_8px)]",
  selected: "absolute inset-y-0 rounded border-2 border-amber-500 bg-amber-500/[0.28]",
};
const TAG = "absolute top-0.5 -translate-x-1/2 whitespace-nowrap";
const SELECTED_TAG = `${TAG} font-semibold text-amber-700`;
const SWATCH = "mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px]";
const LEGEND: readonly (readonly [swatch: string, word: string])[] = [
  [`${SWATCH} bg-primary/70`, EDITOR_WORDS.legendKept],
  [`${SWATCH} bg-zinc-200 shadow-[inset_0_0_0_1px_theme(colors.zinc.300)]`, EDITOR_WORDS.legendGap],
  [`${SWATCH} bg-[repeating-linear-gradient(135deg,theme(colors.zinc.600)_0_3px,theme(colors.zinc.500)_3px_6px)]`, EDITOR_WORDS.legendCut],
];
const LIMIT_CARD = "flex items-start gap-2 rounded-[14px] border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800";
const FAILED_CARD = "flex items-start gap-2 rounded-[14px] border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700";
const CARD_TITLE = "mb-0.5 text-sm font-semibold";
const CARD_ICON = "mt-0.5 h-4 w-4 flex-none";
const MARK = "focus-ring inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs font-medium hover:bg-zinc-100";
const ROW = "flex items-center justify-between gap-2 rounded-[10px] border border-border bg-white px-2.5 py-2 text-[13px]";
const NEW_ROW = "flex items-center justify-between gap-2 rounded-[10px] border border-primary/40 bg-primary/[0.04] px-2.5 py-2 text-[13px]";
// The Pauses group's found line and the note under it (the pauses states mock's t-xs c-500 mt-4).
const PAUSE_LINE = "mt-1 text-xs text-zinc-500";
// The sensitivity slider's label (the mock's lbl mt-12, editor.html:484), dimmed while the box is off.
const SENSITIVITY = "mt-3 block text-xs text-zinc-500";

// The first tick starts at its place and the last ends there, so neither runs past the timeline (editor.html:264-267).
const tickClass = (index: number, count: number): string =>
  index === 0 ? "absolute top-0" : index === count - 1 ? "absolute top-0 -translate-x-full" : "absolute top-0 -translate-x-1/2";

// The heading's lesson part after a space; none for a blank title, which no frame draws.
const titleTail = (title: string): ReactNode =>
  title.trim() === "" ? null : <>{" "}<span className="text-sm font-normal text-zinc-500">{titlePart(title)}</span></>;

function headOf(props: EditorViewProps): ReactElement {
  return (
    <div className="flex items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">{EDITOR_WORDS.heading}{titleTail(props.title)}</h1>
      <button type="button" onClick={props.onClose} className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-zinc-100"><X className="h-4 w-4" aria-hidden="true" />{EDITOR_WORDS.close}</button>
    </div>
  );
}

const bannerOf = (): ReactElement => (
  <div role="status" className="flex items-start gap-2 rounded-[14px] border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs text-zinc-800">
    <Info className="mt-0.5 h-4 w-4 flex-none text-primary" aria-hidden="true" />
    <p>{EDITOR_WORDS.banner}</p>
  </div>
);

// The timeline, its tags and its ruler at the frame's percentages, then the legend (editor.html:415-439).
function timelineOf(frame: EditorFrame): ReactElement {
  return (
    <div>
      <div role="img" aria-label={frame.label} className="relative h-7 overflow-hidden rounded-lg border border-border bg-zinc-200">
        {frame.pieces.map((piece, index) => <span key={index} className={PIECE[piece.kind]} style={{ left: `${piece.left}%`, width: `${piece.width}%` }} />)}
        <span className="absolute inset-y-0 w-0.5 bg-zinc-900" style={{ left: `${frame.playhead}%` }} />
      </div>
      <div aria-hidden="true" className="relative h-4 text-[10.5px] text-zinc-600">
        {frame.tags.map((tag, index) => <span key={index} className={tag.selected ? SELECTED_TAG : TAG} style={{ left: `${tag.left}%` }}>{tag.text}</span>)}
      </div>
      <div aria-hidden="true" className="relative mt-0.5 h-3.5 text-[11px] text-zinc-600">
        {frame.ruler.map((tick, index) => <span key={index} className={tickClass(index, frame.ruler.length)} style={{ left: `${tick.left}%` }}>{tick.text}</span>)}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-zinc-600">
        {LEGEND.map(([swatch, word]) => <span key={word}><span aria-hidden="true" className={swatch} />{word}</span>)}
      </div>
    </div>
  );
}

const linesOf = (frame: EditorFrame): ReactElement => (
  <div>
    <p className="text-xs text-zinc-500">{frame.lengthLine}</p>
    <p className="mt-1 text-xs text-zinc-500">{EDITOR_WORDS.quality}</p>
  </div>
);

// Play the edit is off while it plays and when the edit keeps nothing; Play the original never is.
const playRowOf = (props: EditorViewProps, frame: EditorFrame): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <button type="button" onClick={props.onPlayEdit} disabled={props.playing || !frame.keepsAnything} className="focus-ring inline-flex h-10 items-center gap-2 rounded-lg bg-zinc-900 px-4 text-sm font-semibold text-white disabled:opacity-50">
      <Play className="h-4 w-4" aria-hidden="true" />{EDITOR_WORDS.playEdit}
    </button>
    <button type="button" onClick={props.onPlayOriginal} className="focus-ring inline-flex h-10 items-center gap-2 rounded-lg border border-border px-4 text-sm font-medium hover:bg-zinc-100">{EDITOR_WORDS.playOriginal}</button>
  </div>
);

function limitCard(until: number, now: number): ReactElement {
  const [first, second] = versionLimitLines(until, now);
  return (
    <div role="alert" className={LIMIT_CARD}>
      <AlertCircle className={CARD_ICON} aria-hidden="true" />
      <div>
        <p className={CARD_TITLE}>{first}</p>
        <p>{second}</p>
      </div>
    </div>
  );
}

function failedCard(onTryAgain: () => void): ReactElement {
  return (
    <div role="alert" className={FAILED_CARD}>
      <AlertCircle className={CARD_ICON} aria-hidden="true" />
      <div>
        <p className={CARD_TITLE}>{VERSION_FAILED.title}</p>
        <p>{VERSION_FAILED.body}</p>
        <button type="button" onClick={onTryAgain} className="focus-ring mt-2 inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-semibold text-white">{VERSION_FAILED.tryAgain}</button>
      </div>
    </div>
  );
}

// The card under the two buttons: the day's limit with its time until that time comes (E2e's standingLimitLines
// rule), E4's Failed card, or none.
function cardOf(props: EditorViewProps): ReactNode {
  const { make, now } = props;
  if (make.kind === "limit") return now < make.until ? limitCard(make.until, now) : null;
  return make.kind === "failed" ? failedCard(props.onTryAgain) : null;
}

// While a call is out both buttons are off and the box is busy. While Make waits for the pauses, a line under the
// buttons says so (the pauses states mock's P2, O1); the frame keeps Make off meanwhile.
function makeBoxOf(props: EditorViewProps, frame: EditorFrame): ReactElement {
  const sending = props.make.kind === "sending";
  return (
    <div aria-busy={sending} className="space-y-3 rounded-2xl border border-border bg-white p-4 shadow-sm">
      <h2 className="text-base font-semibold">{EDITOR_WORDS.makeHeading}</h2>
      <p className="text-sm text-zinc-600">{EDITOR_WORDS.makeText}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={props.onMake} disabled={!frame.canMake || sending} className="focus-ring inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{EDITOR_WORDS.make}</button>
        <button type="button" onClick={props.onGoBack} disabled={!frame.canGoBack || sending} className="focus-ring inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50">{EDITOR_WORDS.goBack}</button>
      </div>
      {frame.makeHeld ? <p className="text-xs text-zinc-500">{PAUSE_WORDS.makeHeld}</p> : null}
      {cardOf(props)}
      <p className="text-xs text-zinc-500">{EDITOR_WORDS.limit}</p>
    </div>
  );
}

// The sliders move in steps of a tenth of a second.
const STEPS_PER_SECOND = 10;

// A slider over the original, named by its label, which hands on a number of seconds, never its text. A browser
// holds its value to the steps at or below max, so the top is the original's end rounded up to a step, and the
// edit holds a value past the end to the end.
const sliderOf = (point: TrimPoint, max: number, onChange: (seconds: number) => void): ReactElement => (
  <label className="block text-xs text-zinc-500">
    {point.label}
    <input type="range" className="mt-1 block w-full accent-primary" min={0} max={Math.ceil(max * STEPS_PER_SECOND) / STEPS_PER_SECOND} step={1 / STEPS_PER_SECOND} value={point.value} onChange={(event) => onChange(Number(event.target.value))} />
  </label>
);

const trimOf = (props: EditorViewProps, frame: EditorFrame, sending: boolean): ReactElement => (
  <fieldset disabled={sending} className="space-y-3">
    <legend className="text-sm font-semibold">{EDITOR_WORDS.trim}</legend>
    {sliderOf(frame.trim.start, frame.trim.max, props.onTrimStart)}
    {sliderOf(frame.trim.end, frame.trim.max, props.onTrimEnd)}
  </fieldset>
);

// A cut's row: an earlier cut's Bring back, or a new cut's "new" and Undo, each link named for its cut.
function cutRowOf(props: EditorViewProps, row: CutRow): ReactElement {
  const follow = row.link === "bringBack" ? () => props.onBringBack(row.id) : () => props.onUndo(row.id);
  return (
    <li key={row.id} className={row.isNew ? NEW_ROW : ROW}>
      <span>{row.text}{row.isNew ? <>{DOT}<span className="font-medium text-emerald-800">{EDITOR_WORDS.cutNew}</span></> : null}</span>
      <button type="button" aria-label={row.linkLabel} onClick={follow} className="text-xs font-medium text-primary hover:underline">{row.linkText}</button>
    </li>
  );
}

// At the 100-part limit, a line under Cut this part says why it is off (the pauses states mock's P7, O6).
function cutOf(props: EditorViewProps, frame: EditorFrame, sending: boolean): ReactElement {
  return (
    <fieldset disabled={sending} className="space-y-2">
      <legend className="text-sm font-semibold">{EDITOR_WORDS.cutOut}</legend>
      <p className="text-xs text-zinc-600">{EDITOR_WORDS.cutHelp}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={props.onMarkStart} className={MARK}>{frame.markStart}</button>
        <button type="button" onClick={props.onMarkEnd} className={MARK}>{frame.markEnd}</button>
      </div>
      <div>
        <button type="button" onClick={props.onCut} disabled={!frame.canCut} className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
          <Scissors className="h-3.5 w-3.5" aria-hidden="true" />{EDITOR_WORDS.cutThisPart}
        </button>
      </div>
      {frame.cutAtLimit ? <p role="status" className="text-xs text-amber-700">{EDITOR_WORDS.cutAtLimit}</p> : null}
      {frame.rows.length === 0 ? null : <ul className="mt-3 space-y-1.5">{frame.rows.map((row) => cutRowOf(props, row))}</ul>}
    </fieldset>
  );
}

// While the box is ticked and the audio is read: the spinner and the listening line, with the long-video hint on a
// video of an hour or more, the two as one line (the pauses states mock's P2).
const listeningOf = (pauses: PausesView): ReactElement => (
  <p role="status" className="mt-1 flex items-start gap-1.5 text-xs text-zinc-500">
    <Loader2 className="mt-0.5 h-3.5 w-3.5 flex-none animate-spin" aria-hidden="true" />
    <span>{pauses.long ? `${PAUSE_WORDS.listening} ${PAUSE_WORDS.longVideo}` : PAUSE_WORDS.listening}</span>
  </p>
);

// Frame E2's Pauses group (editor.html:480-485) in the mock's order: the box, the found line and the note under it
// (pausesView), the listening line while the box is ticked and the audio is read (P2), the failure line until the
// next try (P3), then the slider, off and dimmed while the box is off (P1). Unticked while the audio is read, the
// group looks as it does off. No space-y: it would outweigh the lines' own top margins.
function pausesOf(props: EditorViewProps, sending: boolean): ReactElement {
  const { pauses, failedLine } = props;
  const listening = pauses.on && props.analysing;
  return (
    <fieldset disabled={sending} aria-busy={listening ? true : undefined}>
      <legend className="text-sm font-semibold">{PAUSE_WORDS.legend}</legend>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" className="accent-primary" checked={pauses.on} onChange={(event) => props.onPausesOn(event.target.checked)} />
        {PAUSE_WORDS.remove}
      </label>
      {pauses.line === null ? null : <p className={PAUSE_LINE}>{pauses.line}</p>}
      {pauses.note === null ? null : <p className={PAUSE_LINE}>{pauses.note}</p>}
      {listening ? listeningOf(pauses) : null}
      {failedLine === null ? null : <p role="alert" className="mt-1 text-xs text-amber-700">{failedLine}</p>}
      <label className={pauses.on ? SENSITIVITY : `${SENSITIVITY} opacity-50`}>
        {PAUSE_WORDS.sensitivity}
        <input type="range" className="mt-1 block w-full accent-primary" min={0} max={PAUSE_LEVEL_MAX} step={1} value={pauses.level} disabled={!pauses.on} onChange={(event) => props.onPauseLevel(Number(event.target.value))} />
      </label>
    </fieldset>
  );
}

// The preview, then, from the first session on, the timeline, the lines, the play row and the make box.
function leftOf(props: EditorViewProps): ReactElement {
  const { frame } = props;
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-2xl border border-border bg-white p-3 shadow-sm">{props.preview}</div>
      {frame === null ? null : (
        <>
          {timelineOf(frame)}
          {linesOf(frame)}
          {playRowOf(props, frame)}
          {makeBoxOf(props, frame)}
        </>
      )}
    </div>
  );
}

// The trim, the cuts and the pauses wait while a call is out, so no change made during the wait is dropped unseen.
function rightOf(props: EditorViewProps, frame: EditorFrame): ReactElement {
  const sending = props.make.kind === "sending";
  return (
    <div className="space-y-5 rounded-2xl border border-border bg-white p-4 shadow-sm">
      {trimOf(props, frame, sending)}
      {cutOf(props, frame, sending)}
      {pausesOf(props, sending)}
    </div>
  );
}

/**
 * The whole dialog, over the whole window, drawn through FullWindow into the page's body: in the
 * lesson list, the list's framer-motion transform held it inside the list while it re-laid out
 * (ER1-F1). overscroll-contain keeps the wheel at its end from scrolling the page (ER1-F2). !mt-0:
 * in the wizard, its space-y-4 gave a later child a top margin, which a plain mt-0 loses to, and a
 * fixed box with a margin leaves a strip at the top.
 */
export function editorView(props: EditorViewProps): ReactElement {
  return (
    <FullWindow>
      <div role="dialog" aria-label={EDITOR_WORDS.heading} className="fixed inset-0 z-[100] !mt-0 overflow-y-auto overscroll-contain bg-background text-zinc-900">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 lg:p-6">
          {headOf(props)}
          {bannerOf()}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
            {leftOf(props)}
            {props.frame === null ? null : rightOf(props, props.frame)}
          </div>
        </div>
      </div>
    </FullWindow>
  );
}
