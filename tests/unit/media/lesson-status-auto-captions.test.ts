// GET /api/media/lessons/<lessonId>/ with captions auto (task 5.3b): a read first brings the live
// video's automatic captions one step on (caption-reconcile.ts), once any render reconcile is done
// and before the permission read and the caption list, and only for a ready live video on a current
// render. The caption part then says how they stand (autoCaptions), and each entry its source. The
// caption step is reconcileCaptions, mocked here (caption-reconcile.test.ts covers it), and the
// newest job is latestCaptionJob, mocked too; autoCaptionsBody is real. Each stand-in records the
// read's steps at the moment it runs. The real clients.ts runs with made-up credentials and a
// stand-in HTTP handler, so nothing can reach AWS.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("@/lib/server/media/caption-reconcile", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-reconcile")>("@/lib/server/media/caption-reconcile"),
  reconcileCaptions: jest.fn(),
}));
jest.mock("@/lib/server/media/caption-jobs", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-jobs")>("@/lib/server/media/caption-jobs"),
  latestCaptionJob: jest.fn(),
}));

import { createHash } from "node:crypto";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/lessons/[lessonId]/route";
import { latestCaptionJob, type CaptionJobRecord } from "@/lib/server/media/caption-jobs";
import { reconcileCaptions } from "@/lib/server/media/caption-reconcile";
import { readLessonStatus } from "@/lib/uploads/lesson-status";
import { colleague, owner } from "./fixtures/authorization";
import { jobRecord } from "./fixtures/caption-job";
import { CAPTION_FILE, CAPTION_UPDATED, captionRow, fileIdOf } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import {
  CAPTIONS, COPY_JOB_CREATED, MANAGE_ASSET, NO_PENDING, OWNED, QUEUE_COPY, STATE, allSteps, copyAnswers, paramsFor, reads, readsAround, routeSteps,
  stateRow, statusRequest, trimmedLiveRow, wentLiveRow,
} from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET_ID, RENDER_ID, SQL, completeJob, getJobReply, outputReplies, setUp, type ClientOptionsHolder, type Run } from "./fixtures/reconcile";
import { LIVE_ASSET, OTHER_RENDER, UNI, resetPool, type Answer, type Answers, type Row } from "./fixtures/repository";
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
  useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
  jest.mocked(reconcileCaptions).mockReset().mockResolvedValue({ changed: false });
  jest.mocked(latestCaptionJob).mockReset().mockResolvedValue(null);
});

const READ_ONLY = [SQL.lessonCourse, SQL.limit, "STATE"];
// MARKS added on purpose (FB-LANGS C2, design 3.2): with captions auto, once the list holds a file, the read asks
// which files a translation made, one statement, whatever translation's switch says, after the job read.
// editWaits added on purpose (the TK design's T10): whether Edit video waits for the full-length copy.
const LIVE_KEYS = [
  "status", "source", "fileName", "durationMs", "assetId", "newVersion", "edited", "canEdit", "editWaits", "captions", "captionLengthMs",
  "canChangeCaptions", "autoCaptions",
];
const NONE = { state: "none", language: "en", canTryAgain: false };

/** A read with nothing due: both renders checked in the last 15 seconds, so it only reports them. */
const settled = (changes: Row = {}): Row => stateRow({ ...changes, render_claimable: false, live_render_claimable: false });
const revisionOf = (fileId: string, renderId: string): string =>
  createHash("sha256").update(`media-caption:${fileId}:${renderId}`, "utf8").digest("hex").slice(0, 16);
/** The entry the uploads provider keeps for captionRow's file, its revision built for the render given. */
const entryFor = (renderId: string, fileId: string = CAPTION_FILE): Readonly<Record<string, unknown>> => ({
  language: "en", label: "English", cueCount: 2, updatedAt: CAPTION_UPDATED.toISOString(), revision: revisionOf(fileId, renderId),
});

