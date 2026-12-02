import { MIB, S3_MIN_PART_BYTES, SETTINGS_RULE } from "./rules";
import type { MediaConfig, UploadSource } from "./types";

// The part-list rules of plan task 1.8: part sizes, part caps, ETags, and the checks that decide
// whether an upload's parts may be completed. Nothing here calls S3; uploads.ts does, and it
// exports these rules as well.

/** A part as the server stored it when the browser reported it. */
export type StoredPart = { readonly partNumber: number; readonly etag: string };

/** A part as ListParts reports it, with its ETag bare (no quotes). */
export type PartRecord = StoredPart & { readonly size: number };

/** One upload's limits; uploadRules builds them from the settings and the upload's source. */
export type UploadRules = { readonly partSize: number; readonly maxParts: number; readonly maxBytes: number };

/** A part an upload of a known size is cut into: its number and its exact length in bytes (C6). */
export type PlannedPart = { readonly partNumber: number; readonly size: number };

/**
 * Why a part list fails its check (plan task 1.8). size_mismatch is completeUpload's own: parts
 * that pass every rule but add up to another size than the upload was planned for (C7).
 */
export type PartsProblem =
  | "gap"
  | "part_too_large"
  | "part_too_small"
  | "too_many_parts"
  | "over_size_cap"
  | "etag_mismatch"
  | "missing_part"
  | "size_mismatch";

/** The outcome of a part-list check: the upload's size, or the first problem found. */
export type PartsCheck =
  | { readonly ok: true; readonly totalBytes: number }
  | { readonly ok: false; readonly reason: PartsProblem };

// S3's limits: parts of S3_MIN_PART_BYTES (5 MiB) to 5 GiB, except a shorter last part.
const MAX_PART_BYTES = 5 * 1024 * MIB;

/** S3's cap on parts: part numbers run from 1 to 10,000. */
export const S3_MAX_PARTS = 10_000;

/** Part sizes: 16 MiB for a chosen file, 8 MiB for a live recording (ARCHITECTURE.md 8.1, 8.2). */
export const PART_SIZE: Readonly<Record<UploadSource, number>> = Object.freeze({ file: 16 * MIB, recording: 8 * MIB });

// A bare ETag: printable characters other than the double quote.
const BARE_ETAG = /^[\x21\x23-\x7e]{1,128}$/;

const BYTES_RULE = "a positive whole number of bytes";
const SIZE_RULE = "a whole number of bytes";
const PART_SIZE_RULE = "a whole number of bytes from 5 MiB to 5 GiB";
const PART_NUMBER_RULE = "a whole number from 1 to 10000";
const PART_COUNT_RULE = "a whole number from 0 to 10000";
const UPLOAD_SIZE_RULE = "a whole number of bytes from 1 to rules.maxBytes";
const PLANNED_NUMBER_RULE = "a whole number from 1 to rules.maxParts";
const PLANNED_SIZE_RULE = "a whole number of bytes from 1 to rules.partSize";
// The parts route runs ListParts before it signs any part past part 8, on every call that asks for
// one (ARCHITECTURE.md 8.1), so one signing call takes at most 8.
const MAX_PARTS_PER_SIGN = 8;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

function whole(value: unknown, field: string, min: number, max: number, rule: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new TypeError(`${field} must be ${rule}`);
  }
  return value as number;
}

function fieldsOf(value: unknown, field: string): Fields {
  if (!isObject(value)) throw new TypeError(`${field} must be an object`);
  return value;
}

/** The ETag without one pair of surrounding double quotes, or null when what is left is not an ETag. */
export function bareEtagOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const quoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"');
  const bare = quoted ? value.slice(1, -1) : value;
  return BARE_ETAG.test(bare) ? bare : null;
}

function etagOf(value: unknown, field: string): string {
  const bare = bareEtagOrNull(value);
  if (bare === null) throw new TypeError(`${field} must be an ETag: 1 to 128 printable characters, in double quotes or not`);
  return bare;
}

/** An ETag without its double quotes. S3 sends them; a browser may report the value either way. */
export function bareEtag(etag: string): string {
  return etagOf(etag, "etag");
}

/** How many parts of partSize an upload of maxBytes needs, never more than S3's 10,000. */
export function maxParts(maxBytes: number, partSize: number): number {
  const bytes = whole(maxBytes, "maxBytes", 1, Number.MAX_SAFE_INTEGER, BYTES_RULE);
  const size = whole(partSize, "partSize", S3_MIN_PART_BYTES, MAX_PART_BYTES, PART_SIZE_RULE);
  return Math.min(S3_MAX_PARTS, Math.ceil(bytes / size));
}

