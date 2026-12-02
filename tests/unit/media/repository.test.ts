// The media tables' rows (plan task 2.3): assets, their upload parts and their renders. Each state
// change is one conditional update (ARCHITECTURE.md 7.2), and no row back means another instance
// moved first, which the caller hears as "lost the race".
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import {
  ASSET_TRANSITIONS, INITIAL_ASSET_STATUS, INITIAL_RENDER_STATUS, RENDER_TRANSITIONS, type AssetTrigger, type JobEventKind,
} from "@/lib/media/state";
import type { QueryClient } from "@/lib/server/media/authorization";
import {
  RENDER_ERROR_MESSAGES, checkNewAsset, createAsset, getAsset, insertRender, listStoredParts, markRenderChecked,
  markRenderSubmitted, recordParts, transitionAsset, transitionRender, type NewAsset, type NewRender, type RenderErrorCode,
  type RenderFailure,
} from "@/lib/server/media/repository";
import { holdsAny, isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import {
  ASSET, CREATED, OWNER, RENDER, UNI, UPDATED, callWith, fakeClient, poolAnswers, poolConnect, poolQuery, rejectionOf,
  resetPool, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const asClient = (client: FakeClient | unknown): QueryClient => loose<QueryClient>(client);
const KEY = `dev-name/assets/${ASSET}/source.mp4`;
const UPLOAD_ID = "2~upload-id.ABC_123";
const SIZE = 104_857_600;
const newAsset: NewAsset = {
  assetId: ASSET, universityId: UNI, ownerUserId: OWNER, sourceKey: KEY, uploadId: UPLOAD_ID,
  container: "mp4", source: "file", fileName: "lecture.mp4", sizeBytes: SIZE,
};
const WRAPPED = new Uint8Array(45).fill(7);
const newRender: NewRender = { renderId: RENDER, assetId: ASSET, kind: "transcode", edit: null, contentKeyWrapped: WRAPPED };
const PARTS = [
  { partNumber: 1, etag: '"etag-one"', size: 16_777_216 },
  { partNumber: 2, etag: "etag-two", size: 1_024 },
] as const;
const assetRow = (changes: Row = {}): Row => ({
  id: ASSET, university_id: UNI, owner_user_id: OWNER, kind: "video", status: "uploading", source_key: KEY,
  container: "mp4", source: "file", file_name: "lecture.mp4", source_bytes: String(SIZE), duration_ms: null,
  upload_id: UPLOAD_ID, current_render_id: null, created_at: CREATED, updated_at: UPDATED, deleted_at: null, ...changes,
});

type Call = (client?: QueryClient) => Promise<unknown>;
const EVERY: readonly (readonly [string, Call])[] = [
  ["createAsset", (client) => createAsset(newAsset, client)],
  ["recordParts", (client) => recordParts(ASSET, PARTS, client)],
  ["listStoredParts", (client) => listStoredParts(ASSET, client)],
  ["transitionAsset", (client) => transitionAsset(ASSET, "first_part_reported", client)],
  ["insertRender", (client) => insertRender(newRender, client)],
  ["markRenderSubmitted", (client) => markRenderSubmitted(RENDER, "job-1", client)],
  ["markRenderChecked", (client) => markRenderChecked(RENDER, client)],
  ["getAsset", (client) => getAsset(ASSET, client)],
  ["transitionRender", (client) => transitionRender(RENDER, "job_error", { errorCode: "job_error" }, client)],
];

describe("every row function", () => {
  it.each(EVERY)("%s runs one statement on the client it is given, never on the pool", async (_name, call) => {
    const client = fakeClient();
    await call(asClient(client));
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each(EVERY)("%s uses the shared pool's query when given no client, and never takes a connection", async (_name, call) => {
    const pool = poolAnswers();
    await call(undefined);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each(EVERY)("%s refuses a client with no query function before any statement", async (_name, call) => {
    for (const bad of [null, {}, { query: "SELECT 1" }]) {
      expect(isRefusalOf(await rejectionOf(() => call(asClient(bad))), "client")).toBe(true);
    }
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("opens no transaction of its own", async () => {
    for (const [, call] of EVERY) {
      const client = fakeClient();
      await call(asClient(client));
      expect(client.calls.map(({ sql }) => sql)).not.toContain("BEGIN");
    }
  });
});

describe("createAsset", () => {
  const INSERT = "INSERT INTO media_assets (id, university_id, owner_user_id, kind, status, source_key, container, source, "
    + "file_name, source_bytes, upload_id) VALUES ($1, $2, $3, 'video', $4, $5, $6, $7, $8, $9, $10)";

  it("inserts a video awaiting its upload, with the declared size and the cleaned file name", async () => {
    const client = fakeClient();
    await createAsset({ ...newAsset, fileName: "C:\\Videos\\week\t1\u202E.mp4" }, asClient(client));
    expect(client.calls).toEqual([{ sql: INSERT, params: [ASSET, UNI, OWNER, "awaiting_upload", KEY, "mp4", "file", "week 1.mp4", SIZE, UPLOAD_ID] }]);
    expect(INITIAL_ASSET_STATUS).toBe("awaiting_upload");
  });

  it("takes a platform course's asset, with no university and no file name", async () => {
    const client = fakeClient();
    await createAsset({ ...newAsset, universityId: null, fileName: null, sourceKey: `assets/${ASSET}/source.webm`, container: "webm", source: "recording" }, asClient(client));
    expect(client.calls[0].params).toEqual([ASSET, null, OWNER, "awaiting_upload", `assets/${ASSET}/source.webm`, "webm", "recording", null, SIZE, UPLOAD_ID]);
  });

  const BAD: readonly (readonly [string, Partial<Record<keyof NewAsset, unknown>>])[] = [
    ["assetId", { assetId: "not-a-uuid" }],
    ["universityId", { universityId: 0 }],
    ["universityId", { universityId: "11" }],
    ["ownerUserId", { ownerUserId: null }],
    ["ownerUserId", { ownerUserId: -7 }],
    ["container", { container: "avi" }],
    ["source", { source: "camera" }],
    ["sourceKey", { sourceKey: `dev-name/assets/${ASSET}/source.webm` }],
    ["sourceKey", { sourceKey: "dev-name/assets/1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f/source.mp4" }],
    ["sourceKey", { sourceKey: `../assets/${ASSET}/source.mp4` }],
    ["sourceKey", { sourceKey: `Dev-Name/assets/${ASSET}/source.mp4` }],
    ["sourceKey", { sourceKey: 7 }],
    ["uploadId", { uploadId: "" }],
    ["uploadId", { uploadId: "has space" }],
    ["fileName", { fileName: 42 }],
    ["sizeBytes", { sizeBytes: 0 }],
    ["sizeBytes", { sizeBytes: 1.5 }],
  ];

  it.each(BAD)("refuses a bad %s before any statement", async (field, change) => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => createAsset(loose<NewAsset>({ ...newAsset, ...change }), asClient(client))), field)).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });

  it.each([null, "asset"])("refuses the asset %p", async (asset) => {
    expect(isRefusalOf(await rejectionOf(() => createAsset(loose<NewAsset>(asset), asClient(fakeClient()))), "asset")).toBe(true);
  });

  it("checkNewAsset runs the same checks without a client, so a caller can check before it connects", () => {
    expect(() => checkNewAsset(newAsset)).not.toThrow();
    expect(isRefusalOf(thrownBy(() => checkNewAsset({ ...newAsset, sizeBytes: 0 })), "sizeBytes")).toBe(true);
    expect(isRefusalOf(thrownBy(() => checkNewAsset(loose<NewAsset>({ ...newAsset, sourceKey: "elsewhere" }))), "sourceKey")).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("recordParts", () => {
  const UPSERT = "INSERT INTO media_upload_parts (asset_id, part_number, etag, size_bytes) "
    + "SELECT $1::uuid, p.part_number, p.etag, p.size_bytes FROM unnest($2::int[], $3::text[], $4::bigint[]) AS p (part_number, etag, size_bytes) "
    + "ON CONFLICT (asset_id, part_number) DO UPDATE SET etag = EXCLUDED.etag, size_bytes = EXCLUDED.size_bytes";

  it("upserts every reported part in one statement, with bare ETags", async () => {
    const client = fakeClient();
    await recordParts(ASSET, PARTS, asClient(client));
    expect(client.calls).toEqual([{ sql: UPSERT, params: [ASSET, [1, 2], ["etag-one", "etag-two"], [16_777_216, 1_024]] }]);
  });

  it("sends nothing for an empty report", async () => {
    const client = fakeClient();
    await recordParts(ASSET, [], asClient(client));
    expect(client.query).not.toHaveBeenCalled();
  });

  it("takes part 10000 and a last part of 0 bytes up to parts of 5 GiB", async () => {
    const client = fakeClient();
    await recordParts(ASSET, [{ partNumber: 10_000, etag: "e", size: 5 * 1024 ** 3 }, { partNumber: 9_999, etag: "f", size: 0 }], asClient(client));
    expect(client.calls[0].params).toEqual([ASSET, [10_000, 9_999], ["e", "f"], [5 * 1024 ** 3, 0]]);
  });

  const BAD: readonly (readonly [string, unknown])[] = [
    ["parts", null],
    ["parts", "1"],
    ["parts", Array.from({ length: 10_001 }, (_, i) => ({ partNumber: (i % 10_000) + 1, etag: "e", size: 1 }))],
    ["parts[0]", [null]],
    ["parts[0].partNumber", [{ partNumber: 0, etag: "e", size: 1 }]],
    ["parts[0].partNumber", [{ partNumber: 10_001, etag: "e", size: 1 }]],
    ["parts[0].partNumber", [{ partNumber: 1.5, etag: "e", size: 1 }]],
    ["parts[0].partNumber", [{ partNumber: "1", etag: "e", size: 1 }]],
    ["parts[0].etag", [{ partNumber: 1, etag: "", size: 1 }]],
    ["parts[0].etag", [{ partNumber: 1, etag: 'has"quote', size: 1 }]],
    ["parts[0].etag", [{ partNumber: 1, etag: null, size: 1 }]],
    ["parts[0].size", [{ partNumber: 1, etag: "e", size: -1 }]],
    ["parts[0].size", [{ partNumber: 1, etag: "e", size: 1.5 }]],
    ["parts[0].size", [{ partNumber: 1, etag: "e", size: 5 * 1024 ** 3 + 1 }]],
    ["parts[1].partNumber", [{ partNumber: 3, etag: "e", size: 1 }, { partNumber: 3, etag: "f", size: 2 }]],
  ];

  it.each(BAD)("refuses a bad %s before any statement", async (field, parts) => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => recordParts(ASSET, loose<typeof PARTS>(parts), asClient(client))), field)).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });

  it("refuses a bad asset id", async () => {
    expect(isRefusalOf(await rejectionOf(() => recordParts("x", PARTS, asClient(fakeClient()))), "assetId")).toBe(true);
  });
});

describe("listStoredParts", () => {
  it("reads the asset's parts in order, with pg's BIGINT sizes as numbers", async () => {
    const client = fakeClient([["FROM media_upload_parts", [
      { part_number: 1, etag: "etag-one", size_bytes: "16777216" },
      { part_number: 2, etag: "etag-two", size_bytes: "1024" },
    ]]]);
    const parts = await listStoredParts(ASSET, asClient(client));
    expect(parts).toEqual([{ partNumber: 1, etag: "etag-one", size: 16_777_216 }, { partNumber: 2, etag: "etag-two", size: 1_024 }]);
    expect(Object.isFrozen(parts)).toBe(true);
    expect(client.calls).toEqual([{ sql: "SELECT part_number, etag, size_bytes FROM media_upload_parts WHERE asset_id = $1 ORDER BY part_number", params: [ASSET] }]);
  });

  it.each<readonly [string, Row]>([
    ["part_number", { part_number: 0, etag: "e", size_bytes: "1" }],
    ["etag", { part_number: 1, etag: null, size_bytes: "1" }],
    ["size_bytes", { part_number: 1, etag: "e", size_bytes: "-1" }],
  ])("refuses a stored part with a bad %s", async (column, row) => {
    expect(isRefusalOf(await rejectionOf(() => listStoredParts(ASSET, asClient(fakeClient([["FROM media_upload_parts", [row]]])))), column)).toBe(true);
  });

  it("refuses a bad asset id before any statement", async () => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => listStoredParts("x", asClient(client))), "assetId")).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe("transitionAsset", () => {
  const MOVE = "UPDATE media_assets SET status = $2, updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[]) RETURNING id";
  const RENDER_COMPLETIONS: readonly AssetTrigger[] = ["first_render_complete", "edit_render_completes"];
  const MOVABLE = (Object.keys(ASSET_TRANSITIONS) as AssetTrigger[]).filter((trigger) => !RENDER_COMPLETIONS.includes(trigger));

  it.each(MOVABLE)("%s moves the asset with one conditional update from its edge's statuses", async (trigger) => {
    const client = fakeClient([["UPDATE media_assets", [{ id: ASSET }]]]);
    const edge = ASSET_TRANSITIONS[trigger];
    expect(await transitionAsset(ASSET, trigger, asClient(client))).toEqual({ ok: true, status: edge.to });
    expect(client.calls).toEqual([{ sql: MOVE, params: [ASSET, edge.to, [...edge.from]] }]);
  });

  it("reports lost the race when no row comes back, because another instance moved first", async () => {
    const client = fakeClient([["UPDATE media_assets", []]]);
    expect(await transitionAsset(ASSET, "aborted_or_stale", asClient(client))).toEqual({ ok: false, reason: "lost_the_race" });
  });

  it.each(RENDER_COMPLETIONS)("refuses %s, which completeRender makes with the render's other columns", async (trigger) => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => transitionAsset(ASSET, trigger, asClient(client))), "trigger")).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });

  it.each(["made_up", "constructor", "__proto__", 7, null])("refuses the trigger %p", async (trigger) => {
    expect(isRefusalOf(await rejectionOf(() => transitionAsset(ASSET, loose<AssetTrigger>(trigger), asClient(fakeClient()))), "trigger")).toBe(true);
  });

  it("refuses a bad asset id", async () => {
    expect(isRefusalOf(await rejectionOf(() => transitionAsset("x", "first_part_reported", asClient(fakeClient()))), "assetId")).toBe(true);
  });
});

