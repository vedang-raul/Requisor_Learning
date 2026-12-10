import { createCipheriv } from "node:crypto";
import { createS3Client } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import type { SmokeDeps, SmokeFile } from "../../../smoke/smoke-flow";
import { sequenceIv } from "../../../smoke/smoke-hls";
import { TEST_MEDIA_CONFIG } from "./config";
import { textForms } from "./errors";
import { ASSET_ID, type FixtureName, HLS_PREFIX, readPlaylist, RENDER_ID, RENDITIONS } from "./hls-playlists";
import { fakeMediaConvert, JOB_ID } from "./mediaconvert";
import { type CannedResponse, capturingHandler, TEST_CREDENTIALS } from "./s3";
import { tsPackets } from "./ts-packets";
import { MIB } from "./uploads";

// A whole made-up AWS for the smoke run's flow (plan task 1.13), so its steps run offline in the
// unit suite: S3 calls go to a capturing handler with canned XML replies, presigned URLs go to a
// routing fetch, and MediaConvert is the recorder fake. Step 5's saver records what it is handed
// instead of writing files. Nothing here can reach the network or write a file.

export const ORIGINALS_HOST = "test-originals.s3.us-east-2.amazonaws.com";
export const DELIVERY_HOST = "test-delivery.s3.us-east-2.amazonaws.com";
/** Three 8 MiB recording parts: two whole ones and a short last one. */
export const PART_SIZES: readonly number[] = Object.freeze([8 * MIB, 8 * MIB, 1234]);
export const VIDEO_BYTES = PART_SIZES.reduce((sum, size) => sum + size, 0);
export const CONTENT_KEY = Buffer.from("00112233445566778899aabbccddeeff", "hex");
export const UPLOAD_ID = "smoke-upload-id";
export const SOURCE_KEY = `dev-test/assets/${ASSET_ID}/source.webm`;
const EBML: readonly number[] = [0x1a, 0x45, 0xdf, 0xa3];

/** Text an AWS error could carry: an ARN, the account, a bucket and the access key id. */
export const SECRET_MESSAGE = `User arn:aws:iam::111122223333:user/smoke may not use test-originals with ${TEST_CREDENTIALS.accessKeyId}`;
export const OBJECT_LOCK = "Content-MD5 OR x-amz-checksum- HTTP header is required for Put Part requests with Object Lock parameters";

/** Strings that must never appear in the run's output: names, hosts, URLs, ARNs, ids and key material. */
const LEAKS: readonly string[] = [
  "test-originals", "test-delivery", "amazonaws", "https://", "http://", "X-Amz", "x-amz", "arn:aws", "111122223333",
  TEST_CREDENTIALS.accessKeyId, TEST_CREDENTIALS.secretAccessKey, UPLOAD_ID, "keys.alma41.invalid", "dev-test/",
  ...textForms(CONTENT_KEY),
];

/** The leak strings found in any of the texts. */
export const leaksIn = (texts: readonly string[]): readonly string[] => LEAKS.filter((leak) => texts.some((text) => text.includes(leak)));

/** Step 4's check of the K8 question, when the 70-second test video is clipped a second past 5 minutes (K6a b). */
export const CLIP_CHECK = "4 the clip ended past a shorter input and the job completed (output 70.0 s, clip end 301 s)";

/** The playlists lecture-v1 writes, in the order step 5 captures them. */
export const CAPTURED_NAMES: readonly FixtureName[] = Object.freeze(["master.m3u8", ...RENDITIONS]);

/** Each check step after step 4, with its checks as labels, when the render is as expected. */
export const PASSING_STEPS: readonly (readonly [string, readonly string[]])[] = Object.freeze([
  ["5 capture playlists", ["5 the render's ids are saved", ...CAPTURED_NAMES.map((name) => `5 ${name} is saved`)]],
  ["5 read playlists", [
    "5 the master names three renditions (found 3)",
    ...[1, 2, 3].flatMap((n) => [
      `5 rendition ${n} has exactly one key line (found 1)`,
      `5 rendition ${n}'s key lines name the placeholder`,
      `5 rendition ${n} passes the ingest check (12 segments)`,
    ]),
  ]],
  ["6 fetch a segment", [
    "6 the segment is encrypted",
    "6 the render's content key decrypts it",
    "6 the IV from the media sequence number fits",
    "6 the decrypted segment ends in PKCS#7 padding",
  ]],
  ["7 check CORS", [
    "7 a delivery GET from the app's origin returns 200 (HTTP 200)",
    "7 the delivery bucket allows the app's origin",
    "7 the originals preflight for PUT returns 200 (HTTP 200)",
    "7 the originals preflight allows the app's origin",
    "7 the originals preflight allows PUT",
    "7 the originals preflight allows the content-type header",
    "7 the part PUT replies expose ETag to the app's origin",
  ]],
]);

/** Every check of a run that goes well, as labels, in order: step 4's clip check, then steps 5 to 7. */
export const PASSING_CHECKS: readonly string[] = Object.freeze([CLIP_CHECK, ...PASSING_STEPS.flatMap(([, checks]) => checks)]);

