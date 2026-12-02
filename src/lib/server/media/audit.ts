// The media audit log (ARCHITECTURE.md 7.1, plan task 2.3). Rows are append-only and hold ids and
// fixed names only, never titles, file names or emails (.agents/memory/analytics-privacy.md).
// Callers pass their transaction client, so an entry commits or rolls back with what it records.
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { checkClient, idOrNull, isLessonId, uuidOrNull } from "./fields";

/** What happened, as media_audit's CHECK constraint lists it. */
export type AuditAction =
  | "upload_create"
  | "upload_complete"
  | "attach"
  | "attach_refused"
  | "detach"
  | "playback_session"
  | "render"
  | "delete"
  | "report"
  | "quarantine"
  | "release";

/** The go-live check that refused a video (ARCHITECTURE.md 8.3), kept in an attach_refused row's detail. */
export type GoLiveCheck = "lesson_not_in_course" | "university_mismatch" | "no_owner" | "owner_not_allowed";

export type AuditEntry = {
  readonly userId: number | null;
  readonly action: AuditAction;
  readonly assetId: string | null;
  readonly lessonId: string | null;
  /** The failed check, for attach_refused only. */
  readonly detail?: GoLiveCheck | null;
};

// Records, so the compiler insists that every member of each union is listed.
const ACTIONS: Readonly<Record<AuditAction, true>> = {
  upload_create: true,
  upload_complete: true,
  attach: true,
  attach_refused: true,
  detach: true,
  playback_session: true,
  render: true,
  delete: true,
  report: true,
  quarantine: true,
  release: true,
};
const CHECKS: Readonly<Record<GoLiveCheck, true>> = {
  lesson_not_in_course: true,
  university_mismatch: true,
  no_owner: true,
  owner_not_allowed: true,
};

export const AUDIT_ACTIONS: readonly AuditAction[] = Object.freeze(Object.keys(ACTIONS) as AuditAction[]);
export const GO_LIVE_CHECKS: readonly GoLiveCheck[] = Object.freeze(Object.keys(CHECKS) as GoLiveCheck[]);

// One statement for any number of rows: each column arrives as one array parameter.
const INSERT_SQL = `INSERT INTO media_audit (user_id, action, asset_id, lesson_id, detail)
  SELECT * FROM unnest($1::int[], $2::text[], $3::uuid[], $4::text[], $5::text[])`;

type Fields = Readonly<Record<string, unknown>>;

// Own keys only, so names such as "constructor" are never mistaken for entries.
const isKeyOf = <K extends string>(record: Readonly<Record<K, true>>, value: unknown): value is K =>
  typeof value === "string" && Object.hasOwn(record, value);

function checkedEntry(value: unknown, index: number): AuditEntry {
  const field = `entries[${index}]`;
  if (typeof value !== "object" || value === null) throw new TypeError(`${field} must be an object`);
  const entry = value as Fields;
  const userId = idOrNull(`${field}.userId`, entry.userId);
  if (!isKeyOf(ACTIONS, entry.action)) throw new TypeError(`${field}.action must be a media audit action`);
  const assetId = uuidOrNull(`${field}.assetId`, entry.assetId);
  if (entry.lessonId !== null && !isLessonId(entry.lessonId)) throw new TypeError(`${field}.lessonId must be null or a lesson id`);
  const detail = entry.detail ?? null;
  const detailFits = entry.action === "attach_refused" ? isKeyOf(CHECKS, detail) : detail === null;
  if (!detailFits) throw new TypeError(`${field}.detail must be the failed go-live check for attach_refused, and empty otherwise`);
  return { userId, action: entry.action, assetId, lessonId: entry.lessonId, detail: detail as GoLiveCheck | null };
}

/** Appends the entries in one statement; an empty list sends nothing. */
export async function writeAudit(entries: readonly AuditEntry[], client: QueryClient = db): Promise<void> {
  checkClient(client);
  if (!Array.isArray(entries)) throw new TypeError("entries must be a list");
  const rows = entries.map(checkedEntry);
  if (rows.length === 0) return;
  await client.query(INSERT_SQL, [
    rows.map((row) => row.userId),
    rows.map((row) => row.action),
    rows.map((row) => row.assetId),
    rows.map((row) => row.lessonId),
    rows.map((row) => row.detail),
  ]);
}
