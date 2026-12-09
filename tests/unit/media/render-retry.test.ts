// The retry of a failed first transcode, in the database (build 2.6c; plan task 2.6; pre-flight C44
// and C45): the lesson a video belongs to, for the route's checks, and the one transaction that
// locks the lesson's media row, then the asset, counts the asset's renders, and only then moves the
// asset back to processing with a new queued render and its render row. A live video, an asset no
// lesson waits for, a running render, an asset that hasn't failed and an 11th render in 24 hours are
// each refused with nothing written. None makes an AWS call: the route sends CreateJob after the
// COMMIT (P15).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AssetStatus } from "@/lib/media/types";
import type { QueryClient } from "@/lib/server/media/authorization";
import { RENDERS_PER_DAY, renderLessonOf, retryRender, type RenderRetry } from "@/lib/server/media/render-retry";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, LESSON, OWNER, RENDER, callWith, connectTo, fakeClient, poolAnswers, poolConnect, ran, rejectionOf, resetPool, statementsOf,
  type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const LESSON_READ = "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm "
  + "JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug "
  + "WHERE lm.asset_id = $1 OR lm.pending_asset_id = $1 ORDER BY live DESC, lm.lesson_id LIMIT 1";
const LESSON_LOCK = `${LESSON_READ} FOR UPDATE OF lm`;
const ASSET_LOCK = "SELECT status, source_key FROM media_assets WHERE id = $1 FOR UPDATE";
const LAST_DAY = "created_at > NOW() - INTERVAL '24 hours'";
// Every render of the last 24 hours, for the retry, and apart from them the edit renders, the
// versions a tutor asked for, each with its own wait.
const COUNTS = "SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS active, "
  + `COUNT(*) FILTER (WHERE ${LAST_DAY}) AS today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${LAST_DAY}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms, `
  + `COUNT(*) FILTER (WHERE kind = 'edit' AND ${LAST_DAY}) AS versions_today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE kind = 'edit' AND ${LAST_DAY}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS version_retry_ms `
  + "FROM media_renders WHERE asset_id = $1";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";
const INSERT_RENDER = "INSERT INTO media_renders";
const AUDIT = "INSERT INTO media_audit";

const SOURCE_KEY = `dev-test/assets/${ASSET}/source.mp4`;
const WRAPPED = new Uint8Array(45).fill(7);
const HOUR_MS = 3_600_000;
const PENDING_ROW: Row = { lesson_id: LESSON, live: false };
const ONE_TODAY: Row = { active: "0", today: "1", retry_ms: 23 * HOUR_MS };

const retry = (changes: Partial<Record<keyof RenderRetry, unknown>> = {}): RenderRetry =>
  loose<RenderRetry>({ renderId: RENDER, contentKeyWrapped: WRAPPED, userId: OWNER, ...changes });

type Found = {
  /** The lesson row the lock finds; null for none. */
  readonly lesson?: Row | null;
  /** The asset's status under its lock; null for no row. */
  readonly status?: AssetStatus | null;
  readonly counts?: Row;
  readonly moved?: boolean;
};

/** A connection whose locks find the lesson row and the asset, whose count finds the renders given, and whose move updates a row unless told not to. */
function lockWorld({ lesson = PENDING_ROW, status = "failed", counts = ONE_TODAY, moved = true }: Found = {}): FakeClient {
  return connectTo(fakeClient([
    [LESSON_LOCK, lesson === null ? [] : [lesson]],
    [ASSET_LOCK, status === null ? [] : [{ status, source_key: SOURCE_KEY }]],
    [COUNTS, [counts]],
    [MOVE_ASSET, (params) => (moved ? [{ id: params[0] }] : [])],
  ]));
}

const IN_ORDER = ["BEGIN", LESSON_LOCK, ASSET_LOCK, COUNTS];