describe("insertRender", () => {
  const INSERT = "INSERT INTO media_renders (id, asset_id, kind, edit, status, content_key_wrapped) VALUES ($1, $2, $3, $4::jsonb, $5, $6)";

  it("inserts a queued transcode with its wrapped content key as bytes", async () => {
    const client = fakeClient();
    await insertRender(newRender, asClient(client));
    const { sql, params } = callWith(client, "INSERT INTO media_renders");
    expect(sql).toBe(INSERT);
    expect(params.slice(0, 5)).toEqual([RENDER, ASSET, "transcode", null, "queued"]);
    expect(Buffer.isBuffer(params[5])).toBe(true);
    expect(Buffer.from(params[5] as Buffer).equals(Buffer.from(WRAPPED))).toBe(true);
    expect(INITIAL_RENDER_STATUS).toBe("queued");
  });

  it("stores an edit render's cut list as JSON", async () => {
    const client = fakeClient();
    const cuts = { cuts: [{ startMs: 0, endMs: 1_000 }] };
    await insertRender({ ...newRender, kind: "edit", edit: cuts }, asClient(client));
    expect(client.calls[0].params.slice(2, 4)).toEqual(["edit", JSON.stringify(cuts)]);
  });

  const BAD: readonly (readonly [string, Partial<Record<keyof NewRender, unknown>>])[] = [
    ["renderId", { renderId: "x" }],
    ["assetId", { assetId: "x" }],
    ["kind", { kind: "remux" }],
    ["edit", { edit: { cuts: [] } }],
    ["edit", { kind: "edit", edit: null }],
    ["edit", { kind: "edit", edit: "cut it" }],
    ["edit", { kind: "edit", edit: { note: "x".repeat(65_536) } }],
    ["contentKeyWrapped", { contentKeyWrapped: new Uint8Array(44) }],
    ["contentKeyWrapped", { contentKeyWrapped: "a".repeat(45) }],
    ["contentKeyWrapped", { contentKeyWrapped: null }],
  ];

  it.each(BAD)("refuses a bad %s before any statement", async (field, change) => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => insertRender(loose<NewRender>({ ...newRender, ...change }), asClient(client))), field)).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });

  it.each([null, 5])("refuses the render %p", async (render) => {
    expect(isRefusalOf(await rejectionOf(() => insertRender(loose<NewRender>(render), asClient(fakeClient()))), "render")).toBe(true);
  });
});

