// The pause rules of the video editor (plan task PTa), pure and with no DOM, so node tests drive
// them; the shell feeds them a loudness envelope and draws what they give (PTd).
// - What each of the 21 sensitivity steps finds: findPauses on 50 ms steps at level / 20, without a
//   pause that would remove under a quarter second (decisions 1 and 2).
// - Which found pauses are cut: each clipped to the trim, measured by the time it takes away outside
//   the section cuts, and at most as many as fit beside the trim and the cuts in 100 parts, the
//   longest first (decisions 2 and 3). pausesCut is the single list of pauses that remove time: the
//   kept parts, the frame, Play the edit, the body and the stored state all take it (decision 10).
// - The "found" line, hidden while the box is off or nothing has been read (decision 6). Once read
//   it has a form for none and for one pause (O4); when the 100-part budget keeps some back it
//   counts every pause that could be cut, says how many of the longest are, and a line under it says
//   why the rest stay in (O5).
// - The state a version stores, and reopening an editor from it, so a pause opens as a pause and not
//   as a section cut, but only when the state rebuilds the very body the live version has (decision 5).
// It runs in the browser, Safari 15 included: no lookbehind, no regex v flag, none of .at, findLast,
// toSorted, Object.hasOwn or structuredClone. Nothing here mutates what it is given, every value it
// gives back is frozen, and nothing throws or logs.
import { MAX_INPUT_CLIPPINGS, type KeptSpan } from "@/lib/media/clips";
import { editBody, editSpans, sameKept } from "@/lib/media/edit-request";
import { EDITOR_STATE_MAX_SPANS, EDITOR_STATE_VERSION, PAUSE_LEVEL_MAX, readEditorState, type EditorState } from "@/lib/media/editor-state";
import {
  DEFAULT_PAUSE_LEVEL, keptOf, openEdit, sectionParts, toWholeMs, type Edit, type EditPauses, type EditSource, type SectionCut,
} from "@/lib/video/edit-cuts";
import { PAUSE_WORDS, pausesCutLine, pausesFoundLine } from "@/lib/video/editor-words";
import { findPauses, keptSegments, type Span } from "@/lib/video/video-editing";

/** The loudness envelope's step: one value per 50 ms, as today's editor measures (video-editor.tsx:39-55). */
export const PAUSE_STEP_SECONDS = 0.05;
/** The least a cut pause must remove (Q3 a). */
export const MIN_PAUSE_CUT_SECONDS = 0.25;

// The same floor in whole milliseconds, as removedMs counts: 250.
const MIN_PAUSE_CUT_MS = MIN_PAUSE_CUT_SECONDS * 1000;
const NONE: readonly Span[] = Object.freeze([]);

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

// A level as a whole step from 0 to PAUSE_LEVEL_MAX, so a slider can never ask for a sensitivity
// findPauses would read past 1; one that is not a finite number reads as the default.
const heldLevel = (level: number): number => (Number.isFinite(level) ? clamp(Math.round(level), 0, PAUSE_LEVEL_MAX) : DEFAULT_PAUSE_LEVEL);

const frozenSpan = ({ start, end }: Span): Span => Object.freeze({ start, end });
// A span held to whole milliseconds, as every time enters an edit (toWholeMs), frozen.
const heldSpan = ({ start, end }: Span): Span => Object.freeze({ start: toWholeMs(start), end: toWholeMs(end) });

/** The sensitivity findPauses takes for a level: level / 20, the level held to a whole step from 0 to 20 first (Q2 a). */
export function sensitivityOf(level: number): number {
  return heldLevel(level) / PAUSE_LEVEL_MAX;
}

/**
 * The pauses found in a loudness envelope of one value per PAUSE_STEP_SECONDS at the level, as a
 * frozen list: findPauses without a pause shorter than MIN_PAUSE_CUT_SECONDS, which at the highest
 * levels leaves slivers that save nothing and sound jumpy (Q3 a), each time held to whole
 * milliseconds, as a stored state keeps them.
 */
