import type { MediaConvertSender } from "@/lib/media/jobs";
import { loose } from "./errors";
import { ASSET_ID, RENDER_ID } from "./lecture-v1-expected";
import { type CannedResponse, type CapturedRequest, capturingHandler, fakeS3, type SentCommand } from "./s3";

// Stand-ins for MediaConvert in the media core's tests, and job state change events shaped like
// AWS's samples. As with the S3 stand-ins, nothing here can reach AWS: every request goes to a
// recorder or a capturing handler.

/** A recorder fake: fakeS3's recorder (s3.ts), typed as the MediaConvert client jobs.ts takes. */
export type FakeMediaConvert = { readonly client: MediaConvertSender; readonly sent: readonly SentCommand[] };

/** Replies are queued per command class name, such as "GetJobCommand"; a queued Error is thrown. */
export function fakeMediaConvert(replies: Readonly<Record<string, readonly unknown[]>> = {}): FakeMediaConvert {
  const fake = fakeS3(replies);
  return { client: loose<MediaConvertSender>(fake.client), sent: fake.sent };
}

/** Where a request went: the parts of its URL that endpoint resolution decides. */
export type RequestOrigin = { readonly protocol: string; readonly hostname: string; readonly port: number | undefined };

type InnerHandler = ReturnType<typeof capturingHandler>["handler"];
type OriginRequest = Parameters<InnerHandler["handle"]>[0] & { readonly protocol: string; readonly port?: number };

// MediaConvert's JSON body is a Uint8Array subclass whose string methods print an SDK warning,
// and Buffer.from calls one. Decoding its bytes gives capturingHandler the same text quietly.
const decodedBody = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

/** capturingHandler from s3.ts, which also records each request's protocol and port. */
export function originCapturingHandler(...responses: readonly CannedResponse[]) {
  const inner = capturingHandler(...responses);
  const origins: RequestOrigin[] = [];
  const handle = async (request: OriginRequest): ReturnType<InnerHandler["handle"]> => {
    origins.push({ protocol: request.protocol, hostname: request.hostname, port: request.port });
    return inner.handler.handle({ ...request, body: decodedBody(request.body) });
  };
  const requests: readonly CapturedRequest[] = inner.requests;
  return { handler: { handle }, requests, origins: origins as readonly RequestOrigin[] };
}

/** A job id in the form MediaConvert gives them. */
export const JOB_ID = "1671476818694-phptj0";
/** An EventBridge event id: a version 4 UUID. */
export const EVENT_ID = "6a7e8feb-b491-4cf7-a9f1-bf3703467718";
const ACCOUNT = "111122223333";
const RENDER = `s3://test-delivery/dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}`;

/**
 * AWS_SETUP.md A.30 as it is printed, placeholders included. AWS's own samples have
 * "code": 000000, which is not JSON; A.30 already has the fix, "code": 0.
 */
export const A30_TEXT = `{
  "version": "0",
  "id": "<event-id>",
  "detail-type": "MediaConvert Job State Change",
  "source": "aws.mediaconvert",
  "account": "<prod-account-id>",
  "time": "2026-11-12T00:00:00Z",
  "region": "us-east-2",
  "resources": ["arn:aws:mediaconvert:us-east-2:<prod-account-id>:jobs/<job-id>"],
  "detail": {
    "timestamp": 1794441600000,
    "accountId": "<prod-account-id>",
    "queue": "arn:aws:mediaconvert:us-east-2:<prod-account-id>:queues/Default",
    "jobId": "<job-id>",
    "status": "COMPLETE",
    "userMetadata": { "app": "alma41", "env": "prod", "assetId": "<asset-id>", "renderId": "<render-id>" },
    "warnings": [{ "code": 0, "count": 1 }],
    "outputGroupDetails": [
      {
        "type": "HLS_GROUP",
        "playlistFilePaths": ["s3://<delivery-bucket>/assets/<asset-id>/renders/<render-id>/hls/master.m3u8"],
        "outputDetails": [{ "durationInMs": 180041, "videoDetails": { "widthInPx": 1280, "heightInPx": 720 } }]
      }
    ]
  }
}`;