describe("markRenderSubmitted (K4d)", () => {
  const SUBMIT = "UPDATE media_renders SET status = 'submitted', job_id = $2 WHERE id = $1 AND status = 'queued' AND job_id IS NULL RETURNING id";

  it("adopts the job id only while the render is queued and has none, and returns the render id", async () => {
    const client = fakeClient([["UPDATE media_renders", [{ id: RENDER }]]]);
    expect(await markRenderSubmitted(RENDER, "1700000000000-abc123", asClient(client))).toBe(RENDER);
    expect(client.calls).toEqual([{ sql: SUBMIT, params: [RENDER, "1700000000000-abc123"] }]);
  });

  it("returns null when it loses: the render moved on or already holds a job id", async () => {
    expect(await markRenderSubmitted(RENDER, "job-1", asClient(fakeClient([["UPDATE media_renders", []]])))).toBeNull();
  });

  it("is the create_job_returned_id edge of the render state machine", () => {
    expect(RENDER_TRANSITIONS.create_job_returned_id).toEqual({ from: ["queued"], to: "submitted" });
  });

  it.each<readonly [string, string, unknown]>([["renderId", "x", "job-1"], ["jobId", RENDER, "job/1"], ["jobId", RENDER, ""]])(
    "refuses a bad %s before any statement",
    async (field, renderId, jobId) => {
      const client = fakeClient();
      expect(isRefusalOf(await rejectionOf(() => markRenderSubmitted(renderId, loose<string>(jobId), asClient(client))), field)).toBe(true);
      expect(client.query).not.toHaveBeenCalled();
    },
  );
});

