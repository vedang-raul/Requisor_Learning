import {
  captionVtt,
  cleanCueText,
  MAX_CAPTION_BYTES,
  MAX_CAPTION_CUES,
  MAX_CUE_CHARACTERS,
  type CaptionCue,
} from "./caption-cues";

// Captions translated one cue per line (FB-LANGS). Each source cue's words go to Amazon Translate as
// one line of a batch, and each line of the reply takes its source cue's start and end exactly, so a
// cut or a trim that drops a cue drops its translation too: no translated word outlives the words
// it came from. Cues are never merged into sentences. A translated line over a cue's limit is split
// into pieces that share its cue's time. Pure: no SDK, no setting, no clock, no log, and no error
// here holds a caption's words.
//
// Characters are counted in UTF-16 code units, line breaks included: the same as code points for
// English and Spanish and never fewer for any other text, so the day's reservation never runs
// short. A batch's limit is in UTF-8 bytes, as TranslateText counts its input.

/** The most UTF-8 bytes one batch sends: TranslateText takes 10,000, and this leaves room. */
export const TRANSLATE_BATCH_BYTES = 9000;

/**
 * One request's worth of cues: the index of its first cue, how many cues it holds, their lines
 * joined by line feeds as sent, and the characters that sends.
 */
export type TranslationBatch = {
  readonly first: number;
  readonly count: number;
  readonly text: string;
  readonly chars: number;
};

/** The translated file so far: its captions, its bytes as captionVtt writes it, and whether either passed the file's caps. */
export type OutputTotals = { readonly captions: number; readonly bytes: number; readonly passed: boolean };

const LINE_BREAK = "\n";
const CRLF = /\r\n/g;

const CUES_RULE = "cues must be a list of 1 or more caption cues with words, each ending after it starts";
const LIMIT_RULE = `maxBytes must be a whole number from 1 to ${TRANSLATE_BATCH_BYTES}`;
const FIT_RULE = "cues must each fit in maxBytes";
const BATCHES_RULE = "batches must be a list of batches from translationBatches";
const BATCH_RULE = "batch must be a batch from translationBatches, of the cues given";
const LINES_RULE = "lines must be one text for each of the batch's cues";
const CUE_RULE = "cue must be a caption cue with words and times of 0 or more";
const TOTALS_RULE = "totals must be OUTPUT_START or what outputTotals gave";

const ENCODER = new TextEncoder();
const bytesOf = (text: string): number => ENCODER.encode(text).length;
const pointsOf = (text: string): number => Array.from(text).length;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

// Whole milliseconds, or null for a time that isn't a number of 0 or more once rounded.
function msOf(seconds: unknown): number | null {
  if (typeof seconds !== "number") return null;
  const ms = Math.round(seconds * 1000);
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}

type Checked = { readonly start: number; readonly end: number; readonly startMs: number; readonly endMs: number; readonly text: string };

// A cue's times in whole milliseconds and its words as one clean line, or a TypeError with the
// rule given: a cue with no words would make a line no reply could fill.
function checkedCue(cue: unknown, rule: string): Checked {
  if (!isRecord(cue) || typeof cue.text !== "string") throw new TypeError(rule);
  const startMs = msOf(cue.start);
  const endMs = msOf(cue.end);
  const text = cleanCueText(cue.text);
  if (startMs === null || endMs === null || text === "") throw new TypeError(rule);
  return { start: cue.start as number, end: cue.end as number, startMs, endMs, text };
}

// The line sent for a source cue. Cleaning folds every line break inside its words, so each cue is
// exactly one line. A cue with no length is refused here, before anything is sent and paid for.
function lineOf(cue: unknown): string {
  const checked = checkedCue(cue, CUES_RULE);
  if (checked.endMs <= checked.startMs) throw new TypeError(CUES_RULE);
  return checked.text;
}

function batchOf(lines: readonly string[], first: number, end: number): TranslationBatch {
  const text = lines.slice(first, end).join(LINE_BREAK);
  return Object.freeze({ first, count: end - first, text, chars: text.length });
}

/**
 * The cues' words as batches to send: one line per cue, in order, consecutive lines joined by line
 * feeds into as few batches as fit in maxBytes UTF-8 bytes each (TRANSLATE_BATCH_BYTES for a run). A
 * cue is never split across batches. Throws a TypeError for a limit outside 1 to
 * TRANSLATE_BATCH_BYTES, for no cues, for an entry that isn't a cue with words that ends after it
 * starts, and for a cue whose words alone don't fit the limit.
 */
