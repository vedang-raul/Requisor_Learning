// Reading the loudness of a video's full-length copy from its M4A, by HTTP Range, one chunk at a
// time (plan task PTc). The module takes fetch and the decode as arguments, so these tests hand it
// stand-ins: a fetch that serves a file built by fixtures/m4a-file.ts by Range, with Node's own
// Response objects, and throws when called on an object as the window's fetch does; and a decode
// that reads the ADTS frames back and answers 8 kHz samples holding each frame's code / 10, so every
// value can be checked against the 50 ms of the original it stands for: the file's 75-frame runs
// fill 32 values each. A reading that fails ends as unreadable (the file or its decode refused) or
// broke_off (a request failed or was aborted), as the pauses states mock's O3 asks. Chunks are
// counted from 1. No URL here holds a real signature.
import { join } from "node:path";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS } from "@/lib/media/rules";
import type { FetchFn } from "@/lib/media/upload-answers";
import {
  CHUNK_SECONDS, ENVELOPE_RATE, HEAD_BYTES, MAX_CHUNK_BYTES, MAX_ENVELOPE_SECONDS, MAX_MOOV_BYTES, MAX_TOP_BOXES, loudnessOfM4a,
  type DecodeAt8k, type Envelope, type EnvelopeInput, type EnvelopeResult,
} from "@/lib/video/audio-envelope";
import type { EditorAudio } from "@/lib/video/editor-audio";
import { SRC, loadsFrom } from "../media/fixtures/module-graph";
import { ascii, box, concat, framesOf, m4aFile, runCodes, u32 } from "./fixtures/m4a-file";

const CODES = runCodes(20_000);
const FILE = m4aFile({ frames: framesOf(CODES) });
const FILE_END = m4aFile({ frames: framesOf(CODES), moovAt: "end" });
const M = FILE.frameOffsets[0];
const SHORT = m4aFile({ frames: framesOf(runCodes(1000)) });
const SMALL_CODES = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1];
const MIB = 1024 * 1024;
const AUDIO: EditorAudio = Object.freeze({ url: "https://media.example/audio.m4a?token=t", expiresAt: "2026-12-09T18:10:00.000Z" });
const FRESH: EditorAudio = Object.freeze({ url: "https://media.example/audio.m4a?token=u", expiresAt: AUDIO.expiresAt });
const UNREADABLE = { kind: "unreadable" };
const BROKE_OFF = { kind: "broke_off" };

/** The loudness of value w of FILE: its 75-frame run's code / 10. */
const EXPECTED = (w: number): number => ((Math.floor(w / 32) % 3) + 1) / 10;

/** The values that are not EXPECTED(w) to the given decimals (toBeCloseTo's rule), with their places. */
const offBy = (values: Float32Array, digits: number): readonly (readonly number[])[] =>
  Array.from(values).flatMap((value, w) => (Math.abs(value - EXPECTED(w)) < 10 ** -digits / 2 ? [] : [[w, value]]));

/** The three chunks' ranges of a 20,000-frame file whose first frame is at m. */
const chunkRanges = (m: number): readonly string[] => [`bytes=${m}-${m + 33599}`, `bytes=${m + 33596}-${m + 67199}`, `bytes=${m + 67196}-${m + 79999}`];
const MOOV_RANGE = `bytes=28-${28 + FILE.moov.length - 1}`;

type FetchCall = readonly [url: string, init: RequestInit];
type Answer = (call: FetchCall, index: number) => Response | Promise<Response> | undefined;
type Served = { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] };

const rangeOf = ([, init]: FetchCall): string => (init.headers as Record<string, string>).Range;

