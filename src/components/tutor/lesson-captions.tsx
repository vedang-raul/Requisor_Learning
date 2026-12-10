"use client";

// The Captions area in the ready video's box (plan task 5.1g; frames C1 to C5 of the approved captions mock). It only
// draws and carries. What shows is captions-area-view.ts's view of captions-area.ts's state; every word is
// caption-words.ts's or comes with that view; the three calls are caption-requests.ts's. It keeps what only a browser
// can: the hidden picker, the call that is out, and whether the area is still on the page. captionsAreaTree is a plain
// function that calls no hook, so a test reads every handler from the tree it returns; LessonCaptions is the thin
// component that holds the rules' state.
// 5.2c adds each row's Edit, which hands the wizard what to open the caption editor on. 5.3d draws the automatic
// captions' line or card with Try again, an automatic row's chip and nudge, and an edited video's list with Remove only,
// and the area waits while a new version of the video is being made.
import { useEffect, useReducer, useRef, type ChangeEvent, type ReactNode, type Ref } from "react";
import { AlertCircle, Captions, CheckCircle2, FileText, Info, Loader2, Lock, MicOff, Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  emptyCaptionsArea, readChosenFile, stepCaptionsArea, type AreaEvent, type AreaRead, type AreaState, type CaptionCall, type PickTarget,
} from "@/lib/captions/captions-area";
import {
  captionsAreaView, type AreaView, type AutoView, type CardView, type FormView, type NoticeView, type RowView,
} from "@/lib/captions/captions-area-view";
import {
  requestAutoCaptions, requestCaptionRemove, requestCaptionSave, CAPTION_CALL_LIMIT_MS, CAPTION_SAVE_LIMIT_MS,
} from "@/lib/captions/caption-requests";
import { CAPTIONS_AREA, CAPTION_DOT, CAPTION_FORM, CARD_BUTTONS, type RemoveQuestion } from "@/lib/captions/caption-words";
import { editTargetOf, type CaptionEditTarget } from "@/lib/captions/caption-editor-effects";
import { versionBeingMade } from "@/lib/uploads/uploads-store";
import type { LiveVideo } from "@/lib/uploads/types";

/** What the picker offers: .vtt and .srt by extension, and WebVTT by type, as the old editor's picker does. */
export const CAPTION_ACCEPT = ".vtt,.srt,text/vtt";

export type LessonCaptionsProps = {
  /** The wizard's lesson, which the caption calls name. */
  readonly lessonId: string;
  /** The lesson's live video as the uploads provider last read it, or null. */
  readonly live: LiveVideo | null;
  /** When that read was sent (LessonEntry.sentAt). Null before any answered. */
  readonly readAt: number | null;
  /** Date.now() from the wizard's render, which each status read repeats, so "Updated" needs no timer. */
  readonly now: number;
  /** The page saves, a pick prepares, or Try again's or a Cancel's call is out: the area's buttons wait, as U5's do. */
  readonly waiting: boolean;
  /** C5's question in the app's confirm box. True for Remove captions. */
  readonly confirmRemove: (question: RemoveQuestion) => Promise<boolean>;
  /** C4 o's Reload course. */
  readonly onReload: () => void;
  /** Edit on a language's row: the wizard opens the caption editor on it (plan task 5.2c). */
  readonly onEdit: (target: CaptionEditTarget) => void;
};

/** What the area's buttons and fields do. LessonCaptions makes them; a test hands stand-ins. */
export type CaptionsAreaActions = {
  readonly pick: (target: PickTarget) => void;
  readonly language: (code: string) => void;
  readonly name: (value: string) => void;
  readonly submit: () => void;
  readonly cancel: () => void;
  readonly remove: (row: RowView) => void;
  readonly reload: () => void;
  readonly edit: (row: RowView) => void;
  /** The failed automatic captions' Try again (A3). */
  readonly tryAgain: () => void;
};

/** A view the area draws: every one but "none", which draws nothing at all. */
type DrawnView = Exclude<AreaView, { readonly kind: "none" }>;

const ADD: PickTarget = Object.freeze({ mode: "add" });
/** The name's red line, which the field points at. One area shows at a time, so the id is never repeated, as take-panel.tsx says of its own. */
const NAME_ERROR_ID = "caption-name-error";
// The tab's two card tones (upload-video-tab.tsx), copied, as take-panel.tsx keeps its own card.
const TONES: Readonly<Record<CardView["tone"], string>> = {
  red: "rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800",
  amber: "rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900",
};

