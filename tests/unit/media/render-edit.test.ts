// The edit render of a lesson's live video, in the database (E1, decisions 5, 6 and 8): one
// transaction that locks the lesson's media row, then the asset, counts the asset's renders, reads
// the first version's length, and only then makes a queued kind 'edit' render that stores the kept
// spans, with its render row. The asset never moves: it stays ready on its current render. An asset
// no lesson has, a pending upload, a running render, an asset that isn't ready on a current render,
// an 11th render in 24 hours and an end past the first version are each refused with nothing
// written. None makes an AWS call: the route sends CreateJob after the COMMIT (P15).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AssetStatus } from "@/lib/media/types";
import { editRender, type RenderEdit } from "@/lib/server/media/render-edit";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, callWith, connectTo, fakeClient, poolConnect, ran, rejectionOf, resetPool, statementsOf,
  type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const LESSON_READ = "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm "
  + "JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug "
  + "WHERE lm.asset_id = $1 OR lm.pending_asset_id = $1 ORDER BY live DESC, lm.lesson_id LIMIT 1";
const LESSON_LOCK = `${LESSON_READ} FOR UPDATE OF lm`;
// Not render-retry.test.ts' lock: the edit reads the current render too.
const ASSET_LOCK = "SELECT status, source_key, current_render_id FROM media_assets WHERE id = $1 FOR UPDATE";
const LAST_DAY = "created_at > NOW() - INTERVAL '24 hours'";
const COUNTS = "SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS active, "
  + `COUNT(*) FILTER (WHERE ${LAST_DAY}) AS today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${LAST_DAY}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms `
  + "FROM media_renders WHERE asset_id = $1";
const FIRST_LENGTH = "SELECT duration_ms FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete' "
  + "ORDER BY created_at, id LIMIT 1";
const INSERT_RENDER = "INSERT INTO media_renders";
const AUDIT = "INSERT INTO media_audit";
const MOVE_ASSET = "UPDATE media_assets";

const SOURCE_KEY = `dev-test/assets/${ASSET}/source.mp4`;
const WRAPPED = new Uint8Array(45).fill(7);
const HOUR_MS = 3_600_000;
const FIRST_LENGTH_MS = 600_000;
const LIVE_ROW: Row = { lesson_id: LESSON, live: true };
const READY: Row = { status: "ready", source_key: SOURCE_KEY, current_render_id: OTHER_RENDER };
const ONE_TODAY: Row = { active: "0", today: "1", retry_ms: 23 * HOUR_MS };
const KEPT = [{ startMs: 0, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
const endingAt = (endMs: number) => [{ startMs: 0, endMs }];

const edit = (changes: Partial<Record<keyof RenderEdit, unknown>> = {}): RenderEdit =>
  loose<RenderEdit>({ renderId: RENDER, contentKeyWrapped: WRAPPED, userId: OWNER, kept: KEPT, ...changes });

type Found = {
  /** The lesson row the lock finds; null for none. */
  readonly lesson?: Row | null;
  /** The asset's row under its lock; null for none. */
  readonly asset?: Row | null;
  readonly counts?: Row;
  /** The rows the first version's length reads: its oldest complete transcode, or none. */
  readonly first?: readonly Row[];
};

/** A connection whose locks find the lesson row and the asset, whose count finds the renders given, and whose read finds the first version's length. */
function lockWorld({ lesson = LIVE_ROW, asset = READY, counts = ONE_TODAY, first = [{ duration_ms: FIRST_LENGTH_MS }] }: Found = {}): FakeClient {
  return connectTo(fakeClient([
    [LESSON_LOCK, lesson === null ? [] : [lesson]],
    [ASSET_LOCK, asset === null ? [] : [asset]],
    [COUNTS, [counts]],
    [FIRST_LENGTH, first],
  ]));
}

const IN_ORDER = ["BEGIN", LESSON_LOCK, ASSET_LOCK, COUNTS];

describe("editRender: an edit that goes ahead", () => {
  it("locks the lesson's row, then the asset, counts its renders, reads the first version's length, then makes a queued edit render and its render row", async () => {
    const client = lockWorld();
    expect(await editRender(ASSET, edit())).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
    expect(statementsOf(client)).toEqual([
      ...IN_ORDER, FIRST_LENGTH, expect.stringContaining(INSERT_RENDER), expect.stringContaining(AUDIT), "COMMIT",
    ]);
    expect([LESSON_LOCK, ASSET_LOCK, COUNTS, FIRST_LENGTH].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET], [ASSET], [ASSET]]);
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "edit", JSON.stringify({ kept: KEPT }), "queued", Buffer.from(WRAPPED)]);
    expect(callWith(client, AUDIT).params).toEqual([[OWNER], ["render"], [ASSET], [LESSON], [null]]);
    // The asset stays ready on its current render while the edit renders.
    expect(ran(client, MOVE_ASSET)).toBe(false);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each<readonly [string, Found, readonly { readonly startMs: number; readonly endMs: number }[]]>([
    ["a last end 1 s past the first version's length", {}, endingAt(FIRST_LENGTH_MS + 1_000)],
    ["any end when GetJob gave the first version no length", { first: [{ duration_ms: null }] }, endingAt(1_800_000)],
    ["any end when no complete transcode is found", { first: [] }, endingAt(1_800_000)],
    ["the 10th render of the last 24 hours", { counts: { active: "0", today: "9", retry_ms: HOUR_MS } }, KEPT],
  ])("allows %s", async (_label, found, kept) => {
    const client = lockWorld(found);
    expect(await editRender(ASSET, edit({ kept }))).toMatchObject({ ok: true });
    expect(ran(client, INSERT_RENDER)).toBe(true);
  });
});

