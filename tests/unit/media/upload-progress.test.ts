// The upload steps that hold the asset's lock (build 2.5b; plan task 2.5; pre-flight C28 and C32):
// the 3-day expiry move, the browser's part reports recorded with the first-part move, and the one
// transaction that takes a completed upload to processing with its queued render, writing the
// upload_complete row only in the step that completes it, and only while the lesson's link still
// names the upload. None makes an AWS call: the routes make those before BEGIN or after the COMMIT (P15).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { PartRecord } from "@/lib/media/parts";
import type { AssetStatus } from "@/lib/media/types";
import type { QueryClient } from "@/lib/server/media/authorization";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { beginProcessing, expireUpload, recordReports, type ProcessingStart } from "@/lib/server/media/upload-progress";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, LESSON, OWNER, RENDER, callWith, connectTo, fakeClient, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool,
  statementsOf, type FakeClient,
} from "./fixtures/repository";

beforeEach(resetPool);

const EXPIRE = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) "
  + "AND created_at <= NOW() - INTERVAL '3 days' RETURNING id";
const LOCK_STATUS = "SELECT status FROM media_assets WHERE id = $1 FOR UPDATE";
const LOCK_PENDING = "SELECT 1 FROM lesson_media lm JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug "
  + "WHERE lm.lesson_id = $1 AND lm.pending_asset_id = $2 FOR UPDATE OF lm";
const RECORD_PARTS = "INSERT INTO media_upload_parts";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";
const INSERT_RENDER = "INSERT INTO media_renders";
const AUDIT = "INSERT INTO media_audit";

const MIB = 1024 * 1024;
const REPORTS: readonly PartRecord[] = [{ partNumber: 1, etag: "etag-1", size: 16 * MIB }, { partNumber: 2, etag: "etag-2", size: 16 * MIB }];
const WRAPPED = new Uint8Array(45).fill(7);
const COMPLETED_BY = { userId: OWNER };
// kept is null for an uncut first version, which every start was until the recorder's trim (the TK design's T6).
const start = (changes: Partial<Record<keyof ProcessingStart, unknown>> = {}): ProcessingStart => loose<ProcessingStart>({
  assetId: ASSET, renderId: RENDER, contentKeyWrapped: WRAPPED, lessonId: LESSON, completedBy: COMPLETED_BY, kept: null, ...changes,
});
/** A take trimmed to 0:04-12:31, and the edit its first version stores: the span, marked as the take's own. */
const SPAN = { startMs: 4000, endMs: 751_000 };
const TAKE_EDIT = '{"kept":[{"startMs":4000,"endMs":751000}],"origin":"take"}';

type LockOptions = { readonly moved?: boolean; readonly pending?: boolean };

/**
 * A connection whose locks find the lesson's link to the asset unless told not to, then the asset
 * in the status (none for null), and whose moves update a row unless told not to.
 */
function lockWorld(status: AssetStatus | null, { moved = true, pending = true }: LockOptions = {}): FakeClient {
  return connectTo(fakeClient([
    [LOCK_PENDING, pending ? [{ "?column?": 1 }] : []],
    [LOCK_STATUS, status === null ? [] : [{ status }]],
    [MOVE_ASSET, (params) => (moved ? [{ id: params[0] }] : [])],
  ]));
}

const movesOf = (client: FakeClient): readonly (readonly unknown[])[] =>
  client.calls.filter((call) => call.sql === MOVE_ASSET).map((call) => call.params);