export function translationBatches(cues: readonly CaptionCue[], maxBytes: number): readonly TranslationBatch[] {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > TRANSLATE_BATCH_BYTES) throw new TypeError(LIMIT_RULE);
  if (!Array.isArray(cues) || cues.length === 0) throw new TypeError(CUES_RULE);
  const lines = Array.from(cues, (cue: unknown) => lineOf(cue));
  const batches: TranslationBatch[] = [];
  let first = 0;
  let bytes = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const size = bytesOf(lines[index]);
    if (size > maxBytes) throw new TypeError(FIT_RULE);
    if (index > first && bytes + LINE_BREAK.length + size > maxBytes) {
      batches.push(batchOf(lines, first, index));
      first = index;
      bytes = size;
    } else {
      bytes = index === first ? size : bytes + LINE_BREAK.length + size;
    }
  }
  batches.push(batchOf(lines, first, lines.length));
  return Object.freeze(batches);
}

/** The characters the batches send, in UTF-16 code units, line breaks included: the day's reservation. */
export function translationChars(batches: readonly TranslationBatch[]): number {
  if (!Array.isArray(batches)) throw new TypeError(BATCHES_RULE);
  return batches.reduce((sum: number, batch: unknown) => {
    if (!isRecord(batch) || !isCount(batch.chars)) throw new TypeError(BATCHES_RULE);
    return sum + batch.chars;
  }, 0);
}

// Where a batch sits among the cues: a first index and 1 or more cues.
function placeOf(batch: unknown): { readonly first: number; readonly count: number } {
  if (!isRecord(batch) || !isCount(batch.first) || !isCount(batch.count) || batch.count === 0) throw new TypeError(BATCH_RULE);
  return { first: batch.first, count: batch.count };
}

/**
 * A reply's lines for the batch, each cleaned as cleanCueText cleans a cue's words, as a frozen
 * list; or null for a reply that isn't text, or whose lines don't match the batch's cues one for one.
 * "\r\n" reads as "\n", and at most one line break at the end is dropped before the lines are
 * counted. Null then for a line too many or too few, and for a line that is empty once cleaned,
 * since every source cue has words. The reply is plain text: a tag or a character reference in it
 * is kept as typed, and captionVtt escapes it once when the file is written. Throws a TypeError for
 * a batch that isn't one.
 */
export function alignedLines(batch: TranslationBatch, reply: unknown): readonly string[] | null {
  const { count } = placeOf(batch);
  if (typeof reply !== "string") return null;
  const text = reply.replace(CRLF, LINE_BREAK);
  const body = text.endsWith(LINE_BREAK) ? text.slice(0, -LINE_BREAK.length) : text;
  const lines = body.split(LINE_BREAK).map((line) => cleanCueText(line));
  return lines.length === count && !lines.includes("") ? Object.freeze(lines) : null;
}

// The fewest pieces of at most MAX_CUE_CHARACTERS code points: each cut at the last space that keeps
// the piece within the limit, the space dropped, or at the limit itself in a run with no such space.
// The text is clean, so its spaces are single and none is at an end, and no piece starts or ends
// with one. Cutting by code points never splits a character's surrogate pair.
function piecesOf(text: string): readonly string[] {
  const points = Array.from(text);
  const pieces: string[] = [];
  let from = 0;
  while (points.length - from > MAX_CUE_CHARACTERS) {
    const space = points.lastIndexOf(" ", from + MAX_CUE_CHARACTERS);
    const cut = space > from ? space : from + MAX_CUE_CHARACTERS;
    pieces.push(points.slice(from, cut).join(""));
    from = space > from ? cut + 1 : cut;
  }
  pieces.push(points.slice(from).join(""));
  return pieces;
}

// Where each piece after the first starts, in whole milliseconds: each piece gets 1 ms, and the rest
// of the cue's time is shared by the pieces' lengths in code points. Each start is rounded from the
// running total, so the starts rise and every piece lasts at least 1 ms.
function innerStartsMs(pieces: readonly string[], startMs: number, endMs: number): readonly number[] {
  const lengths = pieces.map(pointsOf);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const spare = endMs - startMs - pieces.length;
  const starts: number[] = [];
  let before = 0;
  for (let index = 1; index < pieces.length; index += 1) {
    before += lengths[index - 1];
    starts.push(startMs + index + Math.round((spare * before) / total));
  }
  return starts;
}

