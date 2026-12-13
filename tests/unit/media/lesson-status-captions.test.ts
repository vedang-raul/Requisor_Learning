// GET /api/media/lessons/<lessonId>/ (task 5.2s): the live video's captions, as the tutor's captions
// area and the caption editor read them. For a ready live video with a current render, while
// captions are on, the read lists its caption files once any reconcile is done, each with a revision
// built from the current render, and gives the length an upload is cut at, or none on an edit's
// render; otherwise both are null and no caption query runs. A list that fails is logged by the
// error's name alone and answered as null, so the uploads provider's polling goes on. Before the
// list, any live video gets one permission read (E2a): canManageAsset's read of the live asset's
// row, which the pool here answers too. canEdit is its answer, and canChangeCaptions (task 5.1f) is
// the same answer, null with the list. Each entry carries its source, upload or transcribe, and the
// caption part's autoCaptions is null outside captions auto (task 5.3b), whose reads are in
// lesson-status-auto-captions.test.ts.
// lesson-status-route.test.ts and lesson-status-reconcile.test.ts run with captions off. The real
// clients.ts runs with made-up credentials and a stand-in HTTP handler, so nothing can reach AWS.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/lessons/[lessonId]/route";
import type { Who } from "@/lib/server/media/authorization";
import { readLessonStatus } from "@/lib/uploads/lesson-status";
import { colleague, owner, superAdmin, uniAdmin } from "./fixtures/authorization";
import { CAPTION_FILE, CAPTION_UPDATED, captionRow, fileIdOf } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import { OTHER_RENDER_ID } from "./fixtures/hls-playlists";
import {
  CAPTIONS, EDITED, KEPT_MS, LESSON, LIVE_EDIT, LIVE_RENDER_ID, MANAGE_ASSET, NO_PENDING, OWNED, STATE, allSteps, newVersionRow, paramsFor, reads,
  readsAround, routeSteps, stateRow, statusRequest, wentLiveRow,
} from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET_ID, RENDER_ID, SQL, completeJob, getJobReply, outputReplies, paramsOf, setUp, type ClientOptionsHolder,
} from "./fixtures/reconcile";
import { COURSE, LIVE_ASSET, OTHER_RENDER, UNI, resetPool, type Answer, type Answers, type Row } from "./fixtures/repository";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

const mockClientOptions: ClientOptionsHolder = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, loose(mockClientOptions.current))) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, loose(mockClientOptions.current))),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});
afterEach(() => jest.restoreAllMocks());

const NO_STORE = "private, no-store";
const READ_ONLY = [SQL.lessonCourse, SQL.limit, "STATE"];
// Changed on purpose (the staged review's fact-check, 12 Dec): with captions upload, these tests' setting, a read that lists
// files now reads their translations' marks right after the list, as with captions auto, so a machine translation keeps its
// Translated chip (lesson-status-translations.test.ts). Each pin that ends in ...LISTED gained the MARKS step for this alone.
const LISTED = ["CAPTIONS", "MARKS"];
const ENTRY_KEYS = ["language", "label", "cueCount", "updatedAt", "revision", "source"];
// The furthest a live video reaches when its length isn't stored: (14,400 s, the highest cap,
// + 1 s of clip margin) x 1000 + 500 ms of slack, as the PUT cuts an upload at.
const LONGEST_VIDEO_MS = 14_401_500;

/** A read with nothing due: both renders checked in the last 15 seconds, so it only reports them. */
const settled = (changes: Row = {}): Row => stateRow({ ...changes, render_claimable: false, live_render_claimable: false });
/** captionVersion's value, computed here: the first 16 hex characters of SHA-256 over media-caption:<file>:<render>. */
const revisionOf = (fileId: string, renderId: string): string =>
  createHash("sha256").update(`media-caption:${fileId}:${renderId}`, "utf8").digest("hex").slice(0, 16);
/** The entry the read gives for captionRow's file, its revision built for the render given. */
const entryFor = (renderId: string, fileId: string = CAPTION_FILE): Readonly<Record<string, unknown>> => ({
  language: "en", label: "English", cueCount: 2, updatedAt: CAPTION_UPDATED.toISOString(), revision: revisionOf(fileId, renderId),
});
/** The same entry as the route answers it, with its source (task 5.3b), which the uploads provider keeps since 5.3d. */
const routeEntryFor = (renderId: string, fileId: string = CAPTION_FILE): Readonly<Record<string, unknown>> => ({
  ...entryFor(renderId, fileId), source: "upload",
});

