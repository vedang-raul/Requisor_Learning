// Reading an M4A's moov into each AAC frame's place, planning chunks of about 180 s on whole 50 ms
// steps, and wrapping a chunk's frames as ADTS (plan task PTc). The files are built box by box by
// fixtures/m4a-file.ts, shaped like MediaConvert's audio extract, and the lecture profile's own
// settings are held to what the reader takes (L17). Everything here is pure, so nothing stands in
// but one cap on Object.freeze, which bounds a test's work. "M" is a file's first frame offset.
import { join } from "node:path";
import { LECTURE_V1_EXPECTED } from "../media/fixtures/lecture-v1-expected";
import { SRC, loadsFrom } from "../media/fixtures/module-graph";
import { MAX_CHUNK_BYTES } from "@/lib/video/audio-envelope";
import {
  AAC_LC, MAX_FRAME_BYTES, adtsOf, chunkPlan, readBoxHeader, readM4aLayout, type AudioChunk, type M4aLayout,
} from "@/lib/video/m4a-layout";
import { ascii, box, concat, descriptor, framesOf, m4aFile, runCodes, u16, u32, u64, u8, type M4aSpec } from "./fixtures/m4a-file";

const TEN = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1];
const FRAMES = framesOf(TEN);
const EMPTY = new Uint8Array(0);

/** L1's layout for frames of 4 bytes at these offsets. */
const fourByteFrames = (offsets: readonly number[]): M4aLayout =>
  ({ sampleRate: 48000, channels: 1, objectType: 2, frames: offsets.map((offset) => ({ offset, size: 4 })) });

/** The moov of a file of L1's frames, built with the spec's changes. */
const moovWith = (spec: Partial<M4aSpec>): Uint8Array => m4aFile({ frames: FRAMES, ...spec }).moov;

/** The layout read from a file of L1's frames built with the spec's changes, beside what L1 expects of that file. */
function readWith(spec: Partial<M4aSpec>): readonly [read: M4aLayout | null, expected: M4aLayout] {
  const file = m4aFile({ frames: FRAMES, ...spec });
  return [readM4aLayout(file.moov), fourByteFrames(file.frameOffsets)];
}

/** A copy of moov with one byte set, past bytes after the type of the first box of that type: past 0 is a full box's version. */
function withByte(moov: Uint8Array, type: string, past: number, value: number): Uint8Array {
  const copy = moov.slice();
  for (let at = 4; at + 4 <= copy.length; at += 1) {
    if (String.fromCharCode(copy[at], copy[at + 1], copy[at + 2], copy[at + 3]) === type) {
      copy[at + 4 + past] = value;
      return copy;
    }
  }
  throw new Error(`no ${type} box`);
}

/** A layout built by hand (not from a file), frozen as the reader's are: frames of these sizes back to back from first. */
function handLayout(sizes: readonly number[], first: number, sampleRate = 48000, channels = 1): M4aLayout {
  let at = first;
  const frames = sizes.map((size) => {
    const frame = Object.freeze({ offset: at, size });
    at += size;
    return frame;
  });
  return Object.freeze({ sampleRate, channels, objectType: 2, frames: Object.freeze(frames) });
}

/** count frames of 4 bytes from 1000 at 48 kHz, as handLayout lays them, with the last one moved to end at end. */
function lastFrameEndingAt(count: number, end: number): M4aLayout {
  const { frames, ...audio } = handLayout(new Array<number>(count).fill(4), 1000);
  return Object.freeze({ ...audio, frames: Object.freeze([...frames.slice(0, -1), Object.freeze({ offset: end - 4, size: 4 })]) });
}

/** Each ADTS frame's length and first payload byte, read back from the headers. */
function adtsFrames(adts: Uint8Array): readonly (readonly [length: number, first: number])[] {
  const frames: (readonly [number, number])[] = [];
  for (let at = 0; at < adts.length;) {
    const length = ((adts[at + 3] & 3) << 11) | (adts[at + 4] << 3) | (adts[at + 5] >> 5);
    frames.push([length, adts[at + 7]]);
    at += length;
  }
  return frames;
}