type Live = Readonly<Record<string, unknown>> & {
  readonly captions?: readonly Readonly<Record<string, unknown>>[] | null;
  readonly autoCaptions?: unknown;
};
const get = (): Promise<Response> => GET(statusRequest(), paramsFor());
const liveOf = async (response: Response): Promise<Live | null> => ((await response.json()) as { readonly live: Live | null }).live;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const withState = (row: Row | null, captions: Answer = [captionRow()], more: Answers = []) =>
  setUp(mockClientOptions, [getJobReply("COMPLETE")], { answers: [...more, [CAPTIONS, captions], [MANAGE_ASSET, [OWNED]], [STATE, reads(row)]] });
/** The lesson's course as the colleague owns it: a manager of the lesson who didn't upload its live video. */
const COLLEAGUES_COURSE: Answers = [[SQL.lessonCourse, [{ owner_user_id: colleague.userId, university_id: UNI }]]];

type Seen = { readonly reconcile: (readonly string[])[]; readonly latest: (readonly string[])[] };

/** Has each stand-in record the read's steps when it runs, then answer as given. */
function watch(run: Run, latest: CaptionJobRecord | null | Error = null, reconciled: Error | null = null): Seen {
  const seen: Seen = { reconcile: [], latest: [] };
  jest.mocked(reconcileCaptions).mockImplementation(async () => {
    seen.reconcile.push(allSteps(run));
    if (reconciled !== null) throw reconciled;
    return { changed: false };
  });
  jest.mocked(latestCaptionJob).mockImplementation(async () => {
    seen.latest.push(allSteps(run));
    if (latest instanceof Error) throw latest;
    return latest;
  });
  return seen;
}

