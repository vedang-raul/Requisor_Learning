// The loudness of a video's full-length copy, read from its M4A in the tutor's browser (plan task
// PTc, the split's Q8 a). decodeAudioData takes whole files only, and a copy's M4A at the 4-hour cap
// is about 115 MB, so the file is read by HTTP Range one chunk at a time and memory stays bounded:
// the head, then moov (at the start, or after mdat, found by the top-level boxes' sizes inside the
// total that Content-Range gives), then each chunk's frames, wrapped as ADTS and decoded at 8 kHz
// mono by the decode the shell hands in (decodeAudioData on an OfflineAudioContext, which node can't
// run). Every chunk but the first also decodes the frame before it, since AAC overlaps each frame
// with the one before, and that output is dropped: a chunk's own samples are the last its decode
// gives, placed from its own frame time, so no chunk edge adds drift. Only the envelope is kept: one
// RMS value per 50 ms, today's arithmetic (video-editor.tsx's loudnessEnvelope).
//
// The URL is a bearer credential: one local holds it while the file is read, a 403 renews it once
// for that request, and nothing here logs it, keeps it or returns it. fetch is called as a plain
// function, since the window's own throws when called on another object. Nothing throws: a request
// that fails ends as broke_off, which another try may mend, and a file or a decode that is refused
// ends as unreadable, which another try would not. Safari 15 is in scope (package.json's
// browserslist): no lookbehind, no regex v flag, none of .at, findLast or structuredClone.
import type { FetchFn } from "@/lib/media/upload-answers";
import type { EditorAudio } from "@/lib/video/editor-audio";
import {
  FRAME_SAMPLES, STEPS_PER_SECOND, adtsOf, chunkPlan, readBoxHeader, readM4aLayout, type AudioChunk, type BoxHeader, type M4aLayout,
} from "@/lib/video/m4a-layout";

/** The decode's rate: 8 kHz mono, as today's editor decodes. */
export const ENVELOPE_RATE = 8000;
/** About how long a chunk lasts; chunkPlan keeps it to whole 50 ms steps (179.2 s at 48 kHz). */
export const CHUNK_SECONDS = 180;
/** The first read: ftyp and what follows it, or the whole of a short file. */
export const HEAD_BYTES = 65_536;
/** How many top-level boxes are walked looking for moov. */
export const MAX_TOP_BOXES = 16;
/** moov at 4 hours holds about 2.7 MB of stsz and up to 5.4 MB of co64. */
export const MAX_MOOV_BYTES = 16 * 1024 * 1024;
/** 180 s at 64 kbps is about 1.44 MB. */
export const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
/** rules.ts's MAX_DURATION_SECONDS (14,400), lecture-v1's clip margin (1 s) and one second: the longest copy there is. */
export const MAX_ENVELOPE_SECONDS = 14_402;

/** One RMS value per step seconds of the original, from its start. */
export type Envelope = { readonly values: Float32Array; readonly step: number };
/** Decodes one ADTS stream to mono samples at ENVELOPE_RATE. The shell's: decodeAudioData on an OfflineAudioContext at 8 kHz. */
export type DecodeAt8k = (adts: ArrayBuffer) => Promise<Float32Array>;
export type EnvelopeInput = {
  readonly audio: EditorAudio;
  /** A fresh URL after a 403, or null: requestEditorAudio again, in the shell. */
  readonly renew: () => Promise<EditorAudio | null>;
  readonly fetchFn: FetchFn;
  readonly decode: DecodeAt8k;
  readonly signal: AbortSignal;
};
/**
 * How a reading ended. broke_off: a request failed or was answered with anything but the bytes
 * asked (a 403 again after a renewal, a renewal refused or failed, any status but 206), or the
 * signal aborted; another try may mend it. unreadable: moov or the layout was refused, the file is
 * longer than any copy, or a decode failed; another try would end the same way.
 */
export type EnvelopeResult =
  | { readonly kind: "ok"; readonly envelope: Envelope }
  | { readonly kind: "unreadable" }
  | { readonly kind: "broke_off" };

type Failure = { readonly kind: "unreadable" } | { readonly kind: "broke_off" };
/** Some of the file's bytes, from where they were asked for, and the file's length. */
type Span = { readonly bytes: Uint8Array; readonly total: number };
/** Reads bytes start to end, both included; null when the request broke off. */
type Reader = (start: number, end: number) => Promise<Span | null>;
/** What reading one chunk needs. */
type Run = { readonly read: Reader; readonly decode: DecodeAt8k; readonly signal: AbortSignal; readonly layout: M4aLayout; readonly values: Float32Array };

