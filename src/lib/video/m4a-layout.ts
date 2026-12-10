// Reads an M4A's moov into each AAC frame's place in the file, plans chunks of about 180 s, and
// wraps a chunk's frames as an ADTS stream that a decoder reads on its own (plan task PTc). Boxes
// are ISO/IEC 14496-12's, the esds and its descriptors 14496-14's and 14496-1's, ADTS 13818-7's.
//
// It takes what lecture-v1's audio extract is (AAC-LC, 48 kHz, mono, in MP4) and what is close to
// it: one trak, a sound handler, no mvex (a fragmented file keeps its samples outside moov), one
// mp4a entry of version 0 whose esds describes MPEG-4 audio, an AudioSpecificConfig of AAC-LC at a
// rate ADTS can carry with one or two channels and 1,024-sample frames, then stsz (not stz2), stsc
// and exactly one of stco or co64, every frame in file order, none overlapping, each short enough
// for ADTS's 13-bit length. Anything else is null. mdhd and stts are not read: a frame's time is
// frame x 1,024 / the AudioSpecificConfig's rate, which is what the decoder plays, so they could
// only refuse a file that decodes fine. Bytes after the AudioSpecificConfig's first two are ignored:
// an SBR extension doubles the output rate, not a frame's length in time.
//
// Chunks start on whole 50 ms steps, so no envelope value straddles two decodes. Every chunk but the
// first starts one frame early: AAC overlaps each frame with the one before, so a cold decoder gets
// its first frame wrong, and the caller drops that frame's output. A last chunk shorter than the
// fewest frames that fill whole 50 ms steps (75 at 48 kHz) joins the one before it: a decoder that
// drops its priming could leave so short a chunk no samples. Bytes are read by hand, not through
// DataView, so an array from another realm reads the same. Nothing here throws. It runs in the
// browser, Safari 15 included: no lookbehind, no regex v flag, none of .at or findLast.

/** MPEG-4 audio object type 2. */
export const AAC_LC = 2;
/** PCM samples one AAC-LC frame decodes to. */
export const FRAME_SAMPLES = 1024;
/** The envelope's values a second (50 ms each), which chunk boundaries keep to. */
export const STEPS_PER_SECOND = 20;
/** ADTS's 13-bit frame length less its 7-byte header. */
export const MAX_FRAME_BYTES = 8184;
/** 2**21: past 4 hours at 96 kHz (1,350,000 frames). */
export const MAX_FRAMES = 2_097_152;

export type BoxHeader = { readonly type: string; readonly size: number; readonly headerSize: number };
export type M4aFrame = { readonly offset: number; readonly size: number };
export type M4aLayout = { readonly sampleRate: number; readonly channels: number; readonly objectType: number; readonly frames: readonly M4aFrame[] };
/** byteStart is the lead-in frame's offset for every chunk but the first; byteEnd is exclusive. */
export type AudioChunk = { readonly firstFrame: number; readonly frameCount: number; readonly byteStart: number; readonly byteEnd: number; readonly startSeconds: number };

// The 13 rates ADTS can carry: a sampling index is the place in this list.
const ADTS_RATES: readonly number[] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const TWO_32 = 2 ** 32;
const TWO_53 = 2 ** 53;
// A 64-bit value whose high word reaches 2**21 is 2**53 or more, past what a double holds exactly.
const HIGH_WORD_LIMIT = 2 ** 21;
const NO_CHUNKS: readonly AudioChunk[] = Object.freeze([]);
// audio-envelope.ts's MAX_CHUNK_BYTES: it refuses a whole file when one chunk spans more, so chunkPlan never joins a
// tail to a chunk that would. Repeated, since this module imports nothing; the test of that boundary is built on
// audio-envelope's, so a change to either one alone fails it.
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;

/** A box inside another: its type, where its body starts and where it ends. */
type Box = { readonly type: string; readonly body: number; readonly end: number };
type Descriptor = { readonly tag: number; readonly body: number; readonly end: number };
type AudioConfig = { readonly objectType: number; readonly sampleRate: number; readonly channels: number };
type Tables = { readonly stsd: Box; readonly stsz: Box; readonly stsc: Box; readonly offsets: Box };
type Sizes = { readonly count: number; readonly sizeOf: (frame: number) => number };
type Run = { readonly firstChunk: number; readonly perChunk: number };
type Offsets = { readonly count: number; readonly offsetOf: (chunk: number) => number | null };

// Big-endian readers by hand; each caller checks first that the bytes are there.
const u16 = (bytes: Uint8Array, at: number): number => (bytes[at] << 8) + bytes[at + 1];
const u32 = (bytes: Uint8Array, at: number): number =>
  bytes[at] * 0x1000000 + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3];

