"use client";

// The lesson video editor (plan task E2f-2, step 6): frame E2 of the approved editor mock, over the
// wizard, on the lesson's live video. A thin shell: editor-shell.ts holds its rules, E2c's modules
// the edit, its frame and its body, and the views draw it. The editing preview (E2f-1) plays the
// video and hands over what an edit opens from and a handle on the element. The wizard hands down
// makeVersion, so no provider is read here. Save new version and Go back to the original post
// the body E2c builds; a version that starts closes the editor, and the upload tab shows it made.
// A version reopens with its stored pauses (reopenEdit, PTd-1), every use of the kept parts takes
// pausesCut, and Save new version sends the editor's state beside them. The Pauses group
// (PTd-2) reads the copy's audio once, in the tutor's browser, through the audio route and PTc's
// chunked reader, with one decoding context per reading; the slider then finds again at once from
// the loudness held. The newest edit lives in a ref, so a step or an answer that lands after an
// await starts from it; Close aborts the reading. Since the save mock's S3 the trim is set by the
// timeline's handles, typed times with their nudges, and Set start here and Set end here, each
// through trim-input.ts; the shell holds the text being typed, so the views keep no state.
import { useEffect, useReducer, useRef, useState } from "react";
import { browserLeaveTarget } from "@/components/layout/uploads-provider";
import { EditorVideo, type EditorVideoHandle, type PreviewMedia } from "@/components/lesson/uploaded-video/editor-video";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import type { TrimDraft, TrimHandlers } from "@/components/tutor/trim-controls";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { closeOnEscape } from "@/lib/captions/caption-editor-effects";
import { leaveQuestion } from "@/lib/captions/caption-editor-words";
import { editBody, sameKept, wholeBody } from "@/lib/media/edit-request";
import type { EditorState } from "@/lib/media/editor-state";
import type { EditRequestBody, RenderOutcome } from "@/lib/media/render-request";
import type { FetchFn } from "@/lib/media/upload-answers";
import { PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { useSessionHold } from "@/lib/session/session-holds";
import { warnWhile } from "@/lib/uploads/leave-warning";
import { ENVELOPE_RATE, loudnessOfM4a, type DecodeAt8k, type Envelope } from "@/lib/video/audio-envelope";
import {
  bringBack, cutMarked, DEFAULT_PAUSE_LEVEL, keptOf, markEnd, markStart, openEdit, undoCut, type Edit, type EditSource,
} from "@/lib/video/edit-cuts";
import { foundPauses, pausesCut, pausesView, reopenEdit, storedStateOf, withPauses, type PausesView } from "@/lib/video/edit-pauses";
import { requestEditorAudio, type EditorAudio } from "@/lib/video/editor-audio";
import { editorFrame } from "@/lib/video/editor-frame";
import { initialShellState, pollEditorVideo, shellReducer, versionStep, waitOf, type ShellAction, type ShellState } from "@/lib/video/editor-shell";
import { pausesFailedLine } from "@/lib/video/editor-words";
import { playEdit } from "@/lib/video/play-edit";
import { moveTrim, nudgeTrim, trimAt, trimKey, typeTrim, type TrimSide } from "@/lib/video/trim-input";
import type { Span } from "@/lib/video/video-editing";

export type LessonVideoEditorProps = {
  /** The live video the editor is open on. */
  readonly assetId: string;
  /** The wizard's lesson, which the new version is made for. */
  readonly lessonId: string;
  /** The lesson's title, for the heading and the video's accessible name. */
  readonly title: string;
  /** The lecture video's length cap in whole seconds, which the body is held to. */
  readonly maxDurationSeconds: number;
  /** The uploads provider's call for a new version of the live video. */
  readonly makeVersion: (assetId: string, lessonId: string, body: EditRequestBody) => Promise<RenderOutcome>;
  /** Closes the editor. */
  readonly onClose: () => void;
};

type State = ShellState<Edit, EditRequestBody>;
type Action = ShellAction<Edit, EditRequestBody>;
type Handlers = Omit<
  EditorViewProps, "title" | "frame" | "make" | "playing" | "now" | "preview" | "onClose" | "pauses" | "analysing" | "failedLine" | "trimDraft"
>;

const reduce = (state: State, action: Action): State => shellReducer(state, action);
const start = (): State => initialShellState<Edit, EditRequestBody>();
const ignore = (): void => undefined;
// The caption editor's question before leaving, without its sentence, which names captions (plan item 80).
const LEAVE = leaveQuestion(1, "");
const LEAVE_OPTIONS = Object.freeze({ title: LEAVE.title, confirmLabel: LEAVE.confirm, cancelLabel: LEAVE.cancel, danger: true });
// The audio route's limit on each request: the player's for its background requests (player-effects.ts's
// BACKGROUND_REQUEST_LIMIT_MS), written here, since no @/lib/player module is imported (L14).
const AUDIO_LIMIT_MS = 20_000;

/** The Pauses group before the first session, when the views draw no right column. */
const BEFORE_OPEN: PausesView = Object.freeze({ on: false, level: DEFAULT_PAUSE_LEVEL, line: null, note: null, candidates: 0, long: false });

// The pauses each edit cuts, worked out once for it: every step makes a new frozen Edit, so the edit itself is the key.
const CUT = new WeakMap<Edit, readonly Span[]>();

/** The pauses the edit cuts (pausesCut), which every use of its kept parts takes: the frame, Play the edit and the bodies. */
function cutOf(edit: Edit): readonly Span[] {
  const cached = CUT.get(edit);
  if (cached !== undefined) return cached;
  const cut = pausesCut(edit);
  CUT.set(edit, cut);
  return cut;
}

// The Pauses group's view of each edit, worked out once for it as CUT keeps its pauses: the playhead's poll renders
// four times a second, and pausesView counts the budget again each time.
const SHOWN = new WeakMap<Edit, PausesView>();

/** What the Pauses group shows for the edit (pausesView). */
function pausesShown(edit: Edit): PausesView {
  const cached = SHOWN.get(edit);
  if (cached !== undefined) return cached;
  const shown = pausesView(edit);
  SHOWN.set(edit, shown);
  return shown;
}

/** The edit's kept parts as E2c's body, the pauses cut taken out; null when it keeps nothing. */
const bodyOf = (edit: Edit): EditRequestBody | null => editBody(keptOf(edit, cutOf(edit)), edit.originalMs, edit.capSeconds);

/** What Save new version sends: the kept parts with the editor's state beside them, or the parts alone when no state fits (past 1,000 spans). */
function makeBodyOf(edit: Edit): EditRequestBody | null {
  const body = bodyOf(edit);
  const editor = body === null ? null : storedStateOf(edit);
  return body === null || editor === null ? body : { ...body, editor };
}

/** Whether the cuts differ from the live version's, as their bodies tell: what Close asks about, and what the leave box and the session hold follow. */
function cutsDiffer(edit: Edit | null): boolean {
  if (edit === null) return false;
  const { originalMs, capSeconds } = edit;
  const mine = bodyOf(edit);
  // The live version's own edit opens with the box off and cuts no pause, so its body takes none, as buttonsOf's
  // does (editor-frame.ts); through cutOf, the new edit made here at each render would work its pauses out again.
  const lives = editBody(keptOf(openEdit({ originalMs, kept: edit.live }, capSeconds)), originalMs, capSeconds);
  return mine === null || lives === null ? mine !== lives : !sameKept(mine.kept, lives.kept);
}

/**
 * One reading's decode: an ADTS chunk to 8 kHz mono, channel 0, as today's editor decodes a whole file
 * (video-editor.tsx). One context serves the reading's every chunk; it is made at the first, so a browser without
 * one fails inside PTc's reader, as unreadable. An arrow, since PTc never calls it off an object.
 */
function decoderAt8k(): DecodeAt8k {
  let context: OfflineAudioContext | null = null;
  return async (adts) => {
    if (context === null) context = new OfflineAudioContext(1, 1, ENVELOPE_RATE);
    return (await context.decodeAudioData(adts)).getChannelData(0);
  };
}

/** How a reading ended, as the shell needs it: the loudness, or a failure another try may mend (retry) or would not (noRetry). */
type ReadEnd = { readonly kind: "ok"; readonly envelope: Envelope } | { readonly kind: "retry" } | { readonly kind: "noRetry" };
const RETRY: ReadEnd = Object.freeze({ kind: "retry" });
const NO_RETRY: ReadEnd = Object.freeze({ kind: "noRetry" });
// The route's limiter (429) and a server fault (500 and over) may pass; signed out, no permission, the video gone,
// no M4A and any other refusal would not (O3, O7).
const retries = (status: number): boolean => status === 429 || status >= 500;

/**
 * The copy's loudness: the audio route's short-lived link, then PTc's chunked reader, which renews the link through
 * the route when a 403 says it has run out. The link goes to the reader alone. An abort ends as broke_off inside it,
 * which startReading never shows.
 */
async function readLoudness(assetId: string, signal: AbortSignal, fetchFn: FetchFn): Promise<ReadEnd> {
  const first = await requestEditorAudio(assetId, signal, fetchFn, AUDIO_LIMIT_MS);
  if (first.kind === "failed") return RETRY;
  if (first.kind === "refused") return retries(first.status) ? RETRY : NO_RETRY;
  const renew = async (): Promise<EditorAudio | null> => {
    const again = await requestEditorAudio(assetId, signal, fetchFn, AUDIO_LIMIT_MS);
    return again.kind === "ok" ? again.audio : null;
  };
  const read = await loudnessOfM4a({ audio: first.audio, renew, fetchFn, decode: decoderAt8k(), signal });
  if (read.kind === "ok") return read;
  return read.kind === "broke_off" ? RETRY : NO_RETRY;
}

/** What one reading needs from the shell: refs and stable setters only, so an old render's copy is safe. */
type Reading = {
  readonly assetId: string;
  readonly reading: { current: AbortController | null };
  readonly setAnalysing: (on: boolean) => void;
  readonly heard: (end: ReadEnd) => void;
};

/** Starts one reading unless one is out. A rejection counts as a failure another try may mend; an aborted reading (Close) touches nothing. */
function startReading({ assetId, reading, setAnalysing, heard }: Reading): void {
  if (reading.current !== null) return;
  const controller = new AbortController();
  reading.current = controller;
  setAnalysing(true);
  const finish = (end: ReadEnd): void => {
    if (controller.signal.aborted) return;
    reading.current = null;
    setAnalysing(false);
    heard(end);
  };
  // The global fetch, read as the reading starts: PTc calls it as a plain function, as the window's own needs.
  void readLoudness(assetId, controller.signal, fetch).then(finish, () => finish(RETRY));
}

/** The newest edit and play, for a step taken after an await or before the next render (decision 7). */
type Latest = { readonly edit: Edit | null; readonly playing: boolean };

/** What the editor's calls read, made afresh at each render. */
type Calls = {
  readonly props: LessonVideoEditorProps;
  readonly dispatch: (action: Action) => void;
  readonly standing: () => PreviewMedia | null;
  readonly open: { readonly current: boolean };
  /** True while a version call is out, so a second press sends nothing, and Close and Escape wait for its answer. */
  readonly calling: { current: boolean };
  /** True while the editor's question is open, so Escape answers the question alone. */
  readonly asking: { current: boolean };
  readonly changed: boolean;
  /** Written at every render and by every step, which each starts from. */
  readonly latest: { current: Latest };
  /** The copy's loudness once read, from which the Pauses group finds again at once. */
  readonly envelope: { current: Envelope | null };
  /** The reading out, which Close aborts; null when none is. */
  readonly reading: { current: AbortController | null };
  /** The level the shown pauses were found at: a failure goes back to it, and Save stores it while a reading is out (O8). */
  readonly shownLevel: { current: number };
  readonly setAnalysing: (on: boolean) => void;
  readonly setFailedLine: (line: string | null) => void;
  /** The text being typed in one of the Trim group's time boxes, or null to drop it. */
  readonly setTrimDraft: (draft: TrimDraft | null) => void;
};

/**
 * One version call at a time; its answer counts only while the editor is open. A signed-out answer pauses the
 * video before the player's card shows, and the edit's play ends with it.
 */
async function sendVersion(calls: Calls, body: EditRequestBody): Promise<void> {
  const { props, dispatch, calling } = calls;
  if (calling.current) return;
  calling.current = true;
  dispatch({ type: "sending", body });
  const outcome = await props.makeVersion(props.assetId, props.lessonId, body);
  calling.current = false;
  if (!calls.open.current) return;
  const step = versionStep(outcome);
  if (step === "close") {
    props.onClose();
    return;
  }
  if (step === "signedOut") calls.standing()?.pause();
  dispatch({ type: "answered", step, retryAfterMs: waitOf(outcome), at: Date.now() });
}

/**
 * Close and Escape: at once while the cuts are the live version's, else after the question; one question at a time,
 * and nothing once the editor has gone. Nothing while a version call is out either: its answer may close the editor,
 * which would leave the question over the wizard with neither answer doing anything (review S1, R4).
 */
async function closeEditor(calls: Calls): Promise<void> {
  const { asking, calling } = calls;
  if (asking.current || calling.current) return;
  if (calls.changed) {
    asking.current = true;
    try {
      if (!(await askConfirm("", LEAVE_OPTIONS))) return;
    } finally {
      asking.current = false;
    }
  }
  if (calls.open.current) calls.props.onClose();
}

/**
 * A change to the trim, the cuts or the pauses cut stops the edit's play, whose parts it no longer is, pausing the
 * video when the newest render or step left it playing (decision 8); one that changes nothing does nothing. It gives
 * back the new edit, for the trim's move.
 */
function changeTo(calls: Calls, next: Edit | null): Edit | null {
  const { latest } = calls;
  if (next === null || next === latest.current.edit) return null;
  if (latest.current.playing) calls.standing()?.pause();
  latest.current = { edit: next, playing: false };
  calls.dispatch({ type: "edited", edit: next });
  return next;
}

/** A step that keeps the edit's parts, as a mark does: the edit plays on. */
function markTo(calls: Calls, next: Edit): void {
  calls.latest.current = { ...calls.latest.current, edit: next };
  calls.dispatch({ type: "marked", edit: next });
}

/** A pause step or an answer from the newest edit, base: it stops the play only when the kept parts change, as their bodies tell. */
function changePauses(calls: Calls, base: Edit, next: Edit): void {
  if (next === base) return;
  const mine = bodyOf(next);
  const was = bodyOf(base);
  if (mine === null || was === null ? mine === was : sameKept(mine.kept, was.kept)) markTo(calls, next);
  else changeTo(calls, next);
}

/** Runs a pause step from the newest edit; before the first session there is none, and nothing happens. */
function onNewest(calls: Calls, step: (base: Edit) => void): void {
  const base = calls.latest.current.edit;
  if (base !== null) step(base);
}

/**
 * The reading's answer, applied to the newest edit (decision 7). Read: the loudness is kept, and the pauses are
 * found at the level the edit holds as it lands (decision 5). Failed: the line, while the box is on (O3); a first
 * reading's box goes back off, and a reopened version keeps its stored pauses at the level they were found at (O8).
 */
function heardOf(calls: Calls): (end: ReadEnd) => void {
  return (end) => onNewest(calls, (base) => {
    const { on, level, found } = base.pauses;
    if (end.kind === "ok") {
      calls.envelope.current = end.envelope;
      const next = withPauses(base, { on, level, found: foundPauses(end.envelope.values, level) });
      calls.shownLevel.current = next.pauses.level;
      changePauses(calls, base, next);
      return;
    }
    if (on) calls.setFailedLine(pausesFailedLine(end.kind, found !== null));
    const back = found === null ? { on: false, level, found } : { on, level: calls.shownLevel.current, found };
    changePauses(calls, base, withPauses(base, back));
  });
}

/** The Pauses group's two handlers, each from the newest edit, each clearing the last failure's line, which stays until the next try (O3). */
function pauseHandlersOf(calls: Calls): Pick<Handlers, "onPausesOn" | "onPauseLevel"> {
  const read = (): void =>
    startReading({ assetId: calls.props.assetId, reading: calls.reading, setAnalysing: calls.setAnalysing, heard: heardOf(calls) });
  // Found again at once from the loudness held; the shown level follows.
  const foundAt = (envelope: Envelope, level: number): readonly Span[] => {
    calls.shownLevel.current = level;
    return foundPauses(envelope.values, level);
  };
  return {
    onPausesOn: (on) => onNewest(calls, (base) => {
      calls.setFailedLine(null);
      const held = calls.envelope.current;
      const found = on && held !== null ? foundAt(held, base.pauses.level) : base.pauses.found;
      changePauses(calls, base, withPauses(base, { on, level: base.pauses.level, found }));
      // A reopened version, or one whose reading answered, shows what it has: only a tick with nothing found reads.
      if (on && held === null && found === null) read();
    }),
    onPauseLevel: (level) => onNewest(calls, (base) => {
      calls.setFailedLine(null);
      const held = calls.envelope.current;
      // Found at the level withPauses holds, a whole 0 to 20, never at the raw number.
      const moved = withPauses(base, { ...base.pauses, level });
      const found = held === null ? moved.pauses.found : foundAt(held, moved.pauses.level);
      changePauses(calls, base, withPauses(moved, { ...moved.pauses, found }));
      if (base.pauses.on && held === null) read();
    }),
  };
}

/** What the preview hands over at each session: what an edit opens from, and the version's stored state. */
type Session = EditSource & { readonly editor: EditorState | null };

/**
 * A session from the preview. A version made with the editor's state reopens with its pauses as pauses; any other
 * opens by today's rule (reopenEdit). The first session sets the level its pauses were found at; a renewal sets
 * nothing, as the reducer takes the first alone (O8).
 */
function openSession({ props, latest, shownLevel, dispatch }: Calls, source: Session): void {
  const next = reopenEdit(source, props.maxDurationSeconds, source.editor);
  if (latest.current.edit === null) shownLevel.current = next.pauses.level;
  dispatch({ type: "opened", edit: next });
}

/** Close stops the reading out, and clears it, so the open effect run again (Fast Refresh) can read again. */
function stopReading(reading: { current: AbortController | null }): void {
  reading.current?.abort();
  reading.current = null;
}

/**
 * Save's body, from the newest edit: none while the box waits for its first reading, as the frame holds Save then
 * (O1). While a reading is out, the level stored is the one the shown pauses were found at, with the same parts (O8).
 */
function makeNow({ latest, reading, shownLevel }: Calls): EditRequestBody | null {
  const base = latest.current.edit;
  if (base === null || (base.pauses.on && base.pauses.found === null)) return null;
  return makeBodyOf(reading.current === null ? base : withPauses(base, { ...base.pauses, level: shownLevel.current }));
}

/** A change to the trim or the cuts, from the newest edit, which a step from an old tree would otherwise undo. */
function changeFrom(calls: Calls, step: (current: Edit) => Edit): Edit | null {
  const base = calls.latest.current.edit;
  return changeTo(calls, base === null ? null : step(base));
}

/**
 * A move of one end of the trim, from the newest edit. The video then shows the new start or end, so the tutor sees
 * where the new version starts or ends, as the sliders' moves did (S3's notes); a move that changes nothing leaves it.
 */
function trimTo(calls: Calls, side: TrimSide, step: (current: Edit) => Edit): void {
  const next = changeFrom(calls, step);
  const element = calls.standing();
  if (next !== null && element !== null) element.currentTime = trimAt(next, side);
}

/**
 * The trim's inputs (the save mock's S3), each through trim-input.ts, which holds every move as edit-cuts.ts does: to
 * the video, and the start half a second before the end. A drag, a key, a nudge and a time typed with Enter show the
 * new end in the video. A time committed by leaving its box leaves the video where it stands: the click that left the
 * box may be Set ... here or a mark, which reads where the video stands (the review of 11 Dec). A typed time drops the
 * draft whatever it was, so a refused one shows the last good time again. Set start here and Set end here take where
 * the video stands, as Mark start and Mark end do, and leave it there; with no video standing they do nothing. A click
 * on the timeline moves the video alone.
 */
function trimHandlersOf(calls: Calls): TrimHandlers {
  const { standing, setTrimDraft } = calls;
  return {
    move: (side, seconds) => trimTo(calls, side, (current) => moveTrim(current, side, seconds)),
    key: (side, key) => trimTo(calls, side, (current) => trimKey(current, side, key) ?? current),
    nudge: (side, step) => trimTo(calls, side, (current) => nudgeTrim(current, side, step)),
    type: (side, text) => {
      setTrimDraft(null);
      trimTo(calls, side, (current) => typeTrim(current, side, text));
    },
    leave: (side, text) => {
      setTrimDraft(null);
      changeFrom(calls, (current) => typeTrim(current, side, text));
    },
    here: (side) => {
      const element = standing();
      if (element !== null) changeFrom(calls, (current) => moveTrim(current, side, element.currentTime));
    },
    draft: setTrimDraft,
    seek: (seconds) => {
      const element = standing();
      if (element !== null) element.currentTime = seconds;
    },
  };
}

function handlersOf(calls: Calls, { make, signedOut }: State): Handlers {
  const { dispatch, standing, latest } = calls;
  const send = (body: EditRequestBody | null): void => {
    if (body !== null) void sendVersion(calls, body);
  };
  // A mark reads where the standing video is, and keeps the edit playing.
  const mark = (step: (current: Edit, seconds: number) => Edit): void => {
    const element = standing();
    const base = latest.current.edit;
    if (base !== null && element !== null) markTo(calls, step(base, element.currentTime));
  };
  // Signed out, the video is only hidden under the player's card, so neither play button plays it.
  return {
    onPlayEdit: () => {
      if (!signedOut) dispatch({ type: "playEdit" });
    },
    onPlayOriginal: () => {
      if (signedOut) return;
      dispatch({ type: "playOriginal" });
      void standing()?.play().catch(ignore);
    },
    onMake: () => send(makeNow(calls)),
    onGoBack: () => {
      const base = latest.current.edit;
      send(base === null ? null : wholeBody(base.originalMs, base.capSeconds));
    },
    onTryAgain: () => send(make.kind === "failed" ? make.body : null),
    onTrim: trimHandlersOf(calls),
    onMarkStart: () => mark(markStart),
    onMarkEnd: () => mark(markEnd),
    onCut: () => changeFrom(calls, cutMarked),
    onBringBack: (id) => changeFrom(calls, (current) => bringBack(current, id)),
    onUndo: (id) => changeFrom(calls, (current) => undoCut(current, id)),
    ...pauseHandlersOf(calls),
  };
}

export function LessonVideoEditor(props: LessonVideoEditorProps) {
  const { assetId, title, onClose } = props;
  const [state, dispatch] = useReducer(reduce, undefined, start);
  // Whether the copy's audio is being read, and the line of the last reading that failed, until the next try.
  const [analysing, setAnalysing] = useState(false);
  const [failedLine, setFailedLine] = useState<string | null>(null);
  // The text being typed in one of the Trim group's time boxes (the save mock's S3), until Enter, leaving the box or Escape.
  const [trimDraft, setTrimDraft] = useState<TrimDraft | null>(null);
  const video = useRef<EditorVideoHandle | null>(null);
  const open = useRef(false);
  const calling = useRef(false);
  const asking = useRef(false);
  const closing = useRef<() => void>(ignore);
  const standing = (): PreviewMedia | null => video.current?.media() ?? null;
  const { edit, make, signedOut, playing, position } = state;
  const latest = useRef<Latest>({ edit, playing });
  latest.current = { edit, playing };
  const envelope = useRef<Envelope | null>(null);
  const reading = useRef<AbortController | null>(null);
  const shownLevel = useRef(DEFAULT_PAUSE_LEVEL);
  // The cuts differ from the live version's: Close asks first, the browser's own leave box is on, and the session is held.
  const changed = cutsDiffer(edit);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      stopReading(reading);
    };
  }, []);
  useEffect(() => pollEditorVideo({ media: standing, every: window.setInterval, stop: window.clearInterval, dispatch }), []);
  // Keyed on the play alone: a mark keeps the engine, and any other change ends the play first.
  useEffect(() => (playing && edit !== null
    ? playEdit({ media: standing, kept: keptOf(edit, cutOf(edit)), setTimer: window.setTimeout, clearTimer: window.clearTimeout, onDone: () => dispatch({ type: "ended" }) })
    : undefined), [playing]);
  useEffect(() => (changed ? warnWhile(browserLeaveTarget()) : undefined), [changed]);
  useEffect(() => closeOnEscape({ doc: document, asking, onClose: () => closing.current() }), []);
  useSessionHold(changed ? PAUSED_HOLD_MS : null);
  const calls: Calls = {
    props, dispatch, standing, open, calling, asking, changed, latest, envelope, reading, shownLevel, setAnalysing, setFailedLine, setTrimDraft,
  };
  // Set at every render, as the caption editor sets its own, so Escape runs this render's close.
  closing.current = () => void closeEditor(calls);
  const opened = (source: Session): void => openSession(calls, source);
  const handed = (handle: EditorVideoHandle | null): void => {
    video.current = handle;
  };
  const preview = <EditorVideo key={assetId} assetId={assetId} title={title} signedOut={signedOut} onSession={opened} onHandle={handed} onGone={onClose} />;
  return editorView({
    title, frame: edit === null ? null : editorFrame(edit, cutOf(edit), position ?? 0), make, playing, now: Date.now(), preview,
    pauses: edit === null ? BEFORE_OPEN : pausesShown(edit), analysing, failedLine, trimDraft,
    ...handlersOf(calls, state), onClose: () => closing.current(),
  });
}
