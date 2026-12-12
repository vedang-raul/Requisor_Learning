// The end of a render (plan task 2.3, decision 23): completeRender is the only place a lesson's live
// pointer is set. The pending asset goes live once the go-live checks pass for its owner; the live
// asset's edit render flips with no pointer change; an asset no row names is made ready, unlinked.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LECTURE_V1_MASTER_PLAYLIST } from "@/lib/media/profiles/lecture-v1";
import { MIB } from "@/lib/media/rules";
import { ASSET_TRANSITIONS, RENDER_TRANSITIONS } from "@/lib/media/state";
import type { GoLiveCheck } from "@/lib/server/media/audit";
import { completeRender, type FinishedRender } from "@/lib/server/media/go-live";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, COURSE, LESSON, LIVE_ASSET, OLD_ASSET, OTHER_COURSE, OTHER_RENDER, OTHER_UNI, OWNER, RENDER, UNI, callWith, connectTo,
  fakeClient, firstIndex, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf, type FakeClient, type Row,
} from "./fixtures/repository";

let warn: jest.SpyInstance;
beforeEach(() => {
  resetPool();
  warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

const FIND_ROW = "SELECT lesson_id, course_slug, asset_id, pending_asset_id FROM lesson_media WHERE pending_asset_id = $1 OR asset_id = $1";
const LOCK_COURSE = "SELECT slug FROM courses WHERE slug = $1 FOR SHARE";
const LOCK_ROW = "SELECT course_slug, asset_id, pending_asset_id FROM lesson_media WHERE lesson_id = $1 FOR UPDATE";
const LOCK_ASSET = "SELECT status FROM media_assets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE";
// The completing render's kind, which a ready asset reads after its lock (the TK design's T9): a transcode there is the copy.
const KIND = "SELECT kind FROM media_renders WHERE id = $1 AND asset_id = $2";
const MOVE_ASSET = "UPDATE media_assets SET status = $2, current_render_id = $3, duration_ms = $4, updated_at = NOW() "
  + "WHERE id = $1 AND status = ANY($5::text[]) RETURNING id";
const COMPLETE_RENDER = "UPDATE media_renders SET status = 'complete', completed_at = NOW(), master_playlist = $3, "
  + "media_playlists = $4::jsonb, renditions = $5::jsonb, duration_ms = $6, poster_key = $7 "
  + "WHERE id = $1 AND asset_id = $2 AND status = 'submitted' RETURNING id";
const CHECKS = "SELECT EXISTS (SELECT 1 FROM course_lessons l WHERE l.id = $1 AND l.course_slug = $2) AS lesson_in_course, "
  + "c.university_id IS NOT DISTINCT FROM a.university_id AS same_university, a.owner_user_id "
  + "FROM courses c, media_assets a WHERE c.slug = $2 AND a.id = $3";
const OWNER_ROW = "SELECT id, email, role, university_id, university_status FROM users WHERE id = $1";
// canUploadForLesson's read of the lesson's course (authorization.ts).
const LESSON_COURSE = "SELECT c.owner_user_id, c.university_id FROM course_lessons l JOIN courses c ON c.slug = l.course_slug WHERE l.id = $1";
const ATTACH = "UPDATE lesson_media SET asset_id = $2, pending_asset_id = NULL, attached_by = $3, attached_at = NOW() WHERE lesson_id = $1";
const REFUSE = "UPDATE lesson_media SET pending_asset_id = NULL WHERE lesson_id = $1 AND pending_asset_id = $2";
const AUDIT = "INSERT INTO media_audit";
const TRANSCRIPT = "DELETE FROM lesson_transcripts WHERE lesson_id = $1";

const MASTER = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080\nmaster_1080p.m3u8\n";
const PLAYLISTS = Object.freeze({
  "master_1080p.m3u8": "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-ENDLIST\n",
  "master_720p.m3u8": "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-ENDLIST\n",
});
const RENDITIONS = Object.freeze(["master_1080p.m3u8", "master_720p.m3u8"]);
const DURATION = 754_000;
const POSTER = `dev-name/assets/${ASSET}/renders/${RENDER}/posters/poster.0000001.jpg`;
const render = (changes: Partial<Record<keyof FinishedRender, unknown>> = {}): FinishedRender => loose<FinishedRender>({
  assetId: ASSET, renderId: RENDER, masterPlaylist: MASTER, mediaPlaylists: PLAYLISTS, renditions: RENDITIONS,
  durationMs: DURATION, posterKey: POSTER, ...changes,
});

const pendingRow: Row = { lesson_id: LESSON, course_slug: COURSE, asset_id: null, pending_asset_id: ASSET };
const liveRow: Row = { lesson_id: LESSON, course_slug: COURSE, asset_id: ASSET, pending_asset_id: null };
// A replacement: the lesson already shows LIVE_ASSET and waits for ASSET.
const replacingRow: Row = { ...pendingRow, asset_id: LIVE_ASSET };
const facts = (changes: Row = {}): Row => ({ lesson_in_course: true, same_university: true, owner_user_id: OWNER, ...changes });
const account = (changes: Row = {}): Row => ({
  id: OWNER, email: "tutor7@example.edu", role: "tutor", university_id: UNI, university_status: "active", ...changes,
});
const ownedCourse: Row = { owner_user_id: OWNER, university_id: UNI };

type World = {
  /** What the unlocked read finds. */
  readonly found?: Row | null;
  /** The row under its lock; the found row unless the test says otherwise. */
  readonly locked?: Row | null;
  /** The asset's status under its lock; null when it is gone or deleted. */
  readonly status?: string | null;
  /** The completing render's kind, as a ready asset reads it; null when the read finds no row. */
  readonly kind?: unknown;
  readonly assetMoves?: boolean;
  readonly renderMoves?: boolean;
  readonly checks?: Row | null;
  readonly owner?: Row | null;
  readonly course?: Row;
};

/**
 * A database where the asset is LESSON's pending upload and every go-live check passes, as the test changes it. The
 * completing render is an edit unless the test says otherwise, as every render that completed on a ready asset was
 * before the recorder's trim.
 */
function world({
  found = pendingRow, locked = found, status = "processing", kind = "edit", assetMoves = true, renderMoves = true, checks = facts(),
  owner = account(), course = ownedCourse,
}: World = {}): FakeClient {
  return connectTo(fakeClient([
    [FIND_ROW, found === null ? [] : [found]],
    [LOCK_ROW, locked === null ? [] : [locked]],
    [LOCK_ASSET, status === null ? [] : [{ status }]],
    [KIND, kind === null ? [] : [{ kind }]],
    [MOVE_ASSET, assetMoves ? [{ id: ASSET }] : []],
    [COMPLETE_RENDER, renderMoves ? [{ id: RENDER }] : []],
    [CHECKS, checks === null ? [] : [checks]],
    [OWNER_ROW, owner === null ? [] : [owner]],
    [LESSON_COURSE, [course]],
  ]));
}

const LESSON_WRITES = [ATTACH, REFUSE, AUDIT, TRANSCRIPT];
const lessonWrites = (client: FakeClient): readonly string[] =>
  statementsOf(client).filter((sql) => LESSON_WRITES.some((key) => sql.includes(key)));
const LOST = { ok: false, reason: "lost_the_race" };

/** The actions of each audit INSERT one completeRender call sends, in the world the test describes. */
async function auditedActions(changes: World): Promise<readonly unknown[]> {
  const client = world(changes);
  await completeRender(render());
  return client.calls.filter((call) => call.sql.includes(AUDIT)).map((call) => call.params[1]);
}

describe("completeRender for the pending asset", () => {
  it("makes it live when every check passes: stores the render, flips the pointers, audits attach and drops the transcript", async () => {
    const client = world();
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "attached" });
    expect(statementsOf(client)).toEqual([
      "BEGIN", FIND_ROW, LOCK_COURSE, LOCK_ROW, LOCK_ASSET, MOVE_ASSET, COMPLETE_RENDER, CHECKS, OWNER_ROW, LESSON_COURSE,
      ATTACH, expect.stringContaining(AUDIT), TRANSCRIPT, "COMMIT",
    ]);
    expect(callWith(client, FIND_ROW).params).toEqual([ASSET]);
    expect(callWith(client, LOCK_COURSE).params).toEqual([COURSE]);
    expect(callWith(client, LOCK_ROW).params).toEqual([LESSON]);
    expect(callWith(client, LOCK_ASSET).params).toEqual([ASSET]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "ready", RENDER, DURATION, ["processing"]]);
    expect(callWith(client, COMPLETE_RENDER).params).toEqual([
      RENDER, ASSET, MASTER, JSON.stringify(PLAYLISTS), JSON.stringify(RENDITIONS), DURATION, POSTER,
    ]);
    expect(callWith(client, CHECKS).params).toEqual([LESSON, COURSE, ASSET]);
    expect(callWith(client, OWNER_ROW).params).toEqual([OWNER]);
    expect(callWith(client, ATTACH).params).toEqual([LESSON, ASSET, OWNER]);
    expect(callWith(client, AUDIT).params).toEqual([[OWNER], ["attach"], [ASSET], [LESSON], [null]]);
    expect(callWith(client, TRANSCRIPT).params).toEqual([LESSON]);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("audits detach for the live video a replacement displaces, then attach, in one INSERT, both by the owner", async () => {
    const client = world({ found: replacingRow });
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "attached" });
    expect(statementsOf(client)).toEqual([
      "BEGIN", FIND_ROW, LOCK_COURSE, LOCK_ROW, LOCK_ASSET, MOVE_ASSET, COMPLETE_RENDER, CHECKS, OWNER_ROW, LESSON_COURSE,
      ATTACH, expect.stringContaining(AUDIT), TRANSCRIPT, "COMMIT",
    ]);
    expect(callWith(client, ATTACH).params).toEqual([LESSON, ASSET, OWNER]);
    expect(callWith(client, AUDIT).params).toEqual([[OWNER, OWNER], ["detach", "attach"], [LIVE_ASSET, ASSET], [LESSON, LESSON], [null, null]]);
    // The displaced video is left ready and unlinked: only the audit row names it.
    const naming = client.calls.filter((call) => JSON.stringify(call.params).includes(LIVE_ASSET)).map((call) => call.sql);
    expect(naming).toEqual([expect.stringContaining(AUDIT)]);
  });

  it("writes detach only for a go-live that displaces a live video, and in no other outcome", async () => {
    // A first upload, a replacement, a refused replacement, an edit render, no row, and a lost race.
    expect(await auditedActions({})).toEqual([["attach"]]);
    expect(await auditedActions({ found: replacingRow })).toEqual([["detach", "attach"]]);
    expect(await auditedActions({ found: replacingRow, checks: facts({ same_university: false }) })).toEqual([["attach_refused"]]);
    expect(await auditedActions({ found: { ...liveRow, pending_asset_id: OLD_ASSET }, status: "ready" })).toEqual([]);
    expect(await auditedActions({ found: null })).toEqual([]);
    expect(await auditedActions({ found: replacingRow, renderMoves: false })).toEqual([]);
    // The full-length copy of a trimmed take, a transcode completing on the live asset (the TK design's T9).
    expect(await auditedActions({ found: liveRow, status: "ready", kind: "transcode" })).toEqual([]);
  });

  it("refuses a locked row whose live asset id is not a UUID before it writes anything, and rolls back", async () => {
    const client = world({ found: { ...pendingRow, asset_id: "not-a-uuid" } });
    expect(isRefusalOf(await rejectionOf(() => completeRender(render())), "asset_id")).toBe(true);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(ran(client, MOVE_ASSET)).toBe(false);
    expect(lessonWrites(client)).toEqual([]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("is the same run twice as once: the second call finds the render complete, rolls back and writes nothing", async () => {
    const client = connectTo(fakeClient([
      [FIND_ROW, (_params, asked) => [asked === 0 ? pendingRow : liveRow]],
      [LOCK_ROW, (_params, asked) => [asked === 0 ? pendingRow : liveRow]],
      [LOCK_ASSET, (_params, asked) => [{ status: asked === 0 ? "processing" : "ready" }]],
      [MOVE_ASSET, [{ id: ASSET }]],
      [COMPLETE_RENDER, (_params, asked) => (asked === 0 ? [{ id: RENDER }] : [])],
      [CHECKS, [facts()]],
      [OWNER_ROW, [account()]],
      [LESSON_COURSE, [ownedCourse]],
    ]));
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "attached" });
    expect(await completeRender(render())).toEqual(LOST);
    expect(lessonWrites(client)).toEqual([ATTACH, expect.stringContaining(AUDIT), TRANSCRIPT]);
    expect(statementsOf(client).filter((sql) => sql === "COMMIT" || sql === "ROLLBACK")).toEqual(["COMMIT", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(2);
  });

  it("asks canUploadForLesson about the owner, built from the owner's account, through the transaction's client", async () => {
    const client = world({ owner: account({ role: "admin" }), course: { owner_user_id: 99, university_id: UNI } });
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "attached" });
    expect(callWith(client, LESSON_COURSE).params).toEqual([LESSON]);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(completeRender).toHaveLength(1); // the render and an optional pool: no caller to mistake for the owner
  });

  it("compares the universities with IS NOT DISTINCT FROM, so a platform course takes a platform video", async () => {
    const client = world();
    await completeRender(render());
    expect(callWith(client, CHECKS).sql).toContain("c.university_id IS NOT DISTINCT FROM a.university_id");
  });

  const REFUSALS: readonly (readonly [string, World, GoLiveCheck, number | null])[] = [
    ["the lesson was deleted from the course", { checks: facts({ lesson_in_course: false }) }, "lesson_not_in_course", OWNER],
    ["the course and the asset's universities differ", { checks: facts({ same_university: false }) }, "university_mismatch", OWNER],
    ["the owner was deleted", { checks: facts({ owner_user_id: null }) }, "no_owner", null],
    ["the owner was removed", { owner: account({ role: "employee", university_id: null, university_status: null }) }, "owner_not_allowed", OWNER],
    ["the owner was moved to another university", { owner: account({ university_id: OTHER_UNI }) }, "owner_not_allowed", OWNER],
    ["the owner was made pending", { owner: account({ university_status: "pending" }) }, "owner_not_allowed", OWNER],
    ["the owner's account row is gone", { owner: null }, "owner_not_allowed", OWNER],
    ["the course was reassigned away from its tutor owner", { course: { owner_user_id: 99, university_id: UNI } }, "owner_not_allowed", OWNER],
    ["the checks find no course and asset row", { checks: null }, "lesson_not_in_course", null],
  ];

  it.each(REFUSALS)("refuses it when %s: clears the pointer, writes attach_refused and logs the check", async (_case, changes, check, auditUser) => {
    const client = world(changes);
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "attach_refused", check });
    expect(callWith(client, REFUSE).params).toEqual([LESSON, ASSET]);
    expect(callWith(client, AUDIT).params).toEqual([[auditUser], ["attach_refused"], [ASSET], [LESSON], [check]]);
    expect(lessonWrites(client)).toEqual([REFUSE, expect.stringContaining(AUDIT)]);
    expect(callWith(client, MOVE_ASSET).params.slice(1, 3)).toEqual(["ready", RENDER]); // it stays ready, unlinked
    expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(warn.mock.calls[0][0] as string)).toEqual({ event: "media_attach_refused", assetId: ASSET, lessonId: LESSON, check });
  });

  it("names the first check that fails, in the order lesson, university, owner, the owner's access", async () => {
    world({ checks: facts({ lesson_in_course: false, same_university: false, owner_user_id: null }) });
    expect(await completeRender(render())).toMatchObject({ check: "lesson_not_in_course" });
    const client = world({ checks: facts({ same_university: false, owner_user_id: null }) });
    expect(await completeRender(render())).toMatchObject({ check: "university_mismatch" });
    expect(ran(client, OWNER_ROW)).toBe(false);
  });

  it("deletes the lesson's transcript at go-live, after the pointer moves, and in no other outcome", async () => {
    const attached = world();
    await completeRender(render());
    expect(firstIndex(attached, TRANSCRIPT)).toBeGreaterThan(firstIndex(attached, ATTACH));
    const others: readonly World[] = [
      { found: liveRow, status: "ready" }, { found: null }, { checks: facts({ same_university: false }) }, { renderMoves: false },
      { found: liveRow, status: "ready", kind: "transcode" }, // the full-length copy (the TK design's T9)
    ];
    for (const changes of others) {
      const client = world(changes);
      await completeRender(render());
      expect(ran(client, TRANSCRIPT)).toBe(false);
    }
  });

  it("is the only media module that deletes a transcript, so an upload or a render in flight keeps it", () => {
    const folder = join(__dirname, "..", "..", "..", "src", "lib", "server", "media");
    const holders = readdirSync(folder).filter((name) => readFileSync(join(folder, name), "utf8").includes("lesson_transcripts"));
    expect(holders).toEqual(["go-live.ts"]);
  });

  it("locks courses, then lesson_media, then media_assets, then media_renders; its first read locks nothing", async () => {
    const client = world();
    await completeRender(render());
    const order = [LOCK_COURSE, LOCK_ROW, LOCK_ASSET, "UPDATE media_renders"].map((key) => firstIndex(client, key));
    expect(order.every((index, at) => index > 0 && (at === 0 || index > order[at - 1]))).toBe(true);
    expect(callWith(client, FIND_ROW).sql).not.toMatch(/FOR (UPDATE|SHARE)/);
    expect(firstIndex(client, FIND_ROW)).toBeLessThan(order[0]);
  });

  it.each<readonly [string, Row | null]>([
    ["replaced by another upload", { ...pendingRow, pending_asset_id: OLD_ASSET }],
    ["deleted by a course save", null],
    ["reset to another course", { ...pendingRow, course_slug: OTHER_COURSE }],
  ])("counts a row %s between the read and the lock as no row: the asset is made ready and left unlinked", async (_case, locked) => {
    const client = world({ locked });
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "unlinked" });
    expect(lessonWrites(client)).toEqual([]);
    expect(ran(client, CHECKS)).toBe(false);
    expect(callWith(client, MOVE_ASSET).params[1]).toBe("ready");
  });
});

