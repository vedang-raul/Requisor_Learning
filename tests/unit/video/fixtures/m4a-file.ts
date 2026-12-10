// A synthetic M4A built box by box, shaped like MediaConvert's audio extract (lecture-v1.ts's M4A
// output: AAC-LC at 48 kHz, mono, in MP4), for m4a-layout's and audio-envelope's tests (plan task
// PTc). Boxes follow ISO/IEC 14496-12, the esds 14496-14 and its descriptors 14496-1. The file is
// ftyp, then moov and mdat in the order asked; mdat holds the MP4 chunks in order, each chunk's
// frames back to back and then the gap's zero bytes. Every value comes from the spec and nothing is
// random. It imports nothing from src, so the reader's own constants never build what it reads.

const TWO_32 = 2 ** 32;

/** The parts joined into one new array. A list, not spread arguments: a moov's tables are long. */
export function concat(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const joined = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

/** Big-endian unsigned integers; u64 as hi * 2**32 + lo, exact up to 2**53. */
export const u8 = (n: number): Uint8Array => Uint8Array.of(n & 0xff);
export const u16 = (n: number): Uint8Array => Uint8Array.of((n >>> 8) & 0xff, n & 0xff);
export const u32 = (n: number): Uint8Array => Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
export const u64 = (n: number): Uint8Array => concat([u32(Math.floor(n / TWO_32)), u32(n % TWO_32)]);
export const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const zeros = (count: number): Uint8Array => new Uint8Array(count);

/** Values in one array, each width bytes wide. */
function table(values: readonly number[], width: 2 | 4 | 8): Uint8Array {
  const write = width === 2 ? u16 : width === 4 ? u32 : u64;
  return concat(values.map((value) => write(value)));
}

/** A box with a 32-bit size header. */
export function box(type: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const body = concat(parts);
  return concat([u32(8 + body.length), ascii(type), body]);
}

/** A box with size field 1 and a 64-bit size after its type. */
export function largeBox(type: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const body = concat(parts);
  return concat([u32(1), ascii(type), u64(16 + body.length), body]);
}

/** A box whose body starts with a version byte and 24 bits of flags. */
export function fullBox(type: string, version: number, flags: number, ...parts: readonly Uint8Array[]): Uint8Array {
  return box(type, u8(version), u8(flags >>> 16), u16(flags), ...parts);
}

/**
 * A descriptor (14496-1 8.3.3): its tag, its size in one byte, or in four as some muxers write it
 * (0x80 0x80 0x80 and the size), then the parts. size, when given, is written in place of the
 * parts' length, to make a descriptor run past its parent.
 */
export function descriptor(tag: number, parts: readonly Uint8Array[], sizeBytes: 1 | 4 = 1, size?: number): Uint8Array {
  const body = concat(parts);
  const length = size === undefined ? body.length : size;
  const sizeField = sizeBytes === 1
    ? u8(length)
    : Uint8Array.of(0x80 | ((length >>> 21) & 0x7f), 0x80 | ((length >>> 14) & 0x7f), 0x80 | ((length >>> 7) & 0x7f), length & 0x7f);
  return concat([u8(tag), sizeField, body]);
}

/** One frame's payload: [code, 0, 0, 0]. */
export function framesOf(codes: readonly number[]): readonly Uint8Array[] {
  return codes.map((code) => Uint8Array.of(code, 0, 0, 0));
}

/** count codes in runs of 75 frames (1.6 s at 48 kHz): run r has code (r % 3) + 1. */
export function runCodes(count: number): readonly number[] {
  return Array.from({ length: count }, (_, frame) => (Math.floor(frame / 75) % 3) + 1);
}

export type M4aSpec = {
  readonly frames: readonly Uint8Array[];
  readonly moovAt?: "start" | "end"; // default "start"
  readonly stsc?: readonly (readonly [firstChunk: number, perChunk: number])[]; // default [[1, 1]]
  readonly chunkCount?: number; // default: as many MP4 chunks as the runs need
  readonly gap?: number; // zero bytes after each MP4 chunk in mdat; default 0
  readonly offsets?: "stco" | "co64" | "none" | "both"; // default "stco"
  readonly chunkOffsets?: (offsets: readonly number[]) => readonly number[]; // rewrites the values written
  readonly sizes?: "table" | "constant" | "stz2" | "both"; // default "table"; "both" writes a stsz table and then a stz2
  readonly sampleCount?: number; // overrides the count stsz states; default frames.length
  readonly asc?: readonly number[]; // default [0x11, 0x88]
  readonly oti?: number; // default 0x40
  readonly streamType?: number; // default 0x15
  readonly esdsWrapped?: boolean; // default true
  readonly descriptorSizeBytes?: 1 | 4; // default 1; 4 writes 0x80 0x80 0x80 len
  readonly slConfig?: boolean; // default true: an SLConfigDescriptor (06 01 02) after the decoder config, as 14496-14 asks
  readonly esdsBody?: Uint8Array; // the esds's bytes after its version and flags, in place of the built descriptors
  readonly handler?: string; // default "soun"
  readonly entry?: string; // default "mp4a"
  readonly entryVersion?: number; // default 0
  readonly entryCount?: number; // default 1
  readonly traks?: number; // default 1
  readonly mvex?: boolean; // default false
  readonly extraBoxes?: boolean; // default false: a udta in moov, a largeBox free first in stbl
  readonly sizeZero?: "moov" | "lastChild"; // writes 0 in moov's own size field, or in stbl's last child's
};

export type M4aFile = {
  readonly bytes: Uint8Array;
  readonly moov: Uint8Array;
  readonly moovStart: number;
  readonly mdatStart: number;
  readonly frameOffsets: readonly number[];
};

/** Where each MP4 chunk and each frame starts in mdat's payload, and the payload. */
type Placement = { readonly payload: Uint8Array; readonly chunkAt: readonly number[]; readonly frameAt: readonly number[] };

/** The frames MP4 chunk c holds: its stsc run's count, at least 1, so a table that says 0 still ends. */
function perChunkOf(runs: readonly (readonly [number, number])[], chunk: number): number {
  let perChunk = runs[0][1];
  for (const [firstChunk, count] of runs) if (firstChunk <= chunk) perChunk = count;
  return Math.max(1, perChunk);
}

function placementOf(spec: M4aSpec): Placement {
  const gap = zeros(spec.gap ?? 0);
  const runs = spec.stsc ?? [[1, 1]];
  const chunkAt: number[] = [];
  const frameAt: number[] = [];
  const parts: Uint8Array[] = [];
  let at = 0;
  const put = (part: Uint8Array): void => {
    parts.push(part);
    at += part.length;
  };
  const more = (chunk: number): boolean =>
    spec.chunkCount === undefined ? frameAt.length < spec.frames.length : chunk <= spec.chunkCount;
  for (let chunk = 1; more(chunk); chunk += 1) {
    chunkAt.push(at);
    const count = Math.min(perChunkOf(runs, chunk), spec.frames.length - frameAt.length);
    for (let i = 0; i < count; i += 1) {
      frameAt.push(at);
      put(spec.frames[frameAt.length - 1]);
    }
    put(gap);
  }
  // Frames no chunk holds, when chunkCount is too small, go after the last chunk.
  while (frameAt.length < spec.frames.length) {
    frameAt.push(at);
    put(spec.frames[frameAt.length - 1]);
  }
  return { payload: concat(parts), chunkAt, frameAt };
}

/** A copy whose 32-bit size field says 0: "to the end of what holds it". */
function sizedZero(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  copy.fill(0, 0, 4);
  return copy;
}

function esdsOf(spec: M4aSpec): Uint8Array {
  if (spec.esdsBody !== undefined) return fullBox("esds", 0, 0, spec.esdsBody);
  const sizeBytes = spec.descriptorSizeBytes ?? 1;
  const config = descriptor(0x04, [
    u8(spec.oti ?? 0x40), u8(spec.streamType ?? 0x15), zeros(3), u32(64_000), u32(64_000),
    descriptor(0x05, [Uint8Array.from(spec.asc ?? [0x11, 0x88])], sizeBytes),
  ], sizeBytes);
  if (spec.esdsWrapped === false) return fullBox("esds", 0, 0, config);
  const sl = spec.slConfig === false ? [] : [descriptor(0x06, [u8(2)], sizeBytes)];
  return fullBox("esds", 0, 0, descriptor(0x03, [u16(1), u8(0), config, ...sl], sizeBytes));
}

function stsdOf(spec: M4aSpec): Uint8Array {
  const entry = box(spec.entry ?? "mp4a",
    zeros(6), u16(1), u16(spec.entryVersion ?? 0), zeros(6),
    u16(1), u16(16), u16(0), u16(0), u32(48_000 * 65_536),
    esdsOf(spec));
  const count = spec.entryCount ?? 1;
  return fullBox("stsd", 0, 0, u32(count), ...Array.from({ length: count }, () => entry));
}

function sizeBoxesOf(spec: M4aSpec): readonly Uint8Array[] {
  const count = spec.sampleCount ?? spec.frames.length;
  const lengths = spec.frames.map((frame) => frame.length);
  const stsz = (): Uint8Array => fullBox("stsz", 0, 0, u32(0), u32(count), table(lengths, 4));
  const stz2 = (): Uint8Array => fullBox("stz2", 0, 0, zeros(3), u8(16), u32(count), table(lengths, 2));
  switch (spec.sizes ?? "table") {
    case "constant": return [fullBox("stsz", 0, 0, u32(lengths.length > 0 ? lengths[0] : 0), u32(count))];
    case "stz2": return [stz2()];
    case "both": return [stsz(), stz2()];
    default: return [stsz()];
  }
}

function offsetBoxesOf(spec: M4aSpec, chunkOffsets: readonly number[]): readonly Uint8Array[] {
  const values = spec.chunkOffsets === undefined ? chunkOffsets : spec.chunkOffsets(chunkOffsets);
  const stco = (): Uint8Array => fullBox("stco", 0, 0, u32(values.length), table(values, 4));
  const co64 = (): Uint8Array => fullBox("co64", 0, 0, u32(values.length), table(values, 8));
  switch (spec.offsets ?? "stco") {
    case "co64": return [co64()];
    case "both": return [stco(), co64()];
    case "none": return [];
    default: return [stco()];
  }
}

function stblOf(spec: M4aSpec, chunkOffsets: readonly number[]): Uint8Array {
  const runs = spec.stsc ?? [[1, 1]];
  const children = [
    ...(spec.extraBoxes === true ? [largeBox("free", zeros(4))] : []),
    stsdOf(spec),
    fullBox("stts", 0, 0, u32(1), u32(spec.frames.length), u32(1024)),
    fullBox("stsc", 0, 0, u32(runs.length), table(runs.flatMap(([firstChunk, perChunk]) => [firstChunk, perChunk, 1]), 4)),
    ...sizeBoxesOf(spec),
    ...offsetBoxesOf(spec, chunkOffsets),
  ];
  const last = children.length - 1;
  return box("stbl", ...(spec.sizeZero === "lastChild" ? [...children.slice(0, last), sizedZero(children[last])] : children));
}

function trakOf(spec: M4aSpec, chunkOffsets: readonly number[]): Uint8Array {
  return box("trak",
    fullBox("tkhd", 0, 0, zeros(80)),
    box("mdia",
      fullBox("mdhd", 0, 0, u32(0), u32(0), u32(48_000), u32(spec.frames.length * 1024), u16(0x55c4), u16(0)),
      fullBox("hdlr", 0, 0, u32(0), ascii(spec.handler ?? "soun"), zeros(12), u8(0)),
      box("minf",
        fullBox("smhd", 0, 0, zeros(4)),
        box("dinf", fullBox("dref", 0, 0, u32(1), fullBox("url ", 0, 1))),
        stblOf(spec, chunkOffsets))));
}

function moovOf(spec: M4aSpec, chunkOffsets: readonly number[]): Uint8Array {
  const trak = trakOf(spec, chunkOffsets);
  const moov = box("moov",
    fullBox("mvhd", 0, 0, zeros(96)),
    ...Array.from({ length: spec.traks ?? 1 }, () => trak),
    ...(spec.mvex === true ? [box("mvex", fullBox("trex", 0, 0, zeros(20)))] : []),
    ...(spec.extraBoxes === true ? [box("udta", zeros(4))] : []));
  return spec.sizeZero === "moov" ? sizedZero(moov) : moov;
}

/** The file the spec describes, its moov alone, where moov and mdat start, and each frame's absolute offset. */
export function m4aFile(spec: M4aSpec): M4aFile {
  const ftyp = box("ftyp", ascii("M4A "), u32(0), ascii("M4A "), ascii("mp42"), ascii("isom"));
  const placement = placementOf(spec);
  const mdat = box("mdat", placement.payload);
  const atEnd = spec.moovAt === "end";
  // Offsets never change a box's size, so a first moov with stand-in offsets gives moov's length.
  const draft = moovOf(spec, placement.chunkAt);
  const mdatStart = atEnd ? ftyp.length : ftyp.length + draft.length;
  const payloadStart = mdatStart + 8;
  const moov = moovOf(spec, placement.chunkAt.map((at) => payloadStart + at));
  if (moov.length !== draft.length) throw new Error("chunkOffsets must keep the number of offsets");
  return {
    bytes: concat(atEnd ? [ftyp, mdat, moov] : [ftyp, moov, mdat]),
    moov,
    moovStart: atEnd ? mdatStart + mdat.length : ftyp.length,
    mdatStart,
    frameOffsets: placement.frameAt.map((at) => payloadStart + at),
  };
}