describe("markRenderChecked", () => {
  const CLAIM = "UPDATE media_renders SET checked_at = NOW() WHERE id = $1 AND status IN ('queued', 'submitted') "
    + "AND (checked_at IS NULL OR checked_at <= NOW() - INTERVAL '15 seconds') RETURNING id";

  it("claims a queued or submitted render's check at most once in 15 seconds", async () => {
    const client = fakeClient([["UPDATE media_renders", [{ id: RENDER }]]]);
    expect(await markRenderChecked(RENDER, asClient(client))).toBe(true);
    expect(client.calls).toEqual([{ sql: CLAIM, params: [RENDER] }]);
  });

  it("returns false when another instance holds the claim", async () => {
    expect(await markRenderChecked(RENDER, asClient(fakeClient([["UPDATE media_renders", []]])))).toBe(false);
  });

  it("refuses a bad render id", async () => {
    expect(isRefusalOf(await rejectionOf(() => markRenderChecked("x", asClient(fakeClient()))), "renderId")).toBe(true);
  });
});

describe("getAsset", () => {
  const SELECT = "SELECT id, university_id, owner_user_id, kind, status, source_key, container, source, file_name, "
    + "source_bytes, duration_ms, upload_id, current_render_id, created_at, updated_at, deleted_at FROM media_assets WHERE id = $1";

  it("reads the asset with BIGINT sizes as numbers and times as ISO text", async () => {
    const client = fakeClient([["FROM media_assets", [assetRow({ duration_ms: 61_000, current_render_id: RENDER, deleted_at: UPDATED })]]]);
    const asset = await getAsset(ASSET, asClient(client));
    expect(asset).toEqual({
      id: ASSET, universityId: UNI, ownerUserId: OWNER, kind: "video", status: "uploading", sourceKey: KEY,
      container: "mp4", source: "file", fileName: "lecture.mp4", sourceBytes: SIZE, durationMs: 61_000,
      uploadId: UPLOAD_ID, currentRenderId: RENDER, createdAt: CREATED.toISOString(), updatedAt: UPDATED.toISOString(),
      deletedAt: UPDATED.toISOString(),
    });
    expect(Object.isFrozen(asset)).toBe(true);
    expect(client.calls).toEqual([{ sql: SELECT, params: [ASSET] }]);
  });

  it("reads empty columns as null", async () => {
    const row = assetRow({ university_id: null, owner_user_id: null, file_name: null, source_bytes: null, upload_id: null });
    const asset = await getAsset(ASSET, asClient(fakeClient([["FROM media_assets", [row]]])));
    expect(asset).toMatchObject({ universityId: null, ownerUserId: null, fileName: null, sourceBytes: null, uploadId: null, deletedAt: null });
  });

  it("returns null for an asset that doesn't exist", async () => {
    expect(await getAsset(ASSET, asClient(fakeClient()))).toBeNull();
  });

  it.each<readonly [string, unknown]>([
    ["id", "x"], ["university_id", "11"], ["owner_user_id", 0], ["kind", "image"], ["status", "made_up"],
    ["source_key", null], ["container", "avi"], ["source", "camera"], ["file_name", 5], ["source_bytes", "-1"],
    ["duration_ms", 1.5], ["upload_id", 5], ["current_render_id", "x"], ["created_at", "yesterday"],
    ["updated_at", null], ["deleted_at", "now"],
  ])("refuses a row with a bad %s", async (column, value) => {
    const client = fakeClient([["FROM media_assets", [assetRow({ [column]: value })]]]);
    expect(isRefusalOf(await rejectionOf(() => getAsset(ASSET, asClient(client))), column)).toBe(true);
  });

  it("refuses a bad asset id before any statement", async () => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => getAsset(ASSET.toUpperCase(), asClient(client))), "assetId")).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe("transitionRender", () => {
  const MOVE = "UPDATE media_renders SET status = $2, error_code = $3, error_message = $4 WHERE id = $1 AND status = ANY($5::text[]) RETURNING id";
  const FAILURES: readonly (readonly [RenderFailure, RenderErrorCode])[] = [
    ["create_job_refused_or_no_id", "create_job_failed"],
    ["create_job_refused_or_no_id", "queued_timeout"],
    ["job_error", "job_error"],
    ["job_error", "duration_over_cap"],
    ["job_error", "ingest_check_failed"],
    ["job_canceled", "job_canceled"],
  ];

  it.each(FAILURES)("%s with %s: one conditional update that stores the code's fixed message", async (event, errorCode) => {
    const client = fakeClient([["UPDATE media_renders", [{ id: RENDER }]]]);
    const edge = RENDER_TRANSITIONS[event];
    expect(await transitionRender(RENDER, event, { errorCode }, asClient(client))).toEqual({ ok: true, status: edge.to });
    expect(client.calls).toEqual([{ sql: MOVE, params: [RENDER, edge.to, errorCode, RENDER_ERROR_MESSAGES[errorCode], [...edge.from]] }]);
  });

  it("reports lost the race when no row comes back", async () => {
    const client = fakeClient([["UPDATE media_renders", []]]);
    expect(await transitionRender(RENDER, "job_canceled", { errorCode: "job_canceled" }, asClient(client))).toEqual({ ok: false, reason: "lost_the_race" });
  });

  it("never stores text from AWS, only the fixed message for the code (K6d)", async () => {
    const client = fakeClient([["UPDATE media_renders", [{ id: RENDER }]]]);
    const leak = "s3://originals-bucket/dev-name/assets/key arn:aws:iam::123456789012:role/MediaConvert";
    await transitionRender(RENDER, "job_error", loose<{ errorCode: RenderErrorCode }>({ errorCode: "job_error", errorMessage: leak }), asClient(client));
    expect(holdsAny(JSON.stringify(client.calls), [], ["s3://", "arn:aws", "originals-bucket"])).toBe(false);
  });

  it("has a short fixed message for every code, with no bucket, key or ARN in it", () => {
    expect(Object.keys(RENDER_ERROR_MESSAGES).sort()).toEqual([
      "create_job_failed", "duration_over_cap", "ingest_check_failed", "job_canceled", "job_error", "queued_timeout",
    ]);
    for (const message of Object.values(RENDER_ERROR_MESSAGES)) {
      expect(message.length).toBeGreaterThan(0);
      expect(message.length).toBeLessThanOrEqual(120);
      expect(holdsAny(message, [], ["s3://", "arn:", "assets/"])).toBe(false);
    }
    expect(Object.isFrozen(RENDER_ERROR_MESSAGES)).toBe(true);
  });

  it("words the reconcile's two codes with no number, since the length cap is a setting (C36)", () => {
    const texts = [RENDER_ERROR_MESSAGES.duration_over_cap, RENDER_ERROR_MESSAGES.ingest_check_failed];
    expect(texts).toEqual([
      "The video is longer than the allowed length. Upload a shorter video.",
      "The processed video didn't pass its checks. Try again.",
    ]);
    expect(texts.join(" ")).not.toMatch(/\d/);
  });

  it.each<JobEventKind>(["create_job_returned_id", "job_complete_confirmed"])(
    "refuses %s, which has its own writer",
    async (event) => {
      const client = fakeClient();
      const call = () => transitionRender(RENDER, loose<RenderFailure>(event), { errorCode: "job_error" }, asClient(client));
      expect(isRefusalOf(await rejectionOf(call), "event")).toBe(true);
      expect(client.query).not.toHaveBeenCalled();
    },
  );

  it.each<readonly [string, unknown, unknown]>([
    ["event", "made_up", { errorCode: "job_error" }],
    ["event", "constructor", { errorCode: "job_error" }],
    ["fields", "job_error", null],
    ["fields.errorCode", "job_error", { errorCode: "1010" }],
    ["fields.errorCode", "job_error", { errorCode: "toString" }],
    ["fields.errorCode", "job_error", {}],
  ])("refuses a bad %s", async (field, event, fields) => {
    const call = () => transitionRender(RENDER, loose<RenderFailure>(event), loose<{ errorCode: RenderErrorCode }>(fields), asClient(fakeClient()));
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
  });

  it("refuses a bad render id", async () => {
    expect(isRefusalOf(await rejectionOf(() => transitionRender("x", "job_error", { errorCode: "job_error" }, asClient(fakeClient()))), "renderId")).toBe(true);
  });
});