/** One upload's limits: its source's part size, and the settings' size cap. */
export function uploadRules(cfg: Pick<MediaConfig, "maxUploadBytes">, source: UploadSource): UploadRules {
  const settings: unknown = cfg;
  if (!isObject(settings)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  if (typeof source !== "string" || !Object.hasOwn(PART_SIZE, source)) throw new TypeError("source must be file or recording");
  const maxBytes = whole(settings.maxUploadBytes, "maxUploadBytes", 1, Number.MAX_SAFE_INTEGER, BYTES_RULE);
  const partSize = PART_SIZE[source];
  return Object.freeze({ partSize, maxParts: maxParts(maxBytes, partSize), maxBytes });
}

/** Checks rules a caller passed and returns a frozen copy. An error names the field, such as rules.maxParts. */
export function readUploadRules(value: unknown): UploadRules {
  const rules = fieldsOf(value, "rules");
  return Object.freeze({
    partSize: whole(rules.partSize, "rules.partSize", S3_MIN_PART_BYTES, MAX_PART_BYTES, PART_SIZE_RULE),
    maxParts: whole(rules.maxParts, "rules.maxParts", 1, S3_MAX_PARTS, PART_NUMBER_RULE),
    maxBytes: whole(rules.maxBytes, "rules.maxBytes", 1, Number.MAX_SAFE_INTEGER, BYTES_RULE),
  });
}

function storedPartOf(value: unknown, field: string): StoredPart {
  const part = fieldsOf(value, field);
  return Object.freeze({
    partNumber: whole(part.partNumber, `${field}.partNumber`, 1, S3_MAX_PARTS, PART_NUMBER_RULE),
    etag: etagOf(part.etag, `${field}.etag`),
  });
}

function partOf(value: unknown, field: string): PartRecord {
  const { partNumber, etag } = storedPartOf(value, field);
  const size = whole((value as Fields).size, `${field}.size`, 0, Number.MAX_SAFE_INTEGER, SIZE_RULE);
  return { partNumber, etag, size };
}

function listOf<T>(value: unknown, field: string, read: (item: unknown, itemField: string) => T): readonly T[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return Array.from(value, (item: unknown, index) => read(item, `${field}[${index}]`));
}

const byNumber = <T extends StoredPart>(list: readonly T[]): readonly T[] =>
  [...list].sort((a, b) => a.partNumber - b.partNumber);

// The index of the first entry whose part number an earlier entry already has, or -1. Built
// from the end, the map keeps each number's earliest index.
function firstRepeat(parts: readonly { readonly partNumber: number }[]): number {
  const earliest = new Map(parts.map((part, index): [number, number] => [part.partNumber, index]).reverse());
  return parts.findIndex((part, index) => earliest.get(part.partNumber) !== index);
}

/**
 * Checks the server's stored parts and returns a frozen copy sorted by part number, with bare
 * ETags. An error names the field, such as stored[2].etag. A part number stored twice is refused
 * before any S3 call: the server keeps one row per part, so a repeat is its own bookkeeping
 * error, and reading it as a missing part would abort the user's good upload.
 */
export function readStoredParts(value: unknown): readonly StoredPart[] {
  const parts = listOf(value, "stored", storedPartOf);
  const repeat = firstRepeat(parts);
  if (repeat !== -1) throw new TypeError(`stored[${repeat}].partNumber must not repeat an earlier stored part's number`);
  return Object.freeze(byNumber(parts));
}

/** Checks an upload's size against its rules: a whole number of bytes from 1 to rules.maxBytes. An error names the field. */
export function readUploadSize(value: unknown, field: string, rules: UploadRules): number {
  const { maxBytes } = readUploadRules(rules);
  return whole(value, field, 1, maxBytes, UPLOAD_SIZE_RULE);
}

/**
 * The parts an upload of sizeBytes is cut into (C6): parts of rules.partSize numbered from 1,
 * the last one shorter when the size is not a whole number of parts. The browser cuts the same
 * plan, and each part's URL signs its length. A size the caps refuse is refused here.
 */
export function partPlan(sizeBytes: number, rules: UploadRules): readonly PlannedPart[] {
  const limits = readUploadRules(rules);
  const bytes = readUploadSize(sizeBytes, "sizeBytes", limits);
  const count = Math.ceil(bytes / limits.partSize);
  if (count > limits.maxParts) throw new TypeError("sizeBytes must fit in rules.maxParts parts of rules.partSize");
  const plan = Array.from({ length: count }, (_, index) =>
    Object.freeze({ partNumber: index + 1, size: Math.min(limits.partSize, bytes - index * limits.partSize) }));
  return Object.freeze(plan);
}

function plannedPartOf(value: unknown, field: string, limits: UploadRules): PlannedPart {
  const part = fieldsOf(value, field);
  return Object.freeze({
    partNumber: whole(part.partNumber, `${field}.partNumber`, 1, limits.maxParts, PLANNED_NUMBER_RULE),
    size: whole(part.size, `${field}.size`, 1, limits.partSize, PLANNED_SIZE_RULE),
  });
}

/**
 * Checks the 1 to 8 parts a caller asks signPartUrls to sign and returns a frozen copy in the
 * order given, with only each part's number and size. An error names the field, such as
 * parts[1].size.
 */
export function readPlannedParts(value: unknown, rules: UploadRules): readonly PlannedPart[] {
  const limits = readUploadRules(rules);
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PARTS_PER_SIGN) throw new TypeError("parts must hold 1 to 8 parts");
  const parts = listOf(value, "parts", (item, field) => plannedPartOf(item, field, limits));
  const repeat = firstRepeat(parts);
  if (repeat !== -1) throw new TypeError(`parts[${repeat}].partNumber must not repeat an earlier part's number`);
  return Object.freeze(parts);
}

