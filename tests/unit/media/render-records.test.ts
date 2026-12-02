// A render's records for the job helper (build 2.5b; plan task 2.5; pre-flight C27 and C30): the
// asset's newest render, with whether a CreateJob may still be sent again under MediaConvert's
// 1-minute ClientRequestToken window, and the one transaction that fails a render and its asset
// together, so a render can't end in error while its asset stays processing.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { QueryClient } from "@/lib/server/media/authorization";
import { failRender, latestRender, type FailedRender } from "@/lib/server/media/render-records";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, RENDER, callWith, connectTo, fakeClient, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf,
  type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

// 38 seconds to start a resend, plus render-jobs.ts's 12-second bound on CreateJob, leaves 10 of
// MediaConvert's 60 for the clocks and the request's travel.
const LATEST = "SELECT id, status, job_id, content_key_wrapped, "
  + "(status = 'queued' AND job_id IS NULL AND created_at > NOW() - INTERVAL '38 seconds') AS resendable "
  + "FROM media_renders WHERE asset_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1";
const LOCK = "SELECT a.id FROM media_assets a JOIN media_renders r ON r.asset_id = a.id WHERE a.id = $1 AND r.id = $2 FOR UPDATE OF a";
const MOVE_RENDER = "UPDATE media_renders SET status = $2, error_code = $3, error_message = $4 "
  + "WHERE id = $1 AND status = ANY($5::text[]) RETURNING id";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";

const JOB_ID = "1671476818694-phptj0";
const WRAPPED = Buffer.alloc(45, 9);
const CREATE_JOB_FAILED = "The video couldn't be sent for processing. Try again.";
const renderRow = (changes: Row = {}): Row => ({
  id: RENDER, status: "queued", job_id: null, content_key_wrapped: WRAPPED, resendable: true, ...changes,
});
const failure = (changes: Partial<Record<keyof FailedRender, unknown>> = {}): FailedRender => loose<FailedRender>({
  assetId: ASSET, renderId: RENDER, event: "create_job_refused_or_no_id", errorCode: "create_job_failed",
  assetTrigger: "job_error_or_canceled", ...changes,
});