/** A 64-bit value, or null at 2**53 or more. */
function u64(bytes: Uint8Array, at: number): number | null {
  const high = u32(bytes, at);
  return high >= HIGH_WORD_LIMIT ? null : high * TWO_32 + u32(bytes, at + 4);
}

const fourCharacters = (bytes: Uint8Array, at: number): string =>
  String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);

/**
 * The box header at at: its type, its size (0 meaning "to the end of what holds it") and the
 * header's own length, 16 when size field 1 puts a 64-bit size after the type. null when the header
 * isn't all there, or the size is under the header's own length or at 2**53 or more.
 */
export function readBoxHeader(bytes: Uint8Array, at: number): BoxHeader | null {
  try {
    if (!Number.isSafeInteger(at) || at < 0 || at + 8 > bytes.length) return null;
    const size32 = u32(bytes, at);
    const type = fourCharacters(bytes, at + 4);
    if (size32 === 1) {
      const size = at + 16 <= bytes.length ? u64(bytes, at + 8) : null;
      return size === null || size < 16 ? null : Object.freeze({ type, size, headerSize: 16 });
    }
    if (size32 === 0) return Object.freeze({ type, size: 0, headerSize: 8 });
    return size32 < 8 ? null : Object.freeze({ type, size: size32, headerSize: 8 });
  } catch {
    return null;
  }
}

/**
 * The boxes that fill start to end exactly, a size of 0 running to end. null when a header is cut
 * short or a box runs past end. Every box takes at least 8 bytes, so at most (end - start) / 8 are
 * read.
 */
function childrenOf(bytes: Uint8Array, start: number, end: number): readonly Box[] | null {
  const boxes: Box[] = [];
  for (let at = start; at < end;) {
    const header = readBoxHeader(bytes, at);
    if (header === null) return null;
    const size = header.size === 0 ? end - at : header.size;
    if (size < header.headerSize || at + size > end) return null;
    boxes.push({ type: header.type, body: at + header.headerSize, end: at + size });
    at += size;
  }
  return boxes;
}

/** The one box of the type, or null when there is none or more than one. */
function only(boxes: readonly Box[], type: string): Box | null {
  const found = boxes.filter((box) => box.type === type);
  return found.length === 1 ? found[0] : null;
}

/** The one child of the type inside the box, or null. */
function childOf(bytes: Uint8Array, parent: Box, type: string): Box | null {
  const children = childrenOf(bytes, parent.body, parent.end);
  return children === null ? null : only(children, type);
}

/** A handler box whose handler type, after its version, flags and pre_defined, is "soun". */
const isSound = (bytes: Uint8Array, hdlr: Box | null): boolean =>
  hdlr !== null && hdlr.body + 12 <= hdlr.end && fourCharacters(bytes, hdlr.body + 8) === "soun";

/** Steps 1 and 2: the whole array is one moov (a size of 0 read as its length) with one sound trak and no mvex; its stbl. */
function sampleTableOf(moov: Uint8Array): Box | null {
  const header = readBoxHeader(moov, 0);
  if (header === null || header.type !== "moov" || (header.size === 0 ? moov.length : header.size) !== moov.length) return null;
  const children = childrenOf(moov, header.headerSize, moov.length);
  if (children === null || children.some((box) => box.type === "mvex")) return null;
  const trak = only(children, "trak");
  const mdia = trak === null ? null : childOf(moov, trak, "mdia");
  const inMdia = mdia === null ? null : childrenOf(moov, mdia.body, mdia.end);
  if (inMdia === null || !isSound(moov, only(inMdia, "hdlr"))) return null;
  const minf = only(inMdia, "minf");
  return minf === null ? null : childOf(moov, minf, "stbl");
}

/** Step 3: one each of stsd, stsz and stsc, no stz2, and exactly one box of type stco or co64. */
function tablesOf(bytes: Uint8Array, stbl: Box): Tables | null {
  const children = childrenOf(bytes, stbl.body, stbl.end);
  if (children === null || children.some((box) => box.type === "stz2")) return null;
  const stsd = only(children, "stsd");
  const stsz = only(children, "stsz");
  const stsc = only(children, "stsc");
  const offsets = children.filter((box) => box.type === "stco" || box.type === "co64");
  return stsd === null || stsz === null || stsc === null || offsets.length !== 1 ? null : { stsd, stsz, stsc, offsets: offsets[0] };
}

