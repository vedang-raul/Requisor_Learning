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
// The versions a tutor asked for: the edit renders, but for a trimmed take's first version and its retries, which are
// the take's own (the TK design's T8, plan Q12 a). Until the recorder's trim every edit render was a version, so this
// filter was kind = 'edit' alone; IS DISTINCT FROM counts an edit with no origin, as every version stores none.
const ASKED = `kind = 'edit' AND (edit->>'origin') IS DISTINCT FROM 'take' AND ${LAST_DAY}`;
// Every render of the last 24 hours, for the retry, and apart from them the versions, each with its own wait.
const COUNTS = "SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS active, "
  + `COUNT(*) FILTER (WHERE ${LAST_DAY}) AS today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${LAST_DAY}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms, `
  + `COUNT(*) FILTER (WHERE ${ASKED}) AS versions_today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${ASKED}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS version_retry_ms `
  + "FROM media_renders WHERE asset_id = $1";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";
const INSERT_RENDER = "INSERT INTO media_renders";
const AUDIT = "INSERT INTO media_audit";
// The failed first version's kind and stored edit (the TK design's T7), read under the asset's lock once the retry may go ahead.
const NEWEST = "SELECT kind, edit FROM media_renders WHERE asset_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1";

const SOURCE_KEY = `dev-test/assets/${ASSET}/source.mp4`;
const WRAPPED = new Uint8Array(45).fill(7);
const HOUR_MS = 3_600_000;
const PENDING_ROW: Row = { lesson_id: LESSON, live: false };
const ONE_TODAY: Row = { active: "0", today: "1", retry_ms: 23 * HOUR_MS };
const TRANSCODE: Row = { kind: "transcode", edit: null };
/** A take trimmed to 0:04-12:31 (747 s), its first version's stored edit, and that edit as insertRender writes it. */
const SPAN = { startMs: 4000, endMs: 751_000 };
const TAKE: Row = { kind: "edit", edit: { kept: [SPAN], origin: "take" } };
const TAKE_EDIT = '{"kept":[{"startMs":4000,"endMs":751000}],"origin":"take"}';

// capSeconds, the settings' cap today, joined the retry with the recorder's trim (the TK design's T7): 1800 s as in dev.
const retry = (changes: Partial<Record<keyof RenderRetry, unknown>> = {}): RenderRetry =>
  loose<RenderRetry>({ renderId: RENDER, contentKeyWrapped: WRAPPED, userId: OWNER, capSeconds: 1800, ...changes });

type Found = {
  /** The lesson row the lock finds; null for none. */
  readonly lesson?: Row | null;
  /** The asset's status under its lock; null for no row. */
  readonly status?: AssetStatus | null;
  readonly counts?: Row;
  readonly moved?: boolean;
  /** The asset's newest render: its kind and stored edit; null for none. */
  readonly newest?: Row | null;
};

/** A connection whose locks find the lesson row and the asset, whose count finds the renders given, and whose move updates a row unless told not to. */
function lockWorld({ lesson = PENDING_ROW, status = "failed", counts = ONE_TODAY, moved = true, newest = TRANSCODE }: Found = {}): FakeClient {
  return connectTo(fakeClient([
    [LESSON_LOCK, lesson === null ? [] : [lesson]],
    [ASSET_LOCK, status === null ? [] : [{ status, source_key: SOURCE_KEY }]],
    [COUNTS, [counts]],
    [NEWEST, newest === null ? [] : [newest]],
    [MOVE_ASSET, (params) => (moved ? [{ id: params[0] }] : [])],
  ]));
}

const IN_ORDER = ["BEGIN", LESSON_LOCK, ASSET_LOCK, COUNTS];
// A retry that may go ahead reads what it makes again: a transcode as before, or a trimmed take's span (T7).
const GOES_AHEAD = [...IN_ORDER, NEWEST];

describe("retryRender: a retry that goes ahead", () => {
  // The newest render's read and kept: null joined this pin with the recorder's trim (the TK design's T7).
  it("locks the lesson's row, then the asset, counts its renders, then moves it to processing with a queued render and its render row", async () => {
    const client = lockWorld();
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY, kept: null });
    expect(statementsOf(client)).toEqual([
      ...GOES_AHEAD, MOVE_ASSET, expect.stringContaining(INSERT_RENDER), expect.stringContaining(AUDIT), "COMMIT",
    ]);
    expect([LESSON_LOCK, ASSET_LOCK, COUNTS, NEWEST].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET], [ASSET], [ASSET]]);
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

  // T8: a trimmed take's first version and its retries count among the day's renders, but never among the versions.
  it("counts the asset's renders and, apart from them, its versions of the last 24 hours, each with its own wait, in one statement", async () => {
    const client = lockWorld();
    expect((await retryRender(ASSET, retry())).ok).toBe(true);
    expect(client.calls.filter((call) => call.sql.includes("COUNT(*)"))).toEqual([{ sql: COUNTS, params: [ASSET] }]);
  });

  it("a retry never reads the versions' count: ten versions don't refuse it, and a damaged count doesn't fail it", async () => {
    lockWorld({ counts: { active: "0", today: "9", retry_ms: HOUR_MS, versions_today: "10", version_retry_ms: HOUR_MS } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY, kept: null });
    lockWorld({ counts: { ...ONE_TODAY, versions_today: "x", version_retry_ms: null } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY, kept: null });
  });
});

