import { runInNewContext } from "node:vm";
import { type DetectedContainer, detectContainer, matchesDeclared } from "@/lib/media/sniff";
import type { Container } from "@/lib/media/types";
import { refusesNaming, thrownBy } from "./fixtures/errors";

// Hand-built header bytes until the smoke run (task 1.13) captures real ones. Each header is
// written as byte values and ASCII text, so the layout it stands for can be read off the test.

type Part = string | ArrayLike<number>;
const ascii = (text: string): readonly number[] => Array.from(text, (char) => char.charCodeAt(0));
const header = (...parts: readonly Part[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === "string" ? ascii(part) : Array.from(part))));

const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3];
// After the magic and the header's size: EBMLVersion 1, EBMLReadVersion 1, EBMLMaxIDLength 4,
// EBMLMaxSizeLength 8, then the DocType element's id. Its length and text come next.
const EBML_FIELDS = [0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81, 0x04, 0x42, 0xf3, 0x81, 0x08, 0x42, 0x82];
// DocTypeVersion 4 and DocTypeReadVersion 2.
const DOC_TYPE_VERSIONS = [0x42, 0x87, 0x81, 0x04, 0x42, 0x85, 0x81, 0x02];
// A 31-byte EBML header (size byte 0x9f) with DocType "webm".
const WEBM = header(EBML_MAGIC, [0x9f], EBML_FIELDS, [0x84], "webm", DOC_TYPE_VERSIONS);
// A 35-byte EBML header (size byte 0xa3) with DocType "matroska".
const MKV = header(EBML_MAGIC, [0xa3], EBML_FIELDS, [0x88], "matroska", DOC_TYPE_VERSIONS);

// An ftyp box: a 4-byte big-endian size, "ftyp", the major brand, a minor version, then the
// compatible brands.
const ftyp = (major: string, ...compatible: readonly string[]): Uint8Array =>
  header([0, 0, 0, 16 + 4 * compatible.length], "ftyp", major, [0, 0, 2, 0], ...compatible);
const MP4 = ftyp("isom", "isom", "iso2", "avc1", "mp41");
const MOV = ftyp("qt  ", "qt  ");
// An iso5 major brand, like MediaRecorder's MP4 recordings (plan task 1.4).
const RECORDED_MP4 = ftyp("iso5", "iso5", "iso6", "mp41");
// 64 bytes that look random but are the same on every run: a multiplicative hash of each index.
const RANDOM = Uint8Array.from({ length: 64 }, (_unused, index) => Math.imul(index + 1, 0x9e3779b1) >>> 24);

describe("detectContainer", () => {
  it.each<readonly [string, Uint8Array, DetectedContainer]>([
    ["WebM", WEBM, "matroska"],
    ["MKV", MKV, "matroska"],
    ["MP4 (ftypisom)", MP4, "isobmff"],
    ["MOV (ftypqt  )", MOV, "isobmff"],
    ["an iso5 brand like MediaRecorder's", RECORDED_MP4, "isobmff"],
  ])("detects %s", (_label, bytes, expected) => {
    expect(detectContainer(bytes)).toBe(expected);
  });

  // K1, settled 2026-11-22: the sniff reads the box type, not the brand, so a file with no video
  // passes as a declared mp4 or mov. There is no brand allow-list: MediaConvert's job error is the
  // file-type guard, and these rows pin that choice.
  it.each<readonly [string, Uint8Array]>([
    ["a HEIC image", ftyp("heic", "mif1", "heic")],
    ["an AVIF image", ftyp("avif", "mif1", "avif")],
    ["an M4A audio file", ftyp("M4A ", "M4A ", "mp42", "isom")],
    ["a 3GP file", ftyp("3gp4", "3gp4", "isom")],
  ])("K1 (settled 2026-11-22): accepts non-video ISO-BMFF brands; MediaConvert's job error is the file-type guard: %s", (_label, bytes) => {
    expect(detectContainer(bytes)).toBe("isobmff");
    expect(matchesDeclared("mp4", detectContainer(bytes))).toBe(true);
  });

  it("needs only the first 8 bytes, and takes the 64 bytes the S3 sniff reads", () => {
    expect(detectContainer(WEBM.subarray(0, 8))).toBe("matroska");
    expect(detectContainer(MP4.subarray(0, 8))).toBe("isobmff");
    expect(detectContainer(header(MP4, new Array<number>(64 - MP4.length).fill(0)))).toBe("isobmff");
  });

  it.each<readonly [string, Uint8Array]>([
    ["no bytes", header()],
    ["the EBML magic alone", header(EBML_MAGIC)],
    ["7 bytes of a WebM header", WEBM.subarray(0, 7)],
    ["7 bytes of an MP4 header", MP4.subarray(0, 7)],
  ])("gives null for under 8 bytes: %s", (_label, bytes) => {
    expect(detectContainer(bytes)).toBeNull();
  });

  it.each<readonly [string, Uint8Array]>([
    ["ftyp at offset 0", header("ftypisom", [0, 0, 2, 0], "isom")],
    ["ftyp at offset 8", header([0, 0, 0, 0], MP4)],
    ["the EBML magic one byte in", header([0], WEBM)],
    ["FTYP in capitals", header([0, 0, 0, 0x14], "FTYPqt  ", [0, 0, 2, 0], "qt  ")],
    ["random bytes", RANDOM],
    ["a PNG image", header([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d], "IHDR")],
    ["a PDF", header("%PDF-1.7\n%")],
    ["a ZIP archive", header("PK", [0x03, 0x04, 0x14, 0, 0, 0, 0x08, 0])],
    ["a web page", header("<!doctype html><title>x</title>")],
    ["an MP3 with an ID3 tag", header("ID3", [0x04, 0, 0, 0, 0, 0x23])],
    ["an AVI file", header("RIFF", [0x24, 0, 0, 0], "AVI LIST")],
  ])("gives null for %s", (_label, bytes) => {
    expect(detectContainer(bytes)).toBeNull();
  });

  it("counts a header with both marks as Matroska, the rule checked first", () => {
    expect(detectContainer(header(EBML_MAGIC, "ftypisom"))).toBe("matroska");
  });

  it("accepts a Buffer, a view into a larger buffer, and bytes made in another realm", () => {
    const padded = header([0xff, 0xff, 0xff], MP4);
    const foreign: unknown = runInNewContext("Uint8Array.from(source)", { source: Array.from(MP4) });
    // Made in another realm, so a plain instanceof check would refuse it.
    expect(foreign instanceof Uint8Array).toBe(false);
    expect(detectContainer(Buffer.from(WEBM))).toBe("matroska");
    expect(detectContainer(padded.subarray(3))).toBe("isobmff");
    expect(detectContainer(foreign as Uint8Array)).toBe("isobmff");
  });

  it.each<readonly [string, unknown]>([
    ["the same header as text", `${String.fromCharCode(...EBML_MAGIC)}ftypisom`],
    ["an array of numbers", Array.from(MP4)],
    ["an ArrayBuffer", MP4.buffer],
    ["a DataView", new DataView(MP4.buffer)],
    ["an Int8Array", Int8Array.from(MP4)],
    ["an object that claims to be a Uint8Array", { [Symbol.toStringTag]: "Uint8Array", length: 8 }],
    ["null", null],
    ["undefined", undefined],
  ])("refuses %s with a TypeError naming bytes", (_label, value) => {
    expect(refusesNaming(() => detectContainer(value as Uint8Array), "bytes")).toBe(true);
  });
});

