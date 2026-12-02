import { type JobEvent, parseMediaConvertEvent } from "@/lib/media/jobs";
import { ASSET_ID, RENDER_ID } from "./fixtures/lecture-v1-expected";
import {
  A30_TEXT,
  EVENT_ID,
  filledA30,
  INPUT_DETAILS,
  JOB_ID,
  jobEvent,
  OUTPUT_GROUP_DETAILS,
} from "./fixtures/mediaconvert";

// MediaConvert job state change events (plan task 1.10), as EventBridge delivers them to the
// webhook. Parsing is pure: no client is made and nothing is sent.

const HLS = `s3://test-delivery/dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}/hls/`;

describe("parseMediaConvertEvent", () => {
  const ids = { eventId: EVENT_ID, jobId: JOB_ID, assetId: ASSET_ID, renderId: RENDER_ID };

  it("parses A.30, filled in: a COMPLETE event with its master playlist and output duration", () => {
    expect(parseMediaConvertEvent(filledA30())).toStrictEqual({
      ...ids,
      status: "COMPLETE",
      playlistPaths: [`s3://test-delivery/assets/${ASSET_ID}/renders/${RENDER_ID}/hls/master.m3u8`],
      outputDurationMs: 180041,
    });
  });

  it("needs A.30's fix: AWS's samples, with \"code\": 000000, are not JSON", () => {
    expect(A30_TEXT).toContain('"code": 0,');
    expect(() => JSON.parse(A30_TEXT.replace('"code": 0,', '"code": 000000,'))).toThrow(SyntaxError);
  });

  it("refuses A.30 with its placeholders still in, as they are not ids", () => {
    expect(parseMediaConvertEvent(JSON.parse(A30_TEXT))).toBeNull();
  });

  it("reads playlist paths under both field names AWS's samples use: playlistFilePaths, then outputFilePaths", () => {
    expect(parseMediaConvertEvent(jobEvent("COMPLETE", { outputGroupDetails: OUTPUT_GROUP_DETAILS }))).toStrictEqual({
      ...ids,
      status: "COMPLETE",
      playlistPaths: [`${HLS}master.m3u8`, `${HLS}master_1080p.m3u8`, `${HLS}master_720p.m3u8`, `${HLS}master_360p.m3u8`],
      outputDurationMs: 180053,
    });
  });

  it("reads outputFilePaths on their own, as AWS's file group sample has them", () => {
    const details = [{ type: "HLS_GROUP", outputDetails: [{ outputFilePaths: [`${HLS}master_720p.m3u8`], durationInMs: 1000 }] }];
    expect(parseMediaConvertEvent(jobEvent("COMPLETE", { outputGroupDetails: details })))
      .toMatchObject({ status: "COMPLETE", playlistPaths: [`${HLS}master_720p.m3u8`], outputDurationMs: 1000 });
  });

  it("gives a COMPLETE event without output details no paths and no duration", () => {
    expect(parseMediaConvertEvent(jobEvent("COMPLETE"))).toStrictEqual({ ...ids, status: "COMPLETE", playlistPaths: [], outputDurationMs: null });
  });

  it("skips entries that are not s3:// playlist paths or whole durations, and lists each path once", () => {
    const details = [
      {
        playlistFilePaths: [`${HLS}master.m3u8`, `${HLS}master.m3u8`, 5, null, "https://elsewhere.example/master.m3u8",
          `${HLS}master_1080p_00001.ts`, "s3://Bad_Bucket/master.m3u8", ` ${HLS}master.m3u8`, `${HLS}master.m3u8\n`],
        outputDetails: [null, { outputFilePaths: `${HLS}master_720p.m3u8` }, { durationInMs: -5 }, { durationInMs: 2.5 }],
      },
      "group",
      { outputDetails: "details" },
    ];
    expect(parseMediaConvertEvent(jobEvent("COMPLETE", { outputGroupDetails: details })))
      .toStrictEqual({ ...ids, status: "COMPLETE", playlistPaths: [`${HLS}master.m3u8`], outputDurationMs: null });
  });

  it("parses an ERROR event's code and message", () => {
    expect(parseMediaConvertEvent(jobEvent("ERROR", { errorCode: 1040, errorMessage: "Invalid audio selector" })))
      .toStrictEqual({ ...ids, status: "ERROR", errorCode: 1040, errorMessage: "Invalid audio selector" });
  });

  it("keeps an ERROR event whose code or message is missing or malformed, with nulls", () => {
    expect(parseMediaConvertEvent(jobEvent("ERROR"))).toStrictEqual({ ...ids, status: "ERROR", errorCode: null, errorMessage: null });
    expect(parseMediaConvertEvent(jobEvent("ERROR", { errorCode: "1040", errorMessage: 5 })))
      .toStrictEqual({ ...ids, status: "ERROR", errorCode: null, errorMessage: null });
  });

  it("parses INPUT_INFORMATION with the ids only: AWS's sample has stream facts but no duration to read", () => {
    expect(parseMediaConvertEvent(jobEvent("INPUT_INFORMATION", { inputDetails: INPUT_DETAILS })))
      .toStrictEqual({ ...ids, status: "INPUT_INFORMATION" });
  });

  it.each(["PROGRESSING", "CANCELED"])("parses %s with the ids only", (status) => {
    expect(parseMediaConvertEvent(jobEvent(status))).toStrictEqual({ ...ids, status });
  });

  it("returns a frozen event that narrows by status", () => {
    const event: JobEvent | null = parseMediaConvertEvent(jobEvent("COMPLETE", { outputGroupDetails: OUTPUT_GROUP_DETAILS }));
    if (event?.status !== "COMPLETE") throw new Error("expected a COMPLETE event");
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.playlistPaths)).toBe(true);
  });

  const A30B = {
    version: "0",
    id: EVENT_ID,
    "detail-type": "Transcribe Job State Change",
    source: "aws.transcribe",
    account: "111122223333",
    time: "2026-11-12T00:00:00Z",
    region: "us-east-2",
    resources: [],
    detail: { TranscriptionJobName: `alma41-prod-${ASSET_ID}-1`, TranscriptionJobStatus: "COMPLETED" },
  };
  const metadata = (change: Readonly<Record<string, unknown>>) =>
    ({ userMetadata: { app: "alma41", env: "dev", assetId: ASSET_ID, renderId: RENDER_ID, ...change } });
  const inherited = Object.assign(Object.create({ status: "COMPLETE" }) as object, { jobId: JOB_ID, ...metadata({}) });

  it.each([
    ["a Transcribe event (A.30b)", A30B],
    ["the sweep event (A.25)", { type: "sweep" }],
    ["a wrong source", { ...jobEvent("COMPLETE"), source: "aws.mediaconvert.test" }],
    ["a source in capitals", { ...jobEvent("COMPLETE"), source: "AWS.MEDIACONVERT" }],
    ["a wrong detail-type", { ...jobEvent("COMPLETE"), "detail-type": "MediaConvert Job Queue Hop" }],
    ["no detail-type", { ...jobEvent("COMPLETE"), "detail-type": undefined }],
    ["no event id", { ...jobEvent("COMPLETE"), id: undefined }],
    ["an event id that is not an id", { ...jobEvent("COMPLETE"), id: "<event-id>" }],
    ["no detail", { ...jobEvent("COMPLETE"), detail: undefined }],
    ["a detail that is a list", { ...jobEvent("COMPLETE"), detail: [] }],
    ["a status inherited, not its own", { ...jobEvent("COMPLETE"), detail: inherited }],
    ["no job id", jobEvent("COMPLETE", { jobId: undefined })],
    ["an empty job id", jobEvent("COMPLETE", { jobId: "" })],
    ["a job id with a slash", jobEvent("COMPLETE", { jobId: `${JOB_ID}/x` })],
    ["a job id that is a number", jobEvent("COMPLETE", { jobId: 1671476818694 })],
    ["no userMetadata", jobEvent("COMPLETE", { userMetadata: undefined })],
    ["empty userMetadata, as on a job the app did not start", jobEvent("COMPLETE", { userMetadata: {} })],
    ["an asset id that is not a UUID", jobEvent("COMPLETE", metadata({ assetId: "asset-1" }))],
    ["a render id in capitals", jobEvent("COMPLETE", metadata({ renderId: RENDER_ID.toUpperCase() }))],
    ["no render id", jobEvent("COMPLETE", metadata({ renderId: undefined }))],
  ])("returns null for %s", (_label, body) => {
    expect(parseMediaConvertEvent(body)).toBeNull();
  });

  it.each(["SUBMITTED", "STATUS_UPDATE", "NEW_WARNING", "QUEUE_HOP", "complete", "", 5, undefined])(
    "returns null for the status %j",
    (status) => {
      expect(parseMediaConvertEvent(jobEvent(status))).toBeNull();
    },
  );

  it.each([null, undefined, "", JSON.stringify(jobEvent("COMPLETE")), 5, true, [], [jobEvent("COMPLETE")]])(
    "returns null for a body of %j",
    (body) => {
      expect(parseMediaConvertEvent(body)).toBeNull();
    },
  );
});
