// Who may upload, manage and watch lesson video (ARCHITECTURE.md 9.4, plan task 2.4).
//
// Every check reads through the client it is given. The go-live in completeRender passes its
// transaction client, which already holds the course row FOR SHARE and the lesson_media row FOR
// UPDATE; routes pass nothing and get the shared pool. No check calls db.connect(), so none can wait
// for a second pool connection while its caller holds one, and none locks a row, so none changes a
// caller's lock order. The media conditions are decided here in TypeScript, on plain columns, so
// that each rule of 9.4 is visible and tested on its own.
import type { PoolClient } from "pg";
import type { SessionRole } from "@/lib/auth/roles";
import { isUuid } from "@/lib/media/keys";
import { canManageCourse, canSeeCourse } from "@/lib/server/course-scope";
import { db } from "@/lib/server/db";

/**
 * The person asking (ARCHITECTURE.md 14.2). A route builds it from RequestAccess with
 * pending: false; the go-live builds it for the uploader from their users row through accessFor.
 */
export type Who = {
  readonly userId: number;
  readonly role: SessionRole;
  readonly superAdmin: boolean;
  readonly universityId: number | null;
  readonly pending: boolean;
};

/** The shared pool, or a caller's transaction client. */
export type QueryClient = Pick<PoolClient, "query">;

type Row = Readonly<Record<string, unknown>>;
/** Who owns a course or an asset, and its university (null for the platform's). */
type Owned = { readonly ownerUserId: number | null; readonly universityId: number | null };

const ROLES: readonly SessionRole[] = ["employee", "tutor", "admin"];
// course-catalog.ts's lessonIdPattern, which it doesn't export; a test keeps the two the same.
const LESSON_ID = /^[a-z0-9-]{3,120}$/i;

// The course comes from the lesson, never from the caller.
const LESSON_COURSE_SQL = `SELECT c.owner_user_id, c.university_id
  FROM course_lessons l JOIN courses c ON c.slug = l.course_slug
  WHERE l.id = $1`;

// findLessonLocation's read of the lesson and its course, with its visible expression, plus the
// lesson's media row and that row's live asset. The pending asset is never joined: a video still
// rendering plays for no one.
const WATCH_SQL = `SELECT c.slug AS course_slug, c.owner_user_id, c.university_id, l.format,
    (c.published AND l.published AND (l.publish_at IS NULL OR l.publish_at <= NOW())) AS visible,
    lm.course_slug AS media_course_slug, a.status AS asset_status,
    a.deleted_at AS asset_deleted_at, a.university_id AS asset_university_id
  FROM course_lessons l JOIN courses c ON c.slug = l.course_slug
  LEFT JOIN lesson_media lm ON lm.lesson_id = l.id
  LEFT JOIN media_assets a ON a.id = lm.asset_id
  WHERE l.id = $1`;

const ASSET_SQL = "SELECT owner_user_id, university_id, deleted_at FROM media_assets WHERE id = $1";

const isPositiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isIdOrNull = (value: unknown): value is number | null => value === null || isPositiveId(value);
const isLessonId = (value: unknown): value is string => typeof value === "string" && LESSON_ID.test(value);
const hasManagerRole = (who: Who): boolean => who.role === "tutor" || who.role === "admin";

/** The server builds who, so a malformed one is a bug: name the field, never its value. */
function checkWho(who: unknown): asserts who is Who {
  if (typeof who !== "object" || who === null) throw new TypeError("who must be an object");
  const { userId, role, superAdmin, universityId, pending } = who as Partial<Record<keyof Who, unknown>>;
  if (!isPositiveId(userId)) throw new TypeError("who.userId must be a positive whole number");
  if (!(ROLES as readonly unknown[]).includes(role)) throw new TypeError("who.role must be employee, tutor or admin");
  if (typeof superAdmin !== "boolean") throw new TypeError("who.superAdmin must be true or false");
  if (!isIdOrNull(universityId)) throw new TypeError("who.universityId must be null or a positive whole number");
  if (typeof pending !== "boolean") throw new TypeError("who.pending must be true or false");
}

function checkClient(client: unknown): asserts client is QueryClient {
  if (typeof (client as { query?: unknown } | null | undefined)?.query !== "function") {
    throw new TypeError("client must have a query function");
  }
}

/**
 * A row's owner and university, or null if either isn't what Postgres sends. A missing university
 * would otherwise read as the platform's.
 */
function readOwned(row: Row): Owned | null {
  const { owner_user_id: ownerUserId, university_id: universityId } = row;
  return isIdOrNull(ownerUserId) && isIdOrNull(universityId) ? { ownerUserId, universityId } : null;
}

/**
 * The owner half of the manager rule: the person owns the thing while it is a platform one or
 * their own university's. People "move" and "remove" change a tutor's university or role without
 * reassigning what they own.
 */
