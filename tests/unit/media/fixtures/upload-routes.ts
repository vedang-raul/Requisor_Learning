// The database, S3 and requests of the upload route tests (build 2.5a, pre-flight C26) and of the
// renders route's (build 2.6c; E1's edit render). Each test file mocks next-auth/next,
// @/lib/auth/auth, @/lib/server/db and the two AWS client factories itself, since jest.mock is
// hoisted per file; this module drives the mocked pool. One fake client stands behind both the
// pool's query and its connect. It holds courses, lessons, lesson_media rows, assets, recorded
// parts, renders (upload-renders.ts, build 2.5b) and audit rows, applies each statement the routes
// run as Postgres would, and puts its rows back on ROLLBACK. BEGIN, COMMIT, ROLLBACK and every S3
// and MediaConvert request go into one event log, so a test can check that no AWS call runs inside
// a transaction (P15).
import { createHash } from "node:crypto";
import type { AssetStatus, Container, UploadSource } from "@/lib/media/types";
import { COURSE, CREATED, LESSON, OWNER, UNI, fakeClient, poolConnect, poolQuery, type Answers, type FakeClient, type Row } from "./repository";
import { capturingHandler, type CannedResponse, type CapturedRequest, type CapturingHandler } from "./s3";
import { renderReaders, renderWriters, type RenderState } from "./upload-renders";

const MIB = 1024 * 1024;

export const COURSE_TITLE = "Introduction to Biology";
export const LESSON_TITLE = "Week 1: Cells";
/** Three more lessons of the course, for the open-upload cap. */
export const OTHER_LESSONS: readonly string[] = ["intro-course-lesson-2", "intro-course-lesson-3", "intro-course-lesson-4"];
/** When the fake database makes a row; any time after CREATED will do. */
export const NOW = new Date("2026-12-01T09:00:00.000Z");
/** The upload id the canned CreateMultipartUpload reply gives the new upload. */
export const NEW_UPLOAD_ID = "new-upload-0001";
export const DECLARED_SIZE = 50 * MIB;

/** An original's key under the test settings' prefix, as originalKey builds it. */
export const keyOf = (assetId: string, container: Container = "mp4"): string => `dev-test/assets/${assetId}/source.${container}`;
export const uploadIdOf = (assetId: string): string => `upload-${assetId.slice(0, 8)}`;
/** The shared limiter's key for a person: the hash of their id. */
export const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");

export type AssetState = {
  readonly id: string;
  readonly status: AssetStatus;
  readonly ownerUserId: number | null;
  readonly universityId: number | null;
  readonly source: UploadSource;
  readonly container: Container;
  readonly sourceKey: string;
  readonly uploadId: string | null;
  readonly sizeBytes: number | null;
  readonly fileName: string | null;
  readonly createdAt: Date;
  readonly deletedAt: Date | null;
  /** An open upload started 3 days ago or more, as the lock's stale column computes it. */
  readonly stale: boolean;
  /** The render learners see; left out, it is null, as for an asset no render has completed. */
  readonly currentRenderId?: string | null;
  /** The current render's length, which each version that goes live writes; left out, it is null. */
  readonly durationMs?: number | null;
};
export type LinkState = { readonly lessonId: string; readonly courseSlug: string; readonly assetId: string | null; readonly pendingAssetId: string | null };
export type PartState = { readonly assetId: string; readonly partNumber: number; readonly etag: string; readonly size: number };
export type AuditState = { readonly userId: unknown; readonly action: unknown; readonly assetId: unknown; readonly lessonId: unknown; readonly detail: unknown };
type CourseState = { readonly slug: string; readonly title: string; readonly ownerUserId: number | null; readonly universityId: number | null };
type LessonState = { readonly id: string; readonly courseSlug: string; readonly title: string };

export type WorldState = {
  readonly courses: readonly CourseState[];
  readonly lessons: readonly LessonState[];
  readonly links: readonly LinkState[];
  readonly assets: readonly AssetState[];
  readonly parts: readonly PartState[];
  readonly renders: readonly RenderState[];
  readonly audit: readonly AuditState[];
};

export const assetState = (id: string, status: AssetStatus, changes: Partial<AssetState> = {}): AssetState => ({
  id, status, ownerUserId: OWNER, universityId: UNI, source: "file", container: "mp4", sourceKey: keyOf(id), uploadId: uploadIdOf(id),
  sizeBytes: DECLARED_SIZE, fileName: "lecture.mp4", createdAt: CREATED, deletedAt: null, stale: false, ...changes,
});
export const pendingFor = (assetId: string, lessonId: string = LESSON): LinkState =>
  ({ lessonId, courseSlug: COURSE, assetId: null, pendingAssetId: assetId });