// The TK design's T7: a trimmed take's failed first version is made again as it was, an edit of the span it stored and
// the take's own, so the copy rule never takes it for the full-length copy (risk 12), held to today's cap.
describe("retryRender: a trimmed take's failed first version", () => {
  it("makes it again as an edit of the span it stored, the take's own, and answers the span for the job", async () => {
    const client = lockWorld({ newest: TAKE });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY, kept: SPAN });
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "edit", TAKE_EDIT, "queued", Buffer.from(WRAPPED)]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "processing", ["failed"]]);
    expect(statementsOf(client)).toEqual([...GOES_AHEAD, MOVE_ASSET, expect.stringContaining(INSERT_RENDER), expect.stringContaining(AUDIT), "COMMIT"]);
  });

  // JSONB hands keys back in its own order.
  it("reads the stored edit in any key order", async () => {
    lockWorld({ newest: { kind: "edit", edit: { origin: "take", kept: [SPAN] } } });
    expect(await retryRender(ASSET, retry())).toEqual(expect.objectContaining({ ok: true, kept: SPAN }));
  });

  it("keeps a span of exactly today's cap of frames, ending exactly a second past it", async () => {
    const edge = { startMs: 1000, endMs: 601_000 };
    lockWorld({ newest: { kind: "edit", edit: { kept: [edge], origin: "take" } } });
    expect(await retryRender(ASSET, retry({ capSeconds: 600 }))).toEqual(expect.objectContaining({ ok: true, kept: edge }));
  });

  // The cap went down since the take was trimmed: its span would break the job's cost cap, so the retry can't be made.
  // Each span breaks one bound of a 600-second cap alone: 18,003 frames ending within it, or 195 frames ending past it.
  it.each<readonly [string, { readonly startMs: number; readonly endMs: number }]>([
    ["more frames than the cap holds", { startMs: 0, endMs: 600_100 }],
    ["an end past the cap and its second", { startMs: 595_000, endMs: 601_500 }],
  ])("refuses a stored span with %s as not_retryable, writing nothing", async (_label, span) => {
    const client = lockWorld({ newest: { kind: "edit", edit: { kept: [span], origin: "take" } } });
    expect(await retryRender(ASSET, retry({ capSeconds: 600 }))).toEqual({ ok: false, refused: "not_retryable" });
    expect(statementsOf(client)).toEqual([...GOES_AHEAD, "ROLLBACK"]);
    expect([ran(client, MOVE_ASSET), ran(client, INSERT_RENDER), ran(client, AUDIT)]).toEqual([false, false, false]);
  });

  // Only takeEdit's object is stored as a first version's edit (upload-progress.ts), so anything else is a fault.
  it.each<readonly [string, Row, string]>([
    ["a kind that is neither", { kind: "copy", edit: null }, "kind"],
    ["a version's edit, kept parts and the editor's state", { kind: "edit", edit: { kept: [SPAN], editor: { version: 1 } } }, "edit"],
    ["an edit with no origin", { kind: "edit", edit: { kept: [SPAN] } }, "edit"],
    ["a take's edit of two spans", { kind: "edit", edit: { kept: [SPAN, { startMs: 800_000, endMs: 900_000 }], origin: "take" } }, "edit"],
    ["a take's edit whose span ends before it starts", { kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 3000 }], origin: "take" } }, "edit"],
    ["no edit at all", { kind: "edit", edit: null }, "edit"],
  ])("throws, rolling back, on %s as the newest render", async (_label, newest, column) => {
    const client = lockWorld({ newest });
    expect(isRefusalOf(await rejectionOf(() => retryRender(ASSET, retry())), column)).toBe(true);
    expect([statementsOf(client).slice(-1), ran(client, MOVE_ASSET), ran(client, INSERT_RENDER)]).toEqual([["ROLLBACK"], false, false]);
  });

  // A failed asset always has its failed first version, so none is a state no write leaves; it retries as before.
  it("makes a transcode when the asset has no render left", async () => {
    const client = lockWorld({ newest: null });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY, kept: null });
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "transcode", null, "queued", Buffer.from(WRAPPED)]);
  });

  it("refuses at the quota before it reads the newest render", async () => {
    const client = lockWorld({ newest: TAKE, counts: { active: "0", today: "10", retry_ms: HOUR_MS } });
    expect(await retryRender(ASSET, retry())).toEqual({ ok: false, refused: "quota", retryAfterMs: HOUR_MS });
    expect(ran(client, NEWEST)).toBe(false);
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
    ["no cap", () => retryRender(ASSET, retry({ capSeconds: undefined })), "retry.capSeconds"],
    ["a cap of 0", () => retryRender(ASSET, retry({ capSeconds: 0 })), "retry.capSeconds"],
    ["a cap in fractions of a second", () => retryRender(ASSET, retry({ capSeconds: 1.5 })), "retry.capSeconds"],
    ["a cap as text", () => retryRender(ASSET, retry({ capSeconds: "1800" })), "retry.capSeconds"],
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