/**
 * A translated cue as captions of at most MAX_CUE_CHARACTERS code points each, as a frozen list of
 * frozen cues: the cue itself, cleaned, when its words fit; else the fewest pieces, cut at the last
 * space before the limit (a run with no space at the limit), back to back from the cue's start to
 * its end, each starting on a whole millisecond and lasting at least 1 ms, sharing the cue's time by
 * their lengths. Null when the cue is too short for that: under 1 ms a piece. Every piece lies inside
 * its cue's time, so a cut that drops the cue drops every piece. Throws a TypeError for anything but
 * a cue with words and times of 0 or more.
 */
export function splitLongCue(cue: CaptionCue): readonly CaptionCue[] | null {
  const { start, end, startMs, endMs, text } = checkedCue(cue, CUE_RULE);
  const pieces = piecesOf(text);
  if (endMs - startMs < pieces.length) return null;
  const edges = [start, ...innerStartsMs(pieces, startMs, endMs).map((ms) => ms / 1000), end];
  return Object.freeze(pieces.map((piece, index) => Object.freeze({ start: edges[index], end: edges[index + 1], text: piece })));
}

/**
 * The batch's translated cues, in order, as a frozen list: line i takes the start and end of the
 * batch's cue i exactly, and a line over MAX_CUE_CHARACTERS code points becomes pieces inside them
 * (splitLongCue). Null when a cue is too short for its pieces, which fails the whole file. Throws a
 * TypeError for a batch outside the cues, or lines that aren't one text per cue of the batch.
 */
export function translatedCues(
  cues: readonly CaptionCue[],
  batch: TranslationBatch,
  lines: readonly string[],
): readonly CaptionCue[] | null {
  const { first, count } = placeOf(batch);
  if (!Array.isArray(cues) || first + count > cues.length) throw new TypeError(BATCH_RULE);
  if (!Array.isArray(lines) || lines.length !== count || !lines.every((line) => typeof line === "string")) {
    throw new TypeError(LINES_RULE);
  }
  const translated: CaptionCue[] = [];
  for (let index = 0; index < count; index += 1) {
    const source: unknown = cues[first + index];
    if (!isRecord(source)) throw new TypeError(BATCH_RULE);
    const pieces = splitLongCue({ start: source.start as number, end: source.end as number, text: lines[index] });
    if (pieces === null) return null;
    translated.push(...pieces);
  }
  return Object.freeze(translated);
}

const HEADER_BYTES = bytesOf(captionVtt([]));

/** The totals before the first batch: the file's header alone, and no caption. */
export const OUTPUT_START: OutputTotals = Object.freeze({ captions: 0, bytes: HEADER_BYTES, passed: false });

// captionVtt numbers a list's cues from 1, and a cue's number is the one part of its block that
// depends on where the cue sits in the file: the bytes the numbers after `before` take beyond the
// numbers from 1.
function renumberedBytes(before: number, count: number): number {
  let extra = 0;
  for (let number = 1; number <= count; number += 1) extra += String(before + number).length - String(number).length;
  return extra;
}

/**
 * The totals once a batch's translated cues are added after the cues counted so far: the captions,
 * the bytes of the WebVTT file captionVtt writes for all of them, and passed, true once the file holds
 * more than MAX_CAPTION_CUES captions or more than MAX_CAPTION_BYTES bytes, the caps the stored file
 * is checked against. Frozen. Throws a TypeError for totals that aren't counts, and as captionVtt
 * does for cues that aren't a list of cues.
 */
export function outputTotals(totals: OutputTotals, cues: readonly CaptionCue[]): OutputTotals {
  if (!isRecord(totals) || !isCount(totals.captions) || !isCount(totals.bytes)) throw new TypeError(TOTALS_RULE);
  const written = bytesOf(captionVtt(cues)) - HEADER_BYTES + renumberedBytes(totals.captions, cues.length);
  const captions = totals.captions + cues.length;
  const bytes = totals.bytes + written;
  return Object.freeze({ captions, bytes, passed: captions > MAX_CAPTION_CUES || bytes > MAX_CAPTION_BYTES });
}