type Live = Readonly<Record<string, unknown>> & { readonly captions?: readonly Readonly<Record<string, unknown>>[] | null };
const get = (): Promise<Response> => GET(statusRequest(), paramsFor());
const liveOf = async (response: Response): Promise<Live | null> => ((await response.json()) as { readonly live: Live | null }).live;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

/**
 * The pool answering the status read with the row, the caption list and the live asset's row for
 * the permission read as given, any more answers coming first, and AWS ready to answer GetJob, so
 * any check would show.
 */
const withState = (row: Row | null, captions: Answer = [captionRow()], owned: Answer = [OWNED], more: Answers = []) =>
  setUp(mockClientOptions, [getJobReply("COMPLETE")], { answers: [...more, [CAPTIONS, captions], [MANAGE_ASSET, owned], [STATE, reads(row)]] });
/** The lesson's course as the colleague owns it: a manager of the lesson who didn't upload its live video. */
const COLLEAGUES_COURSE: Answers = [[SQL.lessonCourse, [{ owner_user_id: colleague.userId, university_id: UNI }]]];

describe("GET /api/media/lessons/<lessonId>/: the live video's captions (5.2s)", () => {
  it("lists a ready live video's caption files in the list's order, each with exactly six keys, and the length an upload is cut at", async () => {
    const french = captionRow({ language: "fr", label: "Fran\u00e7ais", file_id: fileIdOf(2), cue_count: 7 });
    const run = withState(settled(), [captionRow(), french]);
    const response = await get();
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
    const live = await liveOf(response);
    expect(live).toEqual({
      status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null,
      captions: [routeEntryFor(OTHER_RENDER), { ...routeEntryFor(OTHER_RENDER, fileIdOf(2)), language: "fr", label: "Fran\u00e7ais", cueCount: 7 }],
      edited: false,
      canEdit: true,
      // Added on purpose (the TK design's T10): a first version is its own full-length copy, so Edit video doesn't wait.
      editWaits: false,
      captionLengthMs: 754_000,
      canChangeCaptions: true,
      autoCaptions: null,
    });
    expect(live?.captions?.map((entry) => Object.keys(entry))).toEqual([ENTRY_KEYS, ENTRY_KEYS]);
    expect(routeSteps(run)).toEqual([...READ_ONLY, ...LISTED]);
    expect(paramsOf(run, CAPTIONS)).toEqual([LIVE_ASSET]);
    expect(run.requests).toEqual([]);
    // A list that works logs nothing: the uploads provider reads this every 5 seconds.
    expect(output.lines()).toEqual([]);
  });

  it("lists none as an empty list, not null, for a ready video with no caption files", async () => {
    withState(settled(), []);
    expect(await liveOf(await get())).toMatchObject({ captions: [], captionLengthMs: 754_000 });
  });

  it("builds each revision from the file and the current render, never the newest: the same value while an edit renders", async () => {
    const expected = createHash("sha256").update(`media-caption:${CAPTION_FILE}:${OTHER_RENDER}`, "utf8").digest("hex").slice(0, 16);
    const answered: unknown[] = [];
    for (const row of [settled(), settled(LIVE_EDIT)]) {
      resetPool();
      withState(row);
      const live = await liveOf(await get());
      answered.push([live?.newVersion === null, live?.captions?.[0]?.revision]);
    }
    // The second read's newest render is LIVE_EDIT's, an edit rendering, while OTHER_RENDER stays current.
    expect([LIVE_EDIT.live_render_id, answered]).toEqual([LIVE_RENDER_ID, [[true, expected], [false, expected]]]);
  });

  // The caption PUT's and DELETE's own rule, canManageAsset on the live asset (task 5.1f; the
  // captions mock's Q7): a manager of the lesson who didn't upload the video gets false, so a screen
  // draws the list without its buttons and they never meet the 403.
  it.each<readonly [boolean, string, Who, Answer, Answers]>([
    [true, "the tutor who uploaded the video", owner, [OWNED], []],
    [true, "the university's admin", uniAdmin, [OWNED], []],
    [true, "a super admin", superAdmin, [OWNED], []],
    [false, "the course's owner when someone else uploaded the video", colleague, [OWNED], COLLEAGUES_COURSE],
    [false, "anyone once the video's row is deleted", owner, [{ ...OWNED, deleted_at: new Date("2026-11-01T00:00:00Z") }], []],
    [false, "anyone when the video's row is gone", owner, [], []],
  ])("answers canChangeCaptions %p to %s, by the caption PUT's own rule", async (allowed, _label, who, owned, more) => {
    signIn(who);
    withState(settled(), [captionRow()], owned, more);
    const response = await get();
    expect(response.status).toBe(200);
    const live = await liveOf(response);
    expect([live?.canChangeCaptions, live?.captions?.length]).toEqual([allowed, 1]);
  });

  it("answers it for a ready video with no captions yet, so a screen knows whether to offer Add captions", async () => {
    withState(settled(), []);
    expect(await liveOf(await get())).toMatchObject({ captions: [], canChangeCaptions: true });
    resetPool();
    signIn(colleague);
    withState(settled(), [], [OWNED], COLLEAGUES_COURSE);
    expect(await liveOf(await get())).toMatchObject({ captions: [], canChangeCaptions: false });
  });

  it("asks once, about the live video, before the caption list", async () => {
    const run = withState(settled());
    expect((await get()).status).toBe(200);
    expect(allSteps(run)).toEqual([...READ_ONLY, "MANAGE_ASSET", ...LISTED]);
    expect(paramsOf(run, MANAGE_ASSET)).toEqual([LIVE_ASSET]);
  });

  it.each<readonly [string, Row, () => void]>([
    ["while captions are off", settled(), () => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" })],
    ["for a live video that is quarantined", settled({ live_status: "quarantined" }), () => undefined],
    ["for a live video that is being deleted", settled({ live_status: "deleting" }), () => undefined],
    ["for a ready live video with no current render", settled({ live_current_render_id: null, live_current_kind: null }), () => undefined],
  ])("answers captions, captionLengthMs and canChangeCaptions null, with no caption query, %s", async (_label, row, before) => {
    before();
    const run = withState(row);
    const live = await liveOf(await get());
    expect([live?.assetId, live?.captions, live?.captionLengthMs, live?.canChangeCaptions]).toEqual([LIVE_ASSET, null, null, null]);
    expect(routeSteps(run)).toEqual(READ_ONLY);
    // The permission read still runs for the live video: canEdit needs it.
    expect(allSteps(run)).toEqual([...READ_ONLY, "MANAGE_ASSET"]);
  });

  it("answers live null, with no caption query, for a lesson with no live video", async () => {
    const run = withState(stateRow({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, ...NO_PENDING }));
    expect(await liveOf(await get())).toBeNull();
    expect(routeSteps(run)).toEqual(READ_ONLY);
    expect(allSteps(run)).toEqual(READ_ONLY);
  });

  it("lists the captions once, after the last read, for the video a COMPLETE made live, built for its render", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], {
      answers: [[CAPTIONS, [captionRow()]], [MANAGE_ASSET, [OWNED]], ...readsAround(SQL.attach, stateRow(), wentLiveRow())],
    });
    const live = await liveOf(await get());
    expect(live).toMatchObject({
      assetId: ASSET_ID, durationMs: 180_041, captions: [entryFor(RENDER_ID)], captionLengthMs: 180_041, canChangeCaptions: true,
    });
    const steps = routeSteps(run);
    expect([steps.filter((step) => step === "CAPTIONS").length, steps.slice(-4)]).toEqual([1, ["COMMIT", "STATE", ...LISTED]]);
    expect(paramsOf(run, CAPTIONS)).toEqual([ASSET_ID]);
    // The permission read comes once too, before the list, about the video this read made live, not the one it replaced.
    const all = allSteps(run);
    expect([all.filter((step) => step === "MANAGE_ASSET").length, all.slice(-5)]).toEqual([1, ["COMMIT", "STATE", "MANAGE_ASSET", ...LISTED]]);
    expect(paramsOf(run, MANAGE_ASSET)).toEqual([ASSET_ID]);
  });

  // captionBoundMs keeps only a positive length, so a stored 0 gives the fallback too, as the PUT's does.
  it.each<readonly [string, number | null]>([
    ["isn't stored", null],
    ["is stored as 0", 0],
  ])("gives the furthest a live video reaches, 14,401,500 ms, when its length %s, as the PUT's bound does", async (_label, length) => {
    withState(settled({ live_duration_ms: length }));
    expect(await liveOf(await get())).toMatchObject({ durationMs: length, captions: [entryFor(OTHER_RENDER)], captionLengthMs: LONGEST_VIDEO_MS });
  });

  // The browser's reader, run on the route's real answer (plan task 5.1g): if one of these fails, the route and the
  // reader disagree, and the reader must not be loosened to pass.
  it("is read whole by the uploads provider: the video's id, its caption files, the length and whether this person may change them", async () => {
    withState(settled());
    const body: unknown = await (await get()).json();
    expect((body as { readonly live: Live }).live.captions).toHaveLength(1);
    expect(readLessonStatus(body)).toEqual({
      lesson: { title: "Week 1", courseTitle: "Intro" },
      live: {
        status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null, edited: false,
        canEdit: expect.any(Boolean), captions: [routeEntryFor(OTHER_RENDER)], captionLengthMs: 754_000, canChangeCaptions: true,
        // The test settings use captions "upload", so there is no automatic part.
        autoCaptions: null,
      },
      pending: expect.objectContaining({ assetId: ASSET_ID, status: "processing", mine: true }),
    });
  });

  it("is read by the uploads provider for a manager who didn't upload the video: the list, and no leave to change it", async () => {
    signIn(colleague);
    withState(settled(), [captionRow()], [OWNED], COLLEAGUES_COURSE);
    const live = readLessonStatus(await (await get()).json())?.live;
    expect([live?.captions?.length, live?.canChangeCaptions]).toEqual([1, false]);
  });

  it("is read by the uploads provider with no caption part while captions are off, and the status still reads", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" });
    withState(settled());
    expect(readLessonStatus(await (await get()).json())).toEqual({
      lesson: { title: "Week 1", courseTitle: "Intro" },
      live: {
        status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null, edited: false,
        canEdit: expect.any(Boolean), captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
      },
      pending: expect.objectContaining({ assetId: ASSET_ID, status: "processing", mine: true }),
    });
  });

  it.each<readonly [string, Answer, string]>([
    ["a caption row the list refuses", [captionRow({ label: " English" })], "TypeError"],
    ["the database failing", new Error("connection to db.internal:5432 refused"), "Error"],
  ])("answers 200 with captions, captionLengthMs and canChangeCaptions null after %s, logging one line that names only the error", async (_label, captions, name) => {
    const run = withState(settled(), captions);
    const response = await get();
    expect(response.status).toBe(200);
    const live = await liveOf(response);
    expect([live?.assetId, live?.captions, live?.captionLengthMs, live?.canChangeCaptions]).toEqual([LIVE_ASSET, null, null, null]);
    expect(routeSteps(run)).toEqual([...READ_ONLY, "CAPTIONS"]);
    // The permission read came before the list, so a list that failed still makes canChangeCaptions null.
    expect(allSteps(run)).toEqual([...READ_ONLY, "MANAGE_ASSET", "CAPTIONS"]);
    expect(logged()).toEqual([{ event: "media_captions_list_failed", route: "lesson_status", error: name }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`db\\.internal|${LIVE_ASSET}|${CAPTION_FILE}|English`));
  });

  // Before the list and outside its try: canManageAsset answers false for a missing, deleted or
  // damaged row, so only a database fault fails it, and that gets the generic 500.
  it("answers the generic 500 when the permission read fails, as any database fault in this read does, logging the error's name alone", async () => {
    withState(settled(), [captionRow()], new Error("connection to db.internal:5432 refused"));
    const response = await get();
    expect([response.status, await response.json()]).toEqual([500, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "lesson_status", error: "Error" }]);
    expect(output.lines().join("\n")).not.toContain("db.internal");
  });
});

