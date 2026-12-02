import { createDecipheriv } from "node:crypto";
import { classifyLine, keyForUri, parseAttributes, playlistLines, renderFolder } from "@/lib/media/playlist-syntax";
import { SmokeFailure } from "./smoke-report";

// The smoke run's checks on a render's HLS output (plan task 1.13, steps 5 to 7). Two things
// only a real render can show: how MediaConvert writes the key line (one line, or one per
// segment when the IV follows the segment number), and whether the content key we gave it
// really decrypts its segments with the IV a player would use.

const KEY_TAG = "#EXT-X-KEY:";
const BLOCK = 16;
const PACKET = 188;
const SYNC = 0x47;
// Packets checked after decryption: enough that a wrong key cannot pass by chance.
const PACKETS_CHECKED = 8;
const PAT_TABLE = 0x00;
// A PAT section's 3-byte head, 5 bytes of fields and its 4-byte CRC, with no programs.
const PAT_MIN_SECTION = 12;
const CRC_POLY = 0x04c11db7;
const IV = /^0[xX]([0-9A-Fa-f]{32})$/;
const WHOLE = /^\d{1,15}$/;
const PRINTABLE = /^[ -~]*$/;
const X_AMZ = /x-amz-/i;

const keyLines = (media: string): readonly string[] =>
  media.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => line.startsWith(KEY_TAG));

/** How many EXT-X-KEY lines a playlist has. The rewriters accept exactly one. */
export const keyLineCount = (media: string): number => keyLines(media).length;

/** How many EXT-X-KEY lines name this placeholder as their URI. */
export const placeholderKeyLines = (media: string, placeholder: string): number =>
  keyLines(media).filter((line) => line.includes(`URI="${placeholder}"`)).length;

/**
 * Why a captured playlist may not be saved into the repo, which is public: a character outside
 * printable ASCII, a presigned URL's X-Amz- parameters (which carry the access key id), a URL
 * other than the render's own key placeholder, or a path from the bucket's root.
 */
export type CaptureProblem = "not_text" | "x_amz" | "url" | "rooted";

/** The first line of a captured playlist that may not be saved, and the first rule it breaks. */
export type CaptureRefusal = { readonly problem: CaptureProblem; readonly line: number };

function lineProblem(line: string, placeholder: string): CaptureProblem | null {
  if (!PRINTABLE.test(line)) return "not_text";
  if (X_AMZ.test(line)) return "x_amz";
  // "//" rather than "://", so a protocol-relative URL is refused too.
  if (line.split(placeholder).join("").includes("//")) return "url";
  return line.startsWith("/") ? "rooted" : null;
}

/**
 * Whether a captured playlist may be saved as it is: null, or its first line that may not be.
 * Lines end in LF or CRLF, as in the rewriters' own reading of a playlist.
 */
export function captureProblem(text: string, placeholder: string): CaptureRefusal | null {
  if (typeof text !== "string") throw new SmokeFailure("a captured playlist must be text");
  if (typeof placeholder !== "string" || placeholder === "") throw new SmokeFailure("the key placeholder must be a URL");
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  for (const [index, line] of lines.entries()) {
    const problem = lineProblem(line, placeholder);
    if (problem !== null) return Object.freeze({ problem, line: index + 1 });
  }
  return null;
}

/** A media sequence number as an IV: 16 bytes, big-endian (RFC 8216 5.2). */
export function sequenceIv(sequence: number): Buffer {
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw new SmokeFailure("a media sequence number must be a whole number from 0");
  const iv = Buffer.alloc(BLOCK);
  iv.writeBigUInt64BE(BigInt(sequence), BLOCK - 8);
  return iv;
}

// The IV attribute of an EXT-X-KEY line, or undefined when it has none.
function keyLineIv(value: string | undefined): Buffer | undefined {
  const attributes = parseAttributes(value ?? "");
  if (attributes === null) throw new SmokeFailure("an EXT-X-KEY line has an attribute list that does not parse");
  const iv = attributes.find(({ name }) => name === "IV")?.value;
  if (iv === undefined) return undefined;
  const hex = IV.exec(iv)?.[1];
  if (hex === undefined) throw new SmokeFailure("an EXT-X-KEY line has an IV that is not 0x and 32 hex digits");
  return Buffer.from(hex, "hex");
}

function mediaSequence(value: string | undefined): number {
  if (value === undefined || !WHOLE.test(value)) throw new SmokeFailure("EXT-X-MEDIA-SEQUENCE must be a whole number");
  return Number(value);
}

/** The first segment of a media playlist: its key, and the IV a player would decrypt it with. */
export type FirstSegment = { readonly key: string; readonly iv: Buffer; readonly ivFromPlaylist: boolean };

/**
 * Finds the first segment even when the playlist fails the rewriters' key-line rule, so the
 * run can still check the segment. Its URI is checked as the rewriters check one. The IV is
 * the last key line's IV attribute, or else the segment's media sequence number.
 */
export function firstSegment(media: string, renderPrefix: string): FirstSegment {
  const folder = renderFolder(renderPrefix);
  const lines = playlistLines(media);
  let sequence = 0;
  let iv: Buffer | undefined;
  for (let index = 1; index < lines.length; index += 1) {
    const line = classifyLine(lines[index], index + 1);
    if (line.kind === "uri") {
      const key = keyForUri(folder, line.text, line.line);
      return Object.freeze({ key, iv: iv ?? sequenceIv(sequence), ivFromPlaylist: iv !== undefined });
    }
    if (line.kind === "tag" && line.name === "EXT-X-MEDIA-SEQUENCE") sequence = mediaSequence(line.value);
    if (line.kind === "tag" && line.name === "EXT-X-KEY") iv = keyLineIv(line.value);
  }
  throw new SmokeFailure("the media playlist names no segment");
}

