// The edit render of a lesson's live video, in the database (E1, decisions 5, 6 and 8): one
// transaction that locks the lesson's media row, then the asset, counts the asset's renders, reads
// the first version's length, and only then makes a queued kind 'edit' render that stores the kept
// spans, with its render row. The asset never moves: it stays ready on its current render. An asset
// no lesson has, a pending upload, a running render, an asset that isn't ready on a current render,
// an 11th version in 24 hours and an end past the first version are each refused with nothing
// written. None makes an AWS call: the route sends CreateJob after the COMMIT (P15).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readEditorState } from "@/lib/media/editor-state";
import type { AssetStatus } from "@/lib/media/types";
import type { QueryClient } from "@/lib/server/media/authorization";
import { VERSIONS_PER_DAY, editRender, failedVersionOf, type RenderEdit } from "@/lib/server/media/render-edit";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { E1_STATE } from "../video/fixtures/editor-frames";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, callWith, connectTo, fakeClient, poolAnswers, poolConnect, ran, rejectionOf, resetPool,
  statementsOf, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const LESSON_READ = "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm "
  + "JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug "
  + "WHERE lm.asset_id = $1 OR lm.pending_asset_id = $1 ORDER BY live DESC, lm.lesson_id LIMIT 1";
const LESSON_LOCK = `${LESSON_READ} FOR UPDATE OF lm`;
// Not render-retry.test.ts' lock: the edit reads the current render too.
const ASSET_LOCK = "SELECT status, source_key, current_render_id FROM media_assets WHERE id = $1 FOR UPDATE";
const LAST_DAY = "created_at > NOW() - INTERVAL '24 hours'";
// The versions a tutor asked for leave out a trimmed take's first version and its retries since the recorder's trim
// (the TK design's T8); render-retry.test.ts pins the same statement.
const TAKE_LEFT_OUT = "(edit->>'origin') IS DISTINCT FROM 'take'";
const ASKED = `kind = 'edit' AND ${TAKE_LEFT_OUT} AND ${LAST_DAY}`;
const COUNTS = "SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS active, "
  + `COUNT(*) FILTER (WHERE ${LAST_DAY}) AS today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${LAST_DAY}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms, `
  + `COUNT(*) FILTER (WHERE ${ASKED}) AS versions_today, `
  + `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${ASKED}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS version_retry_ms `
  + "FROM media_renders WHERE asset_id = $1";
const FIRST_LENGTH = "SELECT duration_ms FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete' "
  + "ORDER BY created_at, id LIMIT 1";
// The asset's newest render, which only Try again reads, under the locks.
const NEWEST = "SELECT r.id, r.kind, r.status, r.edit, (r.id = a.current_render_id) IS TRUE AS is_current "
  + "FROM media_renders r JOIN media_assets a ON a.id = r.asset_id WHERE r.asset_id = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT 1";
const INSERT_RENDER = "INSERT INTO media_renders";
const AUDIT = "INSERT INTO media_audit";
const MOVE_ASSET = "UPDATE media_assets";