export function foundPauses(envelope: ArrayLike<number>, level: number): readonly Span[] {
  return Object.freeze(findPauses(envelope, PAUSE_STEP_SECONDS, sensitivityOf(level))
    .filter(({ start, end }) => end - start >= MIN_PAUSE_CUT_SECONDS)
    .map(heldSpan));
}

// A found list as an edit holds it: each time held to whole milliseconds, without a span whose times
// are not finite numbers or whose end, once held, is not after its start, in order of start, frozen
// through.
function cleanFound(found: readonly Span[]): readonly Span[] {
  return Object.freeze(found
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end))
    .map(heldSpan)
    .filter(({ start, end }) => end > start)
    .sort((one, other) => one.start - other.start));
}

/**
 * The edit with the Pauses group set: the box, the level held to a whole step from 0 to 20, and the
 * pauses found, or null until the audio is read. It gives back the very same edit when on is not a
 * boolean, the level is not a finite number, or nothing changes; the same found list, by
 * reference, is kept as it is.
 */
export function withPauses(edit: Edit, pauses: EditPauses): Edit {
  if (typeof pauses.on !== "boolean" || !Number.isFinite(pauses.level)) return edit;
  const level = heldLevel(pauses.level);
  const current = edit.pauses;
  if (pauses.on === current.on && level === current.level && pauses.found === current.found) return edit;
  const found = pauses.found === current.found || pauses.found === null ? pauses.found : cleanFound(pauses.found);
  return Object.freeze({ ...edit, pauses: Object.freeze({ on: pauses.on, level, found }) });
}

// The section cuts in order of start, those that overlap or touch joined, so a time inside two
// cuts is counted once.
function cutUnion(cuts: readonly SectionCut[]): readonly Span[] {
  const union: Span[] = [];
  for (const { start, end } of [...cuts].sort((one, other) => one.start - other.start)) {
    const last = union[union.length - 1];
    if (last !== undefined && start <= last.end) union[union.length - 1] = { start: last.start, end: Math.max(last.end, end) };
    else union.push({ start, end });
  }
  return union;
}

// The whole milliseconds a pause takes away that no section cut takes already.
function removedMs(span: Span, union: readonly Span[]): number {
  const overlap = union.reduce((sum, run) => sum + Math.max(0, Math.min(span.end, run.end) - Math.max(span.start, run.start)), 0);
  return Math.round((span.end - span.start - overlap) * 1000);
}

type Candidate = { readonly span: Span; readonly removedMs: number };
// How many pauses could be cut before the 100-part budget, and the ones that are.
type Candidates = { readonly count: number; readonly chosen: readonly Candidate[] };

const NO_CANDIDATES: Candidates = Object.freeze({ count: 0, chosen: Object.freeze([]) });

// The pauses to cut, in order: each found pause clipped to the trim, kept only if it takes away
// MIN_PAUSE_CUT_MS outside the cuts, and counted there, so the found line can say how many could be
// cut (O5) without a second pass. Each pause adds at most one part, so as many as the trim and the
// cuts leave of the 100 parts are cut, those that take away the most; on a tie in whole milliseconds
// the earlier pause comes back (decision 3).
function cutCandidates(edit: Edit): Candidates {
  const { on, found } = edit.pauses;
  if (!on || found === null) return NO_CANDIDATES;
  const union = cutUnion(edit.cuts);
  const candidates = found
    .map(({ start, end }) => ({ start: Math.max(start, edit.trimStart), end: Math.min(end, edit.trimEnd) }))
    .filter(({ start, end }) => end > start)
    .map((span) => ({ span, removedMs: removedMs(span, union) }))
    .filter((candidate) => candidate.removedMs >= MIN_PAUSE_CUT_MS);
  const budget = Math.max(0, MAX_INPUT_CLIPPINGS - sectionParts(edit));
  if (candidates.length <= budget) return { count: candidates.length, chosen: candidates };
  const chosen = [...candidates]
    .sort((one, other) => other.removedMs - one.removedMs || other.span.start - one.span.start)
    .slice(0, budget)
    .sort((one, other) => one.span.start - other.span.start);
  return { count: candidates.length, chosen };
}