/** The error a promise rejects with. A promise that resolves fails the test. */
export async function failureOf(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the smoke run to fail");
}

export const s3ErrorBody = (code: string, message = SECRET_MESSAGE): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message><RequestId>R1</RequestId><HostId>H1</HostId></Error>`;

// --- S3 replies, as the SDK reads them from the wire ---

const XMLNS = 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
const xml = (body: string): CannedResponse =>
  ({ status: 200, headers: { "content-type": "application/xml" }, body: `<?xml version="1.0" encoding="UTF-8"?>${body}` });
const target = `<Bucket>test-originals</Bucket><Key>${SOURCE_KEY}</Key><UploadId>${UPLOAD_ID}</UploadId>`;
const part = (size: number, index: number, etags: readonly string[]): string =>
  `<Part><PartNumber>${index + 1}</PartNumber><ETag>&quot;${etags[index]}&quot;</ETag><Size>${size}</Size></Part>`;
const ETAGS: readonly string[] = PART_SIZES.map((_, index) => `etag-${index + 1}`);

export const CREATED = xml(`<InitiateMultipartUploadResult ${XMLNS}>${target}</InitiateMultipartUploadResult>`);
/** A ListParts reply: by default the three parts the PUTs sent, with the ETags their replies gave. */
export const listed = (etags: readonly string[] = ETAGS, sizes: readonly number[] = PART_SIZES): CannedResponse =>
  xml(`<ListPartsResult ${XMLNS}>${target}<IsTruncated>false</IsTruncated>${sizes.map((size, i) => part(size, i, etags)).join("")}</ListPartsResult>`);
export const COMPLETED = xml(
  `<CompleteMultipartUploadResult ${XMLNS}><Location>https://${ORIGINALS_HOST}/${SOURCE_KEY}</Location>` +
  `<Bucket>test-originals</Bucket><Key>${SOURCE_KEY}</Key><ETag>&quot;final-3&quot;</ETag></CompleteMultipartUploadResult>`,
);
export const ABORTED: CannedResponse = { status: 204 };
export const s3Error = (status: number, code: string): CannedResponse =>
  ({ status, headers: { "content-type": "application/xml" }, body: s3ErrorBody(code) });

/** An error shaped like the SDK's: a service name, an HTTP status, and a message that must never be printed. */
export const sdkError = (name: string, status: number): Error =>
  Object.assign(new Error(SECRET_MESSAGE), { name, $metadata: { httpStatusCode: status } });

// --- the local test video ---

/** Bytes of a made-up WebM: the EBML magic at byte 0, filler after it. */
export function videoBytes(offset: number, length: number, magic: readonly number[] = EBML): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length).fill(0x5a);
  if (offset === 0) bytes.set(magic.slice(0, length));
  return bytes;
}

export const SNIFFED: CannedResponse = {
  status: 206,
  headers: { "content-length": "64", "content-range": `bytes 0-63/${VIDEO_BYTES}`, "content-type": "video/webm" },
  body: videoBytes(0, 64),
};

/** The replies of a run that goes well: create, list parts, complete, then the sniff's ranged GET. */
export const HAPPY_S3: readonly CannedResponse[] = Object.freeze([CREATED, listed(), COMPLETED, SNIFFED]);

export function fakeVideo(name = "clip.webm", size = VIDEO_BYTES, magic: readonly number[] = EBML) {
  const reads: (readonly [number, number])[] = [];
  const file: SmokeFile = Object.freeze({
    name,
    size,
    read: async (offset: number, length: number) => {
      reads.push([offset, length]);
      return videoBytes(offset, length, magic);
    },
  });
  return { file, reads };
}

// --- the render's segments ---

/** A segment's MPEG-2 TS packets: a PAT first unless `first` is given, as MediaConvert writes one. */
export const tsSegment = (packets = 16, first?: Uint8Array): Buffer => tsPackets(packets, first);

