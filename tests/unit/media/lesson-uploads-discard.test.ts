// discardPendingUpload, for DELETE /api/media/uploads/<assetId>/ (plan task 2.3; build 2.5a,
// pre-flight C21). One transaction unlinks the asset if it is a lesson's pending upload, moves it on
// as in step 5 and, only when that changed something, writes the delete row, so a repeated DELETE
// writes none and a row can't be lost after the commit. It refuses a lesson's live video, makes no
// AWS call, and says what changed and where the asset ended for the route's answer and its abort.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AssetStatus } from "@/lib/media/types";
import { discardPendingUpload } from "@/lib/server/media/lesson-uploads";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, CREATED, LESSON, OWNER, callWith, connectTo, fakeClient, firstIndex, poolConnect, ran, rejectionOf, resetPool,
  statementsOf, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const LOCK_LINKS = "SELECT lesson_id, asset_id, pending_asset_id FROM lesson_media WHERE asset_id = $1 OR pending_asset_id = $1 FOR UPDATE";
const LOCK_ASSET = "SELECT id, status, source, created_at, owner_user_id, upload_id, source_key, "
  + "(status IN ('awaiting_upload', 'uploading') AND created_at <= NOW() - INTERVAL '3 days') AS stale FROM media_assets WHERE id = $1 FOR UPDATE";
const CLEAR_PENDING = "UPDATE lesson_media SET pending_asset_id = NULL WHERE pending_asset_id = $1";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";
const FAILED_TO_DELETING = "UPDATE media_assets SET status = 'deleting', updated_at = NOW() WHERE id = $1 AND status = 'failed' RETURNING id";
const AUDIT = "INSERT INTO media_audit";

const ME = { userId: OWNER };
const assetRow = (status: AssetStatus, changes: Row = {}): Row => ({
  id: ASSET, status, source: "file", created_at: CREATED, owner_user_id: OWNER, upload_id: "upload-of-asset",
  source_key: `dev-name/assets/${ASSET}/source.mp4`, stale: false, ...changes,
});
const displaced = (status: AssetStatus) =>
  ({ assetId: ASSET, uploadId: "upload-of-asset", sourceKey: `dev-name/assets/${ASSET}/source.mp4`, status });
const pendingLink: Row = { lesson_id: LESSON, asset_id: null, pending_asset_id: ASSET };
const liveLink: Row = { lesson_id: LESSON, asset_id: ASSET, pending_asset_id: null };

type Moves = { readonly moved?: boolean };

/** A database where LOCK_LINKS finds the links and LOCK_ASSET the asset; each move updates a row unless told not to. */
function discardWorld(links: readonly Row[], assets: readonly Row[], { moved = true }: Moves = {}): FakeClient {
  return connectTo(fakeClient([
    [LOCK_LINKS, links],
    [LOCK_ASSET, (params) => assets.filter((asset) => asset.id === params[0])],
    [MOVE_ASSET, (params) => (moved ? [{ id: params[0] }] : [])],
    [FAILED_TO_DELETING, (params) => (moved ? [{ id: params[0] }] : [])],
  ]));
}

const auditRows = (client: FakeClient): readonly unknown[] => callWith(client, AUDIT).params;

describe("discardPendingUpload: what it changes", () => {
  it("clears the pending pointer, moves an open upload to deleting and writes one delete row, all before the commit", async () => {
    const client = discardWorld([pendingLink], [assetRow("uploading")]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("uploading"), changed: true, statusAfter: "deleting" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_LINKS, LOCK_ASSET, CLEAR_PENDING, MOVE_ASSET, expect.stringContaining(AUDIT), "COMMIT"]);
    expect(callWith(client, CLEAR_PENDING).params).toEqual([ASSET]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "deleting", ["awaiting_upload", "uploading"]]);
    expect(auditRows(client)).toEqual([[OWNER], ["delete"], [ASSET], [LESSON], [null]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("moves a failed upload to deleting through the failed-only filter, and records it", async () => {
    const client = discardWorld([pendingLink], [assetRow("failed")]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("failed"), changed: true, statusAfter: "deleting" });
    expect(statementsOf(client)).toContain(FAILED_TO_DELETING);
    expect(ran(client, MOVE_ASSET)).toBe(false);
    expect(auditRows(client)[1]).toEqual(["delete"]);
  });

  it.each<AssetStatus>(["uploaded", "processing"])("only unlinks a %s upload, which finishes unlinked, and records the unlinking", async (status) => {
    const client = discardWorld([pendingLink], [assetRow(status)]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced(status), changed: true, statusAfter: status });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_LINKS, LOCK_ASSET, CLEAR_PENDING, expect.stringContaining(AUDIT), "COMMIT"]);
    expect(auditRows(client)).toEqual([[OWNER], ["delete"], [ASSET], [LESSON], [null]]);
  });

  it("moves on an open upload no lesson holds any more, such as one a course save unlinked, recording no lesson", async () => {
    const client = discardWorld([], [assetRow("awaiting_upload")]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("awaiting_upload"), changed: true, statusAfter: "deleting" });
    expect(ran(client, CLEAR_PENDING)).toBe(false);
    expect(auditRows(client)).toEqual([[OWNER], ["delete"], [ASSET], [null], [null]]);
  });

  it("records the caller as the one who discarded it", async () => {
    const client = discardWorld([pendingLink], [assetRow("uploading")]);
    await discardPendingUpload({ userId: 61 }, ASSET);
    expect(auditRows(client)[0]).toEqual([61]);
  });
});