describe("GET /api/media/lessons/<lessonId>/: automatic captions (5.3b)", () => {
  it("runs the caption step once, for a ready live video on its current render, after the status read and before the permission read and the list", async () => {
    const run = withState(settled());
    const seen = watch(run);
    expect((await get()).status).toBe(200);
    expect(jest.mocked(reconcileCaptions).mock.calls).toEqual([[{ assetId: LIVE_ASSET, status: "ready", currentRenderId: OTHER_RENDER }]]);
    expect(seen.reconcile).toEqual([[SQL.lessonCourse, SQL.limit, "STATE"]]);
    expect(jest.mocked(latestCaptionJob).mock.calls).toEqual([[LIVE_ASSET]]);
    expect(seen.latest).toEqual([[SQL.lessonCourse, SQL.limit, "STATE", "MANAGE_ASSET", "CAPTIONS"]]);
    expect(allSteps(run)).toEqual([...READ_ONLY, "MANAGE_ASSET", "CAPTIONS", "MARKS"]);
    expect(output.lines()).toEqual([]);
  });

  // The TK design's T10: automatic captions hear the full-length copy, which a trimmed take gets only once it is live.
  it("queues a trimmed take's copy before the caption step, on the read that made the take live", async () => {
    const pendingTake = stateRow({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, pending_source: "recording" });
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies(), COPY_JOB_CREATED], {
      claims: [true, true],
      answers: [[CAPTIONS, []], [MANAGE_ASSET, [OWNED]], ...copyAnswers(), ...readsAround(SQL.attach, pendingTake, trimmedLiveRow())],
    });
    const seen = watch(run);
    expect((await get()).status).toBe(200);
    expect(jest.mocked(reconcileCaptions).mock.calls).toEqual([[{ assetId: ASSET_ID, status: "ready", currentRenderId: RENDER_ID }]]);
    expect(seen.reconcile.map((steps) => steps.slice(-QUEUE_COPY.length - 1))).toEqual([["STATE", ...QUEUE_COPY]]);
  });

  it("runs it for the video a read made live, in that read", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], {
      answers: [[CAPTIONS, [captionRow()]], [MANAGE_ASSET, [OWNED]], ...readsAround(SQL.attach, stateRow(), wentLiveRow())],
    });
    const seen = watch(run);
    expect((await get()).status).toBe(200);
    expect(jest.mocked(reconcileCaptions).mock.calls).toEqual([[{ assetId: ASSET_ID, status: "ready", currentRenderId: RENDER_ID }]]);
    expect(seen.reconcile.map((steps) => steps.slice(-2))).toEqual([["COMMIT", "STATE"]]);
  });

  it.each<readonly [string, CaptionJobRecord | null, Readonly<Record<string, unknown>>]>([
    ["no job", null, NONE],
    ["starting", jobRecord({ status: "starting" }), { state: "making", language: "en", canTryAgain: false }],
    ["submitted", jobRecord({ status: "submitted" }), { state: "making", language: "en", canTryAgain: false }],
    ["complete", jobRecord({ status: "complete", claimable: false }), { state: "made", language: "en", canTryAgain: false }],
    ["no_speech", jobRecord({ status: "no_speech", claimable: false }), { state: "no_speech", language: "en", canTryAgain: false }],
    ["held", jobRecord({ status: "held", claimable: false }), { state: "held", language: "en", canTryAgain: false }],
    ["failed", jobRecord({ status: "failed", errorCode: "transcribe_failed", claimable: false, attemptsToday: 1 }), { state: "failed", language: "en", canTryAgain: true }],
  ])("answers how the automatic captions stand, from the newest job: %s", async (_label, job, expected) => {
    watch(withState(settled(), []), job);
    const live = await liveOf(await get());
    expect(live?.autoCaptions).toEqual(expected);
    expect(Object.keys(live ?? {})).toEqual(LIVE_KEYS);
  });

  it("offers Try again only to someone who may change the captions", async () => {
    signIn(colleague);
    watch(withState(settled(), [], COLLEAGUES_COURSE), jobRecord({ status: "failed", errorCode: "transcribe_failed", attemptsToday: 0 }));
    const live = await liveOf(await get());
    expect([live?.autoCaptions, live?.canChangeCaptions]).toEqual([{ state: "failed", language: "en", canTryAgain: false }, false]);
  });

  // The checker's correction 10: the POST answers auto_captions_exists while English is there.
  it("a failed job plus an uploaded English file: canTryAgain false", async () => {
    watch(withState(settled(), [captionRow()]), jobRecord({ status: "failed", errorCode: "transcribe_failed", attemptsToday: 0 }));
    const live = await liveOf(await get());
    expect([live?.autoCaptions, live?.canChangeCaptions]).toEqual([{ state: "failed", language: "en", canTryAgain: false }, true]);
  });

  it.each(["upload", "off"])("runs no caption step and no job read with captions upload or off, and answers autoCaptions null: %s", async (captions) => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: captions });
    watch(withState(settled()));
    const live = await liveOf(await get());
    expect([reconcileCaptions, latestCaptionJob].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
    expect(live?.autoCaptions).toBeNull();
  });

  it.each<readonly [string, Row]>([
    ["a quarantined live video", settled({ live_status: "quarantined" })],
    ["a live video with no current render", settled({ live_current_render_id: null, live_current_kind: null })],
    ["no live video", stateRow({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, ...NO_PENDING })],
  ])("runs neither for a live video that isn't ready, has no current render, or isn't there: %s", async (_label, row) => {
    watch(withState(row));
    const live = await liveOf(await get());
    expect([reconcileCaptions, latestCaptionJob].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
    expect(live === null ? null : live.autoCaptions).toBeNull();
  });

  it("logs a caption step that throws by the error's name alone, and the read goes on", async () => {
    const run = withState(settled());
    watch(run, null, new Error("arn:aws:transcribe:us-east-2:111122223333:transcription-job/alma41-dev-x"));
    const response = await get();
    expect(response.status).toBe(200);
    const live = await liveOf(response);
    expect([live?.captions?.length, live?.autoCaptions]).toEqual([1, NONE]);
    expect(logged()).toEqual([{ event: "media_caption_job_failed", route: "lesson_status", error: "Error" }]);
    expect(output.lines().join("\n")).not.toContain("arn:");
    expect(allSteps(run)).toEqual([...READ_ONLY, "MANAGE_ASSET", "CAPTIONS", "MARKS"]);
  });

  it("answers autoCaptions null beside the list when the job read fails, logged by the error's name", async () => {
    watch(withState(settled()), new TypeError("status must be a caption job status"));
    const live = await liveOf(await get());
    expect([live?.captions?.length, live?.canChangeCaptions, live?.autoCaptions]).toEqual([1, true, null]);
    expect(logged()).toEqual([{ event: "media_caption_job_read_failed", route: "lesson_status", error: "TypeError" }]);
  });

  it("answers autoCaptions null with no job read when the list fails", async () => {
    watch(withState(settled(), [captionRow({ label: " English" })]));
    const live = await liveOf(await get());
    expect([live?.captions, live?.autoCaptions]).toEqual([null, null]);
    expect(latestCaptionJob).not.toHaveBeenCalled();
    expect(reconcileCaptions).toHaveBeenCalledTimes(1);
  });

  it("gives each entry its source, upload or transcribe, and never the file id or an uploader", async () => {
    const french = captionRow({ language: "fr", label: "French", file_id: fileIdOf(2), source: "upload" });
    watch(withState(settled(NO_PENDING), [captionRow({ source: "transcribe" }), french]));
    const response = await get();
    const text = await response.text();
    const live = (JSON.parse(text) as { readonly live: Live }).live;
    expect(live.captions?.map((entry) => entry.source)).toEqual(["transcribe", "upload"]);
    expect([CAPTION_FILE, fileIdOf(2), "uploaded", "fileId", "file_id"].filter((value) => text.includes(value))).toEqual([]);
  });

  // The browser's reader on the route's real answer (plan task 5.3d): if one of these fails, the route and the reader
  // disagree, and the reader must not be loosened to pass.
  it("is read by the uploads provider with no job yet: each entry's source, and the state none", async () => {
    watch(withState(settled()));
    expect(readLessonStatus(await (await get()).json())).toEqual({
      lesson: { title: "Week 1", courseTitle: "Intro" },
      live: {
        status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null, edited: false,
        canEdit: expect.any(Boolean), captions: [{ ...entryFor(OTHER_RENDER), source: "upload" }], captionLengthMs: 754_000, canChangeCaptions: true,
        autoCaptions: NONE,
      },
      pending: expect.objectContaining({ assetId: ASSET_ID, status: "processing", mine: true }),
    });
  });

  it("is read whole by the uploads provider in auto mode: each entry's source and the autoCaptions part", async () => {
    const french = captionRow({ language: "fr", label: "French", file_id: fileIdOf(2), source: "upload" });
    watch(withState(settled(), [french]), jobRecord({ status: "failed", errorCode: "transcribe_failed", claimable: false, attemptsToday: 1 }));
    const live = readLessonStatus(await (await get()).json())?.live;
    expect(live?.captions?.map((entry) => [entry.language, entry.source])).toEqual([["fr", "upload"]]);
    expect(live?.autoCaptions).toStrictEqual({ state: "failed", language: "en", canTryAgain: true });
  });

  // A guard, green from the start, moved from lesson-status-captions.test.ts: auto allows uploads as
  // upload does, and both auto steps are stand-ins here, so the read's own steps are upload's: the list and,
  // since FB-LANGS C2 (under upload too since the fact-check of 12 Dec), the translations' marks of the listed files.
  it("lists the captions under auto as under upload", async () => {
    const run = withState(settled());
    expect(await liveOf(await get())).toMatchObject({ captions: [entryFor(OTHER_RENDER)], captionLengthMs: 754_000 });
    expect(routeSteps(run)).toEqual([...READ_ONLY, "CAPTIONS", "MARKS"]);
  });
});