export const liveFor = (assetId: string, lessonId: string = LESSON): LinkState =>
  ({ lessonId, courseSlug: COURSE, assetId, pendingAssetId: null });

/** The owner's course at UNI with LESSON and OTHER_LESSONS, and no media yet unless the test adds it. */
export function startState(changes: Partial<WorldState> = {}): WorldState {
  const lessons = [LESSON, ...OTHER_LESSONS].map((id, index) => ({ id, courseSlug: COURSE, title: `Week ${index + 1}: ${index === 0 ? "Cells" : "More"}` }));
  return {
    courses: [{ slug: COURSE, title: COURSE_TITLE, ownerUserId: OWNER, universityId: UNI }], lessons, links: [], assets: [], parts: [], renders: [],
    audit: [],
    ...changes,
  };
}

/** A substring of each statement the upload routes run, as the fake matches them. */
export const SQL = Object.freeze({
  limit: "INSERT INTO ai_rate_limits",
  retry: "SELECT GREATEST(1, CEIL(",
  lessonCourse: "SELECT c.owner_user_id, c.university_id FROM course_lessons",
  ownsAsset: "SELECT owner_user_id, university_id, deleted_at FROM media_assets",
  openUploads: "SELECT l.title, c.title AS course_title",
  pendingLesson: "SELECT lm.lesson_id, lm.course_slug FROM lesson_media lm JOIN course_lessons l",
  // beginProcessing's lock on the lesson's link, taken before the asset's.
  lockPending: "SELECT 1 FROM lesson_media lm JOIN course_lessons l",
  // The renders route's read, and its lock too: a test overrides the lock alone with "FOR UPDATE OF lm".
  renderLesson: "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live",
  getAsset: "SELECT id, university_id, owner_user_id, kind, status",
  storedParts: "SELECT part_number, etag, size_bytes FROM media_upload_parts",
  lockCourse: "SELECT slug, university_id FROM courses",
  lessonInCourse: "SELECT 1 FROM course_lessons WHERE id = $1 AND course_slug = $2",
  ensureRow: "INSERT INTO lesson_media (lesson_id, course_slug)",
  lockRow: "SELECT course_slug, asset_id, pending_asset_id FROM lesson_media WHERE lesson_id = $1 FOR UPDATE",
  resetRow: "UPDATE lesson_media SET course_slug = $2",
  lockAsset: "FROM media_assets WHERE id = $1 FOR UPDATE",
  insertAsset: "INSERT INTO media_assets (",
  setPending: "UPDATE lesson_media SET pending_asset_id = $2",
  // Before moveAsset, which the expiry statement also holds: the fake takes the first key that matches.
  expire: "AND created_at <= NOW() - INTERVAL '3 days' RETURNING id",
  moveAsset: "UPDATE media_assets SET status = $2",
  failedToDeleting: "UPDATE media_assets SET status = 'deleting'",
  lockLinks: "SELECT lesson_id, asset_id, pending_asset_id FROM lesson_media",
  clearPending: "UPDATE lesson_media SET pending_asset_id = NULL",
  audit: "INSERT INTO media_audit",
  recordParts: "INSERT INTO media_upload_parts",
});

const OPEN: readonly AssetStatus[] = ["awaiting_upload", "uploading"];

