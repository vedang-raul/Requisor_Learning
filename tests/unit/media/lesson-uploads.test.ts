// A lesson's pending upload (plan task 2.3, decision 23): the open-upload titles, the create
// transaction with its compare-and-set, and which lesson an upload is pending for. The discard
// has its own file, lesson-uploads-discard.test.ts. Routes call AWS before and after these, never
// inside: each hands back the upload to abort.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AssetStatus } from "@/lib/media/types";
import { ASSET_TRANSITIONS } from "@/lib/media/state";
import type { QueryClient } from "@/lib/server/media/authorization";
import {
  createLessonUpload, openUploadLessons, pendingLessonOf, type LessonUploadInput,
} from "@/lib/server/media/lesson-uploads";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, COURSE, CREATED, LESSON, LIVE_ASSET, OLD_ASSET, OTHER_COURSE, OWNER, UNI, callWith, connectTo, fakeClient,
  firstIndex, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const LOCK_COURSE = "SELECT slug, university_id FROM courses WHERE slug = (SELECT course_slug FROM course_lessons WHERE id = $1) FOR SHARE";
const LESSON_IN_COURSE = "SELECT 1 FROM course_lessons WHERE id = $1 AND course_slug = $2";
const ENSURE_ROW = "INSERT INTO lesson_media (lesson_id, course_slug) VALUES ($1, $2) ON CONFLICT (lesson_id) DO NOTHING";
const LOCK_ROW = "SELECT course_slug, asset_id, pending_asset_id FROM lesson_media WHERE lesson_id = $1 FOR UPDATE";
const RESET_ROW = "UPDATE lesson_media SET course_slug = $2, asset_id = NULL, pending_asset_id = NULL, attached_by = NULL, attached_at = NULL WHERE lesson_id = $1";
const LOCK_ASSET = "SELECT id, status, source, created_at, owner_user_id, upload_id, source_key, "
  + "(status IN ('awaiting_upload', 'uploading') AND created_at <= NOW() - INTERVAL '3 days') AS stale FROM media_assets WHERE id = $1 FOR UPDATE";
const INSERT_ASSET = "INSERT INTO media_assets (";
const SET_PENDING = "UPDATE lesson_media SET pending_asset_id = $2 WHERE lesson_id = $1";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";
const FAILED_TO_DELETING = "UPDATE media_assets SET status = 'deleting', updated_at = NOW() WHERE id = $1 AND status = 'failed' RETURNING id";
const AUDIT = "INSERT INTO media_audit";

const SIZE = 52_428_800;
const NEW_KEY = `dev-name/assets/${ASSET}/source.mp4`;
const THIRD_ASSET = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
const input = (changes: Partial<Record<keyof LessonUploadInput, unknown>> = {}): LessonUploadInput => loose<LessonUploadInput>({
  lessonId: LESSON, assetId: ASSET, sourceKey: NEW_KEY, uploadId: "new-upload-id", container: "mp4", source: "file",
  fileName: "lecture.mp4", sizeBytes: SIZE, replaces: null, who: { userId: OWNER }, ...changes,
});
const mediaRow = (changes: Row = {}): Row => ({ course_slug: COURSE, asset_id: null, pending_asset_id: null, ...changes });
const assetRow = (id: string, status: AssetStatus, changes: Row = {}): Row => ({
  id, status, source: "file", created_at: CREATED, owner_user_id: OWNER, upload_id: `upload-of-${id.slice(0, 8)}`,
  source_key: `dev-name/assets/${id}/source.mp4`, stale: false, ...changes,
});
const displaced = (id: string, status: AssetStatus) =>
  ({ assetId: id, uploadId: `upload-of-${id.slice(0, 8)}`, sourceKey: `dev-name/assets/${id}/source.mp4`, status });

type World = { readonly course?: Row | null; readonly inCourse?: boolean; readonly row?: Row | null; readonly assets?: readonly Row[] };

/** A database where the lesson sits in COURSE of university UNI, as the test changes it. */
function world({ course = { slug: COURSE, university_id: UNI }, inCourse = true, row = mediaRow(), assets = [] }: World = {}): FakeClient {
  return connectTo(fakeClient([
    ["SELECT slug, university_id FROM courses", course === null ? [] : [course]],
    [LESSON_IN_COURSE, inCourse ? [{ one: 1 }] : []],
    [LOCK_ROW, row === null ? [] : [row]],
    [LOCK_ASSET, (params) => assets.filter((asset) => asset.id === params[0])],
    [MOVE_ASSET, (params) => [{ id: params[0] }]],
    [FAILED_TO_DELETING, (params) => [{ id: params[0] }]],
  ]));
}

