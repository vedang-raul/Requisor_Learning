// The status read's view of a live video's new version (E1's E3): the live asset's id, and its
// newest render, which is the new version only while it is an edit that is neither the current
// render nor complete. The stored cut list gives the kept length, through the core's
// readKeptSpans. The render's id, its job, the due flags and the original are server-only, for the
// reconcile. lesson-media.test.ts covers the rest of the read.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { QueryClient } from "@/lib/server/media/authorization";
import { getLessonMediaState } from "@/lib/server/media/lesson-media";
import { isRefusalOf, loose } from "./fixtures/errors";
import { LESSON, LIVE_ASSET, OTHER_RENDER, RENDER, fakeClient, rejectionOf, resetPool, type FakeClient, type Row } from "./fixtures/repository";

beforeEach(resetPool);

const STATE = "SELECT l.title, c.title AS course_title";
const JOB = "1671476818694-phptj0";
const LIVE_KEY = `dev-test/assets/${LIVE_ASSET}/source.webm`;
const EDITED = new Date("2026-11-20T09:30:00.000Z");
// Off whole frames: 120,700 ms in 2 spans and 3,622 frames, so a count of either differs.
const KEPT = [{ startMs: 1_050, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
const KEPT_MS = 120_700;

/** A lesson with nothing pending whose live video's newest render is an edit, submitted with its claim free, while OTHER_RENDER plays. */
const editRow = (changes: Row = {}): Row => ({
  title: "Week 1", course_title: "Intro",
  live_status: "ready", live_source: "file", live_file_name: "lecture.mp4", live_duration_ms: 600_000,
  live_id: LIVE_ASSET, live_source_key: LIVE_KEY, live_current_render_id: OTHER_RENDER,
  live_render_id: RENDER, live_render_kind: "edit", live_render_status: "submitted", live_render_job_id: JOB,
  live_render_created_at: EDITED, live_render_edit: { kept: KEPT }, live_render_claimable: true, live_render_queued_too_long: false,
  pending_id: null,
  ...changes,
});

const readFrom = (fake: FakeClient) => getLessonMediaState(LESSON, loose<QueryClient>(fake));
const liveOf = async (row: Row) => (await readFrom(fakeClient([[STATE, [row]]])))?.live;

describe("getLessonMediaState: the live video's new version (E3)", () => {
  it("reads the live video's id and its new version", async () => {
    const live = await liveOf(editRow());
    expect(live).toEqual({
      assetId: LIVE_ASSET, status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 600_000,
      newVersion: { renderStatus: "submitted", keptMs: KEPT_MS, createdAt: EDITED.toISOString() },
      renderId: RENDER, jobId: JOB, claimable: true, queuedTooLong: false, sourceKey: LIVE_KEY,
    });
    expect([Object.isFrozen(live), Object.isFrozen(live?.newVersion)]).toEqual([true, true]);
  });

  it.each<readonly [string, Row, Readonly<Record<string, unknown>>]>([
    [
      "queued 10 minutes with no job",
      { live_render_status: "queued", live_render_job_id: null, live_render_claimable: false, live_render_queued_too_long: true },
      { renderStatus: "queued", jobId: null, claimable: false, queuedTooLong: true },
    ],
    ["failed", { live_render_status: "error", live_render_claimable: false }, { renderStatus: "error", jobId: JOB, claimable: false }],
    ["canceled", { live_render_status: "canceled", live_render_claimable: false }, { renderStatus: "canceled", claimable: false }],
  ])("reports an edit that is %s as the new version, with what the reconcile needs", async (_label, changes, expected) => {
    const live = await liveOf(editRow(changes));
    const { renderStatus, ...reconcile } = expected;
    expect(live?.newVersion).toEqual({ renderStatus, keptMs: KEPT_MS, createdAt: EDITED.toISOString() });
    expect(live).toMatchObject({ renderId: RENDER, ...reconcile });
  });

  it("no new version when the newest render is the current one, a transcode or complete", async () => {
    // A current render is complete; this one is submitted, so only the rule that a new version isn't the current render leaves it out.
    const rows: readonly (readonly [string, Row])[] = [
      ["the current one", { live_render_id: OTHER_RENDER }],
      ["a transcode", { live_render_kind: "transcode" }],
      ["complete", { live_render_status: "complete", live_render_claimable: false }],
      ["none: the LATERAL finds no row", {
        live_render_id: null, live_render_kind: null, live_render_status: null, live_render_job_id: null, live_render_created_at: null,
        live_render_edit: null, live_render_claimable: null, live_render_queued_too_long: null,
      }],
    ];
    for (const [label, changes] of rows) {
      const live = await liveOf(editRow(changes));
      expect([label, live?.assetId, live?.newVersion]).toEqual([label, LIVE_ASSET, null]);
    }
  });

  it("C41 for the live video: its newest render, claimable by the claim's 15-second rule and overdue after 10 minutes queued with no job", async () => {
    const fake = fakeClient();
    await readFrom(fake);
    const { sql } = fake.calls[0];
    expect(sql).toContain(
      "LEFT JOIN LATERAL (SELECT id, kind, status, job_id, checked_at, created_at, edit FROM media_renders WHERE asset_id = la.id "
        + "ORDER BY created_at DESC, id DESC LIMIT 1) lr ON TRUE",
    );
    // The same condition markRenderChecked claims under (repository.ts), so a claimable render's claim can be won.
    expect(sql).toContain("(lr.status = 'submitted' AND (lr.checked_at IS NULL OR lr.checked_at <= NOW() - INTERVAL '15 seconds')) AS live_render_claimable");
    expect(sql).toContain("(lr.status = 'queued' AND lr.job_id IS NULL AND lr.created_at <= NOW() - INTERVAL '10 minutes') AS live_render_queued_too_long");
    // Two renders read: the pending asset's newest and the live asset's newest.
    expect(sql.match(/FROM media_renders/g)).toHaveLength(2);
    expect(sql).not.toMatch(/FOR (UPDATE|SHARE)/);
  });

  it.each<readonly [string, unknown]>([["text", "t"], ["a number", 1], ["null", null]])(
    "reads a live due flag given as %s as false, so only a true flag can start a check",
    async (_label, flag) => {
      expect(await liveOf(editRow({ live_render_claimable: flag, live_render_queued_too_long: flag })))
        .toMatchObject({ claimable: false, queuedTooLong: false });
    },
  );

  it.each<readonly [string, unknown]>([
    ["no cut list", null],
    ["text", "kept"],
    ["a list", []],
    ["an object without kept", {}],
    ["no spans", { kept: [] }],
    ["a span under 200 ms", { kept: [{ startMs: 0, endMs: 199 }] }],
    ["spans out of order", { kept: [{ startMs: 5_000, endMs: 6_000 }, { startMs: 0, endMs: 1_000 }] }],
  ])("refuses a damaged stored cut list: %s", async (_label, edit) => {
    expect(isRefusalOf(await rejectionOf(() => liveOf(editRow({ live_render_edit: edit }))), "live_render_edit")).toBe(true);
  });

  it.each<readonly [string, Row]>([
    ["live_id", { live_id: "x" }],
    ["live_source_key", { live_source_key: 42 }],
    ["live_current_render_id", { live_current_render_id: "x" }],
    ["live_render_id", { live_render_id: "x" }],
    ["live_render_job_id", { live_render_job_id: "job/1" }],
    ["live_render_status", { live_render_status: "bogus" }],
    ["live_render_created_at", { live_render_created_at: "yesterday" }],
  ])("refuses a damaged %s", async (column, changes) => {
    expect(isRefusalOf(await rejectionOf(() => liveOf(editRow(changes))), column)).toBe(true);
  });
});
