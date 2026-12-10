// The caption editor's screen (plan task 5.2c), frames C6 and C7 of the approved captions mock, as
// plain functions over 5.2b's view: no hook and no "use client", as upload-video-tab.tsx's parts
// are, so a test reads every handler from the tree they return. Every word is the view's or
// EDITOR_WORDS', and a caption's words, a language's name and a lesson's title reach the page only
// as React text or a field's value, never as HTML (the security review's note N4). Widths follow
// the viewport, not the panel: the rows stack below 640 px and the video sits beside the list from
// 1024 px, where its column is sticky; the save bar is sticky at the dialog's foot, so the panel has
// no overflow-hidden. Only CaptionRow is a component, memoized on what 5.2b keeps the same for a
// row that didn't change, so a keystroke draws one row however long the list is.
//
// CardWords here is 5.2b's editor card (caption-editor-words.ts); the captions area's card of the
// same name (caption-words.ts) is never imported here.
import { memo, type ReactElement, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, Lock, Play, Plus, RotateCw, Trash2, X } from "lucide-react";
import { FullWindow } from "@/components/ui/full-window";
import { cn } from "@/lib/utils";
import { rowView, type BarView, type EditorView, type ListView, type RowEntry, type RowField, type RowLine } from "@/lib/captions/caption-editor";
import { EDITOR_WORDS, type CardDoes, type CardWords } from "@/lib/captions/caption-editor-words";
import { HEAD_IDS, fieldDomId, numberDomId, rowDomId } from "@/lib/captions/caption-editor-effects";

/** What a row's fields and buttons do. One object for the editor's whole life, so a row that didn't change is not drawn again. */
export type CaptionRowActions = {
  readonly edit: (row: number, field: RowField, value: string) => void;
  /** A time field was left. */
  readonly settle: (row: number) => void;
  /** Play from this many seconds, or nothing for a start that doesn't read. */
  readonly play: (seconds: number | null) => void;
  readonly remove: (row: number) => void;
};
export type CaptionRowProps = {
  readonly entry: RowEntry;
  readonly lengthMs: number;
  readonly lengthKnown: boolean;
  readonly frozen: boolean;
  readonly on: CaptionRowActions;
};
export type CaptionEditorActions = {
  readonly close: () => void;
  readonly add: () => void;
  readonly save: () => void;
  readonly discard: () => void;
  /** A card's button: reload, save, retryLoad or close. */
  readonly does: (what: CardDoes) => void;
  readonly row: CaptionRowActions;
};
export type CaptionEditorTreeProps = {
  readonly view: EditorView;
  readonly lengthMs: number;
  readonly lengthKnown: boolean;
  readonly on: CaptionEditorActions;
  readonly video: ReactNode;
};

type Counts = Extract<BarView, { readonly kind: "counts" }>;

// The row's two icon buttons (mock:388-390).
const ICON_BUTTON = "focus-ring inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100";
// A card's buttons: the primary look, and the outline one (mock:88-99).
const CARD_PRIMARY = "focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white";
const CARD_OUTLINE = "focus-ring inline-flex h-8 items-center rounded-lg border border-border bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-100";
// A field's look while it reads, and while it holds a problem (mock:382-386).
const FIELD_BAD = "border-red-600 bg-red-50";
const FIELD_OK = "border-border bg-white";
const LINE_ICON = "mt-px h-3.5 w-3.5 flex-none";

// Each line's look by its tone (mock:391-395): showing now and the new row in the brand's dark green.
const LINE_TONES: Readonly<Record<RowLine["tone"], string>> = Object.freeze({
  now: "font-medium text-secondary",
  new: "font-medium text-secondary",
  warn: "text-amber-800",
  bad: "text-red-700",
});

function lineIcon(tone: RowLine["tone"]): ReactElement {
  if (tone === "now") return <Play className={LINE_ICON} aria-hidden="true" />;
  if (tone === "new") return <Plus className={LINE_ICON} aria-hidden="true" />;
  return <AlertCircle className={LINE_ICON} aria-hidden="true" />;
}