const UNREADABLE: Failure = Object.freeze({ kind: "unreadable" });
const BROKE_OFF: Failure = Object.freeze({ kind: "broke_off" });
/** 400 samples: 50 ms at 8 kHz, one envelope value. */
const WINDOW = ENVELOPE_RATE / STEPS_PER_SECOND;
// A satisfied range's Content-Range: its first and last byte and the file's length, each checked
// to be a safe integer once read.
const CONTENT_RANGE = /^bytes (\d{1,16})-(\d{1,16})\/(\d{1,16})$/;

const isFailure = (value: object): value is Failure => "kind" in value;

function contentRangeOf(text: string | null): { readonly start: number; readonly end: number; readonly total: number } | null {
  const match = CONTENT_RANGE.exec(text === null ? "" : text);
  if (match === null) return null;
  const [start, end, total] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return [start, end, total].every((value) => Number.isSafeInteger(value)) && start <= end && end < total ? { start, end, total } : null;
}

/** The bytes asked for, when Content-Range names exactly them (its end may stop at the file's last byte) and the body holds them all. */
async function spanOf(response: Response, start: number, end: number): Promise<Span | null> {
  const range = contentRangeOf(response.headers.get("content-range"));
  if (range === null || range.start !== start) return null;
  const endsRight = range.end === end || (range.end < end && range.end === range.total - 1);
  if (!endsRight) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.length === range.end - start + 1 ? { bytes, total: range.total } : null;
}

/**
 * The reads of one analysis, and the one place its URL is held. Each read is a GET of one byte
 * range with no cookie (S3 needs none, and the app's must never reach it), no referrer, no cache
 * and no redirect, on the caller's signal. A 403 renews the URL once for that read and asks for the
 * same bytes again; a 403 again, a renewal that answers null or fails, or anything but a 206 for
 * exactly the bytes asked breaks the read off, its body unread. The URL lives 60 to 900 s, so a
 * long read may renew more than once, once a read.
 */
function readerOf(input: EnvelopeInput): Reader {
  const { renew, fetchFn, signal } = input;
  let current = input.audio;
  const ask = (start: number, end: number): Promise<Response> => fetchFn(current.url, {
    method: "GET", headers: { Range: `bytes=${start}-${end}` }, cache: "no-store", credentials: "omit", redirect: "error",
    referrerPolicy: "no-referrer", signal,
  });
  return async (start, end) => {
    try {
      if (signal.aborted) return null;
      let response = await ask(start, end);
      if (response.status === 403) {
        const fresh = await renew();
        if (fresh === null || signal.aborted) return null;
        current = fresh;
        response = await ask(start, end);
      }
      return response.status === 206 ? await spanOf(response, start, end) : null;
    } catch {
      return null;
    }
  };
}

/** The top-level box header at at: from the head when it lies there or the head is the whole file, else read with its own 16-byte range. */
async function headerAt(head: Span, at: number, read: Reader): Promise<BoxHeader | Failure> {
  if (at + 16 <= head.bytes.length || head.bytes.length === head.total) return readBoxHeader(head.bytes, at) ?? UNREADABLE;
  const span = await read(at, Math.min(at + 15, head.total - 1));
  return span === null ? BROKE_OFF : readBoxHeader(span.bytes, 0) ?? UNREADABLE;
}

/** moov's bytes: the head's own when they lie wholly in it, else read whole. */
async function moovAt(head: Span, at: number, size: number, read: Reader): Promise<Uint8Array | Failure> {
  if (size > MAX_MOOV_BYTES) return UNREADABLE;
  if (at + size <= head.bytes.length) return head.bytes.subarray(at, at + size);
  const span = await read(at, at + size - 1);
  return span === null ? BROKE_OFF : span.bytes;
}

/** Walks up to MAX_TOP_BOXES top-level boxes by their sizes, inside the file's length, to moov. */
async function findMoov(head: Span, read: Reader): Promise<Uint8Array | Failure> {
  let at = 0;
  for (let walked = 0; walked < MAX_TOP_BOXES && at < head.total; walked += 1) {
    const header = await headerAt(head, at, read);
    if (isFailure(header)) return header;
    // A size of 0 runs to the end of the file (ISO/IEC 14496-12 4.2).
    const size = header.size === 0 ? head.total - at : header.size;
    if (at + size > head.total) return UNREADABLE;
    if (header.type === "moov") return moovAt(head, at, size, read);
    at += size;
  }
  return UNREADABLE;
}

