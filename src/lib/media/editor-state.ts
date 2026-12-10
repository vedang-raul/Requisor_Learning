// The video editor's own state (plan task PTa), stored beside a version's kept parts (PTb), so a
// reopened editor can tell a pause from a section cut: the kept parts alone hold only the gaps, and
// a gap left by a pause looks just like one left by a cut. readEditorState checks the state before
// it is saved and again after it is loaded, as every JSONB extra is read (CLAUDE.md), and gives null
// for anything that is not exactly the shape, without ever throwing: the server then makes the
// version from its kept parts alone, and the editor opens without the state.
//
// The server routes and the player's folder both load this file. The core may import only its own
// files, and the player's folder may not reach clips.ts, which throws a built message
// (player-imports.test.ts), so this file imports one type and nothing as a value, and copies two
// of clips.ts's bounds: MAX_KEPT_SPANS and the 100-hour bound on every time. The test pins both
// copies to clips.ts. 1000 spans in all keep the largest state, beside the largest body, inside the
// renders route's 64 KiB and the stored edit's 64 KiB (decision 9).
import type { KeptSpan } from "./clips";

/** The shape's version. A later shape gets 2; this reader refuses it. */
export const EDITOR_STATE_VERSION = 1;
/** The top of the pause sensitivity's 21 steps, 0 to 20 (Q2 a). */
export const PAUSE_LEVEL_MAX = 20;
/** Cuts and pause spans together: clips.ts's MAX_KEPT_SPANS, copied (decision 8). */
export const EDITOR_STATE_MAX_SPANS = 1000;

/** The Pauses group as stored: the box, the slider's level, and the pauses found (or, past 1000 spans, the pauses cut). */
export type StoredPauses = { readonly on: boolean; readonly level: number; readonly spans: readonly KeptSpan[] };
/** The editor's state for one version, in whole milliseconds of original time. */
export type EditorState = { readonly v: 1; readonly trim: KeptSpan; readonly cuts: readonly KeptSpan[]; readonly pauses: StoredPauses };

// clips.ts's END_LIMIT_MS, which it does not export: every time stays under 100 hours.
const END_LIMIT_MS = 100 * 3600 * 1000;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

// Exactly these own enumerable keys, no more and no fewer: an own __proto__ counts as one more.
const hasKeys = (value: Fields, keys: readonly string[]): boolean => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, index) => key === keys[index]);
};

const isWholeMs = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

// An object of exactly startMs and endMs, whole milliseconds, the end after the start and under
// 100 hours, as a frozen copy, or null. Unlike clips.ts there is no 200 ms floor: a cut or a pause
// is not a kept part.
function spanOf(value: unknown): KeptSpan | null {
  if (!isFields(value) || !hasKeys(value, ["endMs", "startMs"])) return null;
  const { startMs, endMs } = value;
  if (!isWholeMs(startMs) || !isWholeMs(endMs)) return null;
  return endMs > startMs && endMs < END_LIMIT_MS ? Object.freeze({ startMs, endMs }) : null;
}

// A list of at most EDITOR_STATE_MAX_SPANS spans as spanOf takes them, as a frozen list of copies,
// or null. "start": each starts at or after the previous one's start, since cuts may overlap and
// share a start (a swallowed cut keeps its row). "apart": each starts at or after the previous
// one's end, as pauses do. The length is read before any item, and a loop rather than map, so a
// hole in the list counts.
function spansOf(value: unknown, rule: "start" | "apart"): readonly KeptSpan[] | null {
  if (!Array.isArray(value) || value.length > EDITOR_STATE_MAX_SPANS) return null;
  const spans: KeptSpan[] = [];
  for (const item of value) {
    const span = spanOf(item);
    const previous = spans[spans.length - 1];
    if (span === null) return null;
    if (previous !== undefined && span.startMs < (rule === "start" ? previous.startMs : previous.endMs)) return null;
    spans.push(span);
  }
  return Object.freeze(spans);
}

function pausesOf(value: unknown): StoredPauses | null {
  if (!isFields(value) || !hasKeys(value, ["level", "on", "spans"])) return null;
  const { on, level } = value;
  if (typeof on !== "boolean" || !Number.isSafeInteger(level) || (level as number) < 0 || (level as number) > PAUSE_LEVEL_MAX) return null;
  const spans = spansOf(value.spans, "apart");
  return spans === null ? null : Object.freeze({ on, level: level as number, spans });
}

function stateOf(value: unknown): EditorState | null {
  if (!isFields(value) || !hasKeys(value, ["cuts", "pauses", "trim", "v"]) || value.v !== EDITOR_STATE_VERSION) return null;
  const trim = spanOf(value.trim);
  const cuts = spansOf(value.cuts, "start");
  const pauses = pausesOf(value.pauses);
  if (trim === null || cuts === null || pauses === null || cuts.length + pauses.spans.length > EDITOR_STATE_MAX_SPANS) return null;
  return Object.freeze({ v: EDITOR_STATE_VERSION, trim, cuts, pauses });
}

/**
 * The stored editor state as a frozen copy built from literal keys, so nothing of the value read
 * survives, or null when it is not exactly { v: 1, trim, cuts, pauses: { on, level, spans } }: v
 * the number 1; every time whole milliseconds from 0 to under 100 hours with each end after its
 * start; the cuts in order of start; the pause spans in order and apart; on a boolean; level a
 * whole number from 0 to PAUSE_LEVEL_MAX; and at most EDITOR_STATE_MAX_SPANS cuts and pause spans
 * together. It never throws: a getter or a Proxy that throws also gives null, since the reader sits
 * at a trust boundary on both sides (decision 7).
 */
export function readEditorState(value: unknown): EditorState | null {
  try {
    return stateOf(value);
  } catch {
    return null;
  }
}
