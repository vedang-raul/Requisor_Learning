import {
  editorReducer,
  editorView,
  initialEditorState,
  type EditorAction,
  type EditorState,
  type EditorView,
  type RowEntry,
} from "@/lib/captions/caption-editor";
import { captionVtt, type CaptionCue } from "@/lib/media/caption-cues";

// What the caption editor's two test files share (plan task 5.2b): the approved captions mock's
// video and its six captions (frames C6 c and C7), a step that freezes what it hands the reducer,
// and the view at a playhead. Times are seconds, so a time read from "5:49.800" equals the literal
// 349.8.

/** The mock's video: 42:18.347. */
export const LENGTH = 2_538_347;
export const LENGTH_INPUT = { lengthMs: LENGTH, lengthKnown: true };

/** Two revisions in captionVersion's form: 16 lowercase hex characters. */
export const REVISION = "0123456789abcdef";
export const NEXT_REVISION = "fedcba9876543210";

export const NAMES = { languageName: "English", lessonTitle: "Supply chains basics" };

/** The six captions of mock:1140-1145, as frame c and C7 draw them. The fourth starts before the third ends: the mock's own overlap. */
export const MOCK_CUES: readonly CaptionCue[] = [
  { start: 349.8, end: 353.1, text: "Most stock sits between the steps, not inside them." },
  { start: 353.1, end: 356.4, text: "Each step keeps a buffer of its own," },
  { start: 356.4, end: 360.9, text: "so every step keeps a little stock, just in case." },
  { start: 360.5, end: 363.8, text: "and those buffers add up." },
  { start: 364.2, end: 367.9, text: "Across a whole chain, that's weeks of stock." },
  { start: 371.4, end: 374.2, text: "Nobody planned it. It just grew." },
];
export const MOCK_VTT = captionVtt(MOCK_CUES);

/** Frozen all the way down, as player-state-steps.test.ts freezes, so a reducer that wrote into its state or action would throw. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach((child) => deepFreeze(child));
    Object.freeze(value);
  }
  return value;
}

/** The state after each action in turn, each step handed the state and the action deep-frozen. */
export function step(state: EditorState, ...actions: readonly EditorAction[]): EditorState {
  return actions.reduce((current, action) => editorReducer(deepFreeze(current), deepFreeze(action)), state);
}

/** The editor as it opens on the mock's video: its load out. */
export const opened = (): EditorState => initialEditorState(LENGTH_INPUT);

/** The editor once its load, request 1, is answered with the text and the revision. */
export const loaded = (text: string = MOCK_VTT, revision: string = REVISION): EditorState =>
  step(opened(), { type: "loaded", request: 1, text, revision });

/** The view with the mock's names, at a playhead in seconds. */
export const viewOf = (state: EditorState, playhead: number | null = 0): EditorView => editorView(state, NAMES, playhead);

/** The view's entries. Throws for any other kind of list, so no later assertion can pass on a list that isn't there. */
export function rowsOf(view: EditorView): readonly RowEntry[] {
  if (view.list.kind !== "rows") throw new Error(`expected the rows, got the list's ${view.list.kind}`);
  return view.list.rows;
}

/** A local time on 8 Dec 2026, as upload-words.test.ts builds its clock, since the editor shows the tutor's own time. */
export const at = (hours: number, minutes: number): number => new Date(2026, 11, 8, hours, minutes).getTime();