describe("editRender: refusals, in order, each rolled back with nothing written", () => {
  const PENDING_ROW: Row = { lesson_id: LESSON, live: false };
  const RUNNING: Row = { active: "1", today: "2", retry_ms: HOUR_MS };
  const FULL: Row = { active: "0", today: "10", retry_ms: 5 * HOUR_MS };

  it.each<readonly [string, Found, unknown, string, readonly string[]]>([
    ["no lesson row: no lesson of its course has the asset (C34)", { lesson: null }, KEPT, "not_pending", ["BEGIN", LESSON_LOCK]],
    ["a pending upload, before the asset's lock", { lesson: PENDING_ROW, counts: RUNNING }, KEPT, "not_live", ["BEGIN", LESSON_LOCK]],
    ["a render still queued or submitted", { counts: RUNNING }, KEPT, "render_in_progress", IN_ORDER],
    ["a running render on an asset that isn't ready", { asset: { ...READY, status: "processing" }, counts: RUNNING }, KEPT, "render_in_progress", IN_ORDER],
    ["an asset that isn't ready, before the quota", { asset: { ...READY, status: "quarantined" }, counts: FULL }, KEPT, "not_ready", IN_ORDER],
    ["a ready asset with no current render", { asset: { ...READY, current_render_id: null } }, KEPT, "not_ready", IN_ORDER],
    ["an end 1,001 ms past the first version's length", {}, endingAt(FIRST_LENGTH_MS + 1_001), "past_end", [...IN_ORDER, FIRST_LENGTH]],
    // The last span's end is the one held to the length, not the first's.
    [
      "a last end 1,001 ms past it, after an earlier span", {}, [{ startMs: 0, endMs: 1_000 }, { startMs: 2_000, endMs: FIRST_LENGTH_MS + 1_001 }],
      "past_end", [...IN_ORDER, FIRST_LENGTH],
    ],
  ])("refuses %s", async (_label, found, kept, refused, statements) => {
    const client = lockWorld(found);
    expect(await editRender(ASSET, edit({ kept }))).toEqual({ ok: false, refused });
    expect(statementsOf(client)).toEqual([...statements, "ROLLBACK"]);
    expect([ran(client, INSERT_RENDER), ran(client, AUDIT), ran(client, MOVE_ASSET)]).toEqual([false, false, false]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each<AssetStatus>(["awaiting_upload", "uploading", "uploaded", "processing", "failed", "rejected", "quarantined", "deleting", "deleted"])(
    "refuses an asset that is %s, which isn't ready, as not_ready",
    async (status) => {
      const client = lockWorld({ asset: { ...READY, status } });
      expect(await editRender(ASSET, edit())).toEqual({ ok: false, refused: "not_ready" });
      expect(statementsOf(client)).toEqual([...IN_ORDER, "ROLLBACK"]);
    },
  );

  it.each(["10", "11", 12])("refuses an edit after %p renders in 24 hours, with the wait the database worked out, before the length", async (today) => {
    const client = lockWorld({ counts: { active: "0", today, retry_ms: 5 * HOUR_MS } });
    expect(await editRender(ASSET, edit({ kept: endingAt(FIRST_LENGTH_MS + 1_001) }))).toEqual({ ok: false, refused: "quota", retryAfterMs: 5 * HOUR_MS });
    expect(statementsOf(client)).toEqual([...IN_ORDER, "ROLLBACK"]);
  });
});

describe("editRender: faults", () => {
  it("throws, rolling back, when the asset's lock finds no row under its lesson's lock", async () => {
    const client = lockWorld({ asset: null });
    expect(await rejectionOf(() => editRender(ASSET, edit()))).toEqual(new Error("the live asset is missing under its lesson's lock"));
    expect([statementsOf(client), client.release.mock.calls.length]).toEqual([["BEGIN", LESSON_LOCK, ASSET_LOCK, "ROLLBACK"], 1]);
  });

  it("throws the database's error, rolling back, should a second active render ever break media_renders_one_active_idx", async () => {
    const duplicate = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
    const client = connectTo(fakeClient([
      [LESSON_LOCK, [LIVE_ROW]], [ASSET_LOCK, [READY]], [COUNTS, [ONE_TODAY]], [FIRST_LENGTH, [{ duration_ms: FIRST_LENGTH_MS }]],
      [INSERT_RENDER, duplicate],
    ]));
    expect(await rejectionOf(() => editRender(ASSET, edit()))).toBe(duplicate);
    expect([statementsOf(client).slice(-1), ran(client, AUDIT)]).toEqual([["ROLLBACK"], false]);
  });

  it.each<readonly [string, Found, string]>([
    ["a lesson id that isn't one", { lesson: { lesson_id: "no", live: true } }, "lesson_id"],
    ["a live flag that isn't true or false", { lesson: { lesson_id: LESSON, live: "true" } }, "live"],
    ["an unknown status", { asset: { ...READY, status: "gone" } }, "status"],
    ["a source key that isn't text", { asset: { ...READY, source_key: null } }, "source_key"],
    ["a current render id that isn't one", { asset: { ...READY, current_render_id: "x" } }, "current_render_id"],
    ["a running count that isn't a whole number", { counts: { ...ONE_TODAY, active: "x" } }, "active"],
    ["no wait at the quota", { counts: { active: "0", today: "10", retry_ms: null } }, "retry_ms"],
    ["a length that isn't a whole number", { first: [{ duration_ms: -1 }] }, "duration_ms"],
  ])("throws, rolling back, on %s from the database", async (_label, found, column) => {
    const client = lockWorld(found);
    expect(isRefusalOf(await rejectionOf(() => editRender(ASSET, edit())), column)).toBe(true);
    expect([statementsOf(client).slice(-1), ran(client, INSERT_RENDER)]).toEqual([["ROLLBACK"], false]);
  });
});

describe("editRender: its inputs", () => {
  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => editRender("x", edit()), "assetId"],
    ["no edit", () => editRender(ASSET, loose<RenderEdit>(null)), "edit"],
    ["a bad render id", () => editRender(ASSET, edit({ renderId: "x" })), "edit.renderId"],
    ["a plain key", () => editRender(ASSET, edit({ contentKeyWrapped: new Uint8Array(16) })), "edit.contentKeyWrapped"],
    ["a key as text", () => editRender(ASSET, edit({ contentKeyWrapped: "wrapped" })), "edit.contentKeyWrapped"],
    ["a user id of 0", () => editRender(ASSET, edit({ userId: 0 })), "edit.userId"],
    ["a user id as text", () => editRender(ASSET, edit({ userId: "7" })), "edit.userId"],
    ["no kept spans", () => editRender(ASSET, edit({ kept: [] })), "edit.kept"],
    ["a span under 200 ms", () => editRender(ASSET, edit({ kept: [{ startMs: 0, endMs: 199 }] })), "edit.kept"],
    ["touching spans, which normalizing merges", () => editRender(ASSET, edit({ kept: [{ startMs: 0, endMs: 1_000 }, { startMs: 1_000, endMs: 2_000 }] })), "edit.kept"],
    ["a pool without connect", () => editRender(ASSET, edit(), loose<TransactionPool>({})), "pool"],
    ["no pool", () => editRender(ASSET, edit(), loose<TransactionPool>(null)), "pool"],
  ])("refuses %s before it connects", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("uses the pool it is given", async () => {
    const client = fakeClient([[LESSON_LOCK, []]]);
    const pool = { connect: jest.fn(async () => client) };
    expect(await editRender(ASSET, edit(), loose<TransactionPool>(pool))).toEqual({ ok: false, refused: "not_pending" });
    expect([pool.connect.mock.calls.length, poolConnect.mock.calls.length, client.release.mock.calls.length]).toEqual([1, 0, 1]);
  });
});