// The esds as most muxers write it, part by part, for the cases the builder doesn't make: the
// decoder config (MPEG-4 audio, an audio stream, 64 kbps), its AudioSpecificConfig (AAC-LC, 48 kHz,
// mono) and the SLConfigDescriptor (predefined 2) that follows it.
const CONFIG_FIELDS = [u8(0x40), u8(0x15), new Uint8Array(3), u32(64_000), u32(64_000)];
const SPECIFIC_INFO = descriptor(0x05, [Uint8Array.of(0x11, 0x88)]);
const DECODER_CONFIG = descriptor(0x04, [...CONFIG_FIELDS, SPECIFIC_INFO]);
const SL_CONFIG = descriptor(0x06, [u8(2)]);
/** An ES descriptor (ES_ID 1) holding the flags byte and the fields it calls for, then the decoder config and the SL config. */
const esWith = (fields: readonly Uint8Array[], config = DECODER_CONFIG): Uint8Array => descriptor(0x03, [u16(1), ...fields, config, SL_CONFIG]);
/** The bytes an ES descriptor holds with flags 0, the decoder config and the SL config. */
const ES_BODY_LENGTH = 3 + DECODER_CONFIG.length + SL_CONFIG.length;

describe("readM4aLayout", () => {
  it("reads a MediaConvert-shaped M4A: AAC-LC, 48 kHz, mono, one frame per MP4 chunk, moov first", () => {
    const file = m4aFile({ frames: FRAMES });
    const layout = readM4aLayout(file.moov);
    expect(layout).toEqual({ sampleRate: 48000, channels: 1, objectType: 2, frames: file.frameOffsets.map((offset) => ({ offset, size: 4 })) });
    expect(layout?.frames.map(({ offset }) => file.bytes[offset])).toEqual(TEN);
  });

  it("frame offsets are right with moov after mdat too", () => {
    const file = m4aFile({ frames: FRAMES, moovAt: "end" });
    expect(file.frameOffsets[0]).toBe(36);
    expect(readM4aLayout(file.moov)).toEqual(fourByteFrames(TEN.map((_, i) => 36 + 4 * i)));
  });

  it("stsc runs spread the frames over MP4 chunks, with gaps between chunks", () => {
    const file = m4aFile({ frames: FRAMES, stsc: [[1, 3], [3, 2]], gap: 16 });
    const M = file.frameOffsets[0];
    expect(readM4aLayout(file.moov)?.frames.map(({ offset }) => offset - M)).toEqual([0, 4, 8, 28, 32, 36, 56, 60, 80, 84]);
    expect(file.frameOffsets.map((offset) => offset - M)).toEqual([0, 4, 8, 28, 32, 36, 56, 60, 80, 84]);
  });

  it("co64 offsets read as stco's", () => {
    const [read, expected] = readWith({ offsets: "co64" });
    expect(read).toEqual(expected);
    // Offsets of 2**32 and more are still taken: co64's high word counts.
    const high = m4aFile({ frames: FRAMES, offsets: "co64", chunkOffsets: (offsets) => offsets.map((offset) => offset + 2 ** 32) });
    expect(readM4aLayout(high.moov)).toEqual(fourByteFrames(high.frameOffsets.map((offset) => offset + 2 ** 32)));
    // A last frame that ends exactly at 2**53 is taken.
    const top = m4aFile({ frames: FRAMES, offsets: "co64", chunkOffsets: (offsets) => [...offsets.slice(0, -1), 2 ** 53 - 4] });
    expect(readM4aLayout(top.moov)).toEqual(fourByteFrames([...top.frameOffsets.slice(0, -1), 2 ** 53 - 4]));
  });

  it("a constant sample size gives every frame that size", () => {
    const [read, expected] = readWith({ sizes: "constant" });
    expect(read).toEqual(expected);
  });

  // Added in review: the bound from inside. 8,184 bytes, ADTS's 13-bit length less its header, is taken; 8,185 is not.
  it("takes a frame of exactly 8,184 bytes", () => {
    const file = m4aFile({ frames: [...FRAMES, new Uint8Array(8184)] });
    expect(readM4aLayout(file.moov)).toEqual({
      sampleRate: 48000, channels: 1, objectType: 2, frames: file.frameOffsets.map((offset, i) => ({ offset, size: i < 10 ? 4 : 8184 })),
    });
  });

  it("the AudioSpecificConfig decides rate and channels; bytes after its first two, and 4-byte descriptor sizes, are taken", () => {
    expect(readM4aLayout(moovWith({ asc: [0x12, 0x10] }))).toMatchObject({ sampleRate: 44100, channels: 2, objectType: 2 });
    expect(readM4aLayout(moovWith({ asc: [0x11, 0x88, 0x56, 0xe5, 0x00] }))).toMatchObject({ sampleRate: 48000, channels: 1, objectType: 2 });
    const [read, expected] = readWith({ descriptorSizeBytes: 4 });
    expect(read).toEqual(expected);
  });

  it("skips boxes it does not know, and walks a box with a 64-bit size", () => {
    const [read, expected] = readWith({ extraBoxes: true });
    expect(read).toEqual(expected);
  });

  // Added by the pre-flight check: the to-the-end size (ISO/IEC 14496-12 4.2) where a walker meets it.
  it("reads a moov whose own size field is 0, and a size-0 last child of stbl, each to the end of what holds it", () => {
    const moovZero = readWith({ sizeZero: "moov" });
    expect(moovZero[0]).toEqual(moovZero[1]);
    const childZero = readWith({ sizeZero: "lastChild" });
    expect(childZero[0]).toEqual(childZero[1]);
  });

  // Added by the pre-flight check: the esds as muxers write it (14496-1 7.2.6.5 and 14496-14 3.1.2).
  it("takes an esds with or without the SL config after the decoder config, and skips each optional ES field by its flag", () => {
    const esdsCases: readonly Uint8Array[] = [
      esWith([u8(0x80), u16(2)]),
      esWith([u8(0x40), u8(3), ascii("abc")]),
      esWith([u8(0x20), u16(3)]),
      esWith([u8(0xe0), u16(2), u8(3), ascii("abc"), u16(3)]),
      // A decoder config that ends where the ES descriptor does, the SL config counted inside it.
      descriptor(0x03, [u16(1), u8(0), descriptor(0x04, [...CONFIG_FIELDS, SPECIFIC_INFO, SL_CONFIG])]),
    ];
    const reads = [readWith({ slConfig: false }), readWith({}), ...esdsCases.map((esdsBody) => readWith({ esdsBody }))];
    expect(reads.map(([read]) => read)).toEqual(reads.map(([, expected]) => expected));
  });

  const plain = m4aFile({ frames: FRAMES });
  // Each row: what is wrong, and the bytes handed to readM4aLayout.
  const REFUSED: ReadonlyArray<readonly [what: string, moov: Uint8Array]> = [
    ["a video track", moovWith({ handler: "vide" })],
    ["two traks", moovWith({ traks: 2 })],
    ["an mvex (a fragmented file)", moovWith({ mvex: true })],
    ["an Opus entry", moovWith({ entry: "Opus" })],
    ["an avc1 entry", moovWith({ entry: "avc1" })],
    ["a version 1 sample entry", moovWith({ entryVersion: 1 })],
    ["two sample entries", moovWith({ entryCount: 2 })],
    ["objectTypeIndication 0x6b", moovWith({ oti: 0x6b })],
    ["stream type 4", moovWith({ streamType: 0x11 })],
    ["a decoder config with no ES descriptor around it", moovWith({ esdsWrapped: false })],
    ["object type 5", moovWith({ asc: [0x29, 0x88] })],
    ["object type 31 (escape)", moovWith({ asc: [0xf8, 0x00] })],
    ["sampling index 15", moovWith({ asc: [0x17, 0x80, 0x00, 0x00, 0x00] })],
    ["sampling index 13", moovWith({ asc: [0x16, 0x88] })],
    ["0 channels", moovWith({ asc: [0x11, 0x80] })],
    ["3 channels", moovWith({ asc: [0x11, 0x98] })],
    ["960-sample frames", moovWith({ asc: [0x11, 0x8c] })],
    ["a one-byte AudioSpecificConfig", moovWith({ asc: [0x11] })],
    ["stz2 sizes", moovWith({ sizes: "stz2" })],
    ["stsz and stz2 both", moovWith({ sizes: "both" })],
    ["no chunk offsets", moovWith({ offsets: "none" })],
    ["stco and co64 both", moovWith({ offsets: "both" })],
    ["stsc's first chunk 2", moovWith({ stsc: [[2, 1]] })],
    ["stsc's first chunks not increasing", moovWith({ stsc: [[1, 2], [1, 1]] })],
    ["0 frames a chunk", moovWith({ stsc: [[1, 0]] })],
    ["more MP4 chunks than frames", moovWith({ chunkCount: 11 })],
    ["fewer MP4 chunks than frames", moovWith({ chunkCount: 9 })],
    ["a frame of 8,185 bytes", m4aFile({ frames: [...FRAMES, new Uint8Array(8185)] }).moov],
    ["one frame of 0 bytes", m4aFile({ frames: [new Uint8Array(0)] }).moov],
    ["frames out of order", moovWith({ chunkOffsets: (offsets) => [offsets[1], offsets[0], ...offsets.slice(2)] })],
    ["frames overlapping", moovWith({ chunkOffsets: (offsets) => [offsets[0], offsets[0], ...offsets.slice(2)] })],
    ["an offset of 2**53", moovWith({ offsets: "co64", chunkOffsets: (offsets) => [...offsets.slice(0, -1), 2 ** 53] })],
    ["a frame ending past 2**53", moovWith({ offsets: "co64", chunkOffsets: (offsets) => [...offsets.slice(0, -1), 2 ** 53 - 3] })],
    ["no frame", m4aFile({ frames: [] }).moov],
    // One MP4 chunk claiming them all, so only MAX_FRAMES stops the reader from building 3,000,000 frames.
    ["3,000,000 frames of one size in one MP4 chunk", moovWith({ sizes: "constant", sampleCount: 3_000_000, stsc: [[1, 3_000_000]] })],
    ["a sample count past the size table", moovWith({ sampleCount: 11 })],
    ["the whole file, which starts with ftyp", plain.bytes],
    ["moov less its last byte", plain.moov.subarray(0, plain.moov.length - 1)],
    ["moov plus one byte", concat([plain.moov, u8(0)])],
    ["moov followed by an 8-byte box", concat([plain.moov, box("free")])],
    ["an ES descriptor running past the esds", moovWith({ esdsBody: descriptor(0x03, [u16(1), u8(0), DECODER_CONFIG, SL_CONFIG], 1, ES_BODY_LENGTH + 1) })],
    ["a decoder config running past the ES descriptor", moovWith({
      esdsBody: esWith([u8(0)], descriptor(0x04, [...CONFIG_FIELDS, SPECIFIC_INFO], 1, DECODER_CONFIG.length - 2 + SL_CONFIG.length + 1)),
    })],
    ["a decoder-specific info running past the decoder config", moovWith({
      esdsBody: esWith([u8(0)], descriptor(0x04, [...CONFIG_FIELDS, descriptor(0x05, [Uint8Array.of(0x11, 0x88)], 1, 3)])),
    })],
    ["a URL flag with no room for the URL's length", moovWith({ esdsBody: descriptor(0x03, [u16(1), u8(0x40)]) })],
    ["a descriptor size in five bytes", moovWith({ esdsBody: concat([u8(0x03), Uint8Array.of(0x80, 0x80, 0x80, 0x80, ES_BODY_LENGTH), u16(1), u8(0), DECODER_CONFIG, SL_CONFIG]) })],
    // Added in review: every version byte the reader checks, and stsc's sample entry, set to what it refuses.
    ["stsd of version 1", withByte(plain.moov, "stsd", 0, 1)],
    ["esds of version 1", withByte(plain.moov, "esds", 0, 1)],
    ["stsz of version 1", withByte(plain.moov, "stsz", 0, 1)],
    ["stsc of version 1", withByte(plain.moov, "stsc", 0, 1)],
    ["stco of version 1", withByte(plain.moov, "stco", 0, 1)],
    // The first entry's sample description index is its last 4 bytes, 16 to 19 past stsc's version.
    ["a stsc entry naming sample entry 2", withByte(plain.moov, "stsc", 19, 2)],
  ];

  it.each(REFUSED)("answers null for anything else (%s)", (_what, moov) => {
    expect(readM4aLayout(moov)).toBeNull();
  });

  // Added in review: stsc may claim more frames a chunk than stsz holds, and with one size for every frame nothing
  // else would stop the loop. Object.freeze, which the reader calls on each frame it builds, throws here past 1,000
  // calls, so a reader that kept building frames stops at once and fails this test instead of running out of memory.
  it("stops at the first frame past stsz's count, however many frames stsc claims a chunk", () => {
    const moov = moovWith({ sizes: "constant", stsc: [[1, 2 ** 32 - 1]] });
    const freeze = Object.freeze;
    let frozen = 0;
    const capped = jest.spyOn(Object, "freeze").mockImplementation((value: unknown) => {
      frozen += 1;
      if (frozen > 1000) throw new RangeError("more than 1,000 objects frozen");
      return freeze(value);
    });
    let layout: M4aLayout | null = null;
    try {
      layout = readM4aLayout(moov);
    } finally {
      capped.mockRestore();
    }
    expect([layout, frozen <= 1000]).toEqual([null, true]);
  });

  it("never throws: every cut of a moov and every byte set to 0xff gives a layout or null", () => {
    const { moov } = m4aFile({ frames: FRAMES, stsc: [[1, 3], [3, 2]], gap: 16 });
    const prefixes = Array.from({ length: moov.length }, (_, length) => readM4aLayout(moov.subarray(0, length)));
    expect(prefixes.filter((layout) => layout !== null)).toEqual([]);
    const flipped = Array.from({ length: moov.length }, (_, at) => {
      const copy = moov.slice();
      copy[at] = 0xff;
      return readM4aLayout(copy);
    });
    // What a flip leaves readable still holds only whole, in-range frames: no NaN slips through.
    const badFrames = flipped.flatMap((layout) => (layout === null ? [] : layout.frames.filter(({ offset, size }) =>
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 1 || size > MAX_FRAME_BYTES)));
    expect(badFrames).toEqual([]);
    expect(flipped.some((layout) => layout === null) && flipped.some((layout) => layout !== null)).toBe(true);
  });
});

