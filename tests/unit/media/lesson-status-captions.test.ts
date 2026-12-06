// GET /api/media/lessons/<lessonId>/ (task 5.2s): the live video's captions, as the tutor's captions
// area and the caption editor read them. For a ready live video with a current render, while
// captions are on, the read lists its caption files once any reconcile is done, each with a revision
// built from the current render, and gives the length an upload is cut at, or none on an edit's
// render; otherwise both are null and no caption query runs. A list that fails is logged by the
// error's name alone and answered as null, so the uploads provider's polling goes on.
// lesson-status-route.test.ts and lesson-status-reconcile.test.ts run with captions off. The real
// clients.ts runs with made-up credentials and a stand-in HTTP handler, so nothing can reach AWS.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/lessons/[lessonId]/route";
import { readLessonStatus } from "@/lib/uploads/lesson-status";
import { owner } from "./fixtures/authorization";
import { CAPTION_FILE, CAPTION_UPDATED, captionRow, fileIdOf } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import { OTHER_RENDER_ID } from "./fixtures/hls-playlists";
import {
  CAPTIONS, LESSON, LIVE_EDIT, LIVE_RENDER_ID, NO_PENDING, STATE, newVersionRow, paramsFor, reads, readsAround, routeSteps, stateRow,
  statusRequest, wentLiveRow,
} from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET_ID, RENDER_ID, SQL, completeJob, getJobReply, outputReplies, paramsOf, setUp, type ClientOptionsHolder,
} from "./fixtures/reconcile";
import { COURSE, LIVE_ASSET, OTHER_RENDER, resetPool, type Answer, type Answers, type Row } from "./fixtures/repository";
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
const ENTRY_KEYS = ["language", "label", "cueCount", "updatedAt", "revision"];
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

type Live = Readonly<Record<string, unknown>> & { readonly captions?: readonly Readonly<Record<string, unknown>>[] | null };
const get = (): Promise<Response> => GET(statusRequest(), paramsFor());
const liveOf = async (response: Response): Promise<Live | null> => ((await response.json()) as { readonly live: Live | null }).live;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

/** The pool answering the status read with the row and the caption list as given, and AWS ready to answer GetJob, so any check would show. */
const withState = (row: Row | null, captions: Answer = [captionRow()]) =>
  setUp(mockClientOptions, [getJobReply("COMPLETE")], { answers: [[CAPTIONS, captions], [STATE, reads(row)]] });