/**
 * Step 4: the esds of stsd's one entry, an mp4a sample entry of version 0. The entry's fixed fields
 * are 8 bytes of SampleEntry and 20 of AudioSampleEntry, whose first two are QuickTime's version:
 * versions 1 and 2 add fields before the esds that this reader doesn't skip.
 */
function esdsOf(bytes: Uint8Array, stsd: Box): Box | null {
  if (stsd.body + 8 > stsd.end || bytes[stsd.body] !== 0 || u32(bytes, stsd.body + 4) !== 1) return null;
  const at = stsd.body + 8;
  const entry = readBoxHeader(bytes, at);
  if (entry === null || entry.type !== "mp4a" || entry.size < entry.headerSize + 28 || at + entry.size > stsd.end) return null;
  const body = at + entry.headerSize;
  if (u16(bytes, body + 8) !== 0) return null;
  const children = childrenOf(bytes, body + 28, at + entry.size);
  return children === null ? null : only(children, "esds");
}

/**
 * The descriptor at at (14496-1 8.3.3): its tag, then a size in 1 to 4 bytes of 7 bits each, the
 * high bit set on all but the last. null unless it ends inside its parent, which ends at end.
 */
function descriptorAt(bytes: Uint8Array, at: number, end: number): Descriptor | null {
  let size = 0;
  for (let i = 1; i <= 4 && at + i < end; i += 1) {
    const byte = bytes[at + i];
    size = size * 128 + (byte & 0x7f);
    if (byte < 0x80) return at + i + 1 + size <= end ? { tag: bytes[at], body: at + i + 1, end: at + i + 1 + size } : null;
  }
  return null;
}

/** Where an ES descriptor's decoder config starts: after ES_ID, the flags byte and the fields its flags call for. */
function afterEsFields(bytes: Uint8Array, es: Descriptor): number {
  const flags = bytes[es.body + 2];
  let at = es.body + 3;
  if (flags & 0x80) at += 2; // dependsOn_ES_ID
  if (flags & 0x40) at += at < es.end ? 1 + bytes[at] : 1; // URLlength, then the URL
  if (flags & 0x20) at += 2; // OCR_ES_Id
  return at;
}

/** AAC-LC at one of ADTS's rates, mono or stereo, in 1,024-sample frames (14496-3 1.6.2.1), from the AudioSpecificConfig's first two bytes. */
function audioSpecificConfigOf(b0: number, b1: number): AudioConfig | null {
  const objectType = b0 >> 3;
  const index = ((b0 & 7) << 1) | (b1 >> 7);
  const channels = (b1 >> 3) & 15;
  const frameLengthFlag = (b1 >> 2) & 1;
  if (objectType !== AAC_LC || index >= ADTS_RATES.length || (channels !== 1 && channels !== 2) || frameLengthFlag !== 0) return null;
  return { objectType, sampleRate: ADTS_RATES[index], channels };
}

/**
 * Step 5: the esds's ES descriptor (0x03) around a decoder config (0x04) of MPEG-4 audio (0x40) in
 * an audio stream (type 5), whose 13 fixed bytes are followed by a decoder-specific info (0x05) of
 * 2 bytes or more: the AudioSpecificConfig.
 */
function audioConfigOf(bytes: Uint8Array, esds: Box): AudioConfig | null {
  if (esds.body + 4 > esds.end || bytes[esds.body] !== 0) return null;
  const es = descriptorAt(bytes, esds.body + 4, esds.end);
  if (es === null || es.tag !== 0x03 || es.body + 3 > es.end) return null;
  const config = descriptorAt(bytes, afterEsFields(bytes, es), es.end);
  if (config === null || config.tag !== 0x04 || config.body + 13 > config.end) return null;
  if (bytes[config.body] !== 0x40 || bytes[config.body + 1] >> 2 !== 5) return null;
  const info = descriptorAt(bytes, config.body + 13, config.end);
  if (info === null || info.tag !== 0x05 || info.end - info.body < 2) return null;
  return audioSpecificConfigOf(bytes[info.body], bytes[info.body + 1]);
}

/** Step 6: stsz gives every frame one size, or a table of 1 to MAX_FRAMES sizes inside the box. */
function sizesOf(bytes: Uint8Array, stsz: Box): Sizes | null {
  if (stsz.body + 12 > stsz.end || bytes[stsz.body] !== 0) return null;
  const size = u32(bytes, stsz.body + 4);
  const count = u32(bytes, stsz.body + 8);
  if (count < 1 || count > MAX_FRAMES) return null;
  if (size !== 0) return { count, sizeOf: () => size };
  const table = stsz.body + 12;
  return table + 4 * count <= stsz.end ? { count, sizeOf: (frame) => u32(bytes, table + 4 * frame) } : null;
}