/** The pauses the edit cuts, each clipped to the trim, in order, frozen: none while the box is off or nothing has been read. */
export function pausesCut(edit: Edit): readonly Span[] {
  const { chosen } = cutCandidates(edit);
  return chosen.length === 0 ? NONE : Object.freeze(chosen.map(({ span }) => frozenSpan(span)));
}

// The whole milliseconds kept with the cuts and the given pauses taken out, before the 100-span hold.
function keptMs(edit: Edit, pauses: readonly Span[]): number {
  const cuts = edit.cuts.map(({ start, end }) => ({ start, end }));
  const parts = keptSegments(edit.trimStart, Math.max(edit.trimStart, edit.trimEnd), [...cuts, ...pauses]);
  return editSpans(parts, edit.originalMs, edit.capSeconds).reduce((sum, { startMs, endMs }) => sum + endMs - startMs, 0);
}

/**
 * The kept time the pauses cut take away, in seconds: counted in whole milliseconds, so no floating
 * sum drifts, and only what no section cut or trim takes already. 0 when no pause is cut.
 */
export function pausedSeconds(edit: Edit): number {
  const cut = pausesCut(edit);
  return cut.length === 0 ? 0 : (keptMs(edit, NONE) - keptMs(edit, cut)) / 1000;
}

/** A video of this length or more is long: the listening line adds the long-video hint (O2). */
export const LONG_VIDEO_MS = 3_600_000;

/** What the Pauses group shows: the box, the level, the found line and the line under it. */
export type PausesView = {
  readonly on: boolean;
  readonly level: number;
  /** The found line: null while the box is off or before anything is found (P2, P4, P5). */
  readonly line: string | null;
  /** The line under it: why the shortest stay in (P5), or why none can be cut (P5's notes); null otherwise. */
  readonly note: string | null;
  /** The pauses that could be cut at this level, before the 100-part budget (O5): 0 while off or unread. */
  readonly candidates: number;
  /** A video of an hour or more, from its length alone: the listening line adds the long-video hint (O2). */
  readonly long: boolean;
};

/**
 * The Pauses group's view, frozen. The line and the note are null, and candidates 0, while the box
 * is off (PT-e) or nothing has been read (PT-a). Once read, the line counts the pauses cut, with its
 * forms for none and one (O4); when the 100-part budget keeps some back, it counts every pause that
 * could be cut and how many of the longest are, and the note says the shortest stay in or, with none
 * cut because the trim and the section cuts fill the 100 parts, that none can be (O5).
 */
export function pausesView(edit: Edit): PausesView {
  const { on, level, found } = edit.pauses;
  const long = edit.originalMs >= LONG_VIDEO_MS;
  if (!on || found === null) return Object.freeze({ on, level, line: null, note: null, candidates: 0, long });
  const { count, chosen } = cutCandidates(edit);
  const cut = chosen.length;
  const seconds = pausedSeconds(edit);
  if (cut === count) return Object.freeze({ on, level, line: pausesFoundLine(cut, seconds), note: null, candidates: count, long });
  const note = cut === 0 ? PAUSE_WORDS.noRoom : PAUSE_WORDS.shortestStay;
  return Object.freeze({ on, level, line: pausesCutLine(count, cut, seconds), note, candidates: count, long });
}

/**
 * The state a new version stores beside its kept parts, or null when none fits: the trim and the
 * cuts in whole milliseconds held to the original, and the pauses found, or, when they would take
 * the cuts past EDITOR_STATE_MAX_SPANS spans, only the pauses cut. The box is stored ticked only
 * when the audio has been read, so a state never says "read, nothing found" for audio no one read.
 * It gives readEditorState's own copy, so what a version stores is always what the reader takes; a
 * state the reader would refuse is never sent, and becomes null (decision 11).
 */