describe("completeRender for the live asset (an edit render)", () => {
  it("flips the asset's current render and duration with no pointer change", async () => {
    const client = world({ found: liveRow, status: "ready", kind: "edit" });
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "render_flipped" });
    // Changed on purpose (the TK design's T9): a ready asset reads the completing render's kind after its lock, since a
    // transcode completing there is a trimmed take's full-length copy, which must never move the pointer. An edit flips as before.
    expect(statementsOf(client)).toEqual(["BEGIN", FIND_ROW, LOCK_COURSE, LOCK_ROW, LOCK_ASSET, KIND, MOVE_ASSET, COMPLETE_RENDER, "COMMIT"]);
    expect(callWith(client, KIND).params).toEqual([RENDER, ASSET]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "ready", RENDER, DURATION, [...ASSET_TRANSITIONS.edit_render_completes.from]]);
    expect(warn).not.toHaveBeenCalled();
  });
});

// The TK design's T9 and its risk 1: a transcode that completes on a ready asset is the full-length copy of a take the
// recorder trimmed (copy-render.ts queues it). It is stored for the editor and automatic captions, and never shown to
// learners: no pointer, length or lesson changes, and no audit row. This is the one thing that keeps the copy from them.
describe("completeRender for the full-length copy (a transcode completing on a ready asset)", () => {
  const COPY_RENDITIONS = Object.freeze(["master_360p.m3u8"]);
  const COPY_PLAYLISTS = Object.freeze({ "master_360p.m3u8": "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-ENDLIST\n" });
  const COPY_LENGTH = 761_000;
  const copy = (): FinishedRender => render({
    mediaPlaylists: COPY_PLAYLISTS, renditions: COPY_RENDITIONS, durationMs: COPY_LENGTH, posterKey: null,
  });

  it("stores the copy on the live asset: completes the render, moves no pointer, writes no audit row, and answers copy_stored", async () => {
    const client = world({ found: liveRow, status: "ready", kind: "transcode" });
    expect(await completeRender(copy())).toEqual({ ok: true, outcome: "copy_stored" });
    expect(statementsOf(client)).toEqual(["BEGIN", FIND_ROW, LOCK_COURSE, LOCK_ROW, LOCK_ASSET, KIND, COMPLETE_RENDER, "COMMIT"]);
    expect(callWith(client, KIND).params).toEqual([RENDER, ASSET]);
    expect(callWith(client, COMPLETE_RENDER).params).toEqual([
      RENDER, ASSET, MASTER, JSON.stringify(COPY_PLAYLISTS), JSON.stringify(COPY_RENDITIONS), COPY_LENGTH, null,
    ]);
    // No MOVE_ASSET_SQL, so current_render_id and duration_ms stay the trimmed version's.
    expect(ran(client, "UPDATE media_assets")).toBe(false);
    expect(lessonWrites(client)).toEqual([]);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stores the copy the same way on a ready asset no row names", async () => {
    const client = world({ found: null, status: "ready", kind: "transcode" });
    expect(await completeRender(copy())).toEqual({ ok: true, outcome: "copy_stored" });
    expect(statementsOf(client)).toEqual(["BEGIN", FIND_ROW, LOCK_ASSET, KIND, COMPLETE_RENDER, "COMMIT"]);
    expect(lessonWrites(client)).toEqual([]);
  });

  it("commits before the link's checks: a ready asset still named as a lesson's pending upload is neither attached nor refused", async () => {
    const client = world({ found: pendingRow, status: "ready", kind: "transcode" });
    expect(await completeRender(copy())).toEqual({ ok: true, outcome: "copy_stored" });
    expect([ran(client, CHECKS), ran(client, OWNER_ROW), lessonWrites(client)]).toEqual([false, false, []]);
    expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
  });

  it("still flips an edit render completing on the ready asset: the copy rule is the render's kind, never the asset's", async () => {
    const client = world({ found: liveRow, status: "ready", kind: "edit" });
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "render_flipped" });
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "ready", RENDER, DURATION, ["ready"]]);
  });

  it.each(["edit", "transcode"])(
    "attaches a first version of kind %s completing on a processing asset with its own id and length, reading no kind",
    async (kind) => {
      // A take the recorder trimmed completes its first version as an edit (the TK design's T6), on the asset's processing edge.
      const client = world({ kind });
      expect(await completeRender(render())).toEqual({ ok: true, outcome: "attached" });
      expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "ready", RENDER, DURATION, ["processing"]]);
      expect(ran(client, KIND)).toBe(false);
      expect(lessonWrites(client)).toEqual([ATTACH, expect.stringContaining(AUDIT), TRANSCRIPT]);
    },
  );

  it("is the same run twice as once: the second call finds the copy complete, rolls back and writes nothing", async () => {
    const client = connectTo(fakeClient([
      [FIND_ROW, [liveRow]], [LOCK_ROW, [liveRow]], [LOCK_ASSET, [{ status: "ready" }]], [KIND, [{ kind: "transcode" }]],
      [COMPLETE_RENDER, (_params, asked) => (asked === 0 ? [{ id: RENDER }] : [])],
    ]));
    expect(await completeRender(copy())).toEqual({ ok: true, outcome: "copy_stored" });
    expect(await completeRender(copy())).toEqual(LOST);
    expect(statementsOf(client).filter((sql) => sql === "COMMIT" || sql === "ROLLBACK")).toEqual(["COMMIT", "ROLLBACK"]);
    expect(ran(client, "UPDATE media_assets")).toBe(false);
    expect(lessonWrites(client)).toEqual([]);
    expect(client.release).toHaveBeenCalledTimes(2);
  });

  it("rolls back, moving nothing, when the kind read finds no render of this asset", async () => {
    const client = world({ found: liveRow, status: "ready", kind: null });
    expect(await completeRender(copy())).toEqual(LOST);
    expect(statementsOf(client).slice(-2)).toEqual([KIND, "ROLLBACK"]);
    expect([ran(client, "UPDATE media_assets"), ran(client, COMPLETE_RENDER)]).toEqual([false, false]);
  });

  it("rolls back when the copy is no longer submitted, moving nothing", async () => {
    const client = world({ found: liveRow, status: "ready", kind: "transcode", renderMoves: false });
    expect(await completeRender(copy())).toEqual(LOST);
    expect(statementsOf(client).slice(-2)).toEqual([COMPLETE_RENDER, "ROLLBACK"]);
    expect(ran(client, "UPDATE media_assets")).toBe(false);
  });

  // Fails closed: a kind no render may have is refused, never read as an edit that would flip learners onto it.
  it.each<readonly [string, Row]>([["an asset's kind", { kind: "video" }], ["another case", { kind: "TRANSCODE" }], ["none", { kind: null }]])(
    "refuses a damaged kind, %s, and rolls back with nothing written",
    async (_label, row) => {
      const client = connectTo(fakeClient([
        [FIND_ROW, [liveRow]], [LOCK_ROW, [liveRow]], [LOCK_ASSET, [{ status: "ready" }]], [KIND, [row]],
        [MOVE_ASSET, [{ id: ASSET }]], [COMPLETE_RENDER, [{ id: RENDER }]],
      ]));
      expect(isRefusalOf(await rejectionOf(() => completeRender(copy())), "kind")).toBe(true);
      expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
      expect([ran(client, "UPDATE media_assets"), ran(client, COMPLETE_RENDER)]).toEqual([false, false]);
    },
  );

  it("locks courses, then lesson_media, then media_assets before it reads the kind and completes the render", async () => {
    const client = world({ found: liveRow, status: "ready", kind: "transcode" });
    await completeRender(copy());
    const order = [LOCK_COURSE, LOCK_ROW, LOCK_ASSET, KIND, "UPDATE media_renders"].map((key) => firstIndex(client, key));
    expect(order.every((index, at) => index > 0 && (at === 0 || index > order[at - 1]))).toBe(true);
    expect(callWith(client, KIND).sql).not.toMatch(/FOR (UPDATE|SHARE)/);
  });
});