describe("GET /api/media/lessons/<lessonId>/: an edited live video's captions (5.2s)", () => {
  // The lesson's row names the asset as its live video, and the asset is ready under its lock, so
  // go-live takes the edit's edge, as lesson-status-reconcile.test.ts's E3 test does.
  const LIVE_ROW: Row = Object.freeze({ lesson_id: LESSON, course_slug: COURSE, asset_id: ASSET_ID, pending_asset_id: null });
  const READY: Answers = [[SQL.lockAsset, [{ status: "ready" }]]];
  const NEW_LENGTH = 120_741;

  it("after an edit goes live, still lists the captions, built for the edit's render, and gives no length: the PUT takes no upload then", async () => {
    const flipped = newVersionRow({
      live_duration_ms: NEW_LENGTH, live_current_render_id: RENDER_ID, live_current_kind: "edit", live_render_status: "complete",
      live_render_claimable: false,
    });
    const run = setUp(mockClientOptions, [completeJob(NEW_LENGTH), ...outputReplies()], {
      lessonRow: LIVE_ROW, answers: [...READY, [CAPTIONS, [captionRow()]], [MANAGE_ASSET, [OWNED]], [STATE, reads(newVersionRow(), flipped)]],
    });
    const live = await liveOf(await get());
    // canChangeCaptions is a permission, not a state: still true for the uploader, whose DELETE works and whose PUT is refused.
    expect(live).toMatchObject({
      durationMs: NEW_LENGTH, newVersion: null, captions: [entryFor(RENDER_ID)], captionLengthMs: null, canChangeCaptions: true,
    });
    expect(routeSteps(run).slice(-4)).toEqual(["COMMIT", "STATE", ...LISTED]);
  });

  it("is read by the uploads provider after an edit goes live: the list, and no length", async () => {
    const flipped = newVersionRow({
      live_duration_ms: NEW_LENGTH, live_current_render_id: RENDER_ID, live_current_kind: "edit", live_render_status: "complete",
      live_render_claimable: false,
    });
    setUp(mockClientOptions, [completeJob(NEW_LENGTH), ...outputReplies()], {
      lessonRow: LIVE_ROW, answers: [...READY, [CAPTIONS, [captionRow()]], [MANAGE_ASSET, [OWNED]], [STATE, reads(newVersionRow(), flipped)]],
    });
    expect(readLessonStatus(await (await get()).json())?.live).toMatchObject({
      durationMs: NEW_LENGTH, captions: [entryFor(RENDER_ID)], captionLengthMs: null, canChangeCaptions: true,
    });
  });

  // The newest render is an edit rendering in both: only the current render's own kind tells them apart.
  it.each<readonly [string, string, number | null]>([
    ["a first edit rendering on top of the first version", "transcode", 600_000],
    ["a second edit rendering on top of a live edit", "edit", null],
  ])("takes the edit from the current render's kind, never the newest render's: %s", async (_label, kind, length) => {
    const run = withState(newVersionRow({ live_current_kind: kind, live_render_claimable: false }));
    const live = await liveOf(await get());
    expect(live).toMatchObject({ newVersion: { renderStatus: "submitted" }, captions: [entryFor(OTHER_RENDER_ID)], captionLengthMs: length });
    expect(routeSteps(run)).toEqual([...READ_ONLY, ...LISTED]);
  });

  // The browser's reader on the route's real answer while an edit renders (plan task E2d): the new version beside the
  // current render's caption list. If this fails, the route and the reader disagree, and the reader must not be loosened.
  it("is read by the uploads provider while a new version is made: its status, the length it keeps and when it was asked for", async () => {
    withState(newVersionRow({ live_render_claimable: false }));
    const body: unknown = await (await get()).json();
    expect(readLessonStatus(body)?.live).toEqual({
      status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 600_000, assetId: ASSET_ID,
      newVersion: { renderStatus: "submitted", keptMs: KEPT_MS, createdAt: EDITED.toISOString() }, edited: false, canEdit: expect.any(Boolean),
      captions: [routeEntryFor(OTHER_RENDER_ID)], captionLengthMs: 600_000, canChangeCaptions: true, autoCaptions: null,
    });
  });
});