/** A.30 parsed, with its placeholders filled in with the test ids, account, job id and bucket. */
export function filledA30(): Record<string, unknown> {
  const text = A30_TEXT.replaceAll("<event-id>", EVENT_ID)
    .replaceAll("<prod-account-id>", ACCOUNT)
    .replaceAll("<job-id>", JOB_ID)
    .replaceAll("<asset-id>", ASSET_ID)
    .replaceAll("<render-id>", RENDER_ID)
    .replaceAll("<delivery-bucket>", "test-delivery");
  return JSON.parse(text) as Record<string, unknown>;
}

/** A job state change for the test render, shaped like AWS's samples; extra detail fields override. */
export function jobEvent(status: unknown, extra: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    version: "0",
    id: EVENT_ID,
    "detail-type": "MediaConvert Job State Change",
    source: "aws.mediaconvert",
    account: ACCOUNT,
    time: "2026-11-19T00:00:00Z",
    region: "us-east-2",
    resources: [`arn:aws:mediaconvert:us-east-2:${ACCOUNT}:jobs/${JOB_ID}`],
    detail: {
      timestamp: 1794441600000,
      accountId: ACCOUNT,
      queue: `arn:aws:mediaconvert:us-east-2:${ACCOUNT}:queues/Default`,
      jobId: JOB_ID,
      status,
      userMetadata: { app: "alma41", env: "dev", assetId: ASSET_ID, renderId: RENDER_ID },
      ...extra,
    },
  };
}

/**
 * A COMPLETE event's outputGroupDetails for the lecture-v1 groups, in buildLectureV1Job's order and
 * in the shape AWS's samples show: an HLS group names its master in playlistFilePaths and each
 * rendition's playlist in outputDetails[].outputFilePaths; a file group has outputFilePaths only.
 * The HLS ladder's renditions run hlsMs, the 360p one 41 ms less. The posters' frame capture output
 * has a length too, 10 s a capture for at most 5 captures: the browser pass of 10 Dec (ER1-F6) read
 * 50000 for a 46.25 s edit and 40000 for a 33 s clip, the posters' lengths, not the videos'.
 */
export function lectureV1GroupDetails(hlsMs: number, audioMs: number, postersMs: number): readonly Readonly<Record<string, unknown>>[] {
  const rendition = (name: string, widthInPx: number, heightInPx: number, durationInMs: number) =>
    ({ outputFilePaths: [`${RENDER}/hls/master_${name}.m3u8`], durationInMs, videoDetails: { widthInPx, heightInPx } });
  return [
    {
      type: "HLS_GROUP",
      playlistFilePaths: [`${RENDER}/hls/master.m3u8`],
      outputDetails: [rendition("1080p", 1920, 1080, hlsMs), rendition("720p", 1280, 720, hlsMs), rendition("360p", 640, 360, hlsMs - 41)],
    },
    { type: "FILE_GROUP", outputDetails: [{ outputFilePaths: [`${RENDER}/audio/audio.m4a`], durationInMs: audioMs }] },
    {
      // A frame capture group names only its last capture. Ingest never reads these paths (K6c): it
      // lists the posters folder and stores poster.0000001.jpg.
      type: "FILE_GROUP",
      outputDetails: [{ outputFilePaths: [`${RENDER}/posters/poster.0000004.jpg`], durationInMs: postersMs, videoDetails: { widthInPx: 1280, heightInPx: 720 } }],
    },
  ];
}

/** The lecture-v1 groups of a 3-minute render: its posters' five captures read 50000. */
export const OUTPUT_GROUP_DETAILS = lectureV1GroupDetails(180_041, 180_053, 50_000);

/** An INPUT_INFORMATION event's inputDetails in the shape of AWS's sample: stream facts, no duration. */
export const INPUT_DETAILS = [
  {
    id: 1,
    uri: `s3://test-originals/dev-test/assets/${ASSET_ID}/source.webm`,
    audio: [{ channels: 2, codec: "OPUS", language: "UND", sampleRate: 48000, streamId: 2 }],
    video: [{
      bitDepth: 8, codec: "VP9", colorFormat: "YUV_420", fourCC: "vp09", frameRate: 30, height: 720,
      interlaceMode: "PROGRESSIVE", sar: "1:1", standard: "UNSPECIFIED", streamId: 1, width: 1280,
    }],
  },
];
