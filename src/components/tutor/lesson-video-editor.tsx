"use client";

// The lesson video editor (plan task E2f-2, step 6): frame E2 of the approved editor mock, over the
// wizard, on the lesson's live video. A thin shell: editor-shell.ts holds its rules, E2c's modules
// the edit, its frame and its body, and the views draw it. The editing preview (E2f-1) plays the
// video and hands over what an edit opens from and a handle on the element. The wizard hands down
// makeVersion, so no provider is read here. Make the new version and Go back to the original post
// the body E2c builds; a version that starts closes the editor, and the upload tab shows it made.
// A version reopens with its stored pauses (reopenEdit, PTd-1), every use of the kept parts takes
// pausesCut, and Make the new version sends the editor's state beside them.
import { useEffect, useReducer, useRef } from "react";
import { browserLeaveTarget } from "@/components/layout/uploads-provider";
import { EditorVideo, type EditorVideoHandle, type PreviewMedia } from "@/components/lesson/uploaded-video/editor-video";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { closeOnEscape } from "@/lib/captions/caption-editor-effects";
import { leaveQuestion } from "@/lib/captions/caption-editor-words";
import { editBody, sameKept, wholeBody } from "@/lib/media/edit-request";
import type { EditorState } from "@/lib/media/editor-state";
import type { EditRequestBody, RenderOutcome } from "@/lib/media/render-request";
import { PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { useSessionHold } from "@/lib/session/session-holds";
import { warnWhile } from "@/lib/uploads/leave-warning";
import {
  bringBack, cutMarked, keptOf, markEnd, markStart, openEdit, setTrimEnd, setTrimStart, undoCut, type Edit, type EditSource,
} from "@/lib/video/edit-cuts";
import { pausesCut, reopenEdit, storedStateOf } from "@/lib/video/edit-pauses";
import { editorFrame } from "@/lib/video/editor-frame";
import { initialShellState, pollEditorVideo, shellReducer, versionStep, waitOf, type ShellAction, type ShellState } from "@/lib/video/editor-shell";
import { playEdit } from "@/lib/video/play-edit";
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
type Handlers = Omit<EditorViewProps, "title" | "frame" | "make" | "playing" | "now" | "preview" | "onClose">;

const reduce = (state: State, action: Action): State => shellReducer(state, action);
const start = (): State => initialShellState<Edit, EditRequestBody>();
const ignore = (): void => undefined;
// The caption editor's question before leaving, without its sentence, which names captions (plan item 80).
const LEAVE = leaveQuestion(1, "");
const LEAVE_OPTIONS = Object.freeze({ title: LEAVE.title, confirmLabel: LEAVE.confirm, cancelLabel: LEAVE.cancel, danger: true });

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

/** The edit's kept parts as E2c's body, the pauses cut taken out; null when it keeps nothing. */
const bodyOf = (edit: Edit): EditRequestBody | null => editBody(keptOf(edit, cutOf(edit)), edit.originalMs, edit.capSeconds);

/** What Make the new version sends: the kept parts with the editor's state beside them, or the parts alone when no state fits (past 1,000 spans). */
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

function handlersOf(calls: Calls, { edit, make, playing, signedOut }: State): Handlers {
  const { dispatch, standing } = calls;
  const send = (body: EditRequestBody | null): void => {
    if (body !== null) void sendVersion(calls, body);
  };
  // A change to the trim or the cuts stops the edit's play, whose parts it no longer is; one that changes nothing does nothing.
  const change = (step: (current: Edit) => Edit): Edit | null => {
    const next = edit === null ? null : step(edit);
    if (next === null || next === edit) return null;
    if (playing) standing()?.pause();
    dispatch({ type: "edited", edit: next });
    return next;
  };
  // The trim moves the video to its new point, so the tutor sees where the new version starts or ends.
  const moveTo = (next: Edit | null, seconds: (moved: Edit) => number): void => {
    const element = standing();
    if (next !== null && element !== null) element.currentTime = seconds(next);
  };
  // A mark reads where the standing video is, and keeps the edit playing.
  const mark = (step: (current: Edit, seconds: number) => Edit): void => {
    const element = standing();
    if (edit !== null && element !== null) dispatch({ type: "marked", edit: step(edit, element.currentTime) });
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
    onMake: () => send(edit === null ? null : makeBodyOf(edit)),
    onGoBack: () => send(edit === null ? null : wholeBody(edit.originalMs, edit.capSeconds)),
    onTryAgain: () => send(make.kind === "failed" ? make.body : null),
    onTrimStart: (seconds) => moveTo(change((current) => setTrimStart(current, seconds)), (moved) => moved.trimStart),
    onTrimEnd: (seconds) => moveTo(change((current) => setTrimEnd(current, seconds)), (moved) => moved.trimEnd),
    onMarkStart: () => mark(markStart),
    onMarkEnd: () => mark(markEnd),
    onCut: () => change(cutMarked),
    onBringBack: (id) => change((current) => bringBack(current, id)),
    onUndo: (id) => change((current) => undoCut(current, id)),
  };
}

export function LessonVideoEditor(props: LessonVideoEditorProps) {
  const { assetId, title, maxDurationSeconds, onClose } = props;
  const [state, dispatch] = useReducer(reduce, undefined, start);
  const video = useRef<EditorVideoHandle | null>(null);
  const open = useRef(false);
  const calling = useRef(false);
  const asking = useRef(false);
  const closing = useRef<() => void>(ignore);
  const standing = (): PreviewMedia | null => video.current?.media() ?? null;
  const { edit, make, signedOut, playing, position } = state;
  // The cuts differ from the live version's: Close asks first, the browser's own leave box is on, and the session is held.
  const changed = cutsDiffer(edit);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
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
  const calls: Calls = { props, dispatch, standing, open, calling, asking, changed };
  // Set at every render, as the caption editor sets its own, so Escape runs this render's close.
  closing.current = () => void closeEditor(calls);
  // A version made with the editor's state reopens with its pauses as pauses; any other opens by today's rule (reopenEdit).
  const opened = (source: EditSource & { readonly editor: EditorState | null }): void =>
    dispatch({ type: "opened", edit: reopenEdit(source, maxDurationSeconds, source.editor) });
  const handed = (handle: EditorVideoHandle | null): void => {
    video.current = handle;
  };
  const preview = <EditorVideo key={assetId} assetId={assetId} title={title} signedOut={signedOut} onSession={opened} onHandle={handed} onGone={onClose} />;
  return editorView({
    title, frame: edit === null ? null : editorFrame(edit, cutOf(edit), position ?? 0), make, playing, now: Date.now(), preview,
    ...handlersOf(calls, state), onClose: () => closing.current(),
  });
}
