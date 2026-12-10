// The two approved editor frames as data (plan task E2c): frame E1 (a take with one cut and a part
// being marked) and frame E2 (the same lesson's video re-edited, with Cut 1 from the live version
// and Cut 2 new). They are drawn in editor.html of the Open Design project
// requisor-lecture-video-1119b, which is outside the repo, so the numbers are written out here with
// each list's lines in that file, as is the state frame E1's version stores (plan task PTa). It
// takes only types from src, so it loads whatever the modules under test hold. Tests share it.
import type { KeptSpan } from "@/lib/media/clips";
import type { Span } from "@/lib/video/video-editing";
import type { EditorState } from "@/lib/media/editor-state";

/** The heading's lesson title (editor.html:300, :398). */
export const LESSON_TITLE = "Supply chains basics";

/** The original's length: 12:41 (editor.html:329, :438). */
export const ORIGINAL_MS = 761_000;

/** Any cap above the original will do: the frames draw nothing that depends on it. */
export const CAP_SECONDS = 1800;

const freezeSpans = (pairs: ReadonlyArray<readonly [number, number]>): readonly KeptSpan[] =>
  Object.freeze(pairs.map(([startMs, endMs]) => Object.freeze({ startMs, endMs })));

/** The live version before frame E2: the trim (0:04 to 12:31) with Cut 1 (3:12 to 4:05) taken out. */
export const LIVE_KEPT: readonly KeptSpan[] = freezeSpans([[4_000, 192_000], [245_000, 751_000]]);

/**
 * The 14 gaps both frames draw between kept pieces (editor.html:308-324, :416-434), each edge its
 * percent of 761 s to the millisecond. They add up to 92,081 ms.
 */
export const PAUSES_MS: readonly KeptSpan[] = freezeSpans([
  [46421, 54031], [94364, 100452], [143829, 151439], [266350, 272438], [292985, 300595], [334840, 340167], [389632, 398003],
  [446707, 452034], [486279, 493889], [563140, 569228], [579882, 586731], [627825, 633913], [670441, 675768], [710774, 716862],
]);

/** The same pauses in seconds, as the editor holds them. */
export const PAUSES: readonly Span[] = Object.freeze(PAUSES_MS.map(({ startMs, endMs }) => Object.freeze({ start: startMs / 1000, end: endMs / 1000 })));

/** The 17 parts frame E2 keeps: 576,919 ms, which reads 9:37 (editor.html:442). */
export const E2_KEPT: readonly KeptSpan[] = freezeSpans([
  [4000, 46421], [54031, 94364], [100452, 143829], [151439, 192000], [245000, 266350], [272438, 292985], [300595, 334840],
  [340167, 389632], [398003, 446707], [452034, 486279], [493889, 520000], [545000, 563140], [569228, 579882], [586731, 627825],
  [633913, 670441], [675768, 710774], [716862, 751000],
]);

/** The 16 parts frame E1 keeps, with no Cut 2: 601,919 ms, which reads 10:02 (editor.html:332). */
export const E1_KEPT: readonly KeptSpan[] = freezeSpans([
  [4000, 46421], [54031, 94364], [100452, 143829], [151439, 192000], [245000, 266350], [272438, 292985], [300595, 334840],
  [340167, 389632], [398003, 446707], [452034, 486279], [493889, 563140], [569228, 579882], [586731, 627825],
  [633913, 670441], [675768, 710774], [716862, 751000],
]);

type Piece = { readonly kind: "kept" | "cut" | "selected"; readonly left: number; readonly width: number };

const freezePieces = (pieces: ReadonlyArray<readonly [Piece["kind"], number, number]>): readonly Piece[] =>
  Object.freeze(pieces.map(([kind, left, width]) => Object.freeze({ kind, left, width })));

/** Frame E2's timeline pieces, in the frame's order (editor.html:416-434). */
export const E2_PIECES: readonly Piece[] = freezePieces([
  ["kept", 0.53, 5.57], ["kept", 7.1, 5.3], ["kept", 13.2, 5.7], ["kept", 19.9, 5.33], ["cut", 25.23, 6.96], ["kept", 32.19, 2.81],
  ["kept", 35.8, 2.7], ["kept", 39.5, 4.5], ["kept", 44.7, 6.5], ["kept", 52.3, 6.4], ["kept", 59.4, 4.5], ["kept", 64.9, 3.43],
  ["cut", 68.33, 3.29], ["kept", 71.62, 2.38], ["kept", 74.8, 1.4], ["kept", 77.1, 5.4], ["kept", 83.3, 4.8], ["kept", 88.8, 4.6],
  ["kept", 94.2, 4.49],
]);

/** Frame E1's timeline pieces, in the frame's order (editor.html:308-325): the marked part comes last. */
export const E1_PIECES: readonly Piece[] = Object.freeze([
  ...E2_PIECES.slice(0, 11),
  ...freezePieces([
    ["kept", 64.9, 9.1], ["kept", 74.8, 1.4], ["kept", 77.1, 5.4], ["kept", 83.3, 4.8], ["kept", 88.8, 4.6], ["kept", 94.2, 4.49],
    ["selected", 68.33, 3.29],
  ]),
]);

/** The ruler under both timelines (editor.html:329, :438). */
export const RULER: ReadonlyArray<{ readonly text: string; readonly left: number }> = Object.freeze([
  Object.freeze({ text: "0:00", left: 0 }),
  Object.freeze({ text: "3:00", left: 23.65 }),
  Object.freeze({ text: "6:00", left: 47.31 }),
  Object.freeze({ text: "9:00", left: 70.96 }),
  Object.freeze({ text: "12:41", left: 100 }),
]);

/** The stored editor state behind E1_KEPT (plan task PTa): frame E1's trim, Cut 1 and its 14 pauses, the box ticked at level 10 (editor.html:366-371). */
export const E1_STATE: EditorState = Object.freeze({
  v: 1,
  trim: Object.freeze({ startMs: 4_000, endMs: 751_000 }),
  cuts: freezeSpans([[192_000, 245_000]]),
  pauses: Object.freeze({ on: true, level: 10, spans: PAUSES_MS }),
});
