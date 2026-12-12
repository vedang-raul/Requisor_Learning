// The bodies of the parts and complete calls, and the part plan they are held to (build 2.5b; plan
// task 2.5; pre-flight C28). The body's shape is read before any statement. Its reports and the
// part numbers it wants signed are held to the upload's plan before any write: each part URL signs
// its planned length (K5e), so a report of another part or size is the browser's mistake, never a
// part S3 holds. A report is only the browser's word; complete checks ListParts against it.
// Complete's body may also carry the recorder's trim of a take (the TK design's T6), whose shape is
// read here by the core's readTakeTrim; whether the upload may keep it is the complete route's call.
import { bareEtagOrNull, partPlan, uploadRules, type PartRecord, type PlannedPart, type UploadRules } from "@/lib/media/parts";
import { readTakeTrim, type TakeTrim } from "@/lib/media/take-trim";
import type { MediaConfig } from "@/lib/media/types";
import type { UploadRef } from "@/lib/media/uploads";
import type { AssetRow } from "./repository";

/** Which call the body is for: parts reports and asks for URLs, complete reports and may carry a trim. */
export type StepKind = "parts" | "complete";

/** A body's lists as sent, read but not yet held to the plan, and complete's trim, read but not yet held to the upload; null when none was sent. */
export type StepBody = { readonly reports: readonly unknown[]; readonly want: readonly unknown[]; readonly trim: TakeTrim | null };

export type StepBodyResult = { readonly ok: true; readonly body: StepBody } | { readonly ok: false; readonly error: string };

/** An upload's limits, its part plan and its declared size. */
export type UploadPlan = { readonly rules: UploadRules; readonly plan: readonly PlannedPart[]; readonly sizeBytes: number };

/** The most reports one call carries: two calls' worth of the 8 parts a call signs. */
export const MAX_REPORTS = 16;
/** The most part URLs one call signs (ARCHITECTURE.md 8.1). */
export const MAX_WANTED = 8;

// The field sets each call's body may hold: parts exactly reports and want; complete reports, with a
// trim beside them only when the tutor trimmed the take (the TK design's D4).
const FIELDS: Readonly<Record<StepKind, readonly (readonly string[])[]>> = {
  parts: [["reports", "want"]],
  complete: [["reports"], ["reports", "trim"]],
};
const FIELDS_ERROR: Readonly<Record<StepKind, string>> = {
  parts: "The request must hold reports and want, and nothing else.",
  complete: "The request must hold reports, and may hold a trim, and nothing else.",
};
const TRIM_ERROR = "The trim must be a start and an end in whole milliseconds, the end null or at least half a second after the start.";
const REPORT_FIELDS: readonly string[] = ["partNumber", "etag", "size"];

const refused = (error: string): StepBodyResult => Object.freeze({ ok: false, error });
const isListOf = (value: unknown, max: number): value is readonly unknown[] => Array.isArray(value) && value.length <= max;
const hasFields = (value: object, fields: readonly string[]): boolean =>
  Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));

/** The call's body as lists to check against the plan and complete's trim, or the message of the 400 to answer. */
export function readStepBody(body: unknown, kind: StepKind): StepBodyResult {
  if (kind !== "parts" && kind !== "complete") throw new TypeError("kind must be parts or complete");
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refused("The request must be a JSON object.");
  if (!FIELDS[kind].some((fields) => hasFields(body, fields))) return refused(FIELDS_ERROR[kind]);
  const { reports, want = [] } = body as { readonly reports?: unknown; readonly want?: unknown };
  if (!isListOf(reports, MAX_REPORTS)) return refused(`reports must be a list of at most ${MAX_REPORTS} part reports.`);
  if (!isListOf(want, MAX_WANTED)) return refused(`want must be a list of at most ${MAX_WANTED} part numbers.`);
  // Only the field sets above get here, so a trim was sent exactly when complete's body holds one; null is no trim.
  const sent = Object.hasOwn(body, "trim");
  const trim = sent ? readTakeTrim((body as { readonly trim?: unknown }).trim) : null;
  if (sent && trim === null) return refused(TRIM_ERROR);
  return Object.freeze({ ok: true, body: Object.freeze({ reports: Object.freeze([...reports]), want: Object.freeze([...want]), trim }) });
}

function checkLists(list: unknown, name: string, plan: unknown): void {
  if (!Array.isArray(list)) throw new TypeError(`${name} must be a list`);
  if (!Array.isArray(plan)) throw new TypeError("plan must be the upload's part plan");
}

// The plan's entry for a whole part number from 1, or undefined.
const plannedPart = (plan: readonly PlannedPart[], partNumber: unknown): PlannedPart | undefined =>
  (Number.isSafeInteger(partNumber) ? plan[(partNumber as number) - 1] : undefined);

const repeats = (parts: readonly { readonly partNumber: number }[]): boolean =>
  new Set(parts.map((part) => part.partNumber)).size !== parts.length;

function reportOnPlan(value: unknown, plan: readonly PlannedPart[]): PartRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !hasFields(value, REPORT_FIELDS)) return null;
  const { partNumber, etag, size } = value as Readonly<Record<string, unknown>>;
  const planned = plannedPart(plan, partNumber);
  const bare = bareEtagOrNull(etag);
  if (planned === undefined || size !== planned.size || bare === null) return null;
  return Object.freeze({ partNumber: planned.partNumber, etag: bare, size: planned.size });
}

/** The reports, each with its ETag bare, when every one names a part of the plan at its planned size, once; otherwise null. */
export function reportsOnPlan(reports: readonly unknown[], plan: readonly PlannedPart[]): readonly PartRecord[] | null {
  checkLists(reports, "reports", plan);
  const checked = reports.map((report) => reportOnPlan(report, plan));
  if (checked.some((report) => report === null)) return null;
  const list = checked as readonly PartRecord[];
  return repeats(list) ? null : Object.freeze(list);
}

/** The plan's entries for the wanted part numbers, in the order asked, when each is a part of the plan, once; otherwise null. */
export function wantedOnPlan(want: readonly unknown[], plan: readonly PlannedPart[]): readonly PlannedPart[] | null {
  checkLists(want, "want", plan);
  const wanted = want.map((partNumber) => plannedPart(plan, partNumber));
  if (wanted.some((part) => part === undefined)) return null;
  const list = wanted as readonly PlannedPart[];
  return repeats(list) ? null : Object.freeze(list);
}

function checkAsset(asset: unknown): void {
  if (typeof asset !== "object" || asset === null) throw new TypeError("asset must be an asset row");
}

/** The upload's rules and the plan of its declared size, which the create route recorded for every upload. */
export function planOf(cfg: MediaConfig, asset: AssetRow): UploadPlan {
  checkAsset(asset);
  if (asset.sourceBytes === null) throw new Error("the upload has no declared size");
  const rules = uploadRules(cfg, asset.source);
  return Object.freeze({ rules, plan: partPlan(asset.sourceBytes, rules), sizeBytes: asset.sourceBytes });
}

/** The open multipart upload of the asset's original, whose id the create route recorded. */
export function uploadOf(asset: AssetRow): UploadRef {
  checkAsset(asset);
  if (asset.uploadId === null) throw new Error("the upload has no upload id");
  return Object.freeze({ key: asset.sourceKey, uploadId: asset.uploadId });
}