const totalOf = (list: readonly PartRecord[]): number => list.reduce((sum, part) => sum + part.size, 0);

const passed = (totalBytes: number): PartsCheck => Object.freeze({ ok: true, totalBytes });
const failed = (reason: PartsProblem): PartsCheck => Object.freeze({ ok: false, reason });

// Both lists sorted: they must name the same parts, with the same bare ETags.
function storedProblem(listed: readonly PartRecord[], stored: readonly StoredPart[]): PartsProblem | null {
  const sameNumbers = listed.length === stored.length && listed.every((part, i) => part.partNumber === stored[i].partNumber);
  if (!sameNumbers) return "missing_part";
  return listed.every((part, i) => part.etag === stored[i].etag) ? null : "etag_mismatch";
}

// Sorted: parts 1 to n with no gap, within both caps, and every part but the last at least 5 MiB.
function listProblem(listed: readonly PartRecord[], rules: UploadRules): PartsProblem | null {
  if (listed.length === 0 || listed.some((part, i) => part.partNumber !== i + 1)) return "gap";
  if (listed.length > rules.maxParts) return "too_many_parts";
  if (listed.some((part) => part.size > rules.partSize)) return "part_too_large";
  if (listed.slice(0, -1).some((part) => part.size < S3_MIN_PART_BYTES)) return "part_too_small";
  return totalOf(listed) > rules.maxBytes ? "over_size_cap" : null;
}

/**
 * Checks a finished upload's parts as ListParts gave them. With the server's stored parts it
 * first checks that both lists name the same parts with the same ETags. An empty list is a
 * gap, because part 1 is missing.
 */
export function checkParts(parts: readonly PartRecord[], rules: UploadRules, stored?: readonly StoredPart[]): PartsCheck {
  const listed = byNumber(listOf(parts, "parts", partOf));
  const limits = readUploadRules(rules);
  const own = stored === undefined ? undefined : readStoredParts(stored);
  const problem = (own === undefined ? null : storedProblem(listed, own)) ?? listProblem(listed, limits);
  return problem === null ? passed(totalOf(listed)) : failed(problem);
}

/**
 * The check while an upload is still open (ARCHITECTURE.md 8.1): a part number past the cap,
 * a part over the part size, or a total over the size cap. Gaps and the 5 MiB floor wait for
 * completion, because parts arrive in any order.
 */
export function checkOpenParts(parts: readonly PartRecord[], rules: UploadRules): PartsCheck {
  const listed = listOf(parts, "parts", partOf);
  const limits = readUploadRules(rules);
  if (listed.some((part) => part.partNumber > limits.maxParts)) return failed("too_many_parts");
  if (listed.some((part) => part.size > limits.partSize)) return failed("part_too_large");
  const total = totalOf(listed);
  return total > limits.maxBytes ? failed("over_size_cap") : passed(total);
}

/**
 * Whether partCount parts can come to totalBytes under the rules, as checkParts would pass them:
 * 1 to maxParts parts, each at most partSize, all but the last at least 5 MiB, and at most
 * maxBytes in all. completeUpload holds an upload to this, as well as to its expected size,
 * when S3 no longer lists its parts because an earlier call completed it.
 */
export function partsCanTotal(totalBytes: number, partCount: number, rules: UploadRules): boolean {
  const bytes = whole(totalBytes, "totalBytes", 0, Number.MAX_SAFE_INTEGER, SIZE_RULE);
  const count = whole(partCount, "partCount", 0, S3_MAX_PARTS, PART_COUNT_RULE);
  const limits = readUploadRules(rules);
  if (count === 0 || count > limits.maxParts) return false;
  return bytes >= (count - 1) * S3_MIN_PART_BYTES && bytes <= Math.min(count * limits.partSize, limits.maxBytes);
}
