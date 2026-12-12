// queueCopy (the TK design's T10 and D5): the one transaction that queues the full-length copy of a take the
// recorder trimmed. Its first version is an edit, so the asset has no complete transcode for the editor or
// automatic captions until this copy is made. It locks the lesson's media row, then the asset, reads the asset's
// renders once, and only then makes a queued transcode with no edit and a render audit row in the owner's name. A
// video that isn't its lesson's live one, one not ready on a current render, a running render, a copy already
// there, a copy that failed over the cap, the day's three copies and a copy in the last ten minutes are each
// refused with nothing written. None makes an AWS call: copy-jobs.ts sends CreateJob after the COMMIT (P15).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { COPY_RETRY_AFTER, COPY_TRIES_PER_DAY, queueCopy, type CopyRefusal, type NewCopy } from "@/lib/server/media/copy-render";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, callWith, connectTo, fakeClient, firstIndex, poolConnect, ran, rejectionOf, resetPool,
  statementsOf, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

// render-retry.ts's lockLesson, the media lock order's first lock, which render-edit.ts takes too.
const LESSON_LOCK = "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm "
  + "JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug "
  + "WHERE lm.asset_id = $1 OR lm.pending_asset_id = $1 ORDER BY live DESC, lm.lesson_id LIMIT 1 FOR UPDATE OF lm";
const ASSET_LOCK = "SELECT status, source_key, current_render_id, owner_user_id FROM media_assets WHERE id = $1 FOR UPDATE";
// Every count the refusals read, in one statement. A copy is a transcode: a trimmed take's first version and its
// retries are edits (render-retry.ts), so every transcode of such an asset is a copy.
const COUNTS = "SELECT COUNT(*) FILTER (WHERE kind = 'transcode' AND status = 'complete') AS copies, "
  + "COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS rendering, "
  + "COUNT(*) FILTER (WHERE kind = 'transcode' AND error_code = 'duration_over_cap') AS over_cap, "
  + "COUNT(*) FILTER (WHERE kind = 'transcode' AND created_at > NOW() - INTERVAL '24 hours') AS copies_today, "
  + "COUNT(*) FILTER (WHERE kind = 'transcode' AND created_at > NOW() - INTERVAL '10 minutes') AS copies_lately "
  + "FROM media_renders WHERE asset_id = $1";
const INSERT_RENDER = "INSERT INTO media_renders (id, asset_id, kind, edit, status, content_key_wrapped) VALUES ($1, $2, $3, $4::jsonb, $5, $6)";
const AUDIT = "INSERT INTO media_audit";

const SOURCE_KEY = `dev-test/assets/${ASSET}/source.webm`;
const WRAPPED = new Uint8Array(45).fill(7);
const QUEUED = { ok: true, sourceKey: SOURCE_KEY };
const LIVE_LESSON: Row = { lesson_id: LESSON, live: true };

const copy = (changes: Partial<Record<keyof NewCopy, unknown>> = {}): NewCopy =>
  loose<NewCopy>({ renderId: RENDER, contentKeyWrapped: WRAPPED, ...changes });
/** The live asset under its lock: a recording ready on its trimmed first version, OTHER_RENDER, owned by OWNER. */
const readyAsset = (changes: Row = {}): Row => ({
  status: "ready", source_key: SOURCE_KEY, current_render_id: OTHER_RENDER, owner_user_id: OWNER, ...changes,
});
/** The asset's renders as the counts read them, by default the trimmed version alone: each COUNT is a bigint, so text. */
const counted = (changes: Row = {}): Row => ({ copies: "0", rendering: "0", over_cap: "0", copies_today: "0", copies_lately: "0", ...changes });

type World = { readonly lesson?: Row | null; readonly asset?: Row | null; readonly counts?: Row };

/** A connection whose locks find the lesson's live row and the ready asset, and whose counts find the renders given. */
function world({ lesson = LIVE_LESSON, asset = readyAsset(), counts = counted() }: World = {}): FakeClient {
  return connectTo(fakeClient([
    [LESSON_LOCK, lesson === null ? [] : [lesson]],
    [ASSET_LOCK, asset === null ? [] : [asset]],
    [COUNTS, [counts]],
  ]));
}

const writes = (client: FakeClient): readonly string[] =>
  statementsOf(client).filter((sql) => sql.startsWith(INSERT_RENDER) || sql.startsWith(AUDIT));

