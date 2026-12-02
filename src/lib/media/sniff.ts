import { CONTAINER_RULE } from "./rules";
import type { Container } from "./types";

// The magic-byte check on an upload's first bytes (ARCHITECTURE.md 8.1). The Content-Type
// on the object proves nothing, because the server set it, so the bytes decide. This file
// is the pure part; uploads.ts reads the bytes from S3.

/** The container families the first bytes can show. */
export type DetectedContainer = "matroska" | "isobmff";

// WebM is Matroska with its own DocType, so the one EBML magic covers both.
const EBML_MAGIC: readonly number[] = [0x1a, 0x45, 0xdf, 0xa3];
// MP4 and MOV open with a box whose type, after its 4-byte size, is "ftyp".
const FTYP: readonly number[] = [0x66, 0x74, 0x79, 0x70];
const FTYP_OFFSET = 4;
// Enough for either mark: an ftyp box's size and type.
const MIN_BYTES = 8;

// Records, so the compiler insists that every member of each union is listed.
const FAMILY: Readonly<Record<Container, DetectedContainer>> = {
  webm: "matroska",
  mkv: "matroska",
  mp4: "isobmff",
  mov: "isobmff",
};
const DETECTED: Readonly<Record<DetectedContainer, true>> = { matroska: true, isobmff: true };

// By tag rather than instanceof, so bytes made in another realm (a vm context, a test
// sandbox) still count; isView rules out a plain object that only claims the tag.
const isUint8Array = (value: unknown): value is Uint8Array =>
  ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";

const hasAt = (bytes: Uint8Array, offset: number, mark: readonly number[]): boolean =>
  mark.every((byte, index) => bytes[offset + index] === byte);

/**
 * "matroska" for the EBML magic 1A 45 DF A3 at byte 0, "isobmff" for "ftyp" at bytes 4 to 7,
 * otherwise null. Fewer than 8 bytes give null. The EBML rule is checked first.
 */
export function detectContainer(bytes: Uint8Array): DetectedContainer | null {
  if (!isUint8Array(bytes)) throw new TypeError("bytes must be a Uint8Array");
  if (bytes.length < MIN_BYTES) return null;
  if (hasAt(bytes, 0, EBML_MAGIC)) return "matroska";
  if (hasAt(bytes, FTYP_OFFSET, FTYP)) return "isobmff";
  return null;
}

/** True when the detected family is the declared container's: webm and mkv need matroska, mp4 and mov isobmff. */
export function matchesDeclared(container: Container, detected: DetectedContainer | null): boolean {
  if (typeof container !== "string" || !Object.hasOwn(FAMILY, container)) {
    throw new TypeError(`container ${CONTAINER_RULE}`);
  }
  if (detected !== null && (typeof detected !== "string" || !Object.hasOwn(DETECTED, detected))) {
    throw new TypeError("detected must be matroska, isobmff or null");
  }
  return detected !== null && FAMILY[container] === detected;
}