/** Step 7: stsc's runs of MP4 chunks with one frame count, from chunk 1 and in order, all of the one sample entry. */
function runsOf(bytes: Uint8Array, stsc: Box): readonly Run[] | null {
  if (stsc.body + 8 > stsc.end || bytes[stsc.body] !== 0) return null;
  const count = u32(bytes, stsc.body + 4);
  if (count < 1 || stsc.body + 8 + 12 * count > stsc.end) return null;
  const runs: Run[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = stsc.body + 8 + 12 * i;
    const run = { firstChunk: u32(bytes, at), perChunk: u32(bytes, at + 4) };
    const inOrder = i === 0 ? run.firstChunk === 1 : run.firstChunk > runs[i - 1].firstChunk;
    if (!inOrder || run.perChunk < 1 || u32(bytes, at + 8) !== 1) return null;
    runs.push(run);
  }
  return runs;
}

/** Step 8: stco's 32-bit or co64's 64-bit chunk offsets, at least one, all inside the box. */
function offsetsOf(bytes: Uint8Array, box: Box): Offsets | null {
  const width = box.type === "co64" ? 8 : 4;
  if (box.body + 8 > box.end || bytes[box.body] !== 0) return null;
  const count = u32(bytes, box.body + 4);
  const table = box.body + 8;
  if (count < 1 || table + width * count > box.end) return null;
  return { count, offsetOf: width === 8 ? (chunk) => u64(bytes, table + 8 * chunk) : (chunk) => u32(bytes, table + 4 * chunk) };
}

/**
 * Step 9: each frame's offset and size, MP4 chunk by MP4 chunk, a chunk's frames back to back from
 * its offset. Every frame is 1 to MAX_FRAME_BYTES long, starts at or after the last one's end, and
 * ends at or under 2**53; every size is used, and no frame is left without one.
 */
function framesOf(sizes: Sizes, runs: readonly Run[], offsets: Offsets): readonly M4aFrame[] | null {
  if (runs[runs.length - 1].firstChunk > offsets.count) return null;
  const frames: M4aFrame[] = [];
  let run = 0;
  let end = 0;
  for (let chunk = 1; chunk <= offsets.count; chunk += 1) {
    if (run + 1 < runs.length && runs[run + 1].firstChunk === chunk) run += 1;
    const start = offsets.offsetOf(chunk - 1);
    if (start === null) return null;
    let at = start;
    for (let i = 0; i < runs[run].perChunk; i += 1) {
      if (frames.length >= sizes.count) return null;
      const size = sizes.sizeOf(frames.length);
      if (size < 1 || size > MAX_FRAME_BYTES || at < end || at > TWO_53 - size) return null;
      frames.push(Object.freeze({ offset: at, size }));
      end = at + size;
      at = end;
    }
  }
  return frames.length === sizes.count ? frames : null;
}