describe("queueCopy: the copy queued", () => {
  it("locks the lesson's row, then the asset, reads the counts, makes one queued transcode with no edit and audits render", async () => {
    const client = world();
    expect(await queueCopy(ASSET, copy())).toEqual(QUEUED);
    expect(statementsOf(client)).toEqual(["BEGIN", LESSON_LOCK, ASSET_LOCK, COUNTS, INSERT_RENDER, expect.stringContaining(AUDIT), "COMMIT"]);
    expect([callWith(client, LESSON_LOCK).params, callWith(client, ASSET_LOCK).params, callWith(client, COUNTS).params]).toEqual([
      [ASSET], [ASSET], [ASSET],
    ]);
    // A transcode with no edit, so the copy rule (full-length-copy.ts) takes it once it completes.
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "transcode", null, "queued", Buffer.from(WRAPPED)]);
    // In the owner's name: no one asked for the copy, and it copies the owner's take.
    expect(callWith(client, AUDIT).params).toEqual([[OWNER], ["render"], [ASSET], [LESSON], [null]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("audits the copy with no user once the owner's account is gone, as the audit allows", async () => {
    const client = world({ asset: readyAsset({ owner_user_id: null }) });
    expect(await queueCopy(ASSET, copy())).toEqual(QUEUED);
    expect(callWith(client, AUDIT).params).toEqual([[null], ["render"], [ASSET], [LESSON], [null]]);
  });

  it("queues a third copy in 24 hours once the last is ten minutes old, failed copies included", async () => {
    const client = world({ counts: counted({ copies_today: String(COPY_TRIES_PER_DAY - 1) }) });
    expect(await queueCopy(ASSET, copy())).toEqual(QUEUED);
    expect(writes(client)).toHaveLength(2);
  });

  it("allows three copies a day, ten minutes apart, worked out by the database's clock", () => {
    expect([COPY_TRIES_PER_DAY, COPY_RETRY_AFTER]).toEqual([3, "10 minutes"]);
    expect(COUNTS).toContain(`INTERVAL '${COPY_RETRY_AFTER}'`);
  });
});

describe("queueCopy: the refusals, each writing nothing", () => {
  it.each<readonly [string, World, CopyRefusal]>([
    ["no lesson has the video", { lesson: null }, "not_live"],
    ["it is a lesson's pending upload", { lesson: { lesson_id: LESSON, live: false } }, "not_live"],
    ["the video is processing", { asset: readyAsset({ status: "processing" }) }, "not_ready"],
    ["the video is quarantined", { asset: readyAsset({ status: "quarantined" }) }, "not_ready"],
    ["the video is being deleted", { asset: readyAsset({ status: "deleting" }) }, "not_ready"],
    ["the video has no current render", { asset: readyAsset({ current_render_id: null }) }, "not_ready"],
    ["a render is queued or submitted", { counts: counted({ rendering: "1" }) }, "render_in_progress"],
    ["the video has a complete transcode", { counts: counted({ copies: "1" }) }, "has_copy"],
    ["a copy failed for running over the cap", { counts: counted({ over_cap: "1" }) }, "over_cap"],
    ["three copies were made in 24 hours", { counts: counted({ copies_today: String(COPY_TRIES_PER_DAY) }) }, "tries_used"],
    ["a copy was made in the last ten minutes", { counts: counted({ copies_today: "1", copies_lately: "1" }) }, "too_soon"],
  ])("refuses when %s, and rolls back", async (_label, changes, refused) => {
    const client = world(changes);
    expect(await queueCopy(ASSET, copy())).toEqual({ ok: false, refused });
    expect(writes(client)).toEqual([]);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("takes no asset lock for a video that is no lesson's live one, and reads no counts for one not ready", async () => {
    const pending = world({ lesson: { lesson_id: LESSON, live: false } });
    await queueCopy(ASSET, copy());
    expect(ran(pending, ASSET_LOCK)).toBe(false);
    const processing = world({ asset: readyAsset({ status: "processing" }) });
    await queueCopy(ASSET, copy());
    expect(ran(processing, COUNTS)).toBe(false);
  });

  it("names the first refusal in the order: a running render, the copy there, an over-cap copy, the day's tries, the wait", async () => {
    const every = { rendering: "1", copies: "1", over_cap: "1", copies_today: "3", copies_lately: "1" };
    const order: readonly (readonly [keyof typeof every, CopyRefusal])[] = [
      ["rendering", "render_in_progress"], ["copies", "has_copy"], ["over_cap", "over_cap"], ["copies_today", "tries_used"], ["copies_lately", "too_soon"],
    ];
    let left: Row = every;
    for (const [column, refused] of order) {
      world({ counts: counted(left) });
      expect(await queueCopy(ASSET, copy())).toEqual({ ok: false, refused });
      left = { ...left, [column]: "0" };
    }
  });
});

describe("queueCopy: faults", () => {
  it("throws when the asset is missing under its lesson's lock, and rolls back", async () => {
    const client = world({ asset: null });
    expect(await rejectionOf(() => queueCopy(ASSET, copy()))).toEqual(new Error("the live asset is missing under its lesson's lock"));
    expect([statementsOf(client).slice(-1), writes(client)]).toEqual([["ROLLBACK"], []]);
  });

  it.each<readonly [string, World]>([
    ["status", { asset: readyAsset({ status: "live" }) }],
    ["source_key", { asset: readyAsset({ source_key: 42 }) }],
    ["current_render_id", { asset: readyAsset({ current_render_id: "x" }) }],
    ["owner_user_id", { asset: readyAsset({ owner_user_id: -1 }) }],
    ["copies", { counts: counted({ copies: "lots" }) }],
    ["rendering", { counts: counted({ rendering: null }) }],
    ["over_cap", { counts: counted({ over_cap: "-1" }) }],
    ["copies_today", { counts: counted({ copies_today: 1.5 }) }],
    ["copies_lately", { counts: counted({ copies_lately: undefined }) }],
  ])("refuses a damaged %s with a TypeError naming it, and writes nothing", async (column, changes) => {
    const client = world(changes);
    expect(isRefusalOf(await rejectionOf(() => queueCopy(ASSET, copy())), column)).toBe(true);
    expect([statementsOf(client).slice(-1), writes(client)]).toEqual([["ROLLBACK"], []]);
  });

  it("rolls back, releases and rethrows when a statement fails, such as a second active render racing the insert", async () => {
    const clash = Object.assign(new Error("duplicate key value violates unique constraint \"media_renders_one_active_idx\""), { code: "23505" });
    const client = connectTo(fakeClient([
      [LESSON_LOCK, [LIVE_LESSON]], [ASSET_LOCK, [readyAsset()]], [COUNTS, [counted()]], [INSERT_RENDER, clash],
    ]));
    expect(await rejectionOf(() => queueCopy(ASSET, copy()))).toBe(clash);
    expect([statementsOf(client).slice(-1), ran(client, AUDIT)]).toEqual([["ROLLBACK"], false]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe("queueCopy: its input and its pool", () => {
  it("locks the lesson's media row before the asset, and the asset before it reads or writes a render", async () => {
    const client = world();
    await queueCopy(ASSET, copy());
    const order = [LESSON_LOCK, ASSET_LOCK, COUNTS, INSERT_RENDER].map((key) => firstIndex(client, key));
    expect(order.every((index, at) => index > 0 && (at === 0 || index > order[at - 1]))).toBe(true);
  });

  it("takes its connection from the pool it is given", async () => {
    const client = fakeClient([[LESSON_LOCK, [LIVE_LESSON]], [ASSET_LOCK, [readyAsset()]], [COUNTS, [counted()]]]);
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await queueCopy(ASSET, copy(), loose<TransactionPool>(pool))).toEqual(QUEUED);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => queueCopy("x", copy()), "assetId"],
    ["an upper-case asset id", () => queueCopy(ASSET.toUpperCase(), copy()), "assetId"],
    ["no copy", () => queueCopy(ASSET, loose<NewCopy>(null)), "copy"],
    ["a bad render id", () => queueCopy(ASSET, copy({ renderId: "x" })), "copy.renderId"],
    ["a wrapped key of the wrong length", () => queueCopy(ASSET, copy({ contentKeyWrapped: new Uint8Array(16) })), "copy.contentKeyWrapped"],
    ["a wrapped key that isn't bytes", () => queueCopy(ASSET, copy({ contentKeyWrapped: "7".repeat(45) })), "copy.contentKeyWrapped"],
    ["a pool with no connect", () => queueCopy(ASSET, copy(), loose<TransactionPool>({})), "pool"],
    ["no pool", () => queueCopy(ASSET, copy(), loose<TransactionPool>(null)), "pool"],
  ])("refuses %s before it takes a connection", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});