describe("retryRender: a retry that goes ahead", () => {
  it("locks the lesson's row, then the asset, counts its renders, then moves it to processing with a queued render and its render row", async () => {
    const client = lockWorld();
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
    expect(statementsOf(client)).toEqual([
      ...IN_ORDER, MOVE_ASSET, expect.stringContaining(INSERT_RENDER), expect.stringContaining(AUDIT), "COMMIT",
    ]);
    expect([LESSON_LOCK, ASSET_LOCK, COUNTS].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET], [ASSET]]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "processing", ["failed"]]);
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "transcode", null, "queued", Buffer.from(WRAPPED)]);
    expect(callWith(client, AUDIT).params).toEqual([[OWNER], ["render"], [ASSET], [LESSON], [null]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it(`allows renders up to the ${RENDERS_PER_DAY}th of the last 24 hours, counting the ones still to come`, async () => {
    expect(RENDERS_PER_DAY).toBe(10);
    lockWorld({ counts: { active: "0", today: "9", retry_ms: HOUR_MS } });
    expect((await retryRender(ASSET, retry())).ok).toBe(true);
  });

  it("reads the count as Postgres sends a BIGINT, and as a plain number", async () => {
    lockWorld({ counts: { active: 0, today: 0, retry_ms: 1 } });
    expect((await retryRender(ASSET, retry())).ok).toBe(true);
  });

  it("counts the asset's renders and, apart from them, its edit renders of the last 24 hours, each with its own wait, in one statement", async () => {
    const client = lockWorld();
    expect((await retryRender(ASSET, retry())).ok).toBe(true);
    expect(client.calls.filter((call) => call.sql.includes("COUNT(*)"))).toEqual([{ sql: COUNTS, params: [ASSET] }]);
  });

  it("a retry never reads the versions' count: ten versions don't refuse it, and a damaged count doesn't fail it", async () => {
    lockWorld({ counts: { active: "0", today: "9", retry_ms: HOUR_MS, versions_today: "10", version_retry_ms: HOUR_MS } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
    lockWorld({ counts: { ...ONE_TODAY, versions_today: "x", version_retry_ms: null } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
  });
});

describe("retryRender: refusals, each rolled back with nothing written", () => {
  it.each<readonly [string, Found, string, readonly string[]]>([
    ["no lesson row: no lesson of its course waits for the asset (C34)", { lesson: null }, "not_pending", ["BEGIN", LESSON_LOCK]],
    ["a live link: only an edit (render-edit.ts) changes a live video", { lesson: { lesson_id: LESSON, live: true } }, "live", ["BEGIN", LESSON_LOCK]],
    ["a render still queued or submitted", { status: "processing", counts: { active: "1", today: "2", retry_ms: HOUR_MS } }, "render_in_progress", IN_ORDER],
    ["a running render on an asset marked failed", { counts: { active: "1", today: "1", retry_ms: HOUR_MS } }, "render_in_progress", IN_ORDER],
  ])("refuses %s", async (_label, found, refused, statements) => {
    const client = lockWorld(found);
    expect(await retryRender(ASSET, retry())).toEqual({ ok: false, refused });
    expect(statementsOf(client)).toEqual([...statements, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each<AssetStatus>(["awaiting_upload", "uploading", "uploaded", "processing", "ready", "rejected", "quarantined", "deleting", "deleted"])(
    "refuses an asset that is %s, which isn't failed, as not_retryable",
    async (status) => {
      const client = lockWorld({ status });
      expect(await retryRender(ASSET, retry())).toEqual({ ok: false, refused: "not_retryable" });
      expect(statementsOf(client)).toEqual([...IN_ORDER, "ROLLBACK"]);
    },
  );

  it.each(["10", "11", 12])("refuses a retry after %p renders in 24 hours, with the wait the database worked out", async (today) => {
    const client = lockWorld({ counts: { active: "0", today, retry_ms: 5 * HOUR_MS } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: false, refused: "quota", retryAfterMs: 5 * HOUR_MS });
    expect(statementsOf(client)).toEqual([...IN_ORDER, "ROLLBACK"]);
  });

  it("refuses an asset that isn't failed before it looks at the quota", async () => {
    lockWorld({ status: "rejected", counts: { active: "0", today: "10", retry_ms: HOUR_MS } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: false, refused: "not_retryable" });
  });
});

describe("retryRender: faults", () => {
  it("throws, rolling back, when the asset's lock finds no row under its lesson's lock", async () => {
    const client = lockWorld({ status: null });
    expect(await rejectionOf(() => retryRender(ASSET, retry()))).toEqual(new Error("the pending asset is missing under its lesson's lock"));
    expect([statementsOf(client), client.release.mock.calls.length]).toEqual([["BEGIN", LESSON_LOCK, ASSET_LOCK, "ROLLBACK"], 1]);
  });

  it("throws, rolling back, when the move under the lock finds no row", async () => {
    const client = lockWorld({ moved: false });
    expect(await rejectionOf(() => retryRender(ASSET, retry()))).toEqual(new Error("the locked asset did not move to processing"));
    expect([statementsOf(client).slice(-1), ran(client, INSERT_RENDER), ran(client, AUDIT)]).toEqual([["ROLLBACK"], false, false]);
  });

  it("throws the database's error, rolling back, should a second active render ever break media_renders_one_active_idx", async () => {
    const duplicate = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
    const client = connectTo(fakeClient([
      [LESSON_LOCK, [PENDING_ROW]], [ASSET_LOCK, [{ status: "failed", source_key: SOURCE_KEY }]], [COUNTS, [ONE_TODAY]],
      [MOVE_ASSET, [{ id: ASSET }]], [INSERT_RENDER, duplicate],
    ]));
    expect(await rejectionOf(() => retryRender(ASSET, retry()))).toBe(duplicate);
    expect([statementsOf(client).slice(-1), ran(client, AUDIT)]).toEqual([["ROLLBACK"], false]);
  });

  it.each<readonly [string, Found, string]>([
    ["a lesson id that isn't one", { lesson: { lesson_id: "no", live: false } }, "lesson_id"],
    ["a live flag that isn't true or false", { lesson: { lesson_id: LESSON, live: "false" } }, "live"],
    ["an unknown status", { status: loose<AssetStatus>("gone") }, "status"],
    ["a running count that isn't a whole number", { counts: { ...ONE_TODAY, active: "x" } }, "active"],
    ["a day's count that isn't a whole number", { counts: { ...ONE_TODAY, today: -1 } }, "today"],
    ["a wait of nothing at the quota", { counts: { active: "0", today: "10", retry_ms: 0 } }, "retry_ms"],
    ["no wait at the quota", { counts: { active: "0", today: "10", retry_ms: null } }, "retry_ms"],
  ])("throws, rolling back, on %s from the database", async (_label, found, column) => {
    const client = lockWorld(found);
    expect(isRefusalOf(await rejectionOf(() => retryRender(ASSET, retry())), column)).toBe(true);
    expect([statementsOf(client).slice(-1), ran(client, INSERT_RENDER)]).toEqual([["ROLLBACK"], false]);
  });

  it("throws on a source key that isn't text", async () => {
    connectTo(fakeClient([[LESSON_LOCK, [PENDING_ROW]], [ASSET_LOCK, [{ status: "failed", source_key: null }]], [COUNTS, [ONE_TODAY]]]));
    expect(isRefusalOf(await rejectionOf(() => retryRender(ASSET, retry())), "source_key")).toBe(true);
  });
});

describe("retryRender: its inputs", () => {
  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => retryRender("x", retry()), "assetId"],
    ["an asset id in capitals", () => retryRender(ASSET.toUpperCase(), retry()), "assetId"],
    ["no retry", () => retryRender(ASSET, loose<RenderRetry>(null)), "retry"],
    ["a bad render id", () => retryRender(ASSET, retry({ renderId: "x" })), "retry.renderId"],
    ["a plain key", () => retryRender(ASSET, retry({ contentKeyWrapped: new Uint8Array(16) })), "retry.contentKeyWrapped"],
    ["a key as text", () => retryRender(ASSET, retry({ contentKeyWrapped: "wrapped" })), "retry.contentKeyWrapped"],
    ["a user id of 0", () => retryRender(ASSET, retry({ userId: 0 })), "retry.userId"],
    ["a user id as text", () => retryRender(ASSET, retry({ userId: "7" })), "retry.userId"],
    ["a pool without connect", () => retryRender(ASSET, retry(), loose<TransactionPool>({})), "pool"],
    ["no pool", () => retryRender(ASSET, retry(), loose<TransactionPool>(null)), "pool"],
  ])("refuses %s before it connects", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("uses the pool it is given", async () => {
    const client = fakeClient([[LESSON_LOCK, []]]);
    const pool = { connect: jest.fn(async () => client) };
    expect(await retryRender(ASSET, retry(), loose<TransactionPool>(pool))).toEqual({ ok: false, refused: "not_pending" });
    expect([pool.connect.mock.calls.length, poolConnect.mock.calls.length, client.release.mock.calls.length]).toEqual([1, 0, 1]);
  });
});

describe("renderLessonOf", () => {
  it.each<readonly [string, Row, boolean]>([
    ["the lesson whose pending upload the asset is", PENDING_ROW, false],
    ["the lesson whose live video the asset is", { lesson_id: LESSON, live: true }, true],
  ])("finds %s through the shared pool, joined to its lesson (C34)", async (_label, row, live) => {
    const pool = poolAnswers([[LESSON_READ, [row]]]);
    const found = await renderLessonOf(ASSET);
    expect(found).toEqual({ lessonId: LESSON, live });
    expect(Object.isFrozen(found)).toBe(true);
    expect(pool.calls).toEqual([{ sql: LESSON_READ, params: [ASSET] }]);
  });

  it("answers null when no lesson of its course names the asset", async () => {
    const client = fakeClient();
    expect(await renderLessonOf(ASSET, loose<QueryClient>(client))).toBeNull();
    expect(client.calls).toEqual([{ sql: LESSON_READ, params: [ASSET] }]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => renderLessonOf("x"), "assetId"],
    ["a client without query", () => renderLessonOf(ASSET, loose<QueryClient>({})), "client"],
    ["a lesson id that isn't one", () => renderLessonOf(ASSET, loose<QueryClient>(fakeClient([[LESSON_READ, [{ lesson_id: "x", live: false }]]]))), "lesson_id"],
    ["a live flag that isn't true or false", () => renderLessonOf(ASSET, loose<QueryClient>(fakeClient([[LESSON_READ, [{ lesson_id: LESSON, live: null }]]]))), "live"],
  ])("refuses %s", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
  });
});