describe("discardPendingUpload: when nothing changes", () => {
  it("is safe to repeat: an asset already deleting and unlinked changes nothing and writes no second row", async () => {
    const client = discardWorld([], [assetRow("deleting")]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("deleting"), changed: false, statusAfter: "deleting" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_LINKS, LOCK_ASSET, "COMMIT"]);
  });

  it("leaves an unlinked ready asset as it is, with no row", async () => {
    const client = discardWorld([], [assetRow("ready")]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("ready"), changed: false, statusAfter: "ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_LINKS, LOCK_ASSET, "COMMIT"]);
  });

  it("says only what the update did: a move that found no row in its from-state counts as none", async () => {
    const unlinked = discardWorld([], [assetRow("uploading")], { moved: false });
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("uploading"), changed: false, statusAfter: "uploading" });
    expect(ran(unlinked, AUDIT)).toBe(false);
    const failed = discardWorld([pendingLink], [assetRow("failed")], { moved: false });
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: true, discarded: displaced("failed"), changed: true, statusAfter: "failed" });
    expect(ran(failed, AUDIT)).toBe(true);
  });

  it("refuses an asset that is any lesson's live video, and changes nothing", async () => {
    const client = discardWorld([liveLink], [assetRow("ready")]);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: false, refused: "live" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_LINKS, "ROLLBACK"]);
  });

  it("refuses an asset that doesn't exist, and writes nothing", async () => {
    const client = discardWorld([], []);
    expect(await discardPendingUpload(ME, ASSET)).toEqual({ ok: false, refused: "not_found" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_LINKS, LOCK_ASSET, "ROLLBACK"]);
  });
});

describe("discardPendingUpload: its transaction", () => {
  it("locks the lesson's row before the asset, and never a course", async () => {
    const client = discardWorld([pendingLink], [assetRow("uploading")]);
    await discardPendingUpload(ME, ASSET);
    expect(firstIndex(client, "lesson_media")).toBeLessThan(firstIndex(client, "media_assets"));
    expect(ran(client, "courses")).toBe(false);
  });

  it("rolls back, releases and rethrows when the delete row can't be written, so the unlinking is undone too", async () => {
    const client = connectTo(fakeClient([
      [LOCK_LINKS, [pendingLink]],
      [LOCK_ASSET, [assetRow("uploaded")]],
      [AUDIT, new Error("insert or update on table media_audit violates a check constraint")],
    ]));
    expect(await rejectionOf(() => discardPendingUpload(ME, ASSET))).toEqual(new Error("insert or update on table media_audit violates a check constraint"));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("refuses a damaged link row rather than guessing its lesson", async () => {
    const client = discardWorld([{ ...pendingLink, lesson_id: "lesson/1" }], [assetRow("uploading")]);
    expect(isRefusalOf(await rejectionOf(() => discardPendingUpload(ME, ASSET)), "lesson_id")).toBe(true);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });

  it("takes its connection from the pool it is given", async () => {
    const client = fakeClient();
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await discardPendingUpload(ME, ASSET, loose<TransactionPool>(pool))).toEqual({ ok: false, refused: "not_found" });
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each<readonly [string, unknown, unknown]>([
    ["who", null, ASSET],
    ["who", "7", ASSET],
    ["who.userId", { userId: 0 }, ASSET],
    ["who.userId", { userId: "7" }, ASSET],
    ["who.userId", {}, ASSET],
  ])("refuses a bad %s before it takes a connection", async (field, who, assetId) => {
    const call = () => discardPendingUpload(loose<{ userId: number }>(who), loose<string>(assetId));
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each(["x", ASSET.toUpperCase()])("refuses the asset id %p once who has passed, before it takes a connection", async (assetId) => {
    expect(isRefusalOf(await rejectionOf(() => discardPendingUpload(ME, assetId)), "assetId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => discardPendingUpload(loose<{ userId: number }>({}), assetId)), "who.userId")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});