describe("matchesDeclared", () => {
  // Every pair of a declared container and a detection result, written out by hand.
  const TABLE: readonly (readonly [Container, DetectedContainer | null, boolean])[] = [
    ["webm", "matroska", true],
    ["webm", "isobmff", false],
    ["webm", null, false],
    ["mkv", "matroska", true],
    ["mkv", "isobmff", false],
    ["mkv", null, false],
    ["mp4", "isobmff", true],
    ["mp4", "matroska", false],
    ["mp4", null, false],
    ["mov", "isobmff", true],
    ["mov", "matroska", false],
    ["mov", null, false],
  ];

  it.each(TABLE)("declared %s with %s detected gives %s", (container, detected, expected) => {
    expect(matchesDeclared(container, detected)).toBe(expected);
  });

  it("finds a declared mp4 with an EBML header a mismatch", () => {
    expect(matchesDeclared("mp4", detectContainer(WEBM))).toBe(false);
    expect(matchesDeclared("mp4", detectContainer(MKV))).toBe(false);
  });

  it.each<readonly [Container, string, Uint8Array]>([
    ["webm", "WebM", WEBM],
    ["mkv", "Matroska", MKV],
    ["mp4", "ftypisom", MP4],
    ["mov", "ftypqt", MOV],
    ["mp4", "iso5", RECORDED_MP4],
  ])("accepts a declared %s with a matching %s header", (container, _header, bytes) => {
    expect(matchesDeclared(container, detectContainer(bytes))).toBe(true);
  });

  it.each(["avi", "MP4", "", "matroska", "constructor", "__proto__", undefined, null])(
    "refuses the declared container %p with a TypeError naming it",
    (container) => {
      expect(refusesNaming(() => matchesDeclared(container as Container, "isobmff"), "container")).toBe(true);
    },
  );

  it.each(["webm", "mp4", "MATROSKA", "", "constructor", "__proto__", undefined, 0, false])(
    "refuses the detected value %p with a TypeError naming it",
    (detected) => {
      expect(refusesNaming(() => matchesDeclared("mp4", detected as DetectedContainer), "detected")).toBe(true);
    },
  );

  it("never puts the refused value in the message", () => {
    const distinctive = "zq-distinctive-7731";
    const errors = [
      thrownBy(() => matchesDeclared(distinctive as Container, "isobmff")),
      thrownBy(() => matchesDeclared("mp4", distinctive as DetectedContainer)),
      thrownBy(() => detectContainer(distinctive as unknown as Uint8Array)),
    ];
    const messages = errors.map((error) => (error instanceof TypeError ? error.message : "no TypeError"));
    expect(messages).not.toContain("no TypeError");
    expect(messages.filter((message) => message.includes(distinctive))).toEqual([]);
  });
});