describe("GET /api/media/lessons/<lessonId>/: the live video's captions (5.2s)", () => {
  it("lists a ready live video's caption files in the list's order, each with exactly five keys, and the length an upload is cut at", async () => {
    const french = captionRow({ language: "fr", label: "Fran\u00e7ais", file_id: fileIdOf(2), cue_count: 7 });
    const run = withState(settled(), [captionRow(), french]);
    const response = await get();
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
    const live = await liveOf(response);
    expect(live).toEqual({
      status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null,
      captions: [entryFor(OTHER_RENDER), { ...entryFor(OTHER_RENDER, fileIdOf(2)), language: "fr", label: "Fran\u00e7ais", cueCount: 7 }],
      captionLengthMs: 754_000,
    });
    expect(live?.captions?.map((entry) => Object.keys(entry))).toEqual([ENTRY_KEYS, ENTRY_KEYS]);
    expect(routeSteps(run)).toEqual([...READ_ONLY, "CAPTIONS"]);
    expect(paramsOf(run, CAPTIONS)).toEqual([LIVE_ASSET]);
    expect(run.requests).toEqual([]);
    // A list that works logs nothing: the uploads provider reads this every 5 seconds.
    expect(output.lines()).toEqual([]);
  });

  it("lists none as an empty list, not null, for a ready video with no caption files", async () => {
    withState(settled(), []);
    expect(await liveOf(await get())).toMatchObject({ captions: [], captionLengthMs: 754_000 });
  });

  // auto allows uploads as upload does, as the caption routes and the session's list have it.
  it("lists the captions under auto as under upload: only off hides them", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
    const run = withState(settled());
    expect(await liveOf(await get())).toMatchObject({ captions: [entryFor(OTHER_RENDER)], captionLengthMs: 754_000 });
    expect(routeSteps(run)).toEqual([...READ_ONLY, "CAPTIONS"]);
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

  it.each<readonly [string, Row, () => void]>([
    ["while captions are off", settled(), () => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" })],
    ["for a live video that is quarantined", settled({ live_status: "quarantined" }), () => undefined],
    ["for a live video that is being deleted", settled({ live_status: "deleting" }), () => undefined],
    ["for a ready live video with no current render", settled({ live_current_render_id: null, live_current_kind: null }), () => undefined],
  ])("answers captions and captionLengthMs null, with no caption query, %s", async (_label, row, before) => {
    before();
    const run = withState(row);
    const live = await liveOf(await get());
    expect([live?.assetId, live?.captions, live?.captionLengthMs]).toEqual([LIVE_ASSET, null, null]);
    expect(routeSteps(run)).toEqual(READ_ONLY);
  });

  it("answers live null, with no caption query, for a lesson with no live video", async () => {
    const run = withState(stateRow({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, ...NO_PENDING }));
    expect(await liveOf(await get())).toBeNull();
    expect(routeSteps(run)).toEqual(READ_ONLY);
  });

  it("lists the captions once, after the last read, for the video a COMPLETE made live, built for its render", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], {
      answers: [[CAPTIONS, [captionRow()]], ...readsAround(SQL.attach, stateRow(), wentLiveRow())],
    });
    const live = await liveOf(await get());
    expect(live).toMatchObject({ assetId: ASSET_ID, durationMs: 180_041, captions: [entryFor(RENDER_ID)], captionLengthMs: 180_041 });
    const steps = routeSteps(run);
    expect([steps.filter((step) => step === "CAPTIONS").length, steps.slice(-3)]).toEqual([1, ["COMMIT", "STATE", "CAPTIONS"]]);
    expect(paramsOf(run, CAPTIONS)).toEqual([ASSET_ID]);
  });

  // captionBoundMs keeps only a positive length, so a stored 0 gives the fallback too, as the PUT's does.
  it.each<readonly [string, number | null]>([
    ["isn't stored", null],
    ["is stored as 0", 0],
  ])("gives the furthest a live video reaches, 14,401,500 ms, when its length %s, as the PUT's bound does", async (_label, length) => {
    withState(settled({ live_duration_ms: length }));
    expect(await liveOf(await get())).toMatchObject({ durationMs: length, captions: [entryFor(OTHER_RENDER)], captionLengthMs: LONGEST_VIDEO_MS });
  });

  it("is still read by the uploads provider: readLessonStatus takes the answer, captions and all, keeping the live fields it knows", async () => {
    withState(settled());
    const body: unknown = await (await get()).json();
    expect((body as { readonly live: Live }).live.captions).toHaveLength(1);
    expect(readLessonStatus(body)).toEqual({
      lesson: { title: "Week 1", courseTitle: "Intro" },
      live: { status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000 },
      pending: expect.objectContaining({ assetId: ASSET_ID, status: "processing", mine: true }),
    });
  });

  it.each<readonly [string, Answer, string]>([
    ["a caption row the list refuses", [captionRow({ label: " English" })], "TypeError"],
    ["the database failing", new Error("connection to db.internal:5432 refused"), "Error"],
  ])("answers 200 with captions and captionLengthMs null after %s, logging one line that names only the error", async (_label, captions, name) => {
    const run = withState(settled(), captions);
    const response = await get();
    expect(response.status).toBe(200);
    const live = await liveOf(response);
    expect([live?.assetId, live?.captions, live?.captionLengthMs]).toEqual([LIVE_ASSET, null, null]);
    expect(routeSteps(run)).toEqual([...READ_ONLY, "CAPTIONS"]);
    expect(logged()).toEqual([{ event: "media_captions_list_failed", route: "lesson_status", error: name }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`db\\.internal|${LIVE_ASSET}|${CAPTION_FILE}|English`));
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
      lessonRow: LIVE_ROW, answers: [...READY, [CAPTIONS, [captionRow()]], [STATE, reads(newVersionRow(), flipped)]],
    });
    const live = await liveOf(await get());
    expect(live).toMatchObject({ durationMs: NEW_LENGTH, newVersion: null, captions: [entryFor(RENDER_ID)], captionLengthMs: null });
    expect(routeSteps(run).slice(-3)).toEqual(["COMMIT", "STATE", "CAPTIONS"]);
  });

  // The newest render is an edit rendering in both: only the current render's own kind tells them apart.
  it.each<readonly [string, string, number | null]>([
    ["a first edit rendering on top of the first version", "transcode", 600_000],
    ["a second edit rendering on top of a live edit", "edit", null],
  ])("takes the edit from the current render's kind, never the newest render's: %s", async (_label, kind, length) => {
    const run = withState(newVersionRow({ live_current_kind: kind, live_render_claimable: false }));
    const live = await liveOf(await get());
    expect(live).toMatchObject({ newVersion: { renderStatus: "submitted" }, captions: [entryFor(OTHER_RENDER_ID)], captionLengthMs: length });
    expect(routeSteps(run)).toEqual([...READ_ONLY, "CAPTIONS"]);
  });
});