describe("chunkPlan", () => {
  it("chunkPlan: 48 kHz frames go in chunks of 8,400 (179.2 s), each but the first with its lead-in frame's bytes", () => {
    const layout = handLayout(new Array<number>(20_000).fill(4), 1000);
    expect(chunkPlan(layout, 180)).toEqual([
      { firstFrame: 0, frameCount: 8400, byteStart: 1000, byteEnd: 34600, startSeconds: 0 },
      { firstFrame: 8400, frameCount: 8400, byteStart: 34596, byteEnd: 68200, startSeconds: 179.2 },
      { firstFrame: 16800, frameCount: 3200, byteStart: 68196, byteEnd: 81000, startSeconds: 358.4 },
    ]);
  });

  // Added for finding R1: alone behind its lead-in, a tail of one frame decodes to 2,048 samples at 48 kHz, its own the
  // last 1,024, so a decoder that drops Apple's customary 2,112 samples of priming leaves it none and the file unread.
  it("a tail shorter than one group (75 frames at 48 kHz) joins the chunk before it: 8,401 frames are one chunk, and so are 8,474", () => {
    expect(chunkPlan(handLayout(new Array<number>(8401).fill(4), 1000), 180)).toEqual([
      { firstFrame: 0, frameCount: 8401, byteStart: 1000, byteEnd: 34_604, startSeconds: 0 },
    ]);
    expect(chunkPlan(handLayout(new Array<number>(8474).fill(4), 1000), 180)).toEqual([
      { firstFrame: 0, frameCount: 8474, byteStart: 1000, byteEnd: 34_896, startSeconds: 0 },
    ]);
  });

  it("a tail joins a later chunk the same way, behind that chunk's lead-in: 16,801 frames are 8,400 and 8,401", () => {
    expect(chunkPlan(handLayout(new Array<number>(16_801).fill(4), 1000), 180)).toEqual([
      { firstFrame: 0, frameCount: 8400, byteStart: 1000, byteEnd: 34_600, startSeconds: 0 },
      { firstFrame: 8400, frameCount: 8401, byteStart: 34_596, byteEnd: 68_204, startSeconds: 179.2 },
    ]);
  });

  it("a tail of one whole group stays a chunk of its own, behind its lead-in: 8,475 frames are 8,400 and 75", () => {
    expect(chunkPlan(handLayout(new Array<number>(8475).fill(4), 1000), 180)).toEqual([
      { firstFrame: 0, frameCount: 8400, byteStart: 1000, byteEnd: 34_600, startSeconds: 0 },
      { firstFrame: 8400, frameCount: 75, byteStart: 34_596, byteEnd: 34_900, startSeconds: 179.2 },
    ]);
  });

  // audio-envelope refuses a whole file when one chunk spans more than its MAX_CHUNK_BYTES, so a tail that joined a
  // chunk near that bound would refuse a file whose chunks each fit. The boundary is built from audio-envelope's bound.
  it("a tail joins the chunk before it only while that chunk spans at most MAX_CHUNK_BYTES, its lead-in frame counted", () => {
    const counts = (layout: M4aLayout): readonly number[] => chunkPlan(layout, 180).map(({ frameCount }) => frameCount);
    // The first chunk spans from its first frame, at 1000.
    expect(counts(lastFrameEndingAt(8401, 1000 + MAX_CHUNK_BYTES))).toEqual([8401]);
    expect(counts(lastFrameEndingAt(8401, 1000 + MAX_CHUNK_BYTES + 1))).toEqual([8400, 1]);
    // A later chunk spans from its lead-in frame: frame 8,399, at 1000 + 8,399 x 4 = 34,596.
    const joined = chunkPlan(lastFrameEndingAt(16_801, 34_596 + MAX_CHUNK_BYTES), 180);
    expect(joined.map(({ frameCount, byteStart, byteEnd }) => [frameCount, byteEnd - byteStart])).toEqual([[8400, 33_600], [8401, MAX_CHUNK_BYTES]]);
    expect(counts(lastFrameEndingAt(16_801, 34_596 + MAX_CHUNK_BYTES + 1))).toEqual([8400, 8400, 1]);
  });

  const RATES: ReadonlyArray<readonly [rate: number, frameCount: number, steps: number]> = [
    [96000, 16875, 3600], [88200, 15435, 3584], [64000, 11250, 3600], [48000, 8400, 3584], [44100, 6615, 3072],
    [32000, 5625, 3600], [24000, 4200, 3584], [22050, 2205, 2048], [16000, 2800, 3584], [12000, 2100, 3584],
    [11025, 2205, 4096], [8000, 1400, 3584], [7350, 735, 2048],
  ];

  it.each(RATES)("a chunk lasts a whole number of 50 ms steps at every ADTS rate (%i Hz)", (rate, frameCount, steps) => {
    const [first] = chunkPlan(handLayout(new Array<number>(40_000).fill(1), 0, rate), 180);
    expect(first.frameCount).toBe(frameCount);
    expect((first.frameCount * 1024 * 20) / rate).toBe(steps);
  });

  it("a short chunk length still takes one step's worth of frames, and no length takes none", () => {
    const layout = handLayout(new Array<number>(1000).fill(4), 0);
    expect(chunkPlan(layout, 1)[0].frameCount).toBe(75);
    const empties = [0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((seconds) => chunkPlan(layout, seconds));
    expect([empties, empties.map((plan) => Object.isFrozen(plan))]).toEqual([[[], [], [], []], [true, true, true, true]]);
    // Nor does a layout with no frame, or a rate ADTS can't carry.
    expect([chunkPlan(handLayout([], 0), 180), chunkPlan(handLayout([4], 0, 44000), 180)]).toEqual([[], []]);
  });
});

describe("adtsOf", () => {
  it("adtsOf writes the 7-byte header in front of each frame", () => {
    const layout = handLayout([200, 8184, 1], 0);
    const bytes = concat([new Uint8Array(200).fill(0xa1), new Uint8Array(8184).fill(0xb2), Uint8Array.of(0xc3)]);
    const adts = adtsOf(layout, chunkPlan(layout, 180)[0], bytes);
    expect(adts).toHaveLength(8406);
    expect(Array.from(adts.subarray(0, 7))).toEqual([0xff, 0xf1, 0x4c, 0x40, 0x19, 0xff, 0xfc]);
    expect(adts.subarray(7, 207).every((byte) => byte === 0xa1)).toBe(true);
    expect(Array.from(adts.subarray(207, 214))).toEqual([0xff, 0xf1, 0x4c, 0x43, 0xff, 0xff, 0xfc]);
    expect(adts.subarray(214, 8398).every((byte) => byte === 0xb2)).toBe(true);
    expect(Array.from(adts.subarray(8398))).toEqual([0xff, 0xf1, 0x4c, 0x40, 0x01, 0x1f, 0xfc, 0xc3]);
    const stereo = handLayout([200], 0, 44100, 2);
    expect(Array.from(adtsOf(stereo, chunkPlan(stereo, 180)[0], new Uint8Array(200)).subarray(0, 7)))
      .toEqual([0xff, 0xf1, 0x50, 0x80, 0x19, 0xff, 0xfc]);
  });

  it("every chunk but the first starts with its lead-in frame", () => {
    const codes = runCodes(20_000);
    const file = m4aFile({ frames: framesOf(codes), moovAt: "end" });
    const layout = readM4aLayout(file.moov) as M4aLayout;
    const chunk = chunkPlan(layout, 180)[1];
    const adts = adtsOf(layout, chunk, file.bytes.subarray(chunk.byteStart, chunk.byteEnd));
    const frames = adtsFrames(adts);
    expect([frames.length, adts.length]).toEqual([8401, 92_411]);
    expect(frames[0][1]).toBe(codes[8399]);
    expect(frames.map(([, code]) => code)).toEqual(codes.slice(8399, 16_800));
  });

  it("adtsOf answers an empty array when the bytes do not fit the chunk", () => {
    const layout = handLayout([4, 4, 4], 100);
    const [chunk] = chunkPlan(layout, 180);
    const bytes = new Uint8Array(12);
    expect(adtsOf(layout, chunk, bytes)).toHaveLength(3 * (7 + 4));
    expect([
      adtsOf(layout, chunk, bytes.subarray(0, 11)),
      adtsOf(layout, chunk, new Uint8Array(13)),
      adtsOf(layout, { ...chunk, byteStart: chunk.byteStart + 4 }, bytes.subarray(4)),
      adtsOf({ ...layout, sampleRate: 44000 }, chunk, bytes),
      adtsOf({ ...layout, objectType: 0 }, chunk, bytes),
      // Nor a chunk past the layout's frames, or one that does not start on a whole frame.
      adtsOf(layout, { ...chunk, frameCount: 4 }, bytes),
      adtsOf(layout, { ...chunk, firstFrame: 1.5, frameCount: 1 }, bytes),
      // Nor a chunk of no frames, which would be its lead-in frame alone.
      adtsOf(layout, { firstFrame: 1, frameCount: 0, byteStart: 100, byteEnd: 104, startSeconds: 0 }, bytes.subarray(0, 4)),
    ]).toEqual([EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY]);
  });
});

describe("readBoxHeader", () => {
  it("readBoxHeader reads a 32-bit, a 64-bit and a to-the-end size, and refuses the rest", () => {
    expect(readBoxHeader(concat([u32(16), ascii("free"), new Uint8Array(8)]), 0)).toEqual({ type: "free", size: 16, headerSize: 8 });
    expect(readBoxHeader(concat([u32(1), ascii("free"), u64(40)]), 0)).toEqual({ type: "free", size: 40, headerSize: 16 });
    expect(readBoxHeader(concat([u32(1), ascii("mdat"), u64(2 ** 32 + 16)]), 0)).toEqual({ type: "mdat", size: 4_294_967_312, headerSize: 16 });
    expect(readBoxHeader(concat([u32(0), ascii("mdat")]), 0)).toEqual({ type: "mdat", size: 0, headerSize: 8 });
    expect(readBoxHeader(concat([u8(1), u32(16), ascii("free")]), 1)).toEqual({ type: "free", size: 16, headerSize: 8 });
    const headers = [concat([u32(16), ascii("free")]), concat([u32(1), ascii("free"), u64(40)]), concat([u32(0), ascii("mdat")])];
    expect(headers.map((bytes) => Object.isFrozen(readBoxHeader(bytes, 0)))).toEqual([true, true, true]);
    const refused = [
      readBoxHeader(concat([u32(7), ascii("free")]), 0),
      readBoxHeader(concat([u32(16), ascii("fre")]), 0),
      readBoxHeader(concat([u32(1), ascii("free"), u32(0)]), 0),
      readBoxHeader(concat([u32(1), ascii("free"), u64(2 ** 53)]), 0),
      readBoxHeader(concat([u32(1), ascii("free"), u64(15)]), 0),
      readBoxHeader(concat([u32(16), ascii("free")]), -1),
      readBoxHeader(concat([u32(16), ascii("free"), u32(16), ascii("free")]), 1.5),
    ];
    expect(refused).toEqual([null, null, null, null, null, null, null]);
  });
});

describe("the reader and the lecture profile", () => {
  it("the reader takes what the lecture profile writes", () => {
    const group = LECTURE_V1_EXPECTED.Settings?.OutputGroups?.find(({ Name }) => Name === "Audio extract");
    const output = group?.Outputs?.[0];
    expect(output?.ContainerSettings).toEqual({ Container: "MP4" });
    expect(output?.AudioDescriptions?.[0]?.CodecSettings?.AacSettings)
      .toEqual({ CodecProfile: "LC", Bitrate: 64000, CodingMode: "CODING_MODE_1_0", SampleRate: 48000 });
    expect(readM4aLayout(moovWith({ asc: [0x11, 0x88] }))).toMatchObject({ objectType: AAC_LC, sampleRate: 48000, channels: 1 });
  });

  it("every layout, frame list, frame, chunk list and chunk is frozen, and the bytes handed in are left as they were", () => {
    const file = m4aFile({ frames: framesOf(runCodes(9000)) });
    const moov = file.moov.slice();
    const layout = readM4aLayout(moov) as M4aLayout;
    const plan = chunkPlan(layout, 180);
    expect([Object.isFrozen(layout), Object.isFrozen(layout.frames), layout.frames.every((frame) => Object.isFrozen(frame))])
      .toEqual([true, true, true]);
    expect([plan.length, Object.isFrozen(plan), plan.every((chunk: AudioChunk) => Object.isFrozen(chunk))]).toEqual([2, true, true]);
    expect(moov).toEqual(file.moov);
    const chunk = plan[1];
    const bytes = file.bytes.slice(chunk.byteStart, chunk.byteEnd);
    const kept = bytes.slice();
    expect(adtsOf(layout, chunk, bytes)).toHaveLength(601 * 11);
    expect(bytes).toEqual(kept);
  });

  it("loads nothing", () => {
    expect(loadsFrom(join(SRC, "lib", "video", "m4a-layout.ts"))).toEqual({ files: [join(SRC, "lib", "video", "m4a-layout.ts")], packages: [] });
  });

  // Decision 20: each public function ends in a catch-all, so even what is not a moov, a layout or a chunk gives the safe answer.
  it("never throws on what is not bytes, a layout or a chunk", () => {
    const notBytes = null as unknown as Uint8Array;
    const notLayout = null as unknown as M4aLayout;
    expect([readBoxHeader(notBytes, 0), readM4aLayout(notBytes), chunkPlan(notLayout, 180), adtsOf(notLayout, {} as AudioChunk, EMPTY)])
      .toEqual([null, null, [], EMPTY]);
  });
});