// The row's tint, the first that applies (mock:397-400). The mock draws no row in two looks at
// once: a problem first, then an overlap, then showing now, then the new row is the stopgap.
function rowTint(entry: RowEntry, lines: readonly RowLine[]): string | undefined {
  if (lines.some((line) => line.tone === "bad")) return "bg-red-50/55";
  if (lines.some((line) => line.tone === "warn")) return "bg-amber-50/80";
  if (entry.now) return "bg-primary/[0.07]";
  return entry.isNew ? "bg-primary/[0.04]" : undefined;
}

/** A time field, named for screen readers by its column's heading and its row's number. */
function timeField(id: number, field: "start" | "end", value: string, bad: boolean, { frozen, on }: CaptionRowProps): ReactElement {
  return (
    <input
      type="text"
      id={fieldDomId(id, field)}
      value={value}
      readOnly={frozen}
      autoComplete="off"
      spellCheck={false}
      aria-labelledby={`${HEAD_IDS[field]} ${numberDomId(id)}`}
      aria-invalid={bad}
      onChange={(event) => on.edit(id, field, event.target.value)}
      onBlur={() => on.settle(id)}
      className={cn(
        field === "start" ? "col-start-2" : "col-start-3",
        "row-start-1 h-8 w-full min-w-0 rounded-lg border px-2 font-mono text-[13px] text-zinc-900 scroll-mb-24 scroll-mt-4 focus:border-primary focus:outline-none",
        bad ? FIELD_BAD : FIELD_OK,
      )}
    />
  );
}

/**
 * One caption's row (mock:1140-1147): its number, its two times, its words and its two buttons,
 * then its lines. The words field sits in a one-cell grid over an invisible copy of its words,
 * which sizes the cell, so it grows with them; it has no blur, as words stay as typed until a save
 * cleans them. Neither button is ever disabled: Play does nothing for a start that doesn't read,
 * and a Delete while the list is frozen changes nothing in the reducer.
 */