describe("completeRender for an asset no row names", () => {
  it("stores the render and makes the asset ready, unlinked, without locking a course or a row", async () => {
    const client = world({ found: null });
    expect(await completeRender(render())).toEqual({ ok: true, outcome: "unlinked" });
    expect(statementsOf(client)).toEqual(["BEGIN", FIND_ROW, LOCK_ASSET, MOVE_ASSET, COMPLETE_RENDER, "COMMIT"]);
    expect(callWith(client, MOVE_ASSET).params).toEqual([ASSET, "ready", RENDER, DURATION, [...ASSET_TRANSITIONS.first_render_complete.from]]);
  });

  it("stores a render with no duration or poster as nulls", async () => {
    const client = world({ found: null });
    await completeRender(render({ durationMs: null, posterKey: null }));
    expect(callWith(client, MOVE_ASSET).params[3]).toBeNull();
    expect(callWith(client, COMPLETE_RENDER).params.slice(5)).toEqual([null, null]);
  });
});

describe("completeRender losing the race", () => {
  it("completes the render only along job_complete_confirmed, and only the asset's own render", () => {
    const { from, to } = RENDER_TRANSITIONS.job_complete_confirmed;
    expect(COMPLETE_RENDER).toContain(`SET status = '${to}'`);
    expect(from).toEqual(["submitted"]);
    expect(COMPLETE_RENDER).toContain(`AND asset_id = $2 AND status = '${from[0]}'`);
  });

  it.each<readonly [string, World]>([
    ["the render is no longer submitted, or is another asset's", { renderMoves: false }],
    ["the asset's update finds no row", { assetMoves: false }],
    ["the asset is gone or deleted", { status: null }],
    ["the asset is failed", { status: "failed" }],
    ["the asset is deleting", { status: "deleting" }],
    ["the asset is uploaded", { status: "uploaded" }],
    ["the asset is quarantined", { status: "quarantined" }],
  ])("rolls back and reports it when %s", async (_case, changes) => {
    const client = world(changes);
    expect(await completeRender(render())).toEqual(LOST);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(lessonWrites(client)).toEqual([]);
    expect(ran(client, CHECKS)).toBe(false);
  });

  it("never moves an asset whose status has no completion edge", async () => {
    const client = world({ status: "failed" });
    await completeRender(render());
    expect(ran(client, MOVE_ASSET) || ran(client, COMPLETE_RENDER)).toBe(false);
  });
});