/** The area's title, with the captions icon (mock:518). */
function titleLine(): ReactNode {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-zinc-900">
      <Captions className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden="true" />
      {CAPTIONS_AREA.title}
    </p>
  );
}

/** The line under the title: C1's empty line, or C3's intro. */
const introLine = (text: string): ReactNode => <p className="mt-1 text-sm text-zinc-600">{text}</p>;

/** C3's last line (mock:769), whose second sentence the view words for auto mode (A8 b). */
const belongsLine = (text: string): ReactNode => <p className="mt-3 text-xs text-zinc-500">{text}</p>;

/** E4's line over an edited video's rows, plain small text with no icon (editor.html:567; A7, A9 c). */
const movedLine = (text: string): ReactNode => <p className="mt-3 text-xs text-zinc-600">{text}</p>;

/** A line under a field. */
const hintLine = (text: string | null): ReactNode => (text === null ? null : <p className="mt-1 text-xs text-zinc-500">{text}</p>);

/** A language's code, as the mock's chip draws it (mock:332). */
const codeChip = (code: string): ReactNode => (
  <span className="rounded-md bg-zinc-100 px-1.5 py-px font-mono text-[11px] font-semibold text-zinc-700">{code}</span>
);

/** Add captions and Add another language: the picker, for a new language. */
function addButton(label: string, on: CaptionsAreaActions, off: boolean): ReactNode {
  return (
    <Button type="button" size="sm" variant="outline" disabled={off} onClick={() => on.pick(ADD)}>
      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </Button>
  );
}

/** A card's buttons, in the order its view gives them. Choose another file picks for the card's target, so it needs one. */
function cardButtons({ actions, target }: CardView, on: CaptionsAreaActions, off: boolean): readonly ReactNode[] {
  return actions.flatMap((action): ReactNode[] => {
    // The failed automatic captions' Try again asks for a new job; card m's below sends the open form again.
    if (action === "try_again") return [<Button key={action} type="button" size="sm" disabled={off} onClick={on.tryAgain}>{CARD_BUTTONS.retry}</Button>];
    if (action === "retry") return [<Button key={action} type="button" size="sm" disabled={off} onClick={on.submit}>{CARD_BUTTONS.retry}</Button>];
    // Reload course starts nothing that a call or the page's save could clash with, so it never waits.
    if (action === "reload") return [<Button key={action} type="button" size="sm" onClick={on.reload}>{CARD_BUTTONS.reload}</Button>];
    if (target === null) return [];
    return [<Button key={action} type="button" size="sm" variant="outline" disabled={off} onClick={() => on.pick(target)}>{CARD_BUTTONS.choose}</Button>];
  });
}