export function captionRow(props: CaptionRowProps): ReactElement {
  const { entry, lengthMs, lengthKnown, frozen, on } = props;
  const row = rowView(entry, { lengthMs, lengthKnown });
  const id = entry.row.id;
  return (
    <li
      id={rowDomId(id)}
      className={cn(
        "grid grid-cols-[34px_minmax(0,1fr)_minmax(0,1fr)_68px] items-start gap-x-2 border-l-[3px] border-t border-t-border first:border-t-0 px-3 py-2 scroll-mb-24 scroll-mt-4 sm:grid-cols-[40px_100px_100px_minmax(0,1fr)_68px]",
        entry.now ? "border-l-primary" : "border-l-transparent",
        rowTint(entry, row.lines),
      )}
    >
      <span id={numberDomId(id)} className="col-start-1 row-start-1 pt-[7px] font-mono text-xs text-zinc-500">
        {entry.number}
      </span>
      {timeField(id, "start", entry.row.start, row.startBad, props)}
      {timeField(id, "end", entry.row.end, row.endBad, props)}
      <div className="col-span-4 row-start-2 mt-1.5 grid sm:col-span-1 sm:col-start-4 sm:row-start-1 sm:mt-0">
        <span aria-hidden="true" dir="auto" className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words border border-transparent px-2.5 py-1.5 text-sm leading-[1.35]">
          {`${entry.row.text} `}
        </span>
        <textarea
          id={fieldDomId(id, "text")}
          dir="auto"
          rows={1}
          value={entry.row.text}
          readOnly={frozen}
          aria-labelledby={`${HEAD_IDS.text} ${numberDomId(id)}`}
          aria-invalid={row.textBad}
          onChange={(event) => on.edit(id, "text", event.target.value)}
          className={cn(
            "col-start-1 row-start-1 min-h-8 w-full resize-none overflow-hidden rounded-lg border px-2.5 py-1.5 text-sm leading-[1.35] text-zinc-900 scroll-mb-24 scroll-mt-4 focus:border-primary focus:outline-none focus:ring-[3px] focus:ring-primary/[0.18]",
            row.textBad ? FIELD_BAD : FIELD_OK,
          )}
        />
      </div>
      <span className="col-start-4 row-start-1 flex justify-end gap-0.5 sm:col-start-5">
        <button type="button" aria-label={row.playLabel} onClick={() => on.play(row.playFrom)} className={ICON_BUTTON}>
          <Play className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" aria-label={row.deleteLabel} onClick={() => on.remove(id)} className={ICON_BUTTON}>
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </span>
      {row.lines.length > 0 && (
        <div className="col-span-4 row-start-3 mt-1.5 space-y-1 sm:col-start-2 sm:row-start-2">
          {row.lines.map((line, index) => (
            <p key={index} className={cn("flex items-start gap-1.5 text-xs", LINE_TONES[line.tone])}>
              {lineIcon(line.tone)}
              <span>{line.text}</span>
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

/** Whether a row would draw the same: 5.2b keeps an unchanged row's object and its entry's four values. */
export const sameRow = (a: CaptionRowProps, b: CaptionRowProps): boolean =>
  a.entry.row === b.entry.row
  && a.entry.number === b.entry.number
  && a.entry.now === b.entry.now
  && a.entry.overlaps === b.entry.overlaps
  && a.entry.isNew === b.entry.isNew
  && a.lengthMs === b.lengthMs
  && a.lengthKnown === b.lengthKnown
  && a.frozen === b.frozen
  && a.on === b.on;

export const CaptionRow = memo(captionRow, sameRow);

/** A card (mock:132-140), for the bar's and the list's: its icon, its two lines and its buttons. */
function cardOf(card: CardWords, on: CaptionEditorActions, wide: boolean): ReactElement {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs",
        card.tone === "red" ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-800",
        wide && "w-full",
      )}
    >
      {card.icon === "lock"
        ? <Lock className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />
        : <AlertCircle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />}
      <div className="min-w-0 flex-1">
        <p className="mb-0.5 text-sm font-semibold">{card.title}</p>
        <p>{card.body}</p>
        {card.buttons.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {card.buttons.map((button) => (
              <button key={button.label} type="button" onClick={() => on.does(button.does)} className={button.primary ? CARD_PRIMARY : CARD_OUTLINE}>
                {button.does === "reload" && <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />}
                {button.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The title, with the language and the lesson on their own line at phone width and after the dot from 640 px, and Close. */
function headOf(view: EditorView, on: CaptionEditorActions): ReactElement {
  return (
    <div className="flex items-start justify-between gap-3">
      <h1 className="min-w-0 text-[17px] font-semibold sm:text-xl">
        {EDITOR_WORDS.title}
        {view.subtitle !== "" && (
          <span className="block text-sm font-normal text-zinc-500 sm:inline">
            <span className="hidden sm:inline">{EDITOR_WORDS.dot}</span>
            {view.subtitle}
          </span>
        )}
      </h1>
      <button
        type="button"
        onClick={on.close}
        className="focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-zinc-100"
      >
        <X className="h-4 w-4" aria-hidden="true" />
        {EDITOR_WORDS.close}
      </button>
    </div>
  );
}

/** The list's part of the panel: the loading line (C6 e), a card in the list's place (C6 f, C7 o), or the rows. */
function listOf(list: ListView, props: CaptionEditorTreeProps): ReactElement {
  if (list.kind === "loading") {
    return (
      <p role="status" className="flex items-center justify-center gap-2 rounded-t-2xl px-4 py-9 text-[13px] text-zinc-600">
        <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
        {list.line}
      </p>
    );
  }
  if (list.kind === "card") return <div className="p-4">{cardOf(list.card, props.on, false)}</div>;
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-t-2xl border-b border-border px-4 py-3">
        <p className="text-sm font-semibold text-zinc-900">{list.count}</p>
        <p className="hidden text-xs text-zinc-500 sm:block">{EDITOR_WORDS.timesHint}</p>
      </div>
      <div
        aria-hidden="true"
        className="hidden grid-cols-[40px_100px_100px_minmax(0,1fr)_68px] gap-x-2 border-b border-border border-l-[3px] border-l-transparent bg-zinc-50 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-zinc-500 sm:grid"
      >
        <span>{EDITOR_WORDS.heads[0]}</span>
        <span id={HEAD_IDS.start}>{EDITOR_WORDS.heads[1]}</span>
        <span id={HEAD_IDS.end}>{EDITOR_WORDS.heads[2]}</span>
        <span id={HEAD_IDS.text}>{EDITOR_WORDS.heads[3]}</span>
        <span />
      </div>
      <ol>
        {list.rows.map((entry) => (
          <CaptionRow key={entry.row.id} entry={entry} lengthMs={props.lengthMs} lengthKnown={props.lengthKnown} frozen={list.frozen} on={props.on.row} />
        ))}
      </ol>
    </>
  );
}

/** The counts' bar: a refusal's card over them, C7 k's problems in their place, and the two buttons. */
function countsOf(bar: Counts, on: CaptionEditorActions): ReactElement {
  return (
    <>
      {bar.card !== null && cardOf(bar.card, on, true)}
      {bar.problems.length > 0 ? (
        <ul role="alert" className="list-disc space-y-1.5 pl-[18px] text-[13px] text-red-700">
          {bar.problems.map((line) => <li key={line}>{line}</li>)}
        </ul>
      ) : (
        // Drawn with nothing in it too (C6 e), so a message that comes is announced.
        <div role="status" className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px]">
          {bar.changes !== null && <span className="font-semibold text-zinc-900">{bar.changes}</span>}
          {bar.needFixing !== null && <span className="font-medium text-red-700">{bar.needFixing}</span>}
          {bar.note !== null && (
            <span className="inline-flex items-center gap-1 font-medium text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              {bar.note}
            </span>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={bar.discardDisabled}
          onClick={on.discard}
          className="focus-ring inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {EDITOR_WORDS.discard}
        </button>
        <button
          type="button"
          disabled={bar.save.disabled}
          onClick={on.save}
          className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {bar.save.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {bar.save.label}
        </button>
      </div>
    </>
  );
}

/** The save bar (mock:1149-1152): C7 a's card alone, or the counts. */
function barOf(bar: BarView, on: CaptionEditorActions): ReactElement {
  return (
    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-b-2xl border-t border-border bg-white px-4 py-3">
      {bar.kind === "card" ? cardOf(bar.card, on, true) : countsOf(bar, on)}
    </div>
  );
}

/**
 * The whole dialog (mock:1114-1152): a full-screen dialog drawn through FullWindow into the page's
 * body, as the video editor is, since in the lesson list the list's framer-motion transform held it
 * inside the list while it re-laid out (ER1-F1). The app's confirm box, added to the body after it,
 * still paints over it. overscroll-contain keeps the wheel at its end from scrolling the page
 * (ER1-F2). !mt-0: in the wizard, the root that held it spaced its children with a top margin,
 * which would show a strip of the page above.
 */
export function captionEditorTree(props: CaptionEditorTreeProps): ReactElement {
  const { view, on } = props;
  return (
    <FullWindow>
      <div role="dialog" aria-label={EDITOR_WORDS.title} className="fixed inset-0 z-[100] !mt-0 overflow-y-auto overscroll-contain bg-background text-zinc-900">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 lg:p-6">
          {headOf(view, on)}
          <div role="status" className="hidden items-start gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs text-zinc-800 sm:flex">
            <Info className="mt-0.5 h-4 w-4 flex-none text-primary" aria-hidden="true" />
            <p>{EDITOR_WORDS.untilYouSave}</p>
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:items-start">
            <div className="space-y-3 lg:sticky lg:top-6">
              <div className="rounded-2xl border border-border bg-white p-3 shadow-sm">{props.video}</div>
              <p className="hidden text-xs text-zinc-500 sm:block">{EDITOR_WORDS.previewNote}</p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={view.add.disabled}
                  onClick={on.add}
                  className="focus-ring inline-flex h-8 items-center gap-2 rounded-lg border border-border px-3 text-xs font-medium hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 sm:h-10 sm:px-4 sm:text-sm"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {view.add.label}
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-border bg-white shadow-sm">
              {listOf(view.list, props)}
              {view.bar !== null && barOf(view.bar, on)}
            </div>
          </div>
        </div>
      </div>
    </FullWindow>
  );
}
