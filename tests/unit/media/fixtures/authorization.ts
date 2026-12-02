// People, rows and helpers for the authorization tests (plan task 2.4). Each test file mocks
// @/lib/server/db itself, since jest.mock is hoisted per file, and this module reads that mocked
// pool's query and connect.
import { accessFor } from "@/lib/auth/roles";
import type { AssetStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import {
  canManageAsset,
  canManageLessonMedia,
  canUploadForLesson,
  canWatchLessonMedia,
  type QueryClient,
  type Who,
} from "@/lib/server/media/authorization";

export const query = (db as unknown as { query: jest.Mock }).query;
export const connect = (db as unknown as { connect: jest.Mock }).connect;

export type Check = (who: Who, id: string, client?: QueryClient) => Promise<boolean>;
export type Row = Readonly<Record<string, unknown>>;

export const LESSON = "lesson-intro-1";
export const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
export const UNI = 11;
export const OTHER_UNI = 22;
export const OWNER = 7;

// People as routes build them from RequestAccess, with pending: false.
export const someone = (changes: Partial<Who>): Who =>
  ({ userId: 100, role: "employee", superAdmin: false, universityId: UNI, pending: false, ...changes });
// People as the go-live builds the uploader: their users row through accessFor, plus their id.
export const fromAccount = (userId: number, role: string, universityId: number | null, status: string | null): Who =>
  ({ userId, ...accessFor(`person${userId}@example.edu`, { role, university_id: universityId, university_status: status }) });

export const owner = someone({ userId: OWNER, role: "tutor" });
export const learner = someone({ userId: 60 });
export const colleague = someone({ userId: 61, role: "tutor" }); // the same university's tutor, not the owner
export const uniAdmin = someone({ userId: 62, role: "admin" });
export const otherTutor = someone({ userId: 63, role: "tutor", universityId: OTHER_UNI });
export const otherAdmin = someone({ userId: 64, role: "admin", universityId: OTHER_UNI });
export const otherLearner = someone({ userId: 65, universityId: OTHER_UNI });
export const loneLearner = someone({ userId: 66, universityId: null }); // signed up without a university
export const superAdmin: Who = { userId: 1, role: "admin", superAdmin: true, universityId: null, pending: false };
// People "move" keeps a tutor's role and changes their university; "remove" makes them a student
// with no university (src/lib/auth/people-rules.ts:76-86). Neither reassigns what they own.
export const movedOwner = fromAccount(OWNER, "tutor", OTHER_UNI, "active");
export const removedOwner = fromAccount(OWNER, "employee", null, null);
export const pendingOwner = fromAccount(OWNER, "tutor", UNI, "pending");

// Rows as each check's query returns them.
export const courseRow = (changes: Row = {}): Row => ({ owner_user_id: OWNER, university_id: UNI, ...changes });
export const watchRow = (changes: Row = {}): Row => ({
  course_slug: "intro-course", owner_user_id: OWNER, university_id: UNI, format: "video", visible: true,
  media_course_slug: "intro-course", asset_status: "ready", asset_deleted_at: null, asset_university_id: UNI,
  ...changes,
});
export const assetRow = (changes: Row = {}): Row => ({ owner_user_id: OWNER, university_id: UNI, deleted_at: null, ...changes });
export const without = (row: Row, ...columns: readonly string[]): Row =>
  Object.fromEntries(Object.entries(row).filter(([name]) => !columns.includes(name)));

export const PLATFORM = { university_id: null, asset_university_id: null } as const;
export const NO_LIVE_ASSET = { asset_status: null, asset_deleted_at: null, asset_university_id: null } as const;
export const NO_MEDIA_ROW = { media_course_slug: null, ...NO_LIVE_ASSET } as const;
export const DRAFT = { visible: false } as const;
export const DELETED_AT = new Date("2026-11-01T00:00:00Z");
export const NOT_READY: readonly AssetStatus[] = [
  "awaiting_upload", "uploading", "uploaded", "processing", "failed", "rejected", "quarantined", "deleting", "deleted",
];

/** Runs a check with its query answering one row, or none. */
export async function decide(check: Check, who: Who, row: Row | null, id: string): Promise<boolean> {
  query.mockResolvedValue({ rows: row === null ? [] : [row], rowCount: row === null ? 0 : 1 });
  return check(who, id);
}
export const upload = (who: Who, row: Row | null = courseRow()) => decide(canUploadForLesson, who, row, LESSON);
export const manageLesson = (who: Who, row: Row | null = courseRow()) => decide(canManageLessonMedia, who, row, LESSON);
export const watch = (who: Who, row: Row | null = watchRow()) => decide(canWatchLessonMedia, who, row, LESSON);
export const manageAsset = (who: Who, row: Row | null = assetRow()) => decide(canManageAsset, who, row, ASSET);

/** The SQL of the first query, with its whitespace folded. */
export const sqlOf = (): string => String(query.mock.calls[0][0]).replace(/\s+/g, " ").trim();

/** What a call rejects with; a call that resolves gives its value, which is no TypeError. */
export const rejectionOf = (call: () => Promise<unknown>): Promise<unknown> => call().catch((error: unknown) => error);

// Each check with someone it allows and the row that allows them.
export const ALLOWED: readonly (readonly [string, Check, Who, Row, string])[] = [
  ["canUploadForLesson", canUploadForLesson, owner, courseRow(), LESSON],
  ["canManageLessonMedia", canManageLessonMedia, owner, courseRow(), LESSON],
  ["canWatchLessonMedia", canWatchLessonMedia, learner, watchRow(), LESSON],
  ["canManageAsset", canManageAsset, owner, assetRow(), ASSET],
];
export const LESSON_CHECKS = ALLOWED.filter(([, , , , id]) => id === LESSON);
// The two checks that share the manager rule on a lesson.
export const MANAGE_CHECKS = [
  ["canUploadForLesson", canUploadForLesson],
  ["canManageLessonMedia", canManageLessonMedia],
] as const;

/** Starts a test with a pool that answers no query until the test sets its rows, and refuses any connection. */
export function resetPool(): void {
  query.mockReset();
  connect.mockReset();
  query.mockRejectedValue(new Error("no rows were set up for this query"));
  connect.mockRejectedValue(new Error("a check took a pool connection"));
}