/** The statements that read rows, each answered from the state as it stands. */
function readers(now: () => WorldState): Answers {
  const asset = (id: unknown) => now().assets.find((row) => row.id === id);
  const lesson = (id: unknown) => now().lessons.find((row) => row.id === id);
  const course = (slug: unknown) => now().courses.find((row) => row.slug === slug);
  const linkRow = (link: LinkState): Row => ({ lesson_id: link.lessonId, asset_id: link.assetId, pending_asset_id: link.pendingAssetId });
  const openFor = (userId: unknown, except: unknown) => (link: LinkState): readonly Row[] => {
    const held = asset(link.pendingAssetId);
    const open = held !== undefined && held.ownerUserId === userId && OPEN.includes(held.status) && !held.stale && link.lessonId !== except;
    return open ? [{ title: lesson(link.lessonId)?.title, course_title: course(link.courseSlug)?.title }] : [];
  };
  return [
    [SQL.lessonCourse, ([id]) => { const found = course(lesson(id)?.courseSlug); return found ? [{ owner_user_id: found.ownerUserId, university_id: found.universityId }] : []; }],
    [SQL.ownsAsset, ([id]) => { const a = asset(id); return a ? [{ owner_user_id: a.ownerUserId, university_id: a.universityId, deleted_at: a.deletedAt }] : []; }],
    [SQL.openUploads, ([userId, except]) => now().links.flatMap(openFor(userId, except))],
    // C34: a row whose lesson left its course holds no pending upload.
    [SQL.pendingLesson, ([id]) => now().links.filter((link) => link.pendingAssetId === id && lesson(link.lessonId)?.courseSlug === link.courseSlug)
      .map((link) => ({ lesson_id: link.lessonId, course_slug: link.courseSlug }))],
    // C34 too: the lesson's link, while it still names the asset as its pending upload.
    [SQL.lockPending, ([lessonId, id]) => now().links
      .filter((link) => link.lessonId === lessonId && link.pendingAssetId === id && lesson(link.lessonId)?.courseSlug === link.courseSlug)
      .map(() => ({ "?column?": 1 }))],
    // C34 as well; a live link before a pending one, as its ORDER BY puts them.
    [SQL.renderLesson, ([id]) => {
      const held = now().links.filter((link) => (link.assetId === id || link.pendingAssetId === id) && lesson(link.lessonId)?.courseSlug === link.courseSlug);
      const found = held.find((link) => link.assetId === id) ?? held[0];
      return found ? [{ lesson_id: found.lessonId, live: found.assetId === id }] : [];
    }],
    [SQL.getAsset, ([id]) => { const a = asset(id); return a ? [fullRow(a)] : []; }],
    [SQL.storedParts, ([id]) => now().parts.filter((part) => part.assetId === id).sort((a, b) => a.partNumber - b.partNumber)
      .map((part) => ({ part_number: part.partNumber, etag: part.etag, size_bytes: String(part.size) }))],
    [SQL.lockCourse, ([id]) => { const found = course(lesson(id)?.courseSlug); return found ? [{ slug: found.slug, university_id: found.universityId }] : []; }],
    [SQL.lessonInCourse, ([id, slug]) => (lesson(id)?.courseSlug === slug ? [{ one: 1 }] : [])],
    [SQL.lockRow, ([id]) => now().links.filter((link) => link.lessonId === id).map((link) => ({ course_slug: link.courseSlug, asset_id: link.assetId, pending_asset_id: link.pendingAssetId }))],
    [SQL.lockAsset, ([id]) => { const a = asset(id); return a ? [lockedRow(a)] : []; }],
    [SQL.lockLinks, ([id]) => now().links.filter((link) => link.assetId === id || link.pendingAssetId === id).map(linkRow)],
  ];
}

const fullRow = (a: AssetState): Row => ({
  id: a.id, university_id: a.universityId, owner_user_id: a.ownerUserId, kind: "video", status: a.status, source_key: a.sourceKey,
  container: a.container, source: a.source, file_name: a.fileName, source_bytes: a.sizeBytes === null ? null : String(a.sizeBytes),
  duration_ms: a.durationMs ?? null, upload_id: a.uploadId, current_render_id: a.currentRenderId ?? null, created_at: a.createdAt,
  updated_at: a.createdAt, deleted_at: a.deletedAt,
});
// Every lock of the asset's row reads its columns from here, the edit's current_render_id among them.
const lockedRow = (a: AssetState): Row => ({
  id: a.id, status: a.status, source: a.source, created_at: a.createdAt, owner_user_id: a.ownerUserId, upload_id: a.uploadId,
  source_key: a.sourceKey, stale: a.stale, current_render_id: a.currentRenderId ?? null,
});