const SOURCE_KEY = `dev-test/assets/${ASSET}/source.mp4`;
const WRAPPED = new Uint8Array(45).fill(7);
const HOUR_MS = 3_600_000;
const FIRST_LENGTH_MS = 600_000;
const LIVE_ROW: Row = { lesson_id: LESSON, live: true };
const READY: Row = { status: "ready", source_key: SOURCE_KEY, current_render_id: OTHER_RENDER };
const ONE_TODAY: Row = { active: "0", today: "1", retry_ms: 23 * HOUR_MS, versions_today: "0", version_retry_ms: 1 };
const KEPT = [{ startMs: 0, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
const endingAt = (endMs: number) => [{ startMs: 0, endMs }];
// Try again's failed version, and a render made after it.
const FAILED = "6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d90";
const NEWER = "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e01";
/** The asset's newest render as Try again reads it: the failed version, an edit that errored, storing KEPT, not current. */
const FAILED_ROW: Row = { id: FAILED, kind: "edit", status: "error", edit: { kept: KEPT }, is_current: false };

const edit = (changes: Partial<Record<keyof RenderEdit, unknown>> = {}): RenderEdit =>
  loose<RenderEdit>({ renderId: RENDER, contentKeyWrapped: WRAPPED, userId: OWNER, kept: KEPT, ...changes });

/** The largest state of decision 5: 1,000 pause spans, in order and apart, all inside 100 hours. */
const bigState = () => ({
  v: 1,
  trim: { startMs: 0, endMs: 359_999_000 },
  cuts: [],
  pauses: {
    on: true, level: 20, spans: Array.from({ length: 1_000 }, (_, i) => ({ startMs: 350_000_000 + 2_000 * i, endMs: 350_001_000 + 2_000 * i })),
  },
});
const BIG_STATE = bigState();

type Found = {
  /** The lesson row the lock finds; null for none. */
  readonly lesson?: Row | null;
  /** The asset's row under its lock; null for none. */
  readonly asset?: Row | null;
  readonly counts?: Row;
  /** The rows the first version's length reads: its oldest complete transcode, or none. */
  readonly first?: readonly Row[];
  /** The asset's newest render, for Try again's read: FAILED_ROW unless given; none for []. */
  readonly newest?: readonly Row[];
};

/**
 * A connection whose locks find the lesson row and the asset, whose count finds the renders given,
 * whose read finds the first version's length, and whose newest render is the one given.
 */
function lockWorld({
  lesson = LIVE_ROW, asset = READY, counts = ONE_TODAY, first = [{ duration_ms: FIRST_LENGTH_MS }], newest = [FAILED_ROW],
}: Found = {}): FakeClient {
  return connectTo(fakeClient([
    [LESSON_LOCK, lesson === null ? [] : [lesson]],
    [ASSET_LOCK, asset === null ? [] : [asset]],
    [COUNTS, [counts]],
    [FIRST_LENGTH, first],
    [NEWEST, newest],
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
    [
      "the 10th version of the last 24 hours on an asset with ten renders today",
      { counts: { active: "0", today: "10", retry_ms: HOUR_MS, versions_today: "9", version_retry_ms: HOUR_MS } }, KEPT,
    ],
  ])("allows %s", async (_label, found, kept) => {
    const client = lockWorld(found);
    expect(await editRender(ASSET, edit({ kept }))).toMatchObject({ ok: true });
    expect(ran(client, INSERT_RENDER)).toBe(true);
  });

  it("RE1 stores { kept, editor } when the edit has a state", async () => {
    const client = lockWorld();
    expect(await editRender(ASSET, edit({ editor: E1_STATE }))).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
    expect(callWith(client, INSERT_RENDER).params).toEqual([
      RENDER, ASSET, "edit", JSON.stringify({ kept: KEPT, editor: E1_STATE }), "queued", Buffer.from(WRAPPED),
    ]);
  });

  it.each<readonly [string, RenderEdit]>([
    ["editor left out", edit()],
    ["editor null", edit({ editor: null })],
  ])("RE2 stores { kept } alone for editor null or left out: %s", async (_label, input) => {
    const client = lockWorld();
    expect(await editRender(ASSET, input)).toMatchObject({ ok: true });
    expect(callWith(client, INSERT_RENDER).params[3]).toBe(JSON.stringify({ kept: KEPT }));
  });

  it("RE6 the largest stored edit fits the stored edit's 64 KiB", async () => {
    expect(readEditorState(BIG_STATE)).not.toBeNull();
    expect(JSON.stringify(BIG_STATE).length).toBeGreaterThan(39_000);
    // 100 parts, the most normalizeKeptSpans leaves, each 10 s long and 10 s apart.
    const kept = Array.from({ length: 100 }, (_, i) => ({ startMs: 10_000_000 + 20_000 * i, endMs: 10_010_000 + 20_000 * i }));
    // No first version's length, so no length bound applies.
    const client = lockWorld({ first: [] });
    expect(await editRender(ASSET, edit({ kept, editor: BIG_STATE }))).toMatchObject({ ok: true });
    const stored = callWith(client, INSERT_RENDER).params[3];
    expect(stored).toBe(JSON.stringify({ kept, editor: BIG_STATE }));
    expect(String(stored).length).toBeGreaterThan(40_000);
    expect(String(stored).length).toBeLessThan(65_536);
  });
});

describe("editRender: refusals, in order, each rolled back with nothing written", () => {
  const PENDING_ROW: Row = { lesson_id: LESSON, live: false };
  const RUNNING: Row = { active: "1", today: "2", retry_ms: HOUR_MS };
  const FULL: Row = { active: "0", today: "10", retry_ms: 5 * HOUR_MS, versions_today: "10", version_retry_ms: 5 * HOUR_MS };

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

  it.each(["10", "11", 12])(
    "refuses an edit after %p versions in 24 hours, with the wait until the oldest version is a day old, before the length",
    async (versions) => {
      const client = lockWorld({ counts: { active: "0", today: "3", retry_ms: 9 * HOUR_MS, versions_today: versions, version_retry_ms: 5 * HOUR_MS } });
      expect(await editRender(ASSET, edit({ kept: endingAt(FIRST_LENGTH_MS + 1_001) }))).toEqual({ ok: false, refused: "quota", retryAfterMs: 5 * HOUR_MS });
      expect(statementsOf(client)).toEqual([...IN_ORDER, "ROLLBACK"]);
    },
  );

  it("VERSIONS_PER_DAY is the editor's 10", () => {
    expect(VERSIONS_PER_DAY).toBe(10);
  });

  // T8 (plan Q12 a): the day's renders, as a fake database counts them with the statement's own filter. A trimmed
  // take's first version failed and was retried today, both edit renders the take's own, beside 9 versions: 11 edit
  // renders, of which the statement counts 9, so a 10th version still goes ahead, and an 11th waits.
  describe("the versions' count leaves out a trimmed take's first version and its retries", () => {
    type Made = { readonly kind: "transcode" | "edit"; readonly edit: unknown; readonly ageMs: number };
    const take: Made = { kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 751_000 }], origin: "take" }, ageMs: 3 * HOUR_MS };
    const version = (hours: number): Made => ({ kind: "edit", edit: { kept: KEPT }, ageMs: hours * HOUR_MS });
    // What Postgres answers for the statement: each FILTER applied as it is written, a take's renders left out only
    // when the statement says so, which the key's exact text already requires.
    const countsOf = (made: readonly Made[]) => (_params: readonly unknown[], _asked: number, sql: string): readonly Row[] => {
      const leavesOut = sql.includes(TAKE_LEFT_OUT);
      const asked = made.filter((render) => render.kind === "edit" && !(leavesOut && (render.edit as { origin?: unknown }).origin === "take"));
      return [{
        active: "0", today: String(made.length), retry_ms: HOUR_MS, versions_today: String(asked.length),
        version_retry_ms: asked.length === 0 ? 1 : 24 * HOUR_MS - Math.max(...asked.map((render) => render.ageMs)),
      }];
    };
    const world = (made: readonly Made[]): FakeClient => connectTo(fakeClient([
      [LESSON_LOCK, [LIVE_ROW]], [ASSET_LOCK, [READY]], [COUNTS, countsOf(made)], [FIRST_LENGTH, [{ duration_ms: FIRST_LENGTH_MS }]],
    ]));
    const NINE = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(version);

    it("lets a 10th version through beside the take's first version and its retry", async () => {
      const client = world([take, { ...take, ageMs: 2 * HOUR_MS }, ...NINE]);
      expect(await editRender(ASSET, edit())).toMatchObject({ ok: true });
      expect(ran(client, INSERT_RENDER)).toBe(true);
    });

    it("still refuses an 11th version, with the wait until the oldest version is a day old", async () => {
      world([take, { ...take, ageMs: 2 * HOUR_MS }, version(10), ...NINE]);
      expect(await editRender(ASSET, edit())).toEqual({ ok: false, refused: "quota", retryAfterMs: 14 * HOUR_MS });
    });
  });
});