/** Each AAC frame's offset and size in the file, with the audio's rate, channels and object type, from the M4A's moov box alone; null for anything else. */
export function readM4aLayout(moov: Uint8Array): M4aLayout | null {
  try {
    const stbl = sampleTableOf(moov);
    const tables = stbl === null ? null : tablesOf(moov, stbl);
    if (tables === null) return null;
    const esds = esdsOf(moov, tables.stsd);
    const config = esds === null ? null : audioConfigOf(moov, esds);
    const sizes = sizesOf(moov, tables.stsz);
    const runs = runsOf(moov, tables.stsc);
    const offsets = offsetsOf(moov, tables.offsets);
    if (config === null || sizes === null || runs === null || offsets === null) return null;
    const frames = framesOf(sizes, runs, offsets);
    return frames === null ? null : Object.freeze({
      sampleRate: config.sampleRate, channels: config.channels, objectType: config.objectType, frames: Object.freeze(frames),
    });
  } catch {
    return null;
  }
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** 1 for every chunk but the first: the frame before it is decoded too, and its output dropped. */
const leadOf = (firstFrame: number): number => (firstFrame > 0 ? 1 : 0);

/** The bytes a chunk of count frames from firstFrame spans: from its lead-in frame (its first, for the first chunk) to its last frame's end. */
function spanOf(frames: readonly M4aFrame[], firstFrame: number, count: number): number {
  const last = frames[firstFrame + count - 1];
  return last.offset + last.size - frames[firstFrame - leadOf(firstFrame)].offset;
}

/**
 * The layout's frames in chunks of about seconds, each but the last a whole number of 50 ms steps
 * long (8,400 frames, 179.2 s, at 48 kHz and 180 s), with the byte span to read for it, its lead-in
 * frame included. A last chunk shorter than one group joins the one before it while that one stays
 * within MAX_CHUNK_BYTES. An empty list unless seconds is a finite number above 0, there is a frame,
 * and the rate is one ADTS carries.
 */
export function chunkPlan(layout: M4aLayout, seconds: number): readonly AudioChunk[] {
  try {
    const { frames, sampleRate } = layout;
    if (!Number.isFinite(seconds) || seconds <= 0 || frames.length < 1 || ADTS_RATES.indexOf(sampleRate) < 0) return NO_CHUNKS;
    // The fewest frames that last a whole number of 50 ms steps: 75 (1.6 s) at 48 kHz.
    const group = sampleRate / gcd(sampleRate, FRAME_SAMPLES * STEPS_PER_SECOND);
    const per = Math.max(1, Math.floor((seconds * sampleRate) / FRAME_SAMPLES / group)) * group;
    const chunks: AudioChunk[] = [];
    for (let firstFrame = 0; firstFrame < frames.length;) {
      // A tail shorter than one group joins the chunk before it: alone behind its lead-in, a decoder that drops its
      // priming leaves it no samples. It stays apart when the joined chunk would span more than MAX_CHUNK_BYTES.
      const rest = frames.length - firstFrame;
      const frameCount = rest <= per || (rest < per + group && spanOf(frames, firstFrame, rest) <= MAX_CHUNK_BYTES) ? rest : per;
      const last = frames[firstFrame + frameCount - 1];
      chunks.push(Object.freeze({
        firstFrame, frameCount, byteStart: frames[firstFrame - leadOf(firstFrame)].offset, byteEnd: last.offset + last.size,
        startSeconds: (firstFrame * FRAME_SAMPLES) / sampleRate,
      }));
      firstFrame += frameCount;
    }
    return Object.freeze(chunks);
  } catch {
    return NO_CHUNKS;
  }
}

/** ADTS's header with no CRC (13818-7 6.2): MPEG-4, layer 0, the profile, rate index and channels, the frame's length with the header, buffer fullness 0x7ff, one raw block. */
const adtsHeader = (profile: number, index: number, channels: number, length: number): readonly number[] => [
  0xff, 0xf1, (profile << 6) | (index << 2) | (channels >> 2), ((channels & 3) << 6) | (length >> 11), (length >> 3) & 0xff,
  ((length & 7) << 5) | 0x1f, 0xfc,
];

/** Whether frames first to last are the layout's, bytes are exactly the chunk's span, and the layout fits an ADTS header. */
function fitsChunk(layout: M4aLayout, chunk: AudioChunk, bytes: Uint8Array, first: number, last: number): boolean {
  const { frames, objectType, channels } = layout;
  if (chunk.frameCount < 1 || first < 0 || last >= frames.length) return false;
  const end = frames[last].offset + frames[last].size;
  return frames[first].offset === chunk.byteStart && end === chunk.byteEnd && bytes.length === end - chunk.byteStart
    && objectType >= 1 && objectType <= 4 && channels >= 1 && channels <= 7 && ADTS_RATES.indexOf(layout.sampleRate) >= 0;
}

/**
 * The chunk's frames, its lead-in frame first for every chunk but the first, each behind its 7-byte
 * ADTS header, in one new array; bytes are the file's from byteStart to byteEnd. An empty array when
 * the bytes or the layout don't fit the chunk.
 */
export function adtsOf(layout: M4aLayout, chunk: AudioChunk, bytes: Uint8Array): Uint8Array {
  try {
    const first = chunk.firstFrame - leadOf(chunk.firstFrame);
    const last = chunk.firstFrame + chunk.frameCount - 1;
    if (!fitsChunk(layout, chunk, bytes, first, last)) return new Uint8Array(0);
    const { frames, objectType, channels } = layout;
    const index = ADTS_RATES.indexOf(layout.sampleRate);
    let total = 0;
    for (let frame = first; frame <= last; frame += 1) total += 7 + frames[frame].size;
    const adts = new Uint8Array(total);
    let at = 0;
    for (let frame = first; frame <= last; frame += 1) {
      const { offset, size } = frames[frame];
      adts.set(adtsHeader(objectType - 1, index, channels, size + 7), at);
      adts.set(bytes.subarray(offset - chunk.byteStart, offset - chunk.byteStart + size), at + 7);
      at += 7 + size;
    }
    return adts;
  } catch {
    return new Uint8Array(0);
  }
}