/** The statements that write rows, each replacing the state with a changed copy. */
function writers(now: () => WorldState, set: (next: WorldState) => void): Answers {
  const change = (update: (state: WorldState) => Partial<WorldState>, rows: readonly Row[] = []): readonly Row[] => {
    set({ ...now(), ...update(now()) });
    return rows;
  };
  const relink = (match: (link: LinkState) => boolean, changes: Partial<LinkState>) =>
    change((state) => ({ links: state.links.map((link) => (match(link) ? { ...link, ...changes } : link)) }));
  const move = (id: unknown, from: readonly unknown[], to: AssetStatus): readonly Row[] => {
    const found = now().assets.find((a) => a.id === id && from.includes(a.status));
    if (found === undefined) return [];
    return change((state) => ({ assets: state.assets.map((a) => (a === found ? { ...a, status: to } : a)) }), [{ id }]);
  };
  return [
    [SQL.ensureRow, ([id, slug]) => (now().links.some((link) => link.lessonId === id) ? []
      : change((state) => ({ links: [...state.links, { lessonId: String(id), courseSlug: String(slug), assetId: null, pendingAssetId: null }] })))],
    [SQL.resetRow, ([id, slug]) => relink((link) => link.lessonId === id, { courseSlug: String(slug), assetId: null, pendingAssetId: null })],
    [SQL.insertAsset, (params) => change((state) => ({ assets: [...state.assets, insertedAsset(params)] }))],
    [SQL.setPending, ([id, assetId]) => relink((link) => link.lessonId === id, { pendingAssetId: String(assetId) })],
    [SQL.clearPending, ([id]) => relink((link) => link.pendingAssetId === id, { pendingAssetId: null })],
    // Only an upload the lock's stale column would call 3 days old.
    [SQL.expire, ([id, to, from]) => (now().assets.some((a) => a.id === id && a.stale)
      ? move(id, from as readonly unknown[], to as AssetStatus) : [])],
    [SQL.moveAsset, ([id, to, from]) => move(id, from as readonly unknown[], to as AssetStatus)],
    [SQL.failedToDeleting, ([id]) => move(id, ["failed"], "deleting")],
    [SQL.audit, ([users, actions, assets, lessons, details]) => change((state) => ({ audit: [...state.audit, ...auditRows(users, actions, assets, lessons, details)] }))],
    [SQL.recordParts, ([id, numbers, etags, sizes]) => change((state) => ({ parts: upserted(state.parts, String(id), numbers, etags, sizes) }))],
    ...renderWriters(now, change),
  ];
}

// The upsert of recordParts: a part reported again replaces its ETag and size.
function upserted(parts: readonly PartState[], assetId: string, ...columns: readonly unknown[]): readonly PartState[] {
  const [numbers, etags, sizes] = columns as readonly (readonly unknown[])[];
  const reported = numbers.map((partNumber, index) => ({
    assetId, partNumber: Number(partNumber), etag: String(etags[index]), size: Number(sizes[index]),
  }));
  const kept = parts.filter((part) => part.assetId !== assetId || !reported.some((report) => report.partNumber === part.partNumber));
  return [...kept, ...reported];
}

function insertedAsset(params: readonly unknown[]): AssetState {
  const [id, universityId, ownerUserId, status, sourceKey, container, source, fileName, sizeBytes, uploadId] = params;
  return {
    id: String(id), universityId: universityId as number | null, ownerUserId: ownerUserId as number, status: status as AssetStatus,
    sourceKey: String(sourceKey), container: container as Container, source: source as UploadSource, fileName: fileName as string | null,
    sizeBytes: sizeBytes as number, uploadId: uploadId as string, createdAt: NOW, deletedAt: null, stale: false,
  };
}

function auditRows(...columns: readonly unknown[]): readonly AuditState[] {
  const [users, actions, assets, lessons, details] = columns as readonly (readonly unknown[])[];
  return users.map((userId, index) => ({ userId, action: actions[index], assetId: assets[index], lessonId: lessons[index], detail: details[index] }));
}

export type S3Log = { readonly handler: CapturingHandler["handler"]; readonly requests: readonly CapturedRequest[] };
type Handled = Parameters<CapturingHandler["handler"]["handle"]>[0];

const UPLOAD_CALLS: Readonly<Record<string, string>> = { DELETE: "AbortMultipartUpload", GET: "ListParts", POST: "CompleteMultipartUpload" };
const OBJECT_CALLS: Readonly<Record<string, string>> = { HEAD: "HeadObject", GET: "GetObject", DELETE: "DeleteObject" };

/** The AWS call a request makes, such as s3:ListParts or mc:CreateJob. */
const awsEventOf = ({ method, hostname, query }: Handled): string => {
  if (hostname.startsWith("mediaconvert.")) return method === "POST" ? "mc:CreateJob" : `mc:${method}`;
  if (method === "POST" && Object.hasOwn(query, "uploads")) return "s3:CreateMultipartUpload";
  const calls = Object.hasOwn(query, "uploadId") ? UPLOAD_CALLS : OBJECT_CALLS;
  return `s3:${calls[method] ?? method}`;
};

// MediaConvert's JSON body is a Uint8Array subclass whose string methods print an SDK warning,
// and the capturing handler reads bodies with Buffer.from; decoding the bytes first is quiet.
const decodedBody = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

export type World = {
  /** The fake client behind the pool's query and connect; its calls hold every statement in order. */
  readonly client: FakeClient;
  /** BEGIN, COMMIT, ROLLBACK and AWS requests, in the order they ran. */
  readonly events: readonly string[];
  readonly state: () => WorldState;
  /** A capturing handler that answers S3 and MediaConvert requests in turn and logs each into events. */
  readonly s3: (...responses: readonly CannedResponse[]) => S3Log;
};