describe("completeRender's transaction", () => {
  it("rolls back, releases and rethrows when a statement fails, and logs nothing", async () => {
    const client = connectTo(fakeClient([
      [FIND_ROW, [pendingRow]], [LOCK_ROW, [pendingRow]], [LOCK_ASSET, [{ status: "processing" }]], [MOVE_ASSET, [{ id: ASSET }]],
      [COMPLETE_RENDER, [{ id: RENDER }]], [CHECKS, [facts({ same_university: false })]], [REFUSE, new Error("connection reset")],
    ]));
    expect(await rejectionOf(() => completeRender(render()))).toEqual(new Error("connection reset"));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("logs a refusal only after its commit", async () => {
    connectTo(fakeClient([
      [FIND_ROW, [pendingRow]], [LOCK_ROW, [pendingRow]], [LOCK_ASSET, [{ status: "processing" }]], [MOVE_ASSET, [{ id: ASSET }]],
      [COMPLETE_RENDER, [{ id: RENDER }]], [CHECKS, [facts({ owner_user_id: null })]], ["COMMIT", new Error("commit failed")],
    ]));
    expect(await rejectionOf(() => completeRender(render()))).toEqual(new Error("commit failed"));
    expect(warn).not.toHaveBeenCalled();
  });

  it("takes its connection from the pool it is given", async () => {
    const client = fakeClient([[LOCK_ASSET, [{ status: "processing" }]], [MOVE_ASSET, [{ id: ASSET }]], [COMPLETE_RENDER, [{ id: RENDER }]]]);
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await completeRender(render(), loose<TransactionPool>(pool))).toEqual({ ok: true, outcome: "unlinked" });
    expect(poolConnect).not.toHaveBeenCalled();
  });
});

describe("completeRender's input", () => {
  const many = (count: number): Readonly<Record<string, string>> =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`master_${index}.m3u8`, "#EXTM3U\n"]));

  it("accepts 32 renditions, playlists of exactly 1 MiB, a zero duration and the largest INT duration", async () => {
    const big = "#".repeat(MIB);
    for (const durationMs of [0, 2_147_483_647]) {
      world({ found: null });
      const playlists = { ...many(31), "master_big.m3u8": big };
      await expect(completeRender(render({ masterPlaylist: big, mediaPlaylists: playlists, renditions: Object.keys(playlists), durationMs })))
        .resolves.toEqual({ ok: true, outcome: "unlinked" });
    }
  });

  const BAD: readonly (readonly [string, Partial<Record<keyof FinishedRender, unknown>>])[] = [
    ["assetId", { assetId: "x" }],
    ["renderId", { renderId: RENDER.toUpperCase() }],
    ["masterPlaylist", { masterPlaylist: "" }],
    ["masterPlaylist", { masterPlaylist: "#".repeat(MIB + 1) }],
    ["masterPlaylist", { masterPlaylist: "é".repeat(MIB / 2 + 1) }],
    ["masterPlaylist", { masterPlaylist: 42 }],
    ["mediaPlaylists", { mediaPlaylists: {}, renditions: [] }],
    ["mediaPlaylists", { mediaPlaylists: null }],
    ["mediaPlaylists", { mediaPlaylists: ["#EXTM3U"] }],
    ["mediaPlaylists", { mediaPlaylists: { "master_1080p.m3u8": "" }, renditions: ["master_1080p.m3u8"] }],
    ["mediaPlaylists", { mediaPlaylists: { "master_1080p.m3u8": 7 }, renditions: ["master_1080p.m3u8"] }],
    ["mediaPlaylists", { mediaPlaylists: { "master 1080p.m3u8": "#EXTM3U\n" }, renditions: ["master 1080p.m3u8"] }],
    ["mediaPlaylists", { mediaPlaylists: many(33), renditions: Object.keys(many(33)) }],
    // C40: only a name MediaConvert writes flat in hls/, and never the one the playlist route serves from the stored master.
    ["mediaPlaylists", { mediaPlaylists: { "master.m3u8": "#EXTM3U\n" }, renditions: ["master.m3u8"] }],
    ["mediaPlaylists", { mediaPlaylists: { "hls/master_1080p.m3u8": "#EXTM3U\n" }, renditions: ["hls/master_1080p.m3u8"] }],
    ["mediaPlaylists", { mediaPlaylists: { "master_1080p.ts": "#EXTM3U\n" }, renditions: ["master_1080p.ts"] }],
    ["mediaPlaylists", { mediaPlaylists: { "-master.m3u8": "#EXTM3U\n" }, renditions: ["-master.m3u8"] }],
    ["mediaPlaylists", { mediaPlaylists: { ".m3u8": "#EXTM3U\n" }, renditions: [".m3u8"] }],
    ["renditions", { renditions: RENDITIONS.slice(1) }],
    ["renditions", { renditions: [RENDITIONS[0], RENDITIONS[0]] }],
    ["renditions", { renditions: [RENDITIONS[0], "master_360p.m3u8"] }],
    ["renditions", { renditions: RENDITIONS[0] }],
    ["renditions", { renditions: [RENDITIONS[0], 2] }],
    ["durationMs", { durationMs: -1 }],
    ["durationMs", { durationMs: 1.5 }],
    ["durationMs", { durationMs: 2_147_483_648 }],
    ["durationMs", { durationMs: "754000" }],
    ["durationMs", { durationMs: undefined }],
    ["posterKey", { posterKey: "" }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${OTHER_RENDER}/posters/poster.jpg` }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/poster one.jpg` }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/${"p".repeat(1024)}.jpg` }],
    ["posterKey", { posterKey: undefined }],
    // C40: anchored as playback.ts anchors a key, so merely holding the folder is not enough.
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/sub/poster.jpg` }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/` }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/../hls/master.m3u8` }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/poster..jpg` }],
    ["posterKey", { posterKey: `dev-name/assets/${ASSET}/renders/${RENDER}/posters/.poster.jpg` }],
    ["posterKey", { posterKey: `x/dev-name/assets/${ASSET}/renders/${RENDER}/posters/poster.jpg` }],
    ["posterKey", { posterKey: `/assets/${ASSET}/renders/${RENDER}/posters/poster.jpg` }],
    ["posterKey", { posterKey: `dev-name/assets/${OLD_ASSET}/renders/${OTHER_RENDER}/assets/${ASSET}/renders/${RENDER}/posters/poster.jpg` }],
  ];

  it.each(BAD)("refuses a bad %s before it takes a connection", async (field, change) => {
    expect(isRefusalOf(await rejectionOf(() => completeRender(render(change))), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("refuses the profile's master playlist as a rendition, so its own literal stays the profile's", async () => {
    const playlists = { [LECTURE_V1_MASTER_PLAYLIST]: "#EXTM3U\n", ...PLAYLISTS };
    const bad = render({ mediaPlaylists: playlists, renditions: Object.keys(playlists) });
    expect(isRefusalOf(await rejectionOf(() => completeRender(bad)), "mediaPlaylists")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("anchors the poster key as playback.ts does: no key prefix or one folder, then one file in this render's posters/", async () => {
    world({ found: null });
    await expect(completeRender(render({ posterKey: `assets/${ASSET}/renders/${RENDER}/posters/poster.0000001.jpg` })))
      .resolves.toEqual({ ok: true, outcome: "unlinked" });
    const deeper = `dev-name/more/assets/${ASSET}/renders/${RENDER}/posters/poster.0000001.jpg`;
    expect(isRefusalOf(await rejectionOf(() => completeRender(render({ posterKey: deeper }))), "posterKey")).toBe(true);
  });

  it.each([null, "render"])("refuses the render %p", async (bad) => {
    expect(isRefusalOf(await rejectionOf(() => completeRender(loose<FinishedRender>(bad))), "render")).toBe(true);
  });
});