/** True when the bytes start like MPEG-2 TS: the sync byte at 0, 188 and 376. */
export const looksLikeTs = (bytes: Uint8Array): boolean =>
  bytes.length >= 3 * PACKET && [0, PACKET, 2 * PACKET].every((offset) => bytes[offset] === SYNC);

/**
 * How the first packet reads once decrypted: a whole PAT; a PAT whose table does not hold;
 * a packet that is not a PAT, which leaves only its sync byte to check; or no sync byte.
 */
export type FirstPacket = "pat" | "bad-pat" | "not-pat" | "garbled";

/** What decrypting one segment showed. */
export type SegmentCheck = {
  /** Whole AES blocks that do not read as TS. */
  readonly encrypted: boolean;
  /** The key turns the segment into TS packets. */
  readonly keyWorks: boolean;
  /** The IV fits too: the first packet is a whole PAT. A wrong IV garbles only the first 16 bytes. */
  readonly ivWorks: boolean;
  /** The last block ends in PKCS#7 padding, as HLS AES-128 requires. */
  readonly padded: boolean;
  /** Null when the segment was not decrypted. */
  readonly firstPacket: FirstPacket | null;
};

const NOT_ENCRYPTED: SegmentCheck = Object.freeze({ encrypted: false, keyWorks: false, ivWorks: false, padded: false, firstPacket: null });

// MPEG-2's CRC-32, which PSI tables carry. Over a whole section, its CRC included, it comes to 0.
function crc32Mpeg2(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x80000000 ? (crc << 1) ^ CRC_POLY : crc << 1;
  }
  return crc >>> 0;
}

// The PAT's section: after the adaptation field, if any, and the pointer field.
function patSectionHolds(plain: Uint8Array, control: number): boolean {
  const payload = 4 + ((control & 0x02) !== 0 ? 1 + plain[4] : 0);
  if (payload >= PACKET) return false;
  const start = payload + 1 + plain[payload];
  if (start + 3 > PACKET || plain[start] !== PAT_TABLE) return false;
  const end = start + 3 + (((plain[start + 1] & 0x0f) << 8) | plain[start + 2]);
  return end <= PACKET && end - start >= PAT_MIN_SECTION && crc32Mpeg2(plain.subarray(start, end)) === 0;
}

// RFC 8216 3.2: a segment's first packet should be a PAT. The first 16 bytes hold the packet's
// header and the start of the table, so even an IV off by one segment number, which changes
// only the block's last bytes and leaves the sync byte as it was, breaks the table's CRC.
function readFirstPacket(plain: Uint8Array): FirstPacket {
  if (plain[0] !== SYNC) return "garbled";
  const startsTable = (plain[1] & 0x40) !== 0;
  const pid = ((plain[1] & 0x1f) << 8) | plain[2];
  const control = (plain[3] >> 4) & 0x03;
  if (!startsTable || pid !== 0 || (control & 0x01) === 0) return "not-pat";
  return patSectionHolds(plain, control) ? "pat" : "bad-pat";
}

function hasPadding(plain: Uint8Array): boolean {
  const pad = plain[plain.length - 1];
  return pad >= 1 && pad <= BLOCK && plain.subarray(plain.length - pad).every((byte) => byte === pad);
}

/** Decrypts a segment with AES-128-CBC and reports what it shows. */
export function checkSegment(segment: Uint8Array, key: Uint8Array, iv: Uint8Array): SegmentCheck {
  if (key.length !== BLOCK || iv.length !== BLOCK) throw new SmokeFailure("the content key and the IV must be 16 bytes each");
  if (segment.length === 0 || segment.length % BLOCK !== 0 || looksLikeTs(segment)) return NOT_ENCRYPTED;
  // No auto padding, so a wrong key gives bytes to look at instead of an exception.
  const decipher = createDecipheriv("aes-128-cbc", key, iv).setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(segment), decipher.final()]);
  const packets = Math.min(PACKETS_CHECKED, Math.floor(plain.length / PACKET));
  const offsets = Array.from({ length: Math.max(0, packets - 1) }, (_, index) => (index + 1) * PACKET);
  const keyWorks = packets >= 3 && offsets.every((offset) => plain[offset] === SYNC);
  const firstPacket = readFirstPacket(plain);
  return Object.freeze({ encrypted: true, keyWorks, ivWorks: keyWorks && firstPacket === "pat", padded: hasPadding(plain), firstPacket });
}

/** The headers of a reply, as fetch's Headers gives them. */
export type HeaderReader = { readonly get: (name: string) => string | null };

/** True when Access-Control-Allow-Origin is the origin itself, or *. */
export function allowsOrigin(headers: HeaderReader, origin: string): boolean {
  const allowed = headers.get("access-control-allow-origin");
  return allowed === origin || allowed === "*";
}

/** True when a comma-separated header, such as Access-Control-Expose-Headers, lists the name in any case. */
export const listsName = (headers: HeaderReader, header: string, name: string): boolean =>
  (headers.get(header) ?? "").split(",").some((item) => item.trim().toLowerCase() === name.toLowerCase());