/** The chunks to read, or none when the file is refused: a frame past its end, longer than any copy, or a chunk too big to read at once. */
function planOf(layout: M4aLayout, total: number): readonly AudioChunk[] {
  const last = layout.frames[layout.frames.length - 1];
  const seconds = (layout.frames.length * FRAME_SAMPLES) / layout.sampleRate;
  if (last.offset + last.size > total || seconds > MAX_ENVELOPE_SECONDS) return [];
  const plan = chunkPlan(layout, CHUNK_SECONDS);
  return plan.some((chunk) => chunk.byteEnd - chunk.byteStart > MAX_CHUNK_BYTES) ? [] : plan;
}

/** Where a chunk's first value goes: its first frame's time in 50 ms steps, a whole number by chunkPlan's choice of length. */
const firstValueOf = (layout: M4aLayout, chunk: AudioChunk): number =>
  Math.round((chunk.firstFrame * FRAME_SAMPLES * STEPS_PER_SECOND) / layout.sampleRate);

/** How many 8 kHz samples a chunk's own frames last. */
const ownSamplesOf = (layout: M4aLayout, chunk: AudioChunk): number =>
  Math.round((chunk.frameCount * FRAME_SAMPLES * ENVELOPE_RATE) / layout.sampleRate);

/**
 * Writes a chunk's values from its decode: its own samples are the last ownSamplesOf it gives, so a
 * lead-in frame and the resampler's start drop off the front. A decoder may also drop priming
 * samples: a decode short by less than one window is placed against the chunk's end and its first
 * window averages what is there; short by a window or more, it is refused. Each value is the RMS of
 * its window: the sum of squares in a double, in order, over the samples present, then the square
 * root, the file's last window partial. A typed array ignores a write past its end, and the plan's
 * chunks never reach past the values anyway.
 */
function placeChunk(values: Float32Array, layout: M4aLayout, chunk: AudioChunk, samples: Float32Array): boolean {
  const own = ownSamplesOf(layout, chunk);
  const first = firstValueOf(layout, chunk);
  const missing = Math.max(0, own - samples.length);
  if (missing >= Math.min(WINDOW, own)) return false;
  const from = Math.max(0, samples.length - own);
  for (let window = 0; window * WINDOW < own; window += 1) {
    const low = Math.max(window * WINDOW, missing);
    const high = Math.min(own, (window + 1) * WINDOW);
    let sum = 0;
    for (let place = low; place < high; place += 1) {
      const sample = samples[from + place - missing];
      sum += sample * sample;
    }
    values[first + window] = Math.sqrt(sum / (high - low));
  }
  return true;
}

/** Reads, wraps, decodes and places one chunk: null once it is placed, else how the reading ends. */
async function readChunk(run: Run, chunk: AudioChunk): Promise<Failure | null> {
  const { read, decode, signal, layout } = run;
  const span = await read(chunk.byteStart, chunk.byteEnd - 1);
  if (span === null) return BROKE_OFF;
  const adts = adtsOf(layout, chunk, span.bytes);
  // Always an ArrayBuffer, since adtsOf makes a new array: the check narrows ArrayBufferLike for tsc.
  const buffer = adts.buffer;
  if (adts.length === 0 || !(buffer instanceof ArrayBuffer)) return UNREADABLE;
  if (signal.aborted) return BROKE_OFF;
  const samples = await decode(buffer);
  if (signal.aborted) return BROKE_OFF;
  return samples instanceof Float32Array && placeChunk(run.values, layout, chunk, samples) ? null : UNREADABLE;
}

/**
 * The copy's loudness in 50 ms steps from its M4A at input.audio's URL, read in chunks of about
 * CHUNK_SECONDS, one at a time: fetched, wrapped, decoded and placed before the next is asked for.
 * Never throws: ok with the envelope, or unreadable or broke_off (EnvelopeResult).
 */
export async function loudnessOfM4a(input: EnvelopeInput): Promise<EnvelopeResult> {
  try {
    const read = readerOf(input);
    const head = await read(0, HEAD_BYTES - 1);
    if (head === null) return BROKE_OFF;
    const moov = await findMoov(head, read);
    if (isFailure(moov)) return moov;
    const layout = readM4aLayout(moov);
    const plan = layout === null ? [] : planOf(layout, head.total);
    if (layout === null || plan.length === 0) return UNREADABLE;
    const last = plan[plan.length - 1];
    const values = new Float32Array(firstValueOf(layout, last) + Math.ceil(ownSamplesOf(layout, last) / WINDOW));
    const run: Run = { read, decode: input.decode, signal: input.signal, layout, values };
    for (const chunk of plan) {
      const failure = await readChunk(run, chunk);
      if (failure !== null) return failure;
    }
    return Object.freeze({ kind: "ok", envelope: Object.freeze({ values, step: 1 / STEPS_PER_SECOND }) });
  } catch {
    // A decode that rejects or throws lands here, and so would anything unforeseen: another try would end the same way.
    return UNREADABLE;
  }
}
