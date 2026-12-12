// The lesson media readers and the course-save clean-up (plan task 2.3, amendment 9): the status
// route's view of a lesson (2.6), the live video for playback (2.9), and the rows a course save
// removes (2.7). None opens a transaction; cleanLessonMedia runs inside the save's.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { QueryClient } from "@/lib/server/media/authorization";
import {
  cleanLessonMedia, getLessonMediaState, getLiveMedia, lessonsToClean, type LessonFormat,
} from "@/lib/server/media/lesson-media";
import { isRefusalOf, loose, refusesNaming } from "./fixtures/errors";
import {
  ASSET, COURSE, CREATED, LESSON, LIVE_ASSET, OTHER_RENDER, OWNER, RENDER, fakeClient, poolAnswers, poolConnect, poolQuery, rejectionOf,
  resetPool, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const STATE = "SELECT l.title, c.title AS course_title, "
  + "la.status AS live_status, la.source AS live_source, la.file_name AS live_file_name, la.duration_ms AS live_duration_ms, "
  + "la.id AS live_id, la.source_key AS live_source_key, la.current_render_id AS live_current_render_id, cr.kind AS live_current_kind, "
  + "lr.id AS live_render_id, lr.kind AS live_render_kind, lr.status AS live_render_status, lr.job_id AS live_render_job_id, "
  + "lr.created_at AS live_render_created_at, lr.edit AS live_render_edit, "
  + "(lr.status = 'submitted' AND (lr.checked_at IS NULL OR lr.checked_at <= NOW() - INTERVAL '15 seconds')) AS live_render_claimable, "
  + "(lr.status = 'queued' AND lr.job_id IS NULL AND lr.created_at <= NOW() - INTERVAL '10 minutes') AS live_render_queued_too_long, "
  // Added on purpose (the TK design's T10): whether the live asset has its full-length copy, by the copy rule
  // full-length-copy.ts states. A take the recorder trimmed goes live without one, and Edit video waits for it.
  + "EXISTS (SELECT 1 FROM media_renders WHERE asset_id = la.id AND kind = 'transcode' AND status = 'complete') AS live_has_copy, "
  + "pa.id AS pending_id, pa.status AS pending_status, pa.source AS pending_source, pa.file_name AS pending_file_name, "
  + "pa.source_bytes AS pending_size_bytes, pa.created_at AS pending_created_at, pa.owner_user_id AS pending_owner_user_id, "
  + "pa.source_key AS pending_source_key, "
  + "(pa.status IN ('awaiting_upload', 'uploading') AND pa.created_at <= NOW() - INTERVAL '3 days') AS pending_expired, "
  + "(SELECT COALESCE(SUM(up.size_bytes), 0) FROM media_upload_parts up WHERE up.asset_id = pa.id) AS uploaded_bytes, "
  + "r.id AS render_id, r.status AS render_status, r.error_code AS render_error_code, r.job_id AS render_job_id, "
  + "(r.status = 'submitted' AND (r.checked_at IS NULL OR r.checked_at <= NOW() - INTERVAL '15 seconds')) AS render_claimable, "
  + "(r.status = 'queued' AND r.job_id IS NULL AND r.created_at <= NOW() - INTERVAL '10 minutes') AS render_queued_too_long "
  + "FROM course_lessons l JOIN courses c ON c.slug = l.course_slug "
  + "LEFT JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug "
  + "LEFT JOIN media_assets la ON la.id = lm.asset_id "
  + "LEFT JOIN media_renders cr ON cr.id = la.current_render_id AND cr.asset_id = la.id "
  + "LEFT JOIN media_assets pa ON pa.id = lm.pending_asset_id "
  + "LEFT JOIN LATERAL (SELECT id, status, error_code, job_id, checked_at, created_at FROM media_renders WHERE asset_id = pa.id "
  + "ORDER BY created_at DESC, id DESC LIMIT 1) r ON TRUE "
  + "LEFT JOIN LATERAL (SELECT id, kind, status, job_id, checked_at, created_at, edit FROM media_renders WHERE asset_id = la.id "
  + "ORDER BY created_at DESC, id DESC LIMIT 1) lr ON TRUE "
  + "WHERE l.id = $1";
const LIVE = "SELECT a.id AS asset_id, r.id AS render_id, r.master_playlist, r.media_playlists, r.renditions, r.content_key_wrapped, r.poster_key, "
  + "r.kind AS render_kind, r.edit AS render_edit "
  + "FROM course_lessons l JOIN courses c ON c.slug = l.course_slug "
  + "JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug "
  + "JOIN media_assets a ON a.id = lm.asset_id "
  + "JOIN media_renders r ON r.id = a.current_render_id AND r.asset_id = a.id "
  + "WHERE l.id = $1 AND a.status = 'ready' AND a.deleted_at IS NULL AND r.status = 'complete' "
  + "AND a.university_id IS NOT DISTINCT FROM c.university_id";
const CLEAN = "DELETE FROM lesson_media WHERE course_slug = $1 AND lesson_id = ANY($2::text[]) RETURNING lesson_id, asset_id";
const AUDIT = "INSERT INTO media_audit";

const client = (answers: Parameters<typeof fakeClient>[0] = []): FakeClient => fakeClient(answers);
const asClient = (fake: FakeClient): QueryClient => loose<QueryClient>(fake);

const JOB = "1671476818694-phptj0";
const SOURCE_KEY = `dev-test/assets/${ASSET}/source.mp4`;
const LIVE_KEY = `dev-test/assets/${LIVE_ASSET}/source.webm`;
const lessonOnly: Row = {
  title: "Week 1", course_title: "Intro", live_status: null, live_source: null, live_file_name: null, live_duration_ms: null,
  live_id: null, live_source_key: null, live_current_render_id: null, live_current_kind: null, live_render_id: null, live_render_kind: null,
  live_render_status: null, live_render_job_id: null, live_render_created_at: null, live_render_edit: null,
  live_render_claimable: null, live_render_queued_too_long: null, live_has_copy: false,
  pending_id: null, pending_status: null, pending_source: null, pending_file_name: null, pending_size_bytes: null,
  pending_created_at: null, pending_owner_user_id: null, pending_source_key: null, pending_expired: null, uploaded_bytes: "0",
  render_id: null, render_status: null, render_error_code: null, render_job_id: null, render_claimable: null,
  render_queued_too_long: null,
};
const withBoth = (changes: Row = {}): Row => ({
  ...lessonOnly,
  live_status: "ready", live_source: "recording", live_file_name: "take 2.webm", live_duration_ms: 754_000,
  live_id: LIVE_ASSET, live_source_key: LIVE_KEY, live_current_render_id: OTHER_RENDER, live_current_kind: "transcode",
  // Its first version, a transcode, is its full-length copy.
  live_has_copy: true,
  pending_id: ASSET, pending_status: "processing", pending_source: "file", pending_file_name: "lecture.mp4",
  pending_size_bytes: "6442450944", pending_created_at: CREATED, pending_owner_user_id: OWNER, pending_source_key: SOURCE_KEY,
  pending_expired: false, uploaded_bytes: "6442450944", render_id: RENDER, render_status: "submitted", render_error_code: null,
  render_job_id: JOB, render_claimable: true, render_queued_too_long: false,
  ...changes,
});
// An upload with no render yet: the LATERAL finds none, so every render column, flags included, is null.
const noRender: Row = {
  render_id: null, render_status: null, render_error_code: null, render_job_id: null, render_claimable: null, render_queued_too_long: null,
};

describe("getLessonMediaState", () => {
  it("reads the lesson, its live video and its pending upload in one statement, through the client it is given", async () => {
    const fake = client([[STATE, [withBoth()]]]);
    expect(await getLessonMediaState(LESSON, asClient(fake))).toEqual({
      lesson: { title: "Week 1", courseTitle: "Intro" },
      live: {
        assetId: LIVE_ASSET, status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, newVersion: null,
        renderId: null, jobId: null, claimable: false, queuedTooLong: false, sourceKey: LIVE_KEY, currentRenderId: OTHER_RENDER, edited: false,
        // Added on purpose (the TK design's T10): server-only, for the status read's copy step and editWaits.
        hasCopy: true, copyStatus: null,
      },
      pending: {
        assetId: ASSET, status: "processing", renderStatus: "submitted", errorCode: null, source: "file", fileName: "lecture.mp4",
        sizeBytes: 6_442_450_944, uploadedBytes: 6_442_450_944, createdAt: CREATED.toISOString(), expired: false, ownerUserId: OWNER,
        renderId: RENDER, jobId: JOB, claimable: true, queuedTooLong: false, sourceKey: SOURCE_KEY,
      },
    });
    expect(fake.calls).toEqual([{ sql: STATE, params: [LESSON] }]);
  });

  it("C41: gives the reconcile what it needs: the newest render's id and job, whether it is due for a check, and the original", async () => {
    const stuck = await getLessonMediaState(LESSON, asClient(client([[STATE, [withBoth({
      render_status: "queued", render_job_id: null, render_claimable: false, render_queued_too_long: true,
    })]]])));
    expect(stuck?.pending).toMatchObject({
      renderId: RENDER, renderStatus: "queued", jobId: null, claimable: false, queuedTooLong: true, sourceKey: SOURCE_KEY,
    });
    const unborn = await getLessonMediaState(LESSON, asClient(client([[STATE, [withBoth({ pending_status: "uploading", ...noRender })]]])));
    expect(unborn?.pending).toMatchObject({ renderId: null, renderStatus: null, jobId: null, claimable: false, queuedTooLong: false });
  });

  it.each<readonly [string, unknown]>([["text", "t"], ["a number", 1], ["null", null]])(
    "reads a due flag given as %s as false, so only a true flag can start a check",
    async (_label, flag) => {
      const state = await getLessonMediaState(LESSON, asClient(client([[STATE, [withBoth({ render_claimable: flag, render_queued_too_long: flag })]]])));
      expect(state?.pending).toMatchObject({ claimable: false, queuedTooLong: false });
    },
  );

  it("gives null for a lesson that is in no course", async () => {
    expect(await getLessonMediaState(LESSON, asClient(client()))).toBeNull();
  });

  it("gives null live and pending parts for a lesson with no media row", async () => {
    const state = await getLessonMediaState(LESSON, asClient(client([[STATE, [lessonOnly]]])));
    expect(state).toEqual({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: null, pending: null });
    expect(Object.isFrozen(state)).toBe(true);
  });

  it("reports an expired open upload with its uploaded bytes, a failed render's code, and an upload with no render yet", async () => {
    const expired = await getLessonMediaState(LESSON, asClient(client([[STATE, [withBoth({
      live_status: null, pending_status: "uploading", pending_expired: true, uploaded_bytes: "16777216", ...noRender,
      pending_size_bytes: null, pending_file_name: null, pending_owner_user_id: null,
    })]]])));
    expect(expired?.live).toBeNull();
    expect(expired?.pending).toMatchObject({
      status: "uploading", expired: true, uploadedBytes: 16_777_216, renderStatus: null, errorCode: null, sizeBytes: null,
      fileName: null, ownerUserId: null, renderId: null, claimable: false, queuedTooLong: false,
    });
    const failed = await getLessonMediaState(LESSON, asClient(client([[STATE, [withBoth({ render_status: "error", render_error_code: "job_error" })]]])));
    expect(failed?.pending).toMatchObject({ renderStatus: "error", errorCode: "job_error" });
  });

  it("reads only the media row of the lesson's current course, sums the parts and takes the pending asset's newest render", async () => {
    const fake = client();
    await getLessonMediaState(LESSON, asClient(fake));
    const { sql } = fake.calls[0];
    expect(sql).toContain("lm.lesson_id = l.id AND lm.course_slug = l.course_slug");
    expect(sql).toContain("COALESCE(SUM(up.size_bytes), 0)");
    expect(sql).toContain("WHERE asset_id = pa.id ORDER BY created_at DESC, id DESC LIMIT 1");
    expect(sql).toContain("pa.created_at <= NOW() - INTERVAL '3 days'");
    expect(sql).not.toMatch(/FOR (UPDATE|SHARE)/);
  });

  it("C41: marks a render claimable by the claim's own 15-second rule, and a queued one overdue after 10 minutes with no job id", async () => {
    const fake = client();
    await getLessonMediaState(LESSON, asClient(fake));
    const { sql } = fake.calls[0];
    expect(sql).toContain("(SELECT id, status, error_code, job_id, checked_at, created_at FROM media_renders WHERE asset_id = pa.id");
    // The same condition markRenderChecked claims under (repository.ts), so a claimable render's claim can be won.
    expect(sql).toContain("r.status = 'submitted' AND (r.checked_at IS NULL OR r.checked_at <= NOW() - INTERVAL '15 seconds')");
    expect(sql).toContain("r.status = 'queued' AND r.job_id IS NULL AND r.created_at <= NOW() - INTERVAL '10 minutes'");
  });

  it("uses the shared pool's query when given no client, and takes no connection", async () => {
    const pool = poolAnswers([[STATE, [lessonOnly]]]);
    expect(await getLessonMediaState(LESSON)).toMatchObject({ live: null, pending: null });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Row]>([
    ["title", { title: null }],
    ["live_status", { live_status: "bogus" }],
    ["live_source", { live_source: "camera" }],
    ["pending_id", { pending_id: "x" }],
    ["pending_status", { pending_status: "bogus" }],
    ["render_status", { render_status: "bogus" }],
    ["uploaded_bytes", { uploaded_bytes: "-1" }],
    ["pending_created_at", { pending_created_at: "yesterday" }],
    ["render_id", { render_id: "x" }],
    ["render_job_id", { render_job_id: "job/1" }],
    ["pending_source_key", { pending_source_key: 42 }],
  ])("refuses a damaged %s", async (column, changes) => {
    const fake = client([[STATE, [withBoth(changes)]]]);
    expect(isRefusalOf(await rejectionOf(() => getLessonMediaState(LESSON, asClient(fake))), column)).toBe(true);
  });

  it("refuses a bad lesson id and a bad client before any query", async () => {
    const fake = client();
    expect(isRefusalOf(await rejectionOf(() => getLessonMediaState("lesson/1", asClient(fake))), "lessonId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => getLessonMediaState(LESSON, loose<QueryClient>(null))), "client")).toBe(true);
    expect(fake.query).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

// The TK design's T10: a take the recorder trimmed goes live on an edit render with no complete transcode, so the
// status read queues its full-length copy and follows it. Both fields are server-only, as the reconcile's are.
describe("getLessonMediaState: the live video's full-length copy", () => {
  const COPY_JOB = "1671476818694-copy01";
  /** A trimmed take live on its first version, an edit (OTHER_RENDER), whose newest render is the copy (RENDER), a transcode. */
  const copyRow = (changes: Row = {}): Row => withBoth({
    live_current_kind: "edit", live_has_copy: false, live_render_id: RENDER, live_render_kind: "transcode", live_render_status: "submitted",
    live_render_job_id: COPY_JOB, live_render_created_at: CREATED, live_render_edit: null, live_render_claimable: true,
    live_render_queued_too_long: false, ...changes,
  });
  const liveOf = async (row: Row) => (await getLessonMediaState(LESSON, asClient(client([[STATE, [row]]]))))?.live;

  it("asks whether the live asset has a complete transcode by the copy rule, under its own name", async () => {
    const fake = client();
    await getLessonMediaState(LESSON, asClient(fake));
    expect(fake.calls[0].sql).toContain(
      "EXISTS (SELECT 1 FROM media_renders WHERE asset_id = la.id AND kind = 'transcode' AND status = 'complete') AS live_has_copy",
    );
  });

  it.each<readonly [string, unknown, boolean]>([
    ["true", true, true], ["false", false, false], ["null", null, false], ["text", "t", false], ["a number", 1, false],
  ])("reads hasCopy from a flag given as %s, so only a true flag says the copy is there", async (_label, flag, hasCopy) => {
    expect((await liveOf(withBoth({ live_has_copy: flag })))?.hasCopy).toBe(hasCopy);
  });

  it.each(["queued", "submitted", "complete", "error", "canceled"])(
    "reports a %s transcode that isn't the current render as the copy's status, with what the reconcile needs, and never as a new version",
    async (status) => {
      const live = await liveOf(copyRow({ live_render_status: status, live_render_claimable: false }));
      expect(live).toMatchObject({ copyStatus: status, newVersion: null, renderId: RENDER, jobId: COPY_JOB, hasCopy: false, edited: true });
    },
  );

  it("passes the copy's due flags on, as for a new version: claimable when submitted and unchecked, overdue when queued too long", async () => {
    expect(await liveOf(copyRow())).toMatchObject({ copyStatus: "submitted", claimable: true, queuedTooLong: false });
    const stuck = copyRow({ live_render_status: "queued", live_render_job_id: null, live_render_claimable: false, live_render_queued_too_long: true });
    expect(await liveOf(stuck)).toMatchObject({ copyStatus: "queued", jobId: null, claimable: false, queuedTooLong: true });
  });

  it.each<readonly [string, Row]>([
    ["is the current render", { live_render_id: OTHER_RENDER, live_render_kind: "edit", live_render_status: "complete", live_render_edit: { kept: [] } }],
    ["is a transcode that is the current render, a file's first version", { live_current_kind: "transcode", live_render_id: OTHER_RENDER }],
    ["is an edit, a new version", { live_render_kind: "edit", live_render_edit: { kept: [{ startMs: 0, endMs: 1_000 }] } }],
    ["is none: the LATERAL finds no row", {
      live_render_id: null, live_render_kind: null, live_render_status: null, live_render_job_id: null, live_render_created_at: null,
      live_render_claimable: null, live_render_queued_too_long: null,
    }],
  ])("gives no copy status when the newest render %s", async (_label, changes) => {
    expect((await liveOf(copyRow(changes)))?.copyStatus).toBeNull();
  });

  it("refuses a damaged status on the copy, which the reconcile would be handed", async () => {
    expect(isRefusalOf(await rejectionOf(() => liveOf(copyRow({ live_render_status: "bogus" }))), "live_render_status")).toBe(true);
  });
});

describe("getLiveMedia", () => {
  const KEY = Buffer.alloc(45, 7);
  const PLAYLISTS = { "master_1080p.m3u8": "#EXTM3U\n#EXT-X-ENDLIST\n" };
  const liveRow = (changes: Row = {}): Row => ({
    asset_id: LIVE_ASSET, render_id: RENDER, master_playlist: "#EXTM3U\nmaster_1080p.m3u8\n", media_playlists: PLAYLISTS,
    renditions: ["master_1080p.m3u8"], content_key_wrapped: KEY, poster_key: "dev-name/poster.jpg", render_kind: "transcode", render_edit: null,
    ...changes,
  });
  // A cut list as the edit route stores it: lesson-media-edit.test.ts's spans, off whole frames.
  const KEPT = [{ startMs: 1_050, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];

  it("gives the live asset and its current render: playlists, a copy of the wrapped key and the poster", async () => {
    const fake = client([[LIVE, [liveRow()]]]);
    const live = await getLiveMedia(LESSON, asClient(fake));
    expect(live).toEqual({
      assetId: LIVE_ASSET, renderId: RENDER, masterPlaylist: "#EXTM3U\nmaster_1080p.m3u8\n", mediaPlaylists: PLAYLISTS,
      renditions: ["master_1080p.m3u8"], contentKeyWrapped: new Uint8Array(45).fill(7), posterKey: "dev-name/poster.jpg", edited: false,
      kept: null,
    });
    expect(live?.contentKeyWrapped).not.toBe(KEY);
    expect(Object.isFrozen(live?.mediaPlaylists) && Object.isFrozen(live?.renditions)).toBe(true);
    expect(fake.calls).toEqual([{ sql: LIVE, params: [LESSON] }]);
  });

  it("gives null when the lesson has no playable live video", async () => {
    expect(await getLiveMedia(LESSON, asClient(client()))).toBeNull();
  });

  it("plays only a ready, undeleted asset of the course's university on its current, complete render", async () => {
    const fake = client();
    await getLiveMedia(LESSON, asClient(fake));
    const { sql } = fake.calls[0];
    for (const rule of [
      "a.status = 'ready'", "a.deleted_at IS NULL", "r.status = 'complete'", "r.id = a.current_render_id AND r.asset_id = a.id",
      "a.university_id IS NOT DISTINCT FROM c.university_id", "lm.course_slug = l.course_slug", "a.id = lm.asset_id",
    ]) {
      expect(sql).toContain(rule);
    }
    expect(sql).not.toContain("pending_asset_id");
  });

  it("keeps a null poster", async () => {
    expect(await getLiveMedia(LESSON, asClient(client([[LIVE, [liveRow({ poster_key: null })]]])))).toMatchObject({ posterKey: null });
  });

  // E1 lets an edit's render go live, and caption files stay in the original's time, so the edit's
  // kept spans are read for re-timing them (task 5.3c), and PUT takes none for an edit (5.1c). The
  // kind is the render's, under its alias: media_assets has a kind column of its own (video or audio).
  it("marks a live edit's render as edited and gives its stored kept spans, as a frozen copy", async () => {
    const edit = { kept: KEPT.map((span) => ({ ...span })) };
    const fake = client([[LIVE, [liveRow({ render_id: OTHER_RENDER, render_kind: "edit", render_edit: edit })]]]);
    const live = await getLiveMedia(LESSON, asClient(fake));
    expect(live).toMatchObject({ renderId: OTHER_RENDER, edited: true, kept: KEPT });
    expect(live?.kept).not.toBe(edit.kept);
    expect([live?.kept, ...(live?.kept ?? [])].map((value) => Object.isFrozen(value))).toEqual([true, true, true]);
    expect(fake.calls[0].sql).toContain("r.kind AS render_kind, r.edit AS render_edit");
    expect(fake.calls[0].sql).not.toContain("a.kind");
  });

  // The kind decides, never the column: a transcode's edit is NULL when inserted, and reading it
  // would let a column no render uses cost the captions. A damaged list on an edit's render costs
  // the captions, never the video (task 5.3c): kept is null, and the refusal is logged by the
  // error's name alone, never the list, its message or an id.
  describe("the stored cut list", () => {
    let logged: jest.SpyInstance;
    beforeEach(() => {
      logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => logged.mockRestore());

    it.each<readonly [string, unknown]>([["none", null], ["a cut list", { kept: KEPT }], ["a damaged one", "kept"]])(
      "gives a transcode no kept spans, whatever its edit column holds: %s",
      async (_label, edit) => {
        const live = await getLiveMedia(LESSON, asClient(client([[LIVE, [liveRow({ render_edit: edit })]]])));
        expect(live).toMatchObject({ edited: false, kept: null });
        expect(logged).not.toHaveBeenCalled();
      },
    );

    it.each<readonly [string, unknown]>([
      ["no cut list", null],
      ["a bare list", [{ startMs: 0, endMs: 1_000 }]],
      ["no spans", { kept: [] }],
      ["a span under 200 ms", { kept: [{ startMs: 0, endMs: 199 }] }],
      ["spans out of order", { kept: [{ startMs: 5_000, endMs: 6_000 }, { startMs: 0, endMs: 1_000 }] }],
    ])("reads a damaged cut list on an edit's render as no kept spans, logged by the error's name alone: %s", async (_label, edit) => {
      const live = await getLiveMedia(LESSON, asClient(client([[LIVE, [liveRow({ render_kind: "edit", render_edit: edit })]]])));
      expect(live).toMatchObject({ edited: true, kept: null });
      expect(logged.mock.calls).toEqual([[JSON.stringify({ event: "media_cut_list_refused", error: "TypeError" })]]);
    });

    // The poster is the last column checked, so the cut list is read after every other one.
    it("refuses a row damaged elsewhere before reading its cut list, so it logs nothing", async () => {
      const row = liveRow({ poster_key: 7, render_kind: "edit", render_edit: { kept: [] } });
      const refused = await rejectionOf(() => getLiveMedia(LESSON, asClient(client([[LIVE, [row]]]))));
      expect([isRefusalOf(refused, "poster_key"), logged.mock.calls]).toEqual([true, []]);
    });
  });

  it("uses the shared pool's query when given no client", async () => {
    const pool = poolAnswers([[LIVE, [liveRow()]]]);
    expect(await getLiveMedia(LESSON)).toMatchObject({ assetId: LIVE_ASSET });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it.each<readonly [string, Row]>([
    ["asset_id", { asset_id: null }],
    ["render_id", { render_id: "x" }],
    ["master_playlist", { master_playlist: null }],
    ["media_playlists", { media_playlists: null }],
    ["media_playlists", { media_playlists: ["#EXTM3U"] }],
    ["media_playlists", { media_playlists: { "master_1080p.m3u8": 7 } }],
    ["renditions", { renditions: "master_1080p.m3u8" }],
    ["renditions", { renditions: [7] }],
    ["content_key_wrapped", { content_key_wrapped: Buffer.alloc(44) }],
    ["content_key_wrapped", { content_key_wrapped: "AQID" }],
    ["poster_key", { poster_key: 7 }],
    // An asset's kind, a kind in another case, or none: never read as a transcode.
    ["render_kind", { render_kind: "video" }],
    ["render_kind", { render_kind: "EDIT" }],
    ["render_kind", { render_kind: null }],
  ])("refuses a damaged %s", async (column, changes) => {
    const fake = client([[LIVE, [liveRow(changes)]]]);
    expect(isRefusalOf(await rejectionOf(() => getLiveMedia(LESSON, asClient(fake))), column)).toBe(true);
  });

  it("refuses a bad lesson id and a bad client before any query", async () => {
    const fake = client();
    expect(isRefusalOf(await rejectionOf(() => getLiveMedia("x", asClient(fake))), "lessonId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => getLiveMedia(LESSON, loose<QueryClient>({}))), "client")).toBe(true);
    expect(fake.query).not.toHaveBeenCalled();
  });
});

describe("cleanLessonMedia", () => {
  const OTHER_LESSON = "intro-course-lesson-2";
  const THIRD_LESSON = "intro-course-lesson-3";

  it("deletes the course's rows for the lessons and audits detach for each that had a live video, in the save's transaction", async () => {
    const fake = client([[CLEAN, [
      { lesson_id: LESSON, asset_id: LIVE_ASSET },
      { lesson_id: OTHER_LESSON, asset_id: null },
      { lesson_id: THIRD_LESSON, asset_id: ASSET },
    ]]]);
    const removed = await cleanLessonMedia(asClient(fake), COURSE, [LESSON, OTHER_LESSON, THIRD_LESSON], OWNER);
    expect(removed).toEqual([
      { lessonId: LESSON, assetId: LIVE_ASSET }, { lessonId: OTHER_LESSON, assetId: null }, { lessonId: THIRD_LESSON, assetId: ASSET },
    ]);
    expect(Object.isFrozen(removed)).toBe(true);
    expect(fake.calls.map((call) => call.sql)).toEqual([CLEAN, expect.stringContaining(AUDIT)]);
    expect(fake.calls[0].params).toEqual([COURSE, [LESSON, OTHER_LESSON, THIRD_LESSON]]);
    expect(fake.calls[1].params).toEqual([[OWNER, OWNER], ["detach", "detach"], [LIVE_ASSET, ASSET], [LESSON, THIRD_LESSON], [null, null]]);
    expect(poolConnect).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("writes no audit row when no removed row had a live video", async () => {
    const fake = client([[CLEAN, [{ lesson_id: LESSON, asset_id: null }]]]);
    await cleanLessonMedia(asClient(fake), COURSE, [LESSON], OWNER);
    expect(fake.calls.map((call) => call.sql)).toEqual([CLEAN]);
  });

  it("sends nothing for an empty list", async () => {
    const fake = client();
    expect(await cleanLessonMedia(asClient(fake), COURSE, [], OWNER)).toEqual([]);
    expect(fake.query).not.toHaveBeenCalled();
  });

  it("touches only the named course's rows and never a pointer elsewhere", () => {
    expect(CLEAN).toContain("WHERE course_slug = $1 AND lesson_id = ANY($2::text[])");
    expect(CLEAN).not.toMatch(/UPDATE|INSERT/);
  });

  it.each<readonly [string, readonly unknown[]]>([
    ["client", [null, COURSE, [LESSON], OWNER]],
    ["courseSlug", [undefined, "Intro Course", [LESSON], OWNER]],
    ["lessonIds", [undefined, COURSE, LESSON, OWNER]],
    ["lessonIds[1]", [undefined, COURSE, [LESSON, "lesson/2"], OWNER]],
    ["userId", [undefined, COURSE, [LESSON], 0]],
    ["userId", [undefined, COURSE, [LESSON], null]],
  ])("refuses a bad %s before any query", async (field, [badClient, courseSlug, lessonIds, userId]) => {
    const fake = client();
    const target = badClient === undefined ? asClient(fake) : loose<QueryClient>(badClient);
    const call = () => cleanLessonMedia(target, loose<string>(courseSlug), loose<readonly string[]>(lessonIds), loose<number>(userId));
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(fake.query).not.toHaveBeenCalled();
  });

  it("refuses a damaged returned row", async () => {
    const fake = client([[CLEAN, [{ lesson_id: LESSON, asset_id: "x" }]]]);
    expect(isRefusalOf(await rejectionOf(() => cleanLessonMedia(asClient(fake), COURSE, [LESSON], OWNER)), "asset_id")).toBe(true);
  });
});

describe("lessonsToClean", () => {
  const OTHER_LESSON = "intro-course-lesson-2";
  const THIRD_LESSON = "intro-course-lesson-3";
  const FOURTH_LESSON = "intro-course-lesson-4";
  const video = (id: string): LessonFormat => ({ id, format: "video" });
  const reading = (id: string): LessonFormat => ({ id, format: "reading" });
  const code = (id: string): LessonFormat => ({ id, format: "code-tutorial" });

  // The tenancy check first: a tutor must not detach another course's video by naming its lesson.
  it("ignores a removeVideo id that is no lesson of this course, before or after the save", () => {
    const named = ["other-course-lesson-1", "intro-course-lesson-9", "", "../lesson", LESSON];
    expect(lessonsToClean([video(LESSON), video(OTHER_LESSON)], [video(LESSON)], named)).toEqual([LESSON, OTHER_LESSON]);
  });

  it("names the lessons the save drops, whatever their format, in a frozen list, leaving its inputs alone", () => {
    const before = Object.freeze([video(LESSON), reading(OTHER_LESSON), code(THIRD_LESSON)].map((lesson) => Object.freeze(lesson)));
    const after = Object.freeze([Object.freeze(video(LESSON))]);
    const removed = lessonsToClean(before, after, Object.freeze([]));
    expect(removed).toEqual([OTHER_LESSON, THIRD_LESSON]);
    expect(Object.isFrozen(removed)).toBe(true);
  });

  it("names a lesson that was video and no longer is, and keeps one saved as video again", () => {
    const before = [video(LESSON), video(OTHER_LESSON), video(THIRD_LESSON)];
    expect(lessonsToClean(before, [reading(LESSON), code(OTHER_LESSON), video(THIRD_LESSON)], [])).toEqual([LESSON, OTHER_LESSON]);
  });

  it("keeps a text or code lesson saved as text or code, or turned into video: it may be waiting for its first video", () => {
    const before = [reading(LESSON), code(OTHER_LESSON), reading(THIRD_LESSON), video(FOURTH_LESSON)];
    expect(lessonsToClean(before, [code(LESSON), reading(OTHER_LESSON), video(THIRD_LESSON)], [])).toEqual([FOURTH_LESSON]);
  });

  it("reads a missing format as video, as the save writes it", () => {
    const before: LessonFormat[] = [{ id: LESSON, format: null }, { id: OTHER_LESSON, format: null }, video(THIRD_LESSON)];
    expect(lessonsToClean(before, [{ id: LESSON }, reading(OTHER_LESSON), { id: THIRD_LESSON }], [])).toEqual([OTHER_LESSON]);
  });

  it("names the lessons sent with removeVideo, before or after the save, once each", () => {
    const named = [LESSON, THIRD_LESSON, LESSON, OTHER_LESSON];
    expect(lessonsToClean([video(LESSON), video(OTHER_LESSON)], [video(LESSON), video(THIRD_LESSON)], named))
      .toEqual([LESSON, OTHER_LESSON, THIRD_LESSON]);
  });

  it("skips ids that aren't lesson ids, which can have no row, before or after the save", () => {
    const before = [loose<LessonFormat>({ id: "legacy_lesson.1", format: "video" }), loose<LessonFormat>({ format: "video" }), video(LESSON)];
    const after = [loose<LessonFormat>({ id: 42, format: "reading" })];
    expect(lessonsToClean(before, after, ["legacy_lesson.1", "42"])).toEqual([LESSON]);
  });

  it.each<readonly [string, readonly [unknown, unknown, unknown]]>([
    ["before", [null, [], []]],
    ["before[1]", [[{ id: LESSON }, "intro-course-lesson-2"], [], []]],
    ["after", [[], "intro-course-lesson-1", []]],
    ["after[0]", [[], [null], []]],
    ["removeVideoIds", [[], [], "intro-course-lesson-1"]],
    ["removeVideoIds[1]", [[], [], [LESSON, 5]]],
  ])("refuses a bad %s", (field, [before, after, named]) => {
    const call = () => lessonsToClean(loose<LessonFormat[]>(before), loose<LessonFormat[]>(after), loose<string[]>(named));
    expect(refusesNaming(call, field)).toBe(true);
  });
});