/** A segment as MediaConvert would write it: AES-128-CBC with PKCS#7 padding. */
export function encryptSegment(plain: Uint8Array = tsSegment(), iv: Uint8Array = sequenceIv(1), key: Uint8Array = CONTENT_KEY): Buffer {
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

// --- presigned URLs, answered by a routing fetch ---

/** What the fetch stand-in received. */
export type FetchCall = {
  readonly method: string;
  readonly host: string;
  readonly key: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
  readonly bodyBytes: number;
};

/** How the stand-in answers: part PUTs, preflights, and GETs of delivery objects. */
export type Routes = {
  readonly put: (partNumber: number, origin: string | null) => Response;
  readonly preflight: (headers: Headers) => Response;
  readonly object: (key: string, origin: string | null) => Response;
};

/** CORS reply headers for a request that came with an Origin, as S3 sends when a rule matches. */
export const corsHeaders = (origin: string | null, extra: Readonly<Record<string, string>> = {}): Record<string, string> =>
  origin === null ? {} : { "access-control-allow-origin": origin, ...extra };

export const okPut = (partNumber: number, origin: string | null): Response =>
  new Response(null, { status: 200, headers: { etag: `"etag-${partNumber}"`, ...corsHeaders(origin, { "access-control-expose-headers": "ETag" }) } });

export const okPreflight = (headers: Headers): Response => new Response(null, {
  status: 200,
  headers: corsHeaders(headers.get("origin"), {
    "access-control-allow-methods": "PUT",
    "access-control-allow-headers": headers.get("access-control-request-headers") ?? "",
  }),
});

const RENDITION = /^master_(1080p|720p|360p)\.m3u8$/;

/** The render's objects: the fixture playlists and one encrypted segment for every .ts key. */
export function renderObject(key: string, origin: string | null, segment: Uint8Array = encryptSegment()): Response {
  const name = key.startsWith(HLS_PREFIX) ? key.slice(HLS_PREFIX.length) : "";
  const headers = corsHeaders(origin, { "access-control-expose-headers": "ETag" });
  if (name === "master.m3u8" || RENDITION.test(name)) return new Response(readPlaylist(name as FixtureName), { status: 200, headers });
  if (name.endsWith(".ts")) return new Response(new Uint8Array(segment), { status: 200, headers });
  return new Response(s3ErrorBody("NoSuchKey"), { status: 404, headers });
}

export function fakeFetch(routes: Partial<Routes> = {}) {
  const calls: FetchCall[] = [];
  const route: Routes = { put: okPut, preflight: okPreflight, object: (key, origin) => renderObject(key, origin), ...routes };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    const key = decodeURIComponent(parsed.pathname.slice(1));
    const bodyBytes = ArrayBuffer.isView(init.body) ? init.body.byteLength : 0;
    calls.push(Object.freeze({ method, host: parsed.hostname, key, query: parsed.searchParams, headers, bodyBytes }));
    if (method === "PUT") return route.put(Number(parsed.searchParams.get("partNumber")), headers.get("origin"));
    if (method === "OPTIONS") return route.preflight(headers);
    return route.object(key, headers.get("origin"));
  };
  return { fetch, calls };
}

// --- the whole set of stand-ins ---

export const job = (Status: string, extra: Readonly<Record<string, unknown>> = {}) => ({ Job: { Id: JOB_ID, Status, ...extra } });

/**
 * A COMPLETE GetJob reply whose HLS outputs, one per rung, last `ms`: by default the 70-second test video. Its
 * settings name the group's type, as a real reply's do, since getJob reads the length from the HLS group alone
 * (E.R-F, ER1-F6).
 */
export const completeJob = (ms = 70_000) => job("COMPLETE", {
  Settings: { OutputGroups: [{ OutputGroupSettings: { Type: "HLS_GROUP_SETTINGS" } }] },
  OutputGroupDetails: [{ OutputDetails: [ms, ms, ms].map((DurationInMs) => ({ DurationInMs })) }],
});

/** One file the run handed its saver: a render's ids.json or a captured playlist. */
export type SavedCapture = { readonly renderId: string; readonly name: string; readonly text: string };

export type SmokeSetup = {
  readonly cfg?: MediaConfig;
  readonly s3Replies?: readonly CannedResponse[];
  readonly routes?: Partial<Routes>;
  /** GetJob replies, in order. */
  readonly jobs?: readonly unknown[];
  readonly creates?: readonly unknown[];
  readonly cancels?: readonly unknown[];
  readonly file?: SmokeFile;
  readonly ids?: readonly string[];
  /** A saver in place of the recording one, such as one that refuses every file. */
  readonly saveCapture?: SmokeDeps["saveCapture"];
};

/** Stand-ins for every dependency of runMediaSmoke, and what each one recorded. */
export function smokeFakes(setup: SmokeSetup = {}) {
  const cfg = setup.cfg ?? TEST_MEDIA_CONFIG;
  const capture = capturingHandler(...(setup.s3Replies ?? HAPPY_S3));
  const jobs = setup.jobs ?? [job("PROGRESSING"), completeJob()];
  const mc = fakeMediaConvert({
    CreateJobCommand: setup.creates ?? [job("SUBMITTED")],
    GetJobCommand: jobs,
    CancelJobCommand: setup.cancels ?? [{}],
  });
  const web = fakeFetch(setup.routes);
  const video = fakeVideo();
  const lines: string[] = [];
  const sleeps: number[] = [];
  const saved: SavedCapture[] = [];
  const ids = [...(setup.ids ?? [ASSET_ID, RENDER_ID])];
  let clock = 0;
  const deps: SmokeDeps = {
    cfg,
    s3: createS3Client(cfg, { credentials: TEST_CREDENTIALS, requestHandler: capture.handler }),
    mc: mc.client,
    fetch: web.fetch,
    file: setup.file ?? video.file,
    newId: () => ids.shift() ?? "no-id-left",
    newKey: () => Buffer.from(CONTENT_KEY),
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    log: (line: string) => {
      lines.push(line);
    },
    saveCapture: setup.saveCapture ?? ((renderId: string, name: string, text: string) => {
      saved.push(Object.freeze({ renderId, name, text }));
    }),
  };
  return { deps, capture, mc, web, video, lines, sleeps, saved };
}