export type WorldOptions = {
  /** Whether the shared limiter finds the caller over the route's limit. */
  readonly limited?: boolean;
  /** Answers that come before the world's own, to make a statement fail or find nothing. */
  readonly overrides?: Answers;
};

/** Makes the mocked pool a fake database that starts in the given state. */
export function useWorld(start: WorldState, { limited = false, overrides = [] }: WorldOptions = {}): World {
  let current = start;
  let saved: WorldState | null = null;
  const events: string[] = [];
  const now = (): WorldState => current;
  const mark = (event: string, act: () => void) => (): readonly Row[] => {
    act();
    events.push(event);
    return [];
  };
  const client = fakeClient([
    ...overrides,
    ["BEGIN", mark("BEGIN", () => { saved = current; })],
    ["COMMIT", mark("COMMIT", () => { saved = null; })],
    ["ROLLBACK", mark("ROLLBACK", () => { current = saved ?? current; saved = null; })],
    [SQL.limit, () => (limited ? [] : [{ allowed: true, retry_ms: 0 }])],
    [SQL.retry, () => [{ retry_ms: 42_000 }]],
    ...readers(now),
    ...renderReaders(now),
    ...writers(now, (next) => { current = next; }),
  ]);
  poolQuery.mockImplementation(client.query);
  poolConnect.mockResolvedValue(client);
  const s3 = (...responses: readonly CannedResponse[]): S3Log => {
    const capture = capturingHandler(...responses);
    const handle = (request: Handled) => {
      events.push(awsEventOf(request));
      return capture.handler.handle({ ...request, body: decodedBody(request.body) });
    };
    return { handler: { handle }, requests: capture.requests };
  };
  return { client, events, state: now, s3 };
}

/** True when no AWS request ran between a BEGIN and its COMMIT or ROLLBACK. */
export function noAwsInsideTransactions(events: readonly string[]): boolean {
  let open = false;
  for (const event of events) {
    if (event === "BEGIN") open = true;
    else if (event === "COMMIT" || event === "ROLLBACK") open = false;
    else if (open) return false;
  }
  return !open;
}

/** S3's reply to CreateMultipartUpload, with the upload id it gives. */
export const createReply = (uploadId: string = NEW_UPLOAD_ID): CannedResponse => ({
  status: 200,
  headers: { "content-type": "application/xml" },
  body: `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
});
/** S3's reply to AbortMultipartUpload. */
export const ABORTED: CannedResponse = Object.freeze({ status: 204 });

const ORIGIN = "http://localhost:3000";

/** A POST to /api/media/uploads/ with a JSON body, or text sent as it is. */
export function postRequest(body: unknown, { type = "application/json", host = "localhost:3000" }: { readonly type?: string; readonly host?: string } = {}): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(`${ORIGIN}/api/media/uploads/`, { method: "POST", headers: { host, "content-type": type }, body: text });
}

/** A GET or DELETE of /api/media/uploads/<assetId>/, and the context Next hands the handler. */
export const assetRequest = (method: "GET" | "DELETE", assetId: string, host = "localhost:3000"): Request =>
  new Request(`${ORIGIN}/api/media/uploads/${assetId}/`, { method, headers: { host } });
export const paramsOf = (assetId: string): { readonly params: Promise<{ assetId: string }> } => ({ params: Promise.resolve({ assetId }) });

/** A POST to /api/media/uploads/<assetId>/parts/ or .../complete/ with a JSON body, or text sent as it is. */
export function stepRequest(
  step: "parts" | "complete",
  assetId: string,
  body: unknown,
  { type = "application/json", host = "localhost:3000" }: { readonly type?: string; readonly host?: string } = {},
): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(`${ORIGIN}/api/media/uploads/${assetId}/${step}/`, { method: "POST", headers: { host, "content-type": type }, body: text });
}

/** A POST to /api/media/assets/<assetId>/renders/ with a JSON body (an empty object unless given), or text sent as it is. */
export function rendersRequest(
  assetId: string,
  body: unknown = {},
  { type = "application/json", host = "localhost:3000" }: { readonly type?: string; readonly host?: string } = {},
): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(`${ORIGIN}/api/media/assets/${assetId}/renders/`, { method: "POST", headers: { host, "content-type": type }, body: text });
}

/** A response's JSON body and its sorted keys. */
export async function bodyOf(response: Response): Promise<{ readonly body: Record<string, unknown>; readonly keys: readonly string[] }> {
  const body = (await response.json()) as Record<string, unknown>;
  return { body, keys: Object.keys(body).sort() };
}