/** A Range read of file answered: 206 with the bytes asked (zeros past the array, up to total) and its Content-Range, or 416 past the end. */
function rangeAnswer(file: Uint8Array, total: number, range: string): Response {
  const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? ["", "", ""];
  const start = Number(first);
  if (!(start < total)) return new Response(null, { status: 416 });
  const end = Math.min(Number(last), total - 1);
  const body = new Uint8Array(end - start + 1);
  body.set(file.subarray(start, Math.min(end + 1, file.length)));
  return new Response(body, { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${total}` } });
}

/** A stand-in for fetch serving the file by Range and writing down each call; called on an object, it throws, as the window's fetch does. answer may answer a call in its place. */
function serving(file: Uint8Array, options: { readonly total?: number; readonly answer?: Answer } = {}): Served {
  const calls: FetchCall[] = [];
  const total = options.total ?? file.length;
  const fetchFn = function (this: unknown, url: string, init: RequestInit): Promise<Response> {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    const call: FetchCall = [url, init];
    calls.push(call);
    return Promise.resolve(options.answer?.(call, calls.length - 1) ?? rangeAnswer(file, total, rangeOf(call)));
  };
  return { fetchFn, calls };
}

/** FILE served with the head read (call 0) answered by this response instead. */
const headAnswered = (response: () => Response): Served => serving(FILE.bytes, { answer: (_call, index) => (index === 0 ? response() : undefined) });

/** A 206 for the head read holding these bytes under this Content-Range. */
const head206 = (bytes: Uint8Array<ArrayBuffer>, contentRange: string | null): Response =>
  new Response(bytes, { status: 206, headers: contentRange === null ? {} : { "Content-Range": contentRange } });

const forbidden = (): Response => new Response(null, { status: 403 });

type DecodeCall = readonly [frames: number, firstCode: number, bytes: number];
/**
 * ceil or floor of frames x 1,024 / 6 samples; dropLead drops the first 352 of ceil's (2,112 at 48 kHz); a number drops that
 * many. A stream shorter than what is dropped decodes to no samples at all.
 */
type Mode = "ceil" | "floor" | "dropLead" | number;

/** The first payload byte of each ADTS frame in the stream, each frame's length read from bytes 3 to 5 of its header. */
function adtsCodes(adts: Uint8Array): readonly number[] {
  const codes: number[] = [];
  for (let at = 0; at < adts.length;) {
    codes.push(adts[at + 7]);
    at += ((adts[at + 3] & 3) << 11) | (adts[at + 4] << 3) | (adts[at + 5] >> 5);
  }
  return codes;
}

/** 8 kHz samples for frames of 48 kHz audio: sample s holds the code / 10 of frame floor(s x 6 / 1,024), the last frame past the end. */
function samplesFor(codes: readonly number[], mode: Mode): Float32Array {
  const exact = (codes.length * 1024) / 6;
  const length = mode === "floor" ? Math.floor(exact) : Math.ceil(exact);
  const dropped = mode === "dropLead" ? 352 : typeof mode === "number" ? mode : 0;
  // Clamped at 0, as a decoder trimming its priming from a stream that short would leave it.
  const samples = new Float32Array(Math.max(0, length - dropped));
  // Frame f holds the samples from ceil(f x 512 / 3) on, filled a frame at a time: a loop per sample took a second a chunk.
  const startOf = (frame: number): number => Math.max(0, Math.floor((512 * frame + 2) / 3) - dropped);
  codes.forEach((code, frame) => samples.fill(code / 10, startOf(frame), frame === codes.length - 1 ? samples.length : startOf(frame + 1)));
  return samples;
}

/** A decode stand-in that reads the frames back, writing down each call's frame count, first code and buffer length. */
function decoding(mode: Mode = "ceil"): { readonly decode: DecodeAt8k; readonly calls: readonly DecodeCall[] } {
  const calls: DecodeCall[] = [];
  const decode: DecodeAt8k = (adts) => {
    const codes = adtsCodes(new Uint8Array(adts));
    calls.push([codes.length, codes[0], adts.byteLength]);
    return Promise.resolve(samplesFor(codes, mode));
  };
  return { decode, calls };
}

const renewing = (fresh: EditorAudio | null = FRESH): jest.Mock<Promise<EditorAudio | null>, []> => jest.fn(() => Promise.resolve(fresh));

function inputOf(fetchFn: FetchFn, decode: DecodeAt8k, options: { readonly signal?: AbortSignal; readonly renew?: () => Promise<EditorAudio | null> } = {}): EnvelopeInput {
  return { audio: AUDIO, renew: options.renew ?? renewing(), fetchFn, decode, signal: options.signal ?? new AbortController().signal };
}

/** The envelope of an ok result; any other result fails the test here. */
function envelopeOf(result: EnvelopeResult): Envelope {
  expect(result.kind).toBe("ok");
  return (result as { readonly envelope: Envelope }).envelope;
}

/** FILE read whole with the plain decode: E4's envelope. */
const readFile = async (): Promise<Envelope> => envelopeOf(await loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decoding().decode)));

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  jest.restoreAllMocks();
});

describe("loudnessOfM4a's requests", () => {
  it("reads the head, then the moov, then each chunk's bytes, by Range, with no cookie, no referrer, no cache and no redirect", async () => {
    const { fetchFn, calls } = serving(FILE.bytes);
    const { signal } = new AbortController();
    envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode, { signal })));
    const ranges = ["bytes=0-65535", MOOV_RANGE, ...chunkRanges(M)];
    const settings = (range: string): RequestInit =>
      ({ method: "GET", headers: { Range: range }, cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    // The signal is compared in a boolean: two signals look alike to toEqual.
    expect(calls.map(([url, { signal: sent, ...init }]) => [url, init, sent === signal])).toStrictEqual(ranges.map((range) => [AUDIO.url, settings(range), true]));
  });

  it("finds moov after mdat by the boxes' sizes, inside Content-Range's total", async () => {
    const { fetchFn, calls } = serving(FILE_END.bytes);
    const envelope = envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    const start = FILE_END.moovStart;
    expect(start).toBeGreaterThan(HEAD_BYTES);
    expect(calls.map(rangeOf)).toEqual([
      "bytes=0-65535", `bytes=${start}-${start + 15}`, `bytes=${start}-${start + FILE_END.moov.length - 1}`, ...chunkRanges(FILE_END.frameOffsets[0]),
    ]);
    expect(offBy(envelope.values, 6)).toEqual([]);
  });

  // Added by the pre-flight check: a top-level size of 0 runs to the end of the file (ISO/IEC 14496-12 4.2).
  it("a moov whose size field is 0 runs to the end of the file, by Content-Range's total", async () => {
    const file = m4aFile({ frames: framesOf(CODES), moovAt: "end", sizeZero: "moov" });
    const { fetchFn, calls } = serving(file.bytes);
    const envelope = envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    const start = file.moovStart;
    expect(calls.map(rangeOf).slice(0, 3)).toEqual(["bytes=0-65535", `bytes=${start}-${start + 15}`, `bytes=${start}-${file.bytes.length - 1}`]);
    expect(offBy(envelope.values, 6)).toEqual([]);
  });

  it("a file shorter than the head is read whole by the head read", async () => {
    const { fetchFn, calls } = serving(SHORT.bytes);
    envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    const m = SHORT.frameOffsets[0];
    expect(SHORT.bytes.length).toBeLessThan(HEAD_BYTES);
    expect(calls.map(rangeOf)).toEqual(["bytes=0-65535", `bytes=${m}-${m + 3999}`]);
  });
});

describe("loudnessOfM4a's values", () => {
  it("no drift across chunk edges: each value is the loudness of its own 50 ms of the original", async () => {
    const { values } = await readFile();
    expect(values).toHaveLength(8534);
    expect(offBy(values, 6)).toEqual([]);
    expect([values[3583], values[3584], values[7167], values[7168]].map((value) => Math.round(value * 1e6) / 1e6)).toEqual([0.1, 0.2, 0.2, 0.3]);
  });

  it("every chunk but the first is decoded with the frame before it", async () => {
    const { decode, calls } = decoding();
    envelopeOf(await loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decode)));
    expect(calls).toEqual([[8400, CODES[0], 92_400], [8401, CODES[8399], 92_411], [3201, CODES[16_799], 35_211]]);
  });

  it("a decoder that rounds down, or drops less than a window at its start, still places each chunk by its end", async () => {
    const floor = envelopeOf(await loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decoding("floor").decode)));
    expect(offBy(floor.values, 2)).toEqual([]);
    const dropLead = envelopeOf(await loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decoding("dropLead").decode)));
    expect(offBy(dropLead.values, 6)).toEqual([]);
  });

  // Added for finding R1: the file's last frame alone behind its lead-in would decode to 342 samples, all of them taken
  // by a decoder that drops 352 (Apple's customary 2,112 at 48 kHz), and the whole file would end as unreadable.
  it("a file one frame past a whole chunk is read whole by a decoder that drops 352 samples at its start", async () => {
    const file = m4aFile({ frames: framesOf(runCodes(8401)) });
    const { values } = envelopeOf(await loudnessOfM4a(inputOf(serving(file.bytes).fetchFn, decoding("dropLead").decode)));
    expect(values).toHaveLength(3585);
    expect(offBy(values, 6)).toEqual([]);
  });

  it("a decode short by a whole window or more gives unreadable", async () => {
    await expect(loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decoding(400).decode))).resolves.toEqual(UNREADABLE);
    const short = envelopeOf(await loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decoding(399).decode)));
    expect(offBy(short.values, 6)).toEqual([]);
  });

  it("on one chunk, the values equal today's loudnessEnvelope on the same samples", async () => {
    const samples = lcgSamples(170_667);
    const { values } = envelopeOf(await loudnessOfM4a(inputOf(serving(SHORT.bytes).fetchFn, () => Promise.resolve(samples))));
    const today = oracle(samples);
    expect([values.length, samples.length - 426 * 400]).toEqual([427, 267]);
    expect(Array.from(values)).toEqual(Array.from(today));
  });
});

/** count samples in [-1, 1) from a linear congruential generator with seed 1 (Numerical Recipes' constants). */
function lcgSamples(count: number): Float32Array {
  const samples = new Float32Array(count);
  let state = 1;
  for (let i = 0; i < count; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    samples[i] = state / 2 ** 31 - 1;
  }
  return samples;
}

/** video-editor.tsx:46-53, copied: today's loudnessEnvelope's window loop over an 8 kHz decode. */
function oracle(samples: Float32Array): Float32Array {
  const rate = 8000;
  const size = rate / 20;
  const envelope = new Float32Array(Math.ceil(samples.length / size));
  for (let i = 0; i < envelope.length; i++) {
    let sum = 0;
    const end = Math.min(samples.length, (i + 1) * size);
    for (let j = i * size; j < end; j++) sum += samples[j] * samples[j];
    envelope[i] = Math.sqrt(sum / Math.max(1, end - i * size));
  }
  return envelope;
}

describe("loudnessOfM4a's renewals", () => {
  it("a 403 renews the URL once and asks for the same bytes again with the new one", async () => {
    const renew = renewing();
    const { fetchFn, calls } = serving(FILE.bytes, { answer: (_call, index) => (index === 3 ? forbidden() : undefined) });
    const envelope = envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode, { renew })));
    const [first, second, third] = chunkRanges(M);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => [call[0], rangeOf(call)])).toEqual([
      [AUDIO.url, "bytes=0-65535"], [AUDIO.url, MOOV_RANGE], [AUDIO.url, first], [AUDIO.url, second], [FRESH.url, second], [FRESH.url, third],
    ]);
    expect(offBy(envelope.values, 6)).toEqual([]);
  });

  // Added in review: one renewal per request, not per file (decision 15), so a read that outlives two URLs finishes.
  it("a later 403 renews again, each time for that request alone", async () => {
    const second: EditorAudio = Object.freeze({ url: "https://media.example/audio.m4a?token=v", expiresAt: AUDIO.expiresAt });
    const renew = jest.fn<Promise<EditorAudio | null>, []>().mockResolvedValueOnce(FRESH).mockResolvedValueOnce(second);
    const { fetchFn, calls } = serving(FILE.bytes, { answer: (_call, index) => (index === 3 || index === 5 ? forbidden() : undefined) });
    const envelope = envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode, { renew })));
    const [first, middle, last] = chunkRanges(M);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(calls.map((call) => [call[0], rangeOf(call)])).toEqual([
      [AUDIO.url, "bytes=0-65535"], [AUDIO.url, MOOV_RANGE], [AUDIO.url, first], [AUDIO.url, middle], [FRESH.url, middle],
      [FRESH.url, last], [second.url, last],
    ]);
    expect(offBy(envelope.values, 6)).toEqual([]);
  });

  it("a second 403 in a row gives broke_off, and so does a renewal that answers null or fails", async () => {
    const renewals: ReadonlyArray<readonly [renew: jest.Mock<Promise<EditorAudio | null>, []>, forbiddenCalls: readonly number[], calls: number]> = [
      [renewing(), [3, 4], 5],
      [renewing(null), [3], 4],
      [jest.fn(() => Promise.reject(new TypeError("Failed to fetch"))), [3], 4],
    ];
    for (const [renew, forbiddenCalls, count] of renewals) {
      const { fetchFn, calls } = serving(FILE.bytes, { answer: (_call, index) => (forbiddenCalls.includes(index) ? forbidden() : undefined) });
      await expect(loudnessOfM4a(inputOf(fetchFn, decoding().decode, { renew }))).resolves.toEqual(BROKE_OFF);
      expect([renew.mock.calls.length, calls.length]).toEqual([1, count]);
    }
  });

  it("a 403 on the head read renews too", async () => {
    const renew = renewing();
    const { fetchFn, calls } = headAnswered(forbidden);
    const envelope = envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode, { renew })));
    expect(calls.slice(0, 2).map((call) => [call[0], rangeOf(call)])).toEqual([[AUDIO.url, "bytes=0-65535"], [FRESH.url, "bytes=0-65535"]]);
    expect([renew.mock.calls.length, calls.length]).toEqual([1, 6]);
    expect(offBy(envelope.values, 6)).toEqual([]);
  });
});

/** Aborted inside chunk 2's decode: no request after it, and that decode's samples are never placed. */
async function abortedInsideADecode(): Promise<void> {
  const controller = new AbortController();
  const { fetchFn, calls } = serving(FILE.bytes);
  const plain = decoding();
  const decode: DecodeAt8k = (adts) => {
    if (plain.calls.length === 1) controller.abort();
    return plain.decode(adts);
  };
  await expect(loudnessOfM4a(inputOf(fetchFn, decode, { signal: controller.signal }))).resolves.toEqual(BROKE_OFF);
  expect([calls.length, plain.calls.length]).toEqual([4, 2]);
}

/** Aborted before the call: no request at all. */
async function abortedBefore(): Promise<void> {
  const controller = new AbortController();
  controller.abort();
  const { fetchFn, calls } = serving(FILE.bytes);
  await expect(loudnessOfM4a(inputOf(fetchFn, decoding().decode, { signal: controller.signal }))).resolves.toEqual(BROKE_OFF);
  expect(calls).toHaveLength(0);
}

/** Aborted while chunk 1 is fetched: the request rejects with an AbortError, as the browser's does. */
async function abortedWhileFetching(): Promise<void> {
  const controller = new AbortController();
  let asked: () => void = () => undefined;
  const chunkAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const { fetchFn, calls } = serving(FILE.bytes, {
    answer: ([, init], index) => {
      if (index !== 2) return undefined;
      asked();
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")));
      });
    },
  });
  const reading = loudnessOfM4a(inputOf(fetchFn, decoding().decode, { signal: controller.signal }));
  await chunkAsked;
  controller.abort();
  await expect(reading).resolves.toEqual(BROKE_OFF);
  expect(calls).toHaveLength(3);
}

/** Aborted as chunk 2's bytes arrive: that chunk is never decoded. */
async function abortedBeforeADecode(): Promise<void> {
  const controller = new AbortController();
  const plain = decoding();
  const { fetchFn, calls } = serving(FILE.bytes, {
    answer: (_call, index) => {
      if (index === 3) controller.abort();
      return undefined;
    },
  });
  await expect(loudnessOfM4a(inputOf(fetchFn, plain.decode, { signal: controller.signal }))).resolves.toEqual(BROKE_OFF);
  expect([calls.length, plain.calls.length]).toEqual([4, 1]);
}

/** Aborted inside the last chunk's decode: no envelope, though every chunk was read. */
async function abortedInsideTheLastDecode(): Promise<void> {
  const controller = new AbortController();
  const { fetchFn, calls } = serving(FILE.bytes);
  const plain = decoding();
  const decode: DecodeAt8k = (adts) => {
    if (plain.calls.length === 2) controller.abort();
    return plain.decode(adts);
  };
  await expect(loudnessOfM4a(inputOf(fetchFn, decode, { signal: controller.signal }))).resolves.toEqual(BROKE_OFF);
  expect([calls.length, plain.calls.length]).toEqual([5, 3]);
}

/** Aborted while the URL is renewed after a 403 on chunk 2: that read is not asked again. */
async function abortedWhileRenewing(): Promise<void> {
  const controller = new AbortController();
  const renew = jest.fn(() => {
    controller.abort();
    return Promise.resolve(FRESH);
  });
  const { fetchFn, calls } = serving(FILE.bytes, { answer: (_call, index) => (index === 3 ? forbidden() : undefined) });
  const plain = decoding();
  await expect(loudnessOfM4a(inputOf(fetchFn, plain.decode, { signal: controller.signal, renew }))).resolves.toEqual(BROKE_OFF);
  expect([renew.mock.calls.length, calls.length, plain.calls.length]).toEqual([1, 4, 1]);
}

describe("loudnessOfM4a's pace", () => {
  it("an abort stops it, with no more requests", async () => {
    await abortedInsideADecode();
    await abortedBefore();
    await abortedWhileFetching();
    await abortedBeforeADecode();
    await abortedInsideTheLastDecode();
    await abortedWhileRenewing();
  });

  it("one chunk at a time", async () => {
    const { fetchFn, calls } = serving(FILE.bytes);
    const plain = decoding();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let decodes = 0;
    const decode: DecodeAt8k = async (adts) => {
      decodes += 1;
      if (decodes === 1) await held;
      return plain.decode(adts);
    };
    const reading = loudnessOfM4a(inputOf(fetchFn, decode));
    for (let turn = 0; turn < 500 && decodes === 0; turn += 1) await flush();
    for (let turn = 0; turn < 20; turn += 1) await flush();
    expect([decodes, calls.length]).toEqual([1, 3]);
    release();
    expect(offBy(envelopeOf(await reading).values, 6)).toEqual([]);
  });
});

describe("loudnessOfM4a's refusals", () => {
  const total = FILE.bytes.length;
  const head = FILE.bytes.slice(0, HEAD_BYTES);
  const ftyp = FILE.bytes.slice(0, 28);
  /** Ten frames after count free boxes of 8 bytes in place of ftyp, so moov is box count + 1: the frames' offsets move by count x 8 - 28. */
  const afterFrees = (count: number): Uint8Array => concat([
    ...new Array<Uint8Array>(count).fill(box("free")),
    m4aFile({ frames: framesOf(SMALL_CODES), chunkOffsets: (offsets) => offsets.map((offset) => offset + count * 8 - 28) }).bytes.subarray(28),
  ]);
  const mdatPastTheEnd = FILE_END.bytes.slice();
  mdatPastTheEnd.set(u32(FILE_END.bytes.length - 28 + 1), 28);
  // moov's size field set to 4, under a header's own 8 bytes: in the head (FILE), or past it, read on its own (FILE_END).
  const moovOf4InTheHead = FILE.bytes.slice();
  moovOf4InTheHead.set(u32(4), 28);
  const moovOf4PastTheHead = FILE_END.bytes.slice();
  moovOf4PastTheHead.set(u32(4), FILE_END.moovStart);
  const decodeOn = (decode: DecodeAt8k) => (): Served & { readonly decode: DecodeAt8k } => ({ ...serving(FILE.bytes), decode });
  /** The file served with the read of this index answered 500. */
  const failingAt = (file: Uint8Array, at: number): Served => serving(file, { answer: (_call, index) => (index === at ? new Response(null, { status: 500 }) : undefined) });
  // Chunk 1 answered with its first 1,000 bytes as the file's last: the file got shorter after the head was read.
  const chunkCutShort = (): Response =>
    new Response(FILE.bytes.slice(M, M + 1000), { status: 206, headers: { "Content-Range": `bytes ${M}-${M + 999}/${M + 1000}` } });

  type Setup = () => Served & { readonly decode?: DecodeAt8k };
  const REFUSALS: ReadonlyArray<readonly [what: string, setup: Setup, result: typeof UNREADABLE | typeof BROKE_OFF, fetches: number]> = [
    ["the head answered 200 with the whole file", () => headAnswered(() => new Response(FILE.bytes.slice(), { status: 200 })), BROKE_OFF, 1],
    ["the head answered 200 with a 206's headers and bytes", () => headAnswered(() =>
      new Response(head, { status: 200, headers: { "Content-Range": `bytes 0-65535/${total}` } })), BROKE_OFF, 1],
    ["a 206 with no Content-Range", () => headAnswered(() => head206(head, null)), BROKE_OFF, 1],
    ["Content-Range bytes 1-65536", () => headAnswered(() => head206(FILE.bytes.slice(1, 65_537), `bytes 1-65536/${total}`)), BROKE_OFF, 1],
    ["Content-Range bytes 1-65535 on the 65,536 bytes asked", () => headAnswered(() => head206(FILE.bytes.slice(1, 65_537), `bytes 1-65535/${total}`)), BROKE_OFF, 1],
    ["a body one byte short", () => headAnswered(() => head206(head.slice(0, -1), `bytes 0-65535/${total}`)), BROKE_OFF, 1],
    ["Content-Range bytes 0-65535/*", () => headAnswered(() => head206(head, "bytes 0-65535/*")), BROKE_OFF, 1],
    ["a total past 2**53", () => headAnswered(() => head206(head, "bytes 0-65535/9999999999999999")), BROKE_OFF, 1],
    ["a range that stops short of the end asked, before the file's end", () =>
      headAnswered(() => head206(head.slice(0, 1001), `bytes 0-1000/${total}`)), BROKE_OFF, 1],
    ["a chunk answered 404", () => serving(FILE.bytes, { answer: (_call, index) => (index === 2 ? new Response(null, { status: 404 }) : undefined) }), BROKE_OFF, 3],
    // A promise that rejects, as the browser's fetch does on a network error; serving's Promise.resolve adopts it.
    ["fetch rejecting with a TypeError", () => serving(FILE.bytes, {
      answer: (_call, index) => (index === 0 ? Promise.reject(new TypeError("Failed to fetch")) : undefined),
    }), BROKE_OFF, 1],
    ["the decode rejecting", decodeOn(() => Promise.reject(new DOMException("Unable to decode audio data", "EncodingError"))), UNREADABLE, 3],
    ["the decode throwing", decodeOn(() => {
      throw new TypeError("not a function");
    }), UNREADABLE, 3],
    ["the decode answering [0.1, 0.2]", decodeOn(() => Promise.resolve([0.1, 0.2] as unknown as Float32Array)), UNREADABLE, 3],
    ["the decode answering a plain list of its samples", decodeOn((adts) =>
      decoding().decode(adts).then((samples) => Array.from(samples) as unknown as Float32Array)), UNREADABLE, 3],
    ["a file of ftyp and mdat only", () => serving(FILE_END.bytes.subarray(0, FILE_END.moovStart)), UNREADABLE, 1],
    ["mdat's size running past the total", () => serving(mdatPastTheEnd), UNREADABLE, 1],
    ["a moov header claiming MAX_MOOV_BYTES + 1", () => serving(concat([ftyp, u32(MAX_MOOV_BYTES + 1), ascii("moov")]), { total: 20 * MIB }), UNREADABLE, 1],
    ["16 free boxes before moov, so moov is the 17th box", () => serving(afterFrees(16)), UNREADABLE, 1],
    ["a video track", () => serving(m4aFile({ frames: framesOf(SMALL_CODES), handler: "vide" }).bytes), UNREADABLE, 1],
    ["the last frame past the file's end", () => serving(m4aFile({
      frames: framesOf(SMALL_CODES), chunkOffsets: (offsets) => [...offsets.slice(0, -1), offsets[offsets.length - 1] + 1000],
    }).bytes), UNREADABLE, 1],
    ["a chunk over MAX_CHUNK_BYTES", () => serving(m4aFile({
      frames: framesOf([1, 2]), chunkOffsets: (offsets) => [offsets[0], offsets[0] + 9 * MIB],
    }).bytes, { total: 10 * MIB }), UNREADABLE, 1],
    ["the moov read answered 500", () => failingAt(FILE.bytes, 1), BROKE_OFF, 2],
    ["the 16-byte header read answered 500", () => failingAt(FILE_END.bytes, 1), BROKE_OFF, 2],
    ["moov's size under 8, in the head", () => serving(moovOf4InTheHead), UNREADABLE, 1],
    ["moov's size under 8, past the head", () => serving(moovOf4PastTheHead), UNREADABLE, 2],
    ["a file shorter than the head ending in an 8-byte box, with no moov", () => serving(concat([ftyp, box("free")])), UNREADABLE, 1],
    ["chunk 1 cut short as the file's last bytes", () => ({
      ...serving(FILE.bytes, { answer: (_call, index) => (index === 2 ? chunkCutShort() : undefined) }), decode: () => Promise.resolve(new Float32Array(1_433_600)),
    }), UNREADABLE, 3],
  ];

  it.each(REFUSALS)("refusals give unreadable or broke_off and never throw (%s)", async (_what, setup, result, fetches) => {
    const { fetchFn, calls, decode } = setup();
    const ended = await loudnessOfM4a(inputOf(fetchFn, decode ?? decoding().decode));
    // Frozen: each failure is one object shared by every reading, which no caller may change.
    expect([ended, Object.isFrozen(ended), calls.length]).toEqual([result, true, fetches]);
  });

  // Added in review: each bound from inside, beside the refusals just past it.
  it("moov as the 16th top-level box is still found", async () => {
    const { fetchFn, calls } = serving(afterFrees(15));
    envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    expect(calls).toHaveLength(2);
  });

  it("a moov of exactly MAX_MOOV_BYTES is still read", async () => {
    const small = m4aFile({ frames: framesOf(SMALL_CODES), moovAt: "end" });
    // small's moov filled out to 16 MiB by a free box; moov comes last, so no frame moves.
    const moov = new Uint8Array(16 * MIB);
    moov.set(concat([u32(16 * MIB), ascii("moov"), small.moov.subarray(8), u32(16 * MIB - small.moov.length), ascii("free")]));
    const { fetchFn, calls } = serving(concat([small.bytes.subarray(0, small.moovStart), moov]));
    envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    const [start, m] = [small.moovStart, small.frameOffsets[0]];
    expect(calls.map(rangeOf)).toEqual(["bytes=0-65535", `bytes=${start}-${start + 16 * MIB - 1}`, `bytes=${m}-${m + 39}`]);
  });

  it("a chunk of exactly MAX_CHUNK_BYTES is still read", async () => {
    // Two frames placed so the one chunk runs 8 MiB from the first's start to the second's end.
    const file = m4aFile({ frames: framesOf([1, 2]), chunkOffsets: (offsets) => [offsets[0], offsets[0] + 8 * MIB - 4] });
    const { fetchFn, calls } = serving(file.bytes, { total: 10 * MIB });
    envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    const m = file.frameOffsets[0];
    expect(calls.map(rangeOf)).toEqual(["bytes=0-65535", `bytes=${m}-${m + 8 * MIB - 1}`]);
  });

  // Added with finding R1's fold: a tail joins the chunk before it only while that chunk stays within MAX_CHUNK_BYTES.
  // Here the first 8,400 frames span exactly 8 MiB, so the last frame joining them would take the one chunk 4 bytes past.
  it("a tail that would carry its chunk past MAX_CHUNK_BYTES is read on its own, so a file whose chunks fit is still read", async () => {
    const file = m4aFile({
      frames: framesOf(runCodes(8401)),
      chunkOffsets: (offsets) => [...offsets.slice(0, 8399), offsets[0] + MAX_CHUNK_BYTES - 4, offsets[0] + MAX_CHUNK_BYTES],
    });
    const { fetchFn, calls } = serving(file.bytes, { total: 10 * MIB });
    const { values } = envelopeOf(await loudnessOfM4a(inputOf(fetchFn, decoding().decode)));
    const m = file.frameOffsets[0];
    expect(calls.map(rangeOf)).toEqual([
      "bytes=0-65535", `bytes=28-${28 + file.moov.length - 1}`, `bytes=${m}-${m + MAX_CHUNK_BYTES - 1}`, `bytes=${m + MAX_CHUNK_BYTES - 4}-${m + MAX_CHUNK_BYTES + 3}`,
    ]);
    expect(values).toHaveLength(3585);
  });

  it("a file longer than 4 hours and 2 seconds gives unreadable before any chunk is read", async () => {
    const frames = new Array<Uint8Array>(675_094).fill(Uint8Array.of(1));
    const long = m4aFile({ frames, sizes: "constant", stsc: [[1, 675_094]] });
    expect((frames.length * 1024) / 48000).toBeGreaterThan(MAX_ENVELOPE_SECONDS);
    const { fetchFn, calls } = serving(long.bytes);
    const { decode, calls: decodes } = decoding();
    await expect(loudnessOfM4a(inputOf(fetchFn, decode))).resolves.toEqual(UNREADABLE);
    expect([calls.length, decodes.length]).toEqual([1, 0]);
  });
});

describe("loudnessOfM4a's result", () => {
  it("keeps only the envelope", async () => {
    const result = await loudnessOfM4a(inputOf(serving(FILE.bytes).fetchFn, decoding().decode));
    const envelope = envelopeOf(result);
    expect([Object.keys(result).sort(), Object.keys(envelope).sort()]).toEqual([["envelope", "kind"], ["step", "values"]]);
    expect([envelope.values instanceof Float32Array, envelope.step, Object.isFrozen(result), Object.isFrozen(envelope)]).toEqual([true, 0.05, true, true]);
    expect(JSON.stringify({ step: envelope.step, keys: Object.keys(envelope) })).not.toContain("https");
  });

  it("its bounds are the server's", () => {
    expect([ENVELOPE_RATE, CHUNK_SECONDS, HEAD_BYTES, MAX_TOP_BOXES, MAX_MOOV_BYTES, MAX_CHUNK_BYTES])
      .toEqual([8000, 180, 65_536, 16, 16_777_216, 8_388_608]);
    expect(MAX_ENVELOPE_SECONDS).toBe(MAX_DURATION_SECONDS + LECTURE_V1_CLIP_MARGIN_SECONDS + 1);
    expect(MAX_ENVELOPE_SECONDS).toBe(14_402);
  });

  it("logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => jest.spyOn(console, name).mockImplementation(() => undefined));
    await readFile();
    const failing = serving(FILE.bytes);
    await expect(loudnessOfM4a(inputOf(failing.fetchFn, () => Promise.reject(new Error("EncodingError"))))).resolves.toEqual(UNREADABLE);
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
  });

  it("loads only m4a-layout.ts when it runs", () => {
    const video = join(SRC, "lib", "video");
    expect(loadsFrom(join(video, "audio-envelope.ts"))).toEqual({ files: [join(video, "audio-envelope.ts"), join(video, "m4a-layout.ts")], packages: [] });
  });
});