// The statements that name the id, also inside an array parameter such as the audit's columns.
const statementsFor = (client: FakeClient, id: string): readonly string[] =>
  client.calls.filter(({ params }) => params.flat().includes(id)).map(({ sql }) => sql);
const auditRows = (client: FakeClient): readonly unknown[] => callWith(client, AUDIT).params;

describe("createLessonUpload", () => {
  it("for a lesson with no media row: locks the course, makes the row, inserts the asset as pending and audits upload_create", async () => {
    const client = world({ row: mediaRow() });
    expect(await createLessonUpload(input())).toEqual({ ok: true, replaced: null });
    expect(statementsOf(client)).toEqual([
      "BEGIN", LOCK_COURSE, LESSON_IN_COURSE, ENSURE_ROW, LOCK_ROW, expect.stringContaining(INSERT_ASSET), SET_PENDING,
      expect.stringContaining(AUDIT), "COMMIT",
    ]);
    expect(callWith(client, LOCK_COURSE).params).toEqual([LESSON]);
    expect(callWith(client, LESSON_IN_COURSE).params).toEqual([LESSON, COURSE]);
    expect(callWith(client, ENSURE_ROW).params).toEqual([LESSON, COURSE]);
    expect(callWith(client, INSERT_ASSET).params).toEqual([ASSET, UNI, OWNER, "awaiting_upload", NEW_KEY, "mp4", "file", "lecture.mp4", SIZE, "new-upload-id"]);
    expect(callWith(client, SET_PENDING).params).toEqual([LESSON, ASSET]);
    expect(auditRows(client)).toEqual([[OWNER], ["upload_create"], [ASSET], [LESSON], [null]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("gives the asset the course's university, read under the lock, and the caller as owner, even a super admin", async () => {
    const client = world({ course: { slug: COURSE, university_id: null } });
    await createLessonUpload(input({ who: { userId: 1 } }));
    expect(callWith(client, INSERT_ASSET).params.slice(1, 3)).toEqual([null, 1]);
  });

  it("refuses a lesson that is in no course, and writes nothing", async () => {
    const client = world({ course: null });
    expect(await createLessonUpload(input())).toEqual({ ok: false, refused: "lesson_not_found" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_COURSE, "ROLLBACK"]);
  });

  it("refuses a lesson moved out of its course while the call waited for the course lock", async () => {
    const client = world({ inCourse: false });
    expect(await createLessonUpload(input())).toEqual({ ok: false, refused: "lesson_not_found" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_COURSE, LESSON_IN_COURSE, "ROLLBACK"]);
  });

  describe("compare and set", () => {
    it("with no replaces while another upload is pending: upload_exists with that upload's summary, and nothing written", async () => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "uploading", { source: "recording" })] });
      expect(await createLessonUpload(input())).toEqual({
        ok: false,
        refused: "upload_exists",
        summary: { assetId: OLD_ASSET, status: "uploading", source: "recording", createdAt: CREATED.toISOString(), ownerUserId: OWNER },
      });
      expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
      expect(ran(client, INSERT_ASSET) || ran(client, SET_PENDING) || ran(client, AUDIT) || ran(client, "COMMIT")).toBe(false);
    });

    it("with the right replaces: the new upload becomes pending and the old one goes to deleting, handed back to abort", async () => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "uploading")] });
      expect(await createLessonUpload(input({ replaces: OLD_ASSET }))).toEqual({ ok: true, replaced: displaced(OLD_ASSET, "uploading") });
      expect(callWith(client, MOVE_ASSET).params).toEqual([OLD_ASSET, "deleting", [...ASSET_TRANSITIONS.aborted_or_stale.from]]);
      expect(callWith(client, SET_PENDING).params).toEqual([LESSON, ASSET]);
      expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
    });

    it("with a stale replaces, an upload the tab saw that was replaced since: upload_exists", async () => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "awaiting_upload")] });
      const result = await createLessonUpload(input({ replaces: THIRD_ASSET }));
      expect(result).toMatchObject({ ok: false, refused: "upload_exists", summary: { assetId: OLD_ASSET } });
      expect(ran(client, INSERT_ASSET)).toBe(false);
    });

    it.each<AssetStatus>(["rejected", "deleting", "deleted"])("replaces a dead %s upload without replaces, unlinking it only", async (status) => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, status)] });
      expect(await createLessonUpload(input())).toEqual({ ok: true, replaced: displaced(OLD_ASSET, status) });
      expect(statementsFor(client, OLD_ASSET)).toEqual([LOCK_ASSET]);
    });

    it.each<AssetStatus>(["awaiting_upload", "uploading"])("replaces an open %s upload started 3 days ago or more without replaces, moving it to deleting", async (status) => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, status, { stale: true })] });
      expect(await createLessonUpload(input())).toEqual({ ok: true, replaced: displaced(OLD_ASSET, status) });
      expect(callWith(client, MOVE_ASSET).params).toEqual([OLD_ASSET, "deleting", ["awaiting_upload", "uploading"]]);
    });

    it("counts a pending pointer whose asset row is gone as empty", async () => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [] });
      expect(await createLessonUpload(input())).toEqual({ ok: true, replaced: null });
      expect(ran(client, SET_PENDING)).toBe(true);
    });
  });

  describe("the live video", () => {
    it("stays live when replaces names it: the new upload becomes pending beside it", async () => {
      const client = world({ row: mediaRow({ asset_id: LIVE_ASSET }) });
      expect(await createLessonUpload(input({ replaces: LIVE_ASSET }))).toEqual({ ok: true, replaced: null });
      expect(statementsFor(client, LIVE_ASSET)).toEqual([]);
      expect(callWith(client, SET_PENDING).params).toEqual([LESSON, ASSET]);
    });

    it("doesn't count as the pending upload a replaces must name", async () => {
      const client = world({ row: mediaRow({ asset_id: LIVE_ASSET, pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "uploading")] });
      expect(await createLessonUpload(input({ replaces: LIVE_ASSET }))).toMatchObject({ ok: false, refused: "upload_exists" });
      expect(statementsFor(client, LIVE_ASSET)).toEqual([]);
    });
  });

  describe("the replaced upload", () => {
    it.each<AssetStatus>(["awaiting_upload", "uploading"])("goes from %s to deleting (state.ts:62) and is handed back to abort", async (status) => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, status)] });
      expect(await createLessonUpload(input({ replaces: OLD_ASSET }))).toEqual({ ok: true, replaced: displaced(OLD_ASSET, status) });
      expect(statementsFor(client, OLD_ASSET)).toEqual([LOCK_ASSET, MOVE_ASSET]);
    });

    it("goes from failed to deleting through a failed-only filter, never delete_requested, which also leaves ready", async () => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "failed")] });
      expect(await createLessonUpload(input({ replaces: OLD_ASSET }))).toEqual({ ok: true, replaced: displaced(OLD_ASSET, "failed") });
      expect(statementsFor(client, OLD_ASSET)).toEqual([LOCK_ASSET, FAILED_TO_DELETING]);
      expect(ASSET_TRANSITIONS.delete_requested.from).toContain("ready");
    });

    it.each<AssetStatus>(["uploaded", "processing"])("is left alone when %s, unlinked only, to finish unlinked", async (status) => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, status)] });
      expect(await createLessonUpload(input({ replaces: OLD_ASSET }))).toEqual({ ok: true, replaced: displaced(OLD_ASSET, status) });
      expect(statementsFor(client, OLD_ASSET)).toEqual([LOCK_ASSET]);
    });

    it("is the one read under the row lock, never the replaces id", async () => {
      const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "rejected")] });
      await createLessonUpload(input({ replaces: THIRD_ASSET }));
      expect(statementsFor(client, THIRD_ASSET)).toEqual([]);
    });
  });

  describe("a media row left by another course (a re-used lesson id)", () => {
    it("is reset to this course with both pointers cleared; its pending upload moves on and its live video is audited detach", async () => {
      const client = world({
        row: mediaRow({ course_slug: OTHER_COURSE, asset_id: LIVE_ASSET, pending_asset_id: OLD_ASSET }),
        assets: [assetRow(OLD_ASSET, "uploading")],
      });
      expect(await createLessonUpload(input())).toEqual({ ok: true, replaced: displaced(OLD_ASSET, "uploading") });
      expect(callWith(client, RESET_ROW).params).toEqual([LESSON, COURSE]);
      expect(callWith(client, MOVE_ASSET).params[0]).toBe(OLD_ASSET);
      expect(statementsFor(client, LIVE_ASSET)).toEqual([expect.stringContaining(AUDIT)]);
      expect(auditRows(client)).toEqual([[OWNER, OWNER], ["detach", "upload_create"], [LIVE_ASSET, ASSET], [LESSON, LESSON], [null, null]]);
      expect(firstIndex(client, RESET_ROW)).toBeLessThan(firstIndex(client, LOCK_ASSET));
    });

    it("is reset with nothing to move on or audit when it held no pointers", async () => {
      const client = world({ row: mediaRow({ course_slug: OTHER_COURSE }) });
      expect(await createLessonUpload(input())).toEqual({ ok: true, replaced: null });
      expect(ran(client, RESET_ROW)).toBe(true);
      expect(auditRows(client)[1]).toEqual(["upload_create"]);
    });
  });

  it("locks in the order courses, lesson_media, media_assets, and only shares the course", async () => {
    const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "uploading")] });
    await createLessonUpload(input({ replaces: OLD_ASSET }));
    const courses = firstIndex(client, "FROM courses");
    const lessonMedia = firstIndex(client, "lesson_media");
    const assets = firstIndex(client, "media_assets");
    expect(courses).toBeGreaterThan(0);
    expect(courses).toBeLessThan(lessonMedia);
    expect(lessonMedia).toBeLessThan(assets);
    expect(callWith(client, "FROM courses").sql).toMatch(/FOR SHARE$/);
    expect(ran(client, "media_renders")).toBe(false);
  });

  it("hands back the upload to abort after its commit, and has no way to call AWS itself", async () => {
    const client = world({ row: mediaRow({ pending_asset_id: OLD_ASSET }), assets: [assetRow(OLD_ASSET, "awaiting_upload")] });
    const result = await createLessonUpload(input({ replaces: OLD_ASSET }));
    expect(result).toEqual({ ok: true, replaced: displaced(OLD_ASSET, "awaiting_upload") });
    expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
    expect(createLessonUpload).toHaveLength(1); // its input and an optional pool: no S3 client to call
  });

  it("rolls back, releases and rethrows when a statement fails", async () => {
    const client = connectTo(fakeClient([
      ["SELECT slug, university_id FROM courses", [{ slug: COURSE, university_id: UNI }]],
      [LESSON_IN_COURSE, [{ one: 1 }]],
      [LOCK_ROW, [mediaRow()]],
      [INSERT_ASSET, new Error("duplicate key value violates unique constraint")],
    ]));
    expect(await rejectionOf(() => createLessonUpload(input()))).toEqual(new Error("duplicate key value violates unique constraint"));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("refuses to go on when the lesson's media row vanished under the course lock", async () => {
    const client = world({ row: null });
    expect(await rejectionOf(() => createLessonUpload(input()))).toEqual(new Error("lesson_media row missing under its course lock"));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });

  it("takes its connection from the pool it is given", async () => {
    const client = fakeClient([["SELECT slug, university_id FROM courses", []]]);
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await createLessonUpload(input(), loose<TransactionPool>(pool))).toEqual({ ok: false, refused: "lesson_not_found" });
    expect(poolConnect).not.toHaveBeenCalled();
  });

  const BAD: readonly (readonly [string, Partial<Record<keyof LessonUploadInput, unknown>>])[] = [
    ["lessonId", { lessonId: "lesson/1" }],
    ["assetId", { assetId: "not-a-uuid" }],
    ["sourceKey", { sourceKey: `dev-name/assets/${OLD_ASSET}/source.mp4` }],
    ["uploadId", { uploadId: "" }],
    ["container", { container: "avi" }],
    ["source", { source: "camera" }],
    ["fileName", { fileName: 42 }],
    ["sizeBytes", { sizeBytes: 0 }],
    ["replaces", { replaces: "x" }],
    ["replaces", { replaces: undefined }],
    ["replaces", { replaces: ASSET }],
    ["who", { who: null }],
    ["who.userId", { who: { userId: 0 } }],
  ];

  it.each(BAD)("refuses a bad %s before it takes a connection", async (field, change) => {
    expect(isRefusalOf(await rejectionOf(() => createLessonUpload(input(change))), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each([null, "upload"])("refuses the input %p", async (bad) => {
    expect(isRefusalOf(await rejectionOf(() => createLessonUpload(loose<LessonUploadInput>(bad))), "input")).toBe(true);
  });
});

describe("pendingLessonOf", () => {
  // C34: the join leaves out a lesson_media row whose lesson a course save deleted.
  const PENDING_LESSON = "SELECT lm.lesson_id, lm.course_slug FROM lesson_media lm "
    + "JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug WHERE lm.pending_asset_id = $1";

  it("finds the lesson whose pending upload the asset is", async () => {
    const client = fakeClient([[PENDING_LESSON, [{ lesson_id: LESSON, course_slug: COURSE }]]]);
    expect(await pendingLessonOf(ASSET, loose<QueryClient>(client))).toEqual({ lessonId: LESSON, courseSlug: COURSE });
    expect(client.calls).toEqual([{ sql: PENDING_LESSON, params: [ASSET] }]);
  });

  it("returns null when no lesson waits for it", async () => {
    expect(await pendingLessonOf(ASSET, loose<QueryClient>(fakeClient()))).toBeNull();
  });

  it("uses the shared pool's query when given no client", async () => {
    const pool = poolAnswers([[PENDING_LESSON, [{ lesson_id: LESSON, course_slug: COURSE }]]]);
    expect(await pendingLessonOf(ASSET)).toEqual({ lessonId: LESSON, courseSlug: COURSE });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("refuses a bad asset id, a bad client and a damaged row", async () => {
    expect(isRefusalOf(await rejectionOf(() => pendingLessonOf("x", loose<QueryClient>(fakeClient()))), "assetId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => pendingLessonOf(ASSET, loose<QueryClient>({}))), "client")).toBe(true);
    const damaged = fakeClient([[PENDING_LESSON, [{ lesson_id: "bad id", course_slug: COURSE }]]]);
    expect(isRefusalOf(await rejectionOf(() => pendingLessonOf(ASSET, loose<QueryClient>(damaged))), "lesson_id")).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("openUploadLessons", () => {
  const OPEN = "SELECT l.title, c.title AS course_title FROM media_assets a "
    + "JOIN lesson_media lm ON lm.pending_asset_id = a.id "
    + "JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug "
    + "JOIN courses c ON c.slug = lm.course_slug "
    + "WHERE a.owner_user_id = $1 AND a.status IN ('awaiting_upload', 'uploading') "
    + "AND a.created_at > NOW() - INTERVAL '3 days' AND lm.lesson_id <> $2 ORDER BY a.created_at, a.id";

  it("returns the titles of the user's open uploads, oldest first", async () => {
    const client = fakeClient([["FROM media_assets a", [
      { title: "Week 1", course_title: "Intro" },
      { title: "Week 2", course_title: "Intro" },
    ]]]);
    const lessons = await openUploadLessons(OWNER, LESSON, loose<QueryClient>(client));
    expect(lessons).toEqual([{ title: "Week 1", courseTitle: "Intro" }, { title: "Week 2", courseTitle: "Intro" }]);
    expect(Object.isFrozen(lessons)).toBe(true);
    expect(client.calls).toEqual([{ sql: OPEN, params: [OWNER, LESSON] }]);
  });

  it("skips old uploads, which S3 has discarded, unlinked uploads and the lesson in hand", async () => {
    const client = fakeClient();
    await openUploadLessons(OWNER, LESSON, loose<QueryClient>(client));
    const { sql } = client.calls[0];
    expect(sql).toContain("a.created_at > NOW() - INTERVAL '3 days'");
    expect(sql).toContain("JOIN lesson_media lm ON lm.pending_asset_id = a.id");
    expect(sql).toContain("lm.lesson_id <> $2");
    expect(sql).toContain("a.status IN ('awaiting_upload', 'uploading')");
    expect(sql).not.toMatch(/LEFT JOIN/);
  });

  it("uses the shared pool's query when given no client", async () => {
    const pool = poolAnswers();
    expect(await openUploadLessons(OWNER, LESSON)).toEqual([]);
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it.each<readonly [string, unknown, unknown]>([["userId", 0, LESSON], ["userId", "7", LESSON], ["exceptLessonId", OWNER, "lesson/1"], ["exceptLessonId", OWNER, null]])(
    "refuses a bad %s before any query",
    async (field, userId, lessonId) => {
      const client = fakeClient();
      expect(isRefusalOf(await rejectionOf(() => openUploadLessons(loose<number>(userId), loose<string>(lessonId), loose<QueryClient>(client))), field)).toBe(true);
      expect(client.query).not.toHaveBeenCalled();
    },
  );

  it("refuses a damaged row and a bad client", async () => {
    const damaged = fakeClient([["FROM media_assets a", [{ title: null, course_title: "Intro" }]]]);
    expect(isRefusalOf(await rejectionOf(() => openUploadLessons(OWNER, LESSON, loose<QueryClient>(damaged))), "title")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => openUploadLessons(OWNER, LESSON, loose<QueryClient>(null))), "client")).toBe(true);
  });
});