const ownsWhileAllowed = (who: Who, owned: Owned): boolean =>
  who.userId === owned.ownerUserId && (owned.universityId === null || owned.universityId === who.universityId);

/**
 * The manager rule of 9.4: a tutor or admin who manages the university's courses (super admins
 * manage all), or who owns the thing under the owner half of the rule.
 */
function manages(who: Who, owned: Owned): boolean {
  if (!hasManagerRole(who)) return false;
  return canManageCourse(who, owned.universityId) || ownsWhileAllowed(who, owned);
}

/**
 * The media conditions of 9.4: the lesson's media row is for its current course (a lesson id can be
 * re-used), and its live asset is ready, not deleted, and belongs where the course does. Strict
 * equality matches two nulls, as IS NOT DISTINCT FROM does, so a platform course plays a platform
 * video; a ready status comes first because it proves an asset was joined at all.
 */
function servesLiveVideo(row: Row, courseUniversityId: number | null): boolean {
  return typeof row.course_slug === "string"
    && row.media_course_slug === row.course_slug
    && row.asset_status === "ready"
    && row.asset_deleted_at === null
    && row.asset_university_id === courseUniversityId;
}

async function managesLesson(who: Who, lessonId: string, client: QueryClient): Promise<boolean> {
  checkWho(who);
  checkClient(client);
  if (who.pending || !hasManagerRole(who) || !isLessonId(lessonId)) return false;
  const { rows } = await client.query(LESSON_COURSE_SQL, [lessonId]);
  const course = rows[0] === undefined ? null : readOwned(rows[0]);
  return course !== null && manages(who, course);
}

/**
 * May this person upload a video for the lesson? The go-live asks again for the uploader, inside
 * its transaction.
 */
export function canUploadForLesson(who: Who, lessonId: string, client: QueryClient = db): Promise<boolean> {
  return managesLesson(who, lessonId, client);
}

/**
 * May this person attach, replace or detach the lesson's video? The same rule as uploading;
 * canManageLesson (lesson-transcript.ts) checks neither role nor university, so it isn't reused.
 */
export function canManageLessonMedia(who: Who, lessonId: string, client: QueryClient = db): Promise<boolean> {
  return managesLesson(who, lessonId, client);
}

/**
 * May this person play the lesson's live video? Learners need a visible video lesson of a course
 * they can see; the lesson's managers may preview drafts and lessons of other formats.
 */
export async function canWatchLessonMedia(who: Who, lessonId: string, client: QueryClient = db): Promise<boolean> {
  checkWho(who);
  checkClient(client);
  if (who.pending || !isLessonId(lessonId)) return false;
  const { rows } = await client.query(WATCH_SQL, [lessonId]);
  const row: Row | undefined = rows[0];
  const course = row === undefined ? null : readOwned(row);
  if (row === undefined || course === null || !servesLiveVideo(row, course.universityId)) return false;
  const learnerMaySee = row.visible === true && row.format === "video" && canSeeCourse(who, course.universityId);
  return learnerMaySee || manages(who, course);
}

/**
 * The asset's owner and university, read for a tutor or admin who isn't pending; null when the
 * person can't pass any asset check, the id isn't a UUID, or the asset is missing or deleted.
 */
async function undeletedAsset(who: Who, assetId: string, client: QueryClient): Promise<Owned | null> {
  checkWho(who);
  checkClient(client);
  if (who.pending || !hasManagerRole(who) || !isUuid(assetId)) return null;
  const { rows } = await client.query(ASSET_SQL, [assetId]);
  const row: Row | undefined = rows[0];
  return row?.deleted_at === null ? readOwned(row) : null;
}

/**
 * May this person delete, re-render or recaption the asset? Its owner under the owner rule, an
 * admin of its university, or a super admin; a deleted asset counts as missing. Stage C adds the
 * refusal of a quarantined asset here.
 */
export async function canManageAsset(who: Who, assetId: string, client: QueryClient = db): Promise<boolean> {
  const asset = await undeletedAsset(who, assetId, client);
  return asset !== null && manages(who, asset);
}

/**
 * Is this person the asset's uploader, under the owner rule (pre-flight C18)? The upload routes act
 * for the uploader alone: no university admin passes, and a super admin passes only for an upload
 * they started, since the parts and complete calls that follow put a video live in the owner's name.
 * A super admin has no university, so the owner rule's university test would refuse the asset they
 * started for a university's lesson. A deleted asset counts as missing.
 */
export async function ownsAsset(who: Who, assetId: string, client: QueryClient = db): Promise<boolean> {
  const asset = await undeletedAsset(who, assetId, client);
  return asset !== null && (ownsWhileAllowed(who, asset) || (who.superAdmin && who.userId === asset.ownerUserId));
}