describe("latestRender", () => {
  it("reads the asset's newest render, with whether a CreateJob may be sent again", async () => {
    const client = fakeClient([[LATEST, [renderRow()]]]);
    const found = await latestRender(ASSET, loose<QueryClient>(client));
    expect(found).toEqual({ renderId: RENDER, status: "queued", jobId: null, contentKeyWrapped: WRAPPED, resendable: true });
    expect(client.calls).toEqual([{ sql: LATEST, params: [ASSET] }]);
  });

  it("hands back its own copy of the wrapped key", async () => {
    const stored = Buffer.from(WRAPPED);
    const found = await latestRender(ASSET, loose<QueryClient>(fakeClient([[LATEST, [renderRow({ content_key_wrapped: stored })]]])));
    stored.fill(0);
    expect(found?.contentKeyWrapped).toEqual(WRAPPED);
  });

  it("reads a submitted render's job id", async () => {
    const client = fakeClient([[LATEST, [renderRow({ status: "submitted", job_id: JOB_ID, resendable: false })]]]);
    const found = await latestRender(ASSET, loose<QueryClient>(client));
    expect(found).toEqual(expect.objectContaining({ status: "submitted", jobId: JOB_ID, resendable: false }));
  });

  it("returns null when the asset has no render", async () => {
    expect(await latestRender(ASSET, loose<QueryClient>(fakeClient()))).toBeNull();
  });

  it("uses the shared pool's query when given no client", async () => {
    const pool = poolAnswers([[LATEST, [renderRow()]]]);
    expect((await latestRender(ASSET))?.renderId).toBe(RENDER);
    expect([pool.query.mock.calls.length, poolConnect.mock.calls.length]).toEqual([1, 0]);
  });

  it("refuses a bad asset id and a bad client before any statement", async () => {
    expect(isRefusalOf(await rejectionOf(() => latestRender("x", loose<QueryClient>(fakeClient()))), "assetId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => latestRender(ASSET, loose<QueryClient>(null))), "client")).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Row]>([
    ["id", { id: "x" }],
    ["status", { status: "lost" }],
    ["job_id", { job_id: "no spaces allowed" }],
    ["content_key_wrapped", { content_key_wrapped: Buffer.alloc(16) }],
    ["content_key_wrapped", { content_key_wrapped: "wrapped" }],
    ["resendable", { resendable: "yes" }],
  ])("refuses a row with a damaged %s", async (column, changes) => {
    const client = fakeClient([[LATEST, [renderRow(changes)]]]);
    expect(isRefusalOf(await rejectionOf(() => latestRender(ASSET, loose<QueryClient>(client))), column)).toBe(true);
  });
});

/** A connection whose lock finds the render on the asset unless told not to, and whose moves update a row unless told not to. */
function failWorld({ found = true, render = true, asset = true } = {}): FakeClient {
  return connectTo(fakeClient([
    [LOCK, found ? [{ id: ASSET }] : []],
    [MOVE_RENDER, (params) => (render ? [{ id: params[0] }] : [])],
    [MOVE_ASSET, (params) => (asset ? [{ id: params[0] }] : [])],
  ]));
}

describe("failRender", () => {
  it("fails the render and its asset in one transaction, under the asset's lock", async () => {
    const client = failWorld();
    expect(await failRender(failure())).toEqual({ ok: true, status: "error" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK, MOVE_RENDER, MOVE_ASSET, "COMMIT"]);
    expect(callWith(client, LOCK).params).toEqual([ASSET, RENDER]);
    expect(callWith(client, MOVE_RENDER).params).toEqual([RENDER, "error", "create_job_failed", CREATE_JOB_FAILED, ["queued"]]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "failed", ["processing"]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("rejects the asset instead when the trigger says its output ran over the cap", async () => {
    const client = failWorld();
    const result = await failRender(failure({ event: "job_error", errorCode: "job_error", assetTrigger: "duration_over_cap" }));
    expect(result).toEqual({ ok: true, status: "error" });
    expect(callWith(client, MOVE_RENDER).params.slice(0, 3)).toEqual([RENDER, "error", "job_error"]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "rejected", ["processing"]]);
  });

  it("keeps the render's failure when the asset has already moved on", async () => {
    const client = failWorld({ asset: false });
    expect(await failRender(failure())).toEqual({ ok: true, status: "error" });
    expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
  });

  it("rolls back, changing nothing, when the render has already moved on", async () => {
    const client = failWorld({ render: false });
    expect(await failRender(failure())).toEqual({ ok: false, reason: "lost_the_race" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK, MOVE_RENDER, "ROLLBACK"]);
  });

  it("rolls back, changing nothing, when the render isn't the asset's", async () => {
    const client = failWorld({ found: false });
    expect(await failRender(failure())).toEqual({ ok: false, reason: "lost_the_race" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK, "ROLLBACK"]);
    expect(ran(client, MOVE_RENDER)).toBe(false);
  });

  it("takes its connection from a pool it is given", async () => {
    const client = fakeClient([[LOCK, [{ id: ASSET }]], [MOVE_RENDER, [{ id: RENDER }]]]);
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await failRender(failure(), loose<TransactionPool>(pool))).toEqual({ ok: true, status: "error" });
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each<readonly [string, unknown, string]>([
    ["no object", null, "failure"],
    ["a bad asset id", { assetId: "x" }, "failure.assetId"],
    ["a bad render id", { renderId: "x" }, "failure.renderId"],
    ["a move that is no failure", { event: "create_job_returned_id" }, "failure.event"],
    ["an unknown error code", { errorCode: "toString" }, "failure.errorCode"],
    ["an asset move that is no failure", { assetTrigger: "aborted_or_stale" }, "failure.assetTrigger"],
  ])("refuses %s before it connects", async (_label, changes, field) => {
    const input = changes === null ? loose<FailedRender>(null) : failure(changes as Partial<Record<keyof FailedRender, unknown>>);
    expect(isRefusalOf(await rejectionOf(() => failRender(input)), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("refuses a bad pool before it connects", async () => {
    expect(isRefusalOf(await rejectionOf(() => failRender(failure(), loose<TransactionPool>(null))), "pool")).toBe(true);
  });
});