/** A card of C4 (mock:870-1044), as the tab draws its cards: the first line in bold, then the others, then the buttons. l draws a lock (mock:997). */
function cardView(card: CardView, on: CaptionsAreaActions, off: boolean): ReactNode {
  const [title, ...rest] = card.lines;
  const buttons = cardButtons(card, on, off);
  const Icon = card.lock ? Lock : AlertCircle;
  return (
    <div className="mt-3">
      <div role="alert" className={TONES[card.tone]}>
        <div className="flex items-start gap-3">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold">{title}</p>
            {rest.map((line) => <p key={line}>{line}</p>)}
            {buttons.length > 0 && <div className="flex flex-wrap gap-2 pt-2">{buttons}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The list's notice: a card; C3's result (mock:748-754), its first line in bold; or C5 b's note (mock:1089), in the tab's kept note's look. */
function noticeView(notice: NoticeView, on: CaptionsAreaActions, off: boolean): ReactNode {
  if (notice.kind === "card") return cardView(notice.card, on, off);
  if (notice.kind === "removed") {
    return <p role="status" className="mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800">{notice.line}</p>;
  }
  const [first, ...rest] = notice.lines;
  return (
    <div role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">{first}</p>
          {rest.map((line) => <p key={line}>{line}</p>)}
        </div>
      </div>
    </div>
  );
}

/**
 * The automatic captions' line or card (A1, A3, A4): the making line with a spinner in the primary tint, the no-speech
 * line in grey, or the failed card. Both lines are status lines, so a screen reader reads them out as they come.
 */
function autoLine(auto: AutoView | null, on: CaptionsAreaActions, off: boolean): ReactNode {
  if (auto === null) return null;
  if (auto.kind === "card") return cardView(auto.card, on, off);
  const making = auto.kind === "making";
  const look = making ? "border-primary/20 bg-primary/5 text-zinc-800" : "border-zinc-200 bg-zinc-50 text-zinc-700";
  return (
    <div role="status" className={`mt-3 rounded-xl border px-3.5 py-3 text-sm ${look}`}>
      <div className="flex items-start gap-2">
        {making
          ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
          : <MicOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
        <p>{auto.line}</p>
      </div>
    </div>
  );
}

/**
 * A row's Edit, Replace and Remove, each named for its language (mock:758, :762, :852). Edit shows only where the view
 * gives its words. An edited video's row has Remove alone (A7).
 */
function rowButtons(row: RowView, on: CaptionsAreaActions, off: boolean, removeOnly: boolean): ReactNode {
  return (
    <div className="flex flex-wrap gap-1.5">
      {!removeOnly && row.edit !== null && (
        <Button type="button" size="sm" variant="outline" disabled={off} aria-label={row.edit.name} onClick={() => on.edit(row)}>
          {row.edit.label}
        </Button>
      )}
      {!removeOnly && (
        <Button
          type="button" size="sm" variant="outline" disabled={off} aria-label={row.labels.replace}
          onClick={() => on.pick({ mode: "replace", language: row.language })}
        >
          {CAPTIONS_AREA.replace}
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" disabled={off} aria-label={row.labels.remove} onClick={() => on.remove(row)}>
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        {CAPTIONS_AREA.remove}
      </Button>
    </div>
  );
}

/**
 * The rows (mock:755-764): the name learners see in bold, with an automatic row's grey chip after it (A2), then the code,
 * the count and the last update. The nudge, where the view gives one, takes its own line under the buttons. A locked
 * list's rows have no buttons (Q7).
 */
function rowsView(rows: readonly RowView[], on: CaptionsAreaActions | null, off: boolean, removeOnly = false): ReactNode {
  return (
    <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-white">
      {rows.map((row) => (
        <li key={row.language} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-sm font-semibold text-zinc-900">{row.name}</p>
              {row.chip !== null && (
                <span className="whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-600">{row.chip}</span>
              )}
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              {codeChip(row.language)}
              {CAPTION_DOT}
              {row.count}
              {row.updated !== null && <>{CAPTION_DOT}{row.updated}</>}
            </p>
          </div>
          {on !== null && rowButtons(row, on, off, removeOnly)}
          {row.nudge !== null && (
            <p className="flex basis-full items-start gap-1.5 text-xs text-zinc-600">
              <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{row.nudge}</span>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The Language field: a choice from the fixed list (mock:618-623), or, in a Replace form, the row's language as text (mock:685). */
function languageField({ language, sending }: FormView, on: CaptionsAreaActions): ReactNode {
  if (language.kind === "fixed") {
    return (
      <div>
        <p className="mb-1.5 text-sm font-medium text-zinc-800">{CAPTION_FORM.language}</p>
        <p className="flex h-10 items-center gap-1.5 text-sm text-zinc-900">
          {language.name}
          {codeChip(language.code)}
        </p>
      </div>
    );
  }
  // The empty first choice shows only while nothing is chosen, and has no words: the split's stopgap.
  return (
    <div>
      <label className="block text-sm font-medium text-zinc-800">
        <span className="mb-1.5 block">{CAPTION_FORM.language}</span>
        <select
          className="focus-ring h-10 w-full rounded-xl border border-border bg-white px-3 text-sm text-zinc-900 disabled:bg-zinc-100 disabled:text-zinc-500"
          value={language.value} disabled={sending} onChange={(event) => on.language(event.target.value)}
        >
          {language.value === "" && <option value="" />}
          {language.options.map(({ code, label, disabled }) => <option key={code} value={code} disabled={disabled}>{label}</option>)}
        </select>
      </label>
      {hintLine(language.hint)}
    </div>
  );
}

/** The Name field (mock:624-629), its count inside it; C2 e's red line takes the hint's place under it (mock:703-710). */
function nameField({ name, sending }: FormView, on: CaptionsAreaActions, nameRef: Ref<HTMLInputElement> | undefined): ReactNode {
  const invalid = name.error !== null;
  // No maxLength: a longer name is refused with its count, never cut (mock:720).
  const field = ["pr-16", invalid ? "border-red-600 shadow-[0_0_0_3px_rgba(220,38,38,0.12)]" : "", sending ? "bg-zinc-100 text-zinc-500" : ""]
    .filter((part) => part !== "").join(" ");
  return (
    <div>
      <label className="block text-sm font-medium text-zinc-800">
        <span className="mb-1.5 block">{CAPTION_FORM.name}</span>
        <span className="relative block">
          <Input
            ref={nameRef} value={name.value} disabled={sending} aria-invalid={invalid} aria-describedby={invalid ? NAME_ERROR_ID : undefined}
            onChange={(event) => on.name(event.target.value)} className={field}
          />
          {name.count !== null && (
            <span className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs ${name.over ? "font-semibold text-red-700" : "text-zinc-500"}`}>
              {name.count}
            </span>
          )}
        </span>
      </label>
      {invalid ? <p id={NAME_ERROR_ID} className="mt-1.5 text-xs text-red-700">{name.error}</p> : hintLine(name.hint)}
    </div>
  );
}

/**
 * The form (C2; mock:613-633, :661-672, :681-693), named by its heading. While its save is out the view drops the hints,
 * the note and the count, and this function leaves out Choose another file and Cancel (form.sending).
 */
function formView(form: FormView, on: CaptionsAreaActions, off: boolean, nameRef: Ref<HTMLInputElement> | undefined): ReactNode {
  return (
    <div role="group" aria-label={form.heading} className="mt-3 space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5">
      <p className="text-sm font-semibold text-zinc-900">{form.heading}</p>
      <div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <FileText className="h-[18px] w-[18px] shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 truncate text-sm font-semibold text-zinc-900">{form.fileName}</span>
          <span className="text-xs text-zinc-500">{form.sizeText}</span>
          {!form.sending && (
            <Button type="button" size="sm" variant="outline" className="sm:ml-auto" disabled={off} onClick={() => on.pick(form.target)}>
              {CAPTION_FORM.chooseAnother}
            </Button>
          )}
        </div>
        {hintLine(form.fileHint)}
      </div>
      <div className={form.fileHint === null ? "grid gap-3 sm:grid-cols-2" : "space-y-3"}>
        {languageField(form, on)}
        {nameField(form, on, nameRef)}
      </div>
      {form.note !== null && <p className="text-sm text-zinc-700">{form.note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={off || form.submit.disabled} onClick={on.submit}>
          {form.sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Upload className="h-3.5 w-3.5" aria-hidden="true" />}
          {form.submit.label}
        </Button>
        {form.status !== null && <span role="status" className="text-xs text-zinc-500">{form.status}</span>}
        {!form.sending && <Button type="button" size="sm" variant="ghost" onClick={on.cancel}>{CAPTION_FORM.cancel}</Button>}
      </div>
    </div>
  );
}

type ViewOf<K extends DrawnView["kind"]> = Extract<DrawnView, { readonly kind: K }>;

/** C1: the title, the automatic captions' line or card, a card, the empty line and Add captions. */
function emptyTree(view: ViewOf<"empty">, on: CaptionsAreaActions, waiting: boolean): ReactNode {
  const off = waiting || view.busy;
  return (
    <>
      {titleLine()}
      {autoLine(view.auto, on, off)}
      {view.card !== null && cardView(view.card, on, off)}
      {introLine(CAPTIONS_AREA.empty)}
      <div className="mt-3 flex flex-wrap gap-2">{addButton(CAPTIONS_AREA.add, on, off)}</div>
    </>
  );
}

/** C3: the intro, the automatic captions' line or card, the notice, the rows, the foot and the belongs line. */
function listTree(view: ViewOf<"list">, on: CaptionsAreaActions, waiting: boolean): ReactNode {
  const off = waiting || view.busy;
  return (
    <>
      {titleLine()}
      {introLine(CAPTIONS_AREA.intro)}
      {autoLine(view.auto, on, off)}
      {view.notice !== null && noticeView(view.notice, on, off)}
      {rowsView(view.rows, on, off)}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {view.canAdd && addButton(CAPTIONS_AREA.addAnother, on, off)}
        <span className="text-xs text-zinc-500">{view.countLine}</span>
      </div>
      {belongsLine(view.belongs)}
    </>
  );
}

/** An edited video (A7): E4's line with the edited video's limit over the rows, each with Remove alone; no Add and no count. */
function editedTree(view: ViewOf<"edited">, on: CaptionsAreaActions, waiting: boolean): ReactNode {
  const off = waiting || view.busy;
  return (
    <>
      {titleLine()}
      {introLine(CAPTIONS_AREA.intro)}
      {autoLine(view.auto, on, off)}
      {view.notice !== null && noticeView(view.notice, on, off)}
      {movedLine(view.moved)}
      {rowsView(view.rows, on, off, true)}
      {belongsLine(view.belongs)}
    </>
  );
}

/** An edited video with no rows (A7 c): the making line or the failed card, a card under it, then why nothing can be uploaded. */
function editedEmptyTree(view: ViewOf<"edited_empty">, on: CaptionsAreaActions, waiting: boolean): ReactNode {
  const off = waiting || view.busy;
  return (
    <>
      {titleLine()}
      {autoLine(view.auto, on, off)}
      {view.card !== null && cardView(view.card, on, off)}
      <p className="mt-2 text-sm text-zinc-600">{view.line}</p>
    </>
  );
}

/** A co-tutor's list (Q7; A9): the news lines and E4's line above the rows, which have no buttons, then the lock line. */
function lockedTree(view: ViewOf<"locked">, on: CaptionsAreaActions): ReactNode {
  return (
    <>
      {titleLine()}
      {introLine(CAPTIONS_AREA.intro)}
      {autoLine(view.auto, on, true)}
      {view.moved !== null && movedLine(view.moved)}
      {rowsView(view.rows, null, true)}
      <p className="mt-3 flex items-start gap-2 text-xs text-zinc-600">
        <Lock className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{CAPTIONS_AREA.locked}</span>
      </p>
      {belongsLine(view.belongs)}
    </>
  );
}

function formTree(view: ViewOf<"form">, on: CaptionsAreaActions, waiting: boolean, nameRef: Ref<HTMLInputElement> | undefined): ReactNode {
  return (
    <>
      {titleLine()}
      {view.card !== null && cardView(view.card, on, waiting)}
      {formView(view.form, on, waiting, nameRef)}
    </>
  );
}

/**
 * What the area draws for a view, top to bottom. Every button that starts something waits while waiting is true and,
 * in the list, the empty area and an edited video's, while the view says a call is out; Cancel and Reload course start
 * nothing and stay on. The fields stay on while the page saves. nameRef is the Name field's, for the focus a refused
 * name asks for.
 */
export function captionsAreaTree(view: DrawnView, on: CaptionsAreaActions, waiting: boolean, nameRef?: Ref<HTMLInputElement>): ReactNode {
  switch (view.kind) {
    case "empty":
      return emptyTree(view, on, waiting);
    case "list":
      return listTree(view, on, waiting);
    case "edited":
      return editedTree(view, on, waiting);
    case "edited_empty":
      return editedEmptyTree(view, on, waiting);
    case "locked":
      return lockedTree(view, on);
    case "form":
      return formTree(view, on, waiting, nameRef);
  }
}

/**
 * The read the rules take from the wizard's props: null before any status read has answered. The one place the lock
 * flag is read, and whether a new version is being made, by the uploads store's own rule.
 */
function readOf({ live, readAt }: LessonCaptionsProps): AreaRead | null {
  if (readAt === null) return null;
  return {
    assetId: live?.assetId ?? null, captions: live?.captions ?? null, canChangeCaptions: live?.canChangeCaptions ?? null,
    autoCaptions: live?.autoCaptions ?? null, captionLengthMs: live?.captionLengthMs ?? null, durationMs: live?.durationMs ?? null,
    versionBeingMade: versionBeingMade(live), sentAt: readAt,
  };
}

/** Makes a step's call, and gives the event that hands its answer to the rules, stamped with the time it came. */
async function answerOf(call: CaptionCall, lessonId: string, signal: AbortSignal): Promise<AreaEvent> {
  switch (call.kind) {
    case "save": {
      const outcome = await requestCaptionSave(lessonId, call.language, call.body, signal, fetch, CAPTION_SAVE_LIMIT_MS);
      return { type: "save_answered", id: call.id, outcome, at: Date.now() };
    }
    case "remove": {
      const outcome = await requestCaptionRemove(lessonId, call.language, signal, fetch, CAPTION_CALL_LIMIT_MS);
      return { type: "remove_answered", id: call.id, outcome, at: Date.now() };
    }
    case "auto": {
      const outcome = await requestAutoCaptions(lessonId, signal, fetch, CAPTION_CALL_LIMIT_MS);
      return { type: "try_again_answered", id: call.id, outcome, at: Date.now() };
    }
  }
}

/** The browser's language for the Language field's start (mock:719), or null where there is none. Read at a pick, never while rendering. */
function browserLanguage(): string | null {
  if (typeof navigator === "undefined" || typeof navigator.language !== "string") return null;
  return navigator.language;
}

export function LessonCaptions(props: LessonCaptionsProps) {
  // The rules' state. The ref holds the newest one, so a press or an answer that comes before the next render
  // steps from it and never from a render's copy; the counter only asks React to draw again.
  const area = useRef<AreaState>(emptyCaptionsArea());
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const inputRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // What the picker's next file is for, the call that is out, and whether the area is on the page.
  const pickRef = useRef<PickTarget>(ADD);
  const callRef = useRef<AbortController | null>(null);
  const openRef = useRef(false);
  // Set on every mount, as Strict Mode mounts twice in development. A call still out when the area goes is
  // aborted and its answer dropped: if the server saved the file, the next status read lists it.
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
      callRef.current?.abort();
    };
  }, []);
  // Each render first hands the rules the provider's last read. The step gives back the very same state unless
  // the read is newer, so this is safe on every render, a server's and Strict Mode's second one included.
  const read = readOf(props);
  if (read !== null) area.current = stepCaptionsArea(area.current, { type: "read", read }).state;
  const view = captionsAreaView(area.current, props.now);
  const focus = view.kind === "form" ? view.form.name.focus : 0;
  // The rules raise the count when a press finds the name can't be used: the field takes focus (mock:721).
  useEffect(() => {
    if (focus > 0) nameRef.current?.focus();
  }, [focus]);
  if (view.kind === "none") return null;

  /** One step of the rules from the newest state: draw again when it changed, and make the call it hands back. */
  function step(event: AreaEvent): void {
    const { state, call } = stepCaptionsArea(area.current, event);
    if (state === area.current) return;
    area.current = state;
    redraw();
    if (call !== null) void make(call);
  }

  /** Makes the one call a step handed back, and steps again with its answer, unless the area has gone. */
  async function make(call: CaptionCall): Promise<void> {
    const control = new AbortController();
    callRef.current = control;
    try {
      const answer = await answerOf(call, props.lessonId, control.signal);
      if (openRef.current) step(answer);
    } finally {
      // Another video starts the rules afresh, and a call made for it since is the one the cleanup must abort.
      if (callRef.current === control) callRef.current = null;
    }
  }

  /** Opens the hidden picker for the target. Outside a browser there is no input behind the ref. */
  function pick(target: PickTarget): void {
    pickRef.current = target;
    inputRef.current?.click();
  }

  async function onPicked(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0] ?? null;
    // Emptied after each pick, so choosing the same file again still fires a change.
    event.target.value = "";
    if (file === null) return;
    const target = pickRef.current;
    const chosen = await readChosenFile(file);
    if (!openRef.current) return;
    step(chosen.ok
      ? { type: "picked", target, file: chosen.file, browserLanguage: browserLanguage() }
      : { type: "pick_refused", target, reason: chosen.reason });
  }

  /** C5's question first, in the wizard's confirm box; the removal goes only on Remove captions, and only while the area is on the page. */
  async function remove(row: RowView): Promise<void> {
    if (!(await props.confirmRemove(row.question)) || !openRef.current) return;
    step({ type: "remove", language: row.language });
  }

  /**
   * Edit on a row: the wizard opens the caption editor on that row's language. The length comes from the area's
   * newest state, which keeps the last list's when a later read could not list captions; nothing opens without one.
   */
  function edit(row: RowView): void {
    const target = editTargetOf(row, { captionLengthMs: area.current.listed?.captionLengthMs ?? null, durationMs: area.current.durationMs });
    if (target !== null) props.onEdit(target);
  }

  const on: CaptionsAreaActions = {
    pick, language: (code) => step({ type: "language", code }), name: (value) => step({ type: "name", value }),
    submit: () => step({ type: "submit" }), cancel: () => step({ type: "cancel" }), remove: (row) => void remove(row), reload: props.onReload, edit,
    tryAgain: () => step({ type: "try_again" }),
  };
  // While a new version is being made the rules refuse every press (the 5.R review's ruling), and the buttons say so.
  const waiting = props.waiting || area.current.versionBeingMade;
  return (
    <div className="mt-4 border-t border-border pt-3.5">
      <input ref={inputRef} type="file" accept={CAPTION_ACCEPT} className="hidden" onChange={(event) => void onPicked(event)} />
      {captionsAreaTree(view, on, waiting, nameRef)}
    </div>
  );
}