export function storedStateOf(edit: Edit): EditorState | null {
  const { originalMs, pauses } = edit;
  const held = (start: number, end: number): KeptSpan => ({
    startMs: clamp(Math.round(start * 1000), 0, originalMs), endMs: clamp(Math.round(end * 1000), 0, originalMs),
  });
  const cuts = edit.cuts.map(({ start, end }) => held(start, end));
  const found = pauses.found ?? NONE;
  const chosen = cuts.length + found.length <= EDITOR_STATE_MAX_SPANS ? found : pausesCut(edit);
  if (cuts.length + chosen.length > EDITOR_STATE_MAX_SPANS) return null;
  // Found pauses are in original time already, and the reader bounds them, so they are not held.
  const spans = chosen.map(({ start, end }) => ({ startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) }));
  return readEditorState({
    v: EDITOR_STATE_VERSION,
    trim: held(edit.trimStart, edit.trimEnd),
    cuts,
    pauses: { on: pauses.on && pauses.found !== null, level: pauses.level, spans },
  });
}

// The edit a state restores over the one opened from the live version, or null when its trim is
// empty: every time held to the original, the cuts as earlier cuts ("Bring back"), a cut the hold
// leaves empty dropped before the rest are numbered, and the pauses found. found is null when the
// box was off with nothing stored, so ticking it later reads the audio; with the box on and nothing
// stored it is [], read before and nothing found (decision 6).
function restored(opened: Edit, state: EditorState): Edit | null {
  const seconds = (ms: number): number => clamp(ms, 0, opened.originalMs) / 1000;
  const trimStart = seconds(state.trim.startMs);
  const trimEnd = seconds(state.trim.endMs);
  if (trimEnd <= trimStart) return null;
  const cuts = state.cuts
    .map(({ startMs, endMs }) => ({ start: seconds(startMs), end: seconds(endMs) }))
    .filter(({ start, end }) => end > start)
    .map(({ start, end }, index): SectionCut => Object.freeze({ id: index + 1, start, end, earlier: true }));
  const { on, level, spans } = state.pauses;
  const found = !on && spans.length === 0
    ? null
    : Object.freeze(spans.map(({ startMs, endMs }) => Object.freeze({ start: startMs / 1000, end: endMs / 1000 })));
  return Object.freeze({
    ...opened, trimStart, trimEnd, cuts: Object.freeze(cuts), startMark: null, endMark: null, nextId: cuts.length + 1,
    pauses: Object.freeze({ on, level, found }),
  });
}

/**
 * The edit a session opens with the version's stored state: the trim, the cuts as earlier cuts, the
 * pauses and the level as they were stored, with no audio fetched. That is only when the state
 * reads, the live version has kept parts, the trim and the cuts alone make at most 100 parts, and
 * the restored edit, with its pauses cut, makes the very body openEdit's own edit makes, which is
 * the body Make the new version compares with, so it is off after a reopen. Otherwise it is
 * openEdit(source, capSeconds), where every gap is an earlier cut (decision 5).
 */
export function reopenEdit(source: EditSource, capSeconds: number, stored: EditorState | null): Edit {
  const opened = openEdit(source, capSeconds);
  const state = readEditorState(stored);
  if (state === null || source.kept === null) return opened;
  const edit = restored(opened, state);
  if (edit === null || sectionParts(edit) > MAX_INPUT_CLIPPINGS) return opened;
  const { originalMs } = opened;
  const mine = editBody(keptOf(edit, pausesCut(edit)), originalMs, capSeconds);
  const lives = editBody(keptOf(opened), originalMs, capSeconds);
  return mine !== null && lives !== null && sameKept(mine.kept, lives.kept) ? edit : opened;
}