describe("expireUpload", () => {
  it("moves an open upload started 3 days ago or more to deleting, with the age worked out in SQL", async () => {
    const client = fakeClient([[EXPIRE, (params) => [{ id: params[0] }]]]);
    expect(await expireUpload(ASSET, loose<QueryClient>(client))).toBe(true);
    expect(client.calls).toEqual([{ sql: EXPIRE, params: [ASSET, "deleting", ["awaiting_upload", "uploading"]] }]);
  });

  it("returns false for a younger upload, or one that is no longer open", async () => {
    expect(await expireUpload(ASSET, loose<QueryClient>(fakeClient()))).toBe(false);
  });

  it("uses the shared pool's query when given no client", async () => {
    const pool = poolAnswers([[EXPIRE, [{ id: ASSET }]]]);
    expect(await expireUpload(ASSET)).toBe(true);
    expect([pool.query.mock.calls.length, poolConnect.mock.calls.length]).toEqual([1, 0]);
  });

  it("refuses a bad asset id and a bad client before any statement", async () => {
    expect(isRefusalOf(await rejectionOf(() => expireUpload("x", loose<QueryClient>(fakeClient()))), "assetId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => expireUpload(ASSET, loose<QueryClient>({}))), "client")).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("recordReports", () => {
  it("records the reports and moves a fresh upload to uploading under the asset's lock, in one transaction", async () => {
    const client = lockWorld("awaiting_upload");
    expect(await recordReports(ASSET, REPORTS)).toEqual({ ok: true, status: "uploading" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_STATUS, expect.stringContaining(RECORD_PARTS), MOVE_ASSET, "COMMIT"]);
    expect(callWith(client, LOCK_STATUS).params).toEqual([ASSET]);
    expect(callWith(client, RECORD_PARTS).params).toEqual([ASSET, [1, 2], ["etag-1", "etag-2"], [16 * MIB, 16 * MIB]]);
    expect(movesOf(client)).toEqual([[ASSET, "uploading", ["awaiting_upload"]]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("records the reports of an upload already uploading, which stays where it is", async () => {
    const client = lockWorld("uploading");
    expect(await recordReports(ASSET, REPORTS)).toEqual({ ok: true, status: "uploading" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_STATUS, expect.stringContaining(RECORD_PARTS), "COMMIT"]);
  });

  it("moves nothing and records nothing when a fresh upload reports no parts", async () => {
    const client = lockWorld("awaiting_upload");
    expect(await recordReports(ASSET, [])).toEqual({ ok: true, status: "awaiting_upload" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_STATUS, "COMMIT"]);
  });

  it.each<AssetStatus>(["uploaded", "processing", "deleting", "rejected", "failed"])(
    "refuses an upload that is %s, rolling back with nothing recorded",
    async (status) => {
      const client = lockWorld(status);
      expect(await recordReports(ASSET, REPORTS)).toEqual({ ok: false, status });
      expect(statementsOf(client)).toEqual(["BEGIN", LOCK_STATUS, "ROLLBACK"]);
    },
  );

  it("refuses an asset the lock can't find", async () => {
    lockWorld(null);
    expect(await recordReports(ASSET, REPORTS)).toEqual({ ok: false, status: null });
  });

  it("throws, rolling back, when the locked upload doesn't move", async () => {
    const client = lockWorld("awaiting_upload", { moved: false });
    expect(await rejectionOf(() => recordReports(ASSET, REPORTS))).toEqual(new Error("the locked upload did not move to uploading"));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("throws, rolling back, for a damaged status row and a damaged report", async () => {
    const damaged = connectTo(fakeClient([[LOCK_STATUS, [{ status: "lost" }]]]));
    expect(isRefusalOf(await rejectionOf(() => recordReports(ASSET, REPORTS)), "status")).toBe(true);
    expect(statementsOf(damaged)).toEqual(["BEGIN", LOCK_STATUS, "ROLLBACK"]);
    const client = lockWorld("uploading");
    const bad = loose<readonly PartRecord[]>([{ partNumber: 0, etag: "etag-1", size: 1 }]);
    expect(isRefusalOf(await rejectionOf(() => recordReports(ASSET, bad)), "parts[0].partNumber")).toBe(true);
    expect(ran(client, RECORD_PARTS)).toBe(false);
  });

  it("refuses a bad asset id, reports that are no list and a bad pool before it connects", async () => {
    expect(isRefusalOf(await rejectionOf(() => recordReports("x", REPORTS)), "assetId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => recordReports(ASSET, loose<readonly PartRecord[]>({}))), "reports")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => recordReports(ASSET, REPORTS, loose<TransactionPool>({}))), "pool")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("takes its connection from a pool it is given", async () => {
    const client = fakeClient([[LOCK_STATUS, [{ status: "uploading" }]]]);
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await recordReports(ASSET, [], loose<TransactionPool>(pool))).toEqual({ ok: true, status: "uploading" });
    expect(poolConnect).not.toHaveBeenCalled();
  });
});

describe("beginProcessing", () => {
  it("completes an uploading upload in one transaction: uploaded, its upload_complete row, processing and the queued render", async () => {
    const client = lockWorld("uploading");
    expect(await beginProcessing(start())).toEqual({ ok: true });
    expect(statementsOf(client)).toEqual([
      "BEGIN", LOCK_PENDING, LOCK_STATUS, MOVE_ASSET, expect.stringContaining(AUDIT), MOVE_ASSET, expect.stringContaining(INSERT_RENDER),
      "COMMIT",
    ]);
    expect(callWith(client, LOCK_PENDING).params).toEqual([LESSON, ASSET]);
    expect(movesOf(client)).toEqual([[ASSET, "uploaded", ["uploading"]], [ASSET, "processing", ["uploaded"]]]);
    expect(callWith(client, AUDIT).params).toEqual([[OWNER], ["upload_complete"], [ASSET], [LESSON], [null]]);
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "transcode", null, "queued", Buffer.from(WRAPPED)]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("resumes an uploaded upload with no render: processing and the queued render, and no second upload_complete row", async () => {
    const client = lockWorld("uploaded");
    expect(await beginProcessing(start({ completedBy: null }))).toEqual({ ok: true });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_PENDING, LOCK_STATUS, MOVE_ASSET, expect.stringContaining(INSERT_RENDER), "COMMIT"]);
    expect(movesOf(client)).toEqual([[ASSET, "processing", ["uploaded"]]]);
    expect(ran(client, AUDIT)).toBe(false);
  });

  // The TK design's T6 and D3: a trimmed take's first version is an edit render of its one kept span, marked as the
  // take's own, so the copy rule ("the oldest complete transcode") never takes it for the full-length copy.
  it.each<readonly [string, unknown, AssetStatus]>([
    ["a completed upload", COMPLETED_BY, "uploading"],
    ["a resumed upload", null, "uploaded"],
  ])("makes %s's first version from a trimmed take an edit render of its span, marked as the take's", async (_label, completedBy, status) => {
    const client = lockWorld(status);
    expect(await beginProcessing(start({ completedBy, kept: SPAN }))).toEqual({ ok: true });
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "edit", TAKE_EDIT, "queued", Buffer.from(WRAPPED)]);
    expect(statementsOf(client).slice(-2)).toEqual([expect.stringContaining(INSERT_RENDER), "COMMIT"]);
  });

  it("makes an uncut first version, kept null, a transcode with no edit, as before", async () => {
    const client = lockWorld("uploaded");
    expect(await beginProcessing(start({ completedBy: null, kept: null }))).toEqual({ ok: true });
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "transcode", null, "queued", Buffer.from(WRAPPED)]);
  });

  it.each<readonly [string, string, AssetStatus | null, unknown]>([
    ["a completed upload", "it deleting", "deleting", COMPLETED_BY],
    ["a completed upload", "it rejected", "rejected", COMPLETED_BY],
    ["a completed upload", "it processing", "processing", COMPLETED_BY],
    ["a completed upload", "it uploaded", "uploaded", COMPLETED_BY],
    ["a completed upload", "no asset row", null, COMPLETED_BY],
    ["a resumed upload", "it uploading", "uploading", null],
    ["a resumed upload", "it processing", "processing", null],
  ])("rolls back %s when the lock finds %s, writing nothing", async (_label, _found, status, completedBy) => {
    const client = lockWorld(status);
    expect(await beginProcessing(start({ completedBy }))).toEqual({ ok: false, status });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_PENDING, LOCK_STATUS, "ROLLBACK"]);
  });

  // A replace or a DELETE that unlinked the upload after the route's gate read the link, or a course
  // save that took its lesson away (C34): no render and no job for an upload no lesson waits for.
  it.each<readonly [string, unknown, AssetStatus]>([
    ["a completed upload", COMPLETED_BY, "uploading"],
    ["a resumed upload", null, "uploaded"],
  ])("rolls back %s, writing nothing, when its lesson no longer waits for it", async (_label, completedBy, status) => {
    const client = lockWorld(status, { pending: false });
    expect(await beginProcessing(start({ completedBy }))).toEqual({ ok: false, refused: "not_pending" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_PENDING, LOCK_STATUS, "ROLLBACK"]);
  });

  it("answers the status the lock found when the asset has also moved on, as a DELETE that won the race leaves it (C31)", async () => {
    const client = lockWorld("deleting", { pending: false });
    expect(await beginProcessing(start())).toEqual({ ok: false, status: "deleting" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_PENDING, LOCK_STATUS, "ROLLBACK"]);
  });

  it("throws, rolling back, when a move under the lock finds no row", async () => {
    const client = lockWorld("uploading", { moved: false });
    expect(await rejectionOf(() => beginProcessing(start()))).toEqual(new Error("the locked upload did not move to uploaded"));
    expect([statementsOf(client).slice(-1), ran(client, INSERT_RENDER)]).toEqual([["ROLLBACK"], false]);
    const resumed = lockWorld("uploaded", { moved: false });
    expect(await rejectionOf(() => beginProcessing(start({ completedBy: null })))).toEqual(new Error("the locked upload did not move to processing"));
    expect(ran(resumed, INSERT_RENDER)).toBe(false);
  });

  it.each<readonly [string, unknown, string]>([
    ["no object", null, "start"],
    ["a bad asset id", { assetId: "x" }, "start.assetId"],
    ["a bad render id", { renderId: "x" }, "start.renderId"],
    ["a plain key", { contentKeyWrapped: new Uint8Array(16) }, "start.contentKeyWrapped"],
    ["a key as text", { contentKeyWrapped: "wrapped" }, "start.contentKeyWrapped"],
    ["a bad lesson id", { lessonId: "no" }, "start.lessonId"],
    ["a missing lesson id", { lessonId: undefined }, "start.lessonId"],
    ["a completer that is no object", { completedBy: 7 }, "start.completedBy"],
    ["a completer with a bad user id", { completedBy: { userId: 0 } }, "start.completedBy.userId"],
    // The route sends only a span takeKeptSpan gave it, or null, so anything else is a bug.
    ["no kept at all", { kept: undefined }, "start.kept"],
    ["kept as a list of spans", { kept: [SPAN] }, "start.kept"],
    ["a kept span whose end comes before its start", { kept: { startMs: 4000, endMs: 3000 } }, "start.kept"],
    ["a kept span with another key", { kept: { ...SPAN, origin: "take" } }, "start.kept"],
  ])("refuses %s before it connects", async (_label, changes, field) => {
    const input = changes === null ? loose<ProcessingStart>(null) : start(changes as Partial<Record<keyof ProcessingStart, unknown>>);
    expect(isRefusalOf(await rejectionOf(() => beginProcessing(input)), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("refuses a bad pool before it connects", async () => {
    expect(isRefusalOf(await rejectionOf(() => beginProcessing(start(), loose<TransactionPool>({}))), "pool")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => beginProcessing(start(), loose<TransactionPool>(null))), "pool")).toBe(true);
  });
});