describe("editRender: Try again on a failed version", () => {
  const RUNNING: Row = { ...ONE_TODAY, active: "1" };
  const AT_LIMIT: Row = { ...ONE_TODAY, versions_today: "10", version_retry_ms: 5 * HOUR_MS };

  it("Try again reads the asset's newest render under the locks, after its state and before the limit, then makes the same kept spans again", async () => {
    const client = lockWorld();
    expect(await editRender(ASSET, edit({ againOf: FAILED }))).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
    expect(statementsOf(client)).toEqual([
      ...IN_ORDER, NEWEST, FIRST_LENGTH, expect.stringContaining(INSERT_RENDER), expect.stringContaining(AUDIT), "COMMIT",
    ]);
    expect(callWith(client, NEWEST).params).toEqual([ASSET]);
    expect(callWith(client, INSERT_RENDER).params).toEqual([RENDER, ASSET, "edit", JSON.stringify({ kept: KEPT }), "queued", Buffer.from(WRAPPED)]);
    expect(callWith(client, AUDIT).params).toEqual([[OWNER], ["render"], [ASSET], [LESSON], [null]]);
  });

  it.each<readonly [string, readonly Row[]]>([
    ["a newer render", [{ ...FAILED_ROW, id: NEWER }]],
    ["the same edit, complete", [{ ...FAILED_ROW, status: "complete" }]],
    ["the same edit, submitted", [{ ...FAILED_ROW, status: "submitted" }]],
    ["a transcode", [{ ...FAILED_ROW, kind: "transcode", edit: null }]],
    ["the current render", [{ ...FAILED_ROW, is_current: true }]],
    ["no render at all", []],
  ])("refuses Try again as not_failed unless the asset's newest render is that same edit, failed and not current: %s", async (_label, newest) => {
    const client = lockWorld({ newest });
    expect(await editRender(ASSET, edit({ againOf: FAILED }))).toEqual({ ok: false, refused: "not_failed" });
    expect(statementsOf(client)).toEqual([...IN_ORDER, NEWEST, "ROLLBACK"]);
    expect([ran(client, INSERT_RENDER), ran(client, AUDIT), ran(client, MOVE_ASSET)]).toEqual([false, false, false]);
  });

  it.each<readonly [string, Found, unknown, boolean]>([
    ["a running render, with no read of the newest render", { counts: RUNNING }, { ok: false, refused: "render_in_progress" }, false],
    ["an asset that isn't ready, with no read of the newest render", { asset: { ...READY, status: "quarantined" } }, { ok: false, refused: "not_ready" }, false],
    ["a stale Try again at the limit, as not_failed", { counts: AT_LIMIT, newest: [{ ...FAILED_ROW, id: NEWER }] }, { ok: false, refused: "not_failed" }, true],
    ["Try again at the limit, as the limit", { counts: AT_LIMIT }, { ok: false, refused: "quota", retryAfterMs: 5 * HOUR_MS }, true],
  ])("refuses a running render and an asset that isn't ready before Try again's read, and a stale Try again before the limit: %s", async (_label, found, result, read) => {
    const client = lockWorld(found);
    expect(await editRender(ASSET, edit({ againOf: FAILED }))).toEqual(result);
    expect([ran(client, NEWEST), statementsOf(client).slice(-1), ran(client, INSERT_RENDER)]).toEqual([read, ["ROLLBACK"], false]);
  });

  it("allows Try again on a canceled edit", async () => {
    const client = lockWorld({ newest: [{ ...FAILED_ROW, status: "canceled" }] });
    expect(await editRender(ASSET, edit({ againOf: FAILED }))).toEqual({ ok: true, lessonId: LESSON, sourceKey: SOURCE_KEY });
    expect([ran(client, NEWEST), ran(client, INSERT_RENDER)]).toEqual([true, true]);
  });

  it.each<readonly [string, Row, string]>([
    ["an id that isn't one", { ...FAILED_ROW, id: "x" }, "id"],
    ["no stored cut list", { ...FAILED_ROW, edit: null }, "edit.kept"],
    ["a stored list with no kept spans", { ...FAILED_ROW, edit: { kept: [] } }, "edit.kept"],
    ["a stored list that isn't normalized", { ...FAILED_ROW, edit: { kept: [{ startMs: 0, endMs: 1_000 }, { startMs: 1_000, endMs: 2_000 }] } }, "edit.kept"],
  ])("throws, rolling back, on a failed edit whose id or stored cut list is damaged: %s", async (_label, row, field) => {
    const client = lockWorld({ newest: [row] });
    expect(isRefusalOf(await rejectionOf(() => editRender(ASSET, edit({ againOf: FAILED }))), field)).toBe(true);
    expect([statementsOf(client).slice(-1), ran(client, INSERT_RENDER)]).toEqual([["ROLLBACK"], false]);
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
    ["no wait at the limit", { counts: { ...ONE_TODAY, versions_today: "10", version_retry_ms: null } }, "version_retry_ms"],
    ["a versions count that isn't a whole number", { counts: { ...ONE_TODAY, versions_today: "x" } }, "versions_today"],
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
    ["a bad againOf", () => editRender(ASSET, edit({ againOf: "x" })), "edit.againOf"],
    // RE3: the route sends only a state readEditorState took, so any other is a bug.
    ["RE3 a state readEditorState refuses", () => editRender(ASSET, edit({ editor: { ...E1_STATE, v: 2 } })), "edit.editor"],
    ["RE3 a state as text", () => editRender(ASSET, edit({ editor: "state" })), "edit.editor"],
    ["RE3 a list for a state", () => editRender(ASSET, edit({ editor: [] })), "edit.editor"],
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

describe("failedVersionOf", () => {
  it.each(["error", "canceled"])(
    "gives the newest render's id and stored kept spans when it is an edit that failed and isn't current, through the shared pool: %s",
    async (status) => {
      const pool = poolAnswers([[NEWEST, [{ ...FAILED_ROW, status }]]]);
      const found = await failedVersionOf(ASSET);
      expect(found).toEqual({ renderId: FAILED, kept: KEPT, editor: null });
      expect(Object.isFrozen(found)).toBe(true);
      expect(pool.calls).toEqual([{ sql: NEWEST, params: [ASSET] }]);
    },
  );

  it("RE4 gives the editor's state the failed version stored, as a frozen copy", async () => {
    // A plain copy, as pg parses the stored JSON, so freezing it is the reader's.
    const stored = JSON.parse(JSON.stringify(E1_STATE)) as unknown;
    const client = fakeClient([[NEWEST, [{ ...FAILED_ROW, edit: { kept: KEPT, editor: stored } }]]]);
    const found = await failedVersionOf(ASSET, loose<QueryClient>(client));
    expect(found).toEqual({ renderId: FAILED, kept: KEPT, editor: E1_STATE });
    expect([Object.isFrozen(found), Object.isFrozen(found?.editor), found?.editor === stored]).toEqual([true, true, false]);
  });

  it.each<readonly [string, unknown]>([
    ["a state of another version", { v: 2 }],
    ["a state as text", "x"],
  ])("RE5 a stored state readEditorState refuses reads as none, never a throw: %s", async (_label, editor) => {
    const client = fakeClient([[NEWEST, [{ ...FAILED_ROW, edit: { kept: KEPT, editor } }]]]);
    const found = await failedVersionOf(ASSET, loose<QueryClient>(client));
    expect([found?.editor, found?.kept]).toEqual([null, KEPT]);
  });

  it.each<readonly [string, readonly Row[]]>([
    ["an edit still queued", [{ ...FAILED_ROW, status: "queued" }]],
    ["an edit submitted", [{ ...FAILED_ROW, status: "submitted" }]],
    ["an edit complete", [{ ...FAILED_ROW, status: "complete" }]],
    ["a transcode that failed", [{ ...FAILED_ROW, kind: "transcode", edit: null }]],
    ["the current render", [{ ...FAILED_ROW, is_current: true }]],
    ["a current flag that is neither true nor false", [{ ...FAILED_ROW, is_current: null }]],
    ["no render at all", []],
  ])("answers null for any other newest render, and for an asset with none: %s", async (_label, rows) => {
    const client = fakeClient([[NEWEST, rows]]);
    expect(await failedVersionOf(ASSET, loose<QueryClient>(client))).toBeNull();
    expect(client.calls).toEqual([{ sql: NEWEST, params: [ASSET] }]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => failedVersionOf("x"), "assetId"],
    ["a client without query", () => failedVersionOf(ASSET, loose<QueryClient>({})), "client"],
    ["a failed edit whose id is damaged", () => failedVersionOf(ASSET, loose<QueryClient>(fakeClient([[NEWEST, [{ ...FAILED_ROW, id: "x" }]]]))), "id"],
    [
      "a failed edit whose cut list is damaged",
      () => failedVersionOf(ASSET, loose<QueryClient>(fakeClient([[NEWEST, [{ ...FAILED_ROW, edit: { kept: "0-1000" } }]]]))), "edit.kept",
    ],
  ])("refuses a bad asset id, a client without query, and a failed edit whose id or cut list is damaged: %s", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
  });
});
