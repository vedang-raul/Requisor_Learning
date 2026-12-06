import type { S3Client } from "@aws-sdk/client-s3";
import { deleteCaptionFile, putCaptionFile, readCaptionFile } from "@/lib/media/captions";
import { DeliveryTextError } from "@/lib/media/delivery";
import { MIB } from "@/lib/media/rules";
import { createS3Client, type S3ClientOptions, S3ReplyError, type S3Sender } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { CAPTION_FILE, CAPTION_VTT } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import { ASSET_ID } from "./fixtures/hls-playlists";
import {
  capturingHandler, checksumNames, fakeS3, isolateAwsEnvironment, rejectsField, S3_ERROR_MESSAGE, s3ErrorReply, s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";

// The caption files in the delivery bucket (plan task 5.1b): one PutObject keeps a cleaned WebVTT
// file under captionKey, one ranged GetObject reads it for the app to serve, and one DeleteObject
// removes it once a save has replaced it or a tutor has removed it. A recorder fake stands in for
// S3; a real client with made-up credentials and a capturing handler shows the real request.
// Nothing reaches the network.

isolateAwsEnvironment();

// captionKey's form, written out so that a wrong key fails: <prefix>assets/<assetId>/captions/<fileId>.vtt.
const KEY = `dev-test/assets/${ASSET_ID}/captions/${CAPTION_FILE}.vtt`;
const HOST = "test-delivery.s3.us-east-2.amazonaws.com";
const VTT_TYPE = "text/vtt; charset=utf-8";
// Built from code points, so this file holds only ASCII.
const E_ACUTE = String.fromCodePoint(0xe9); // two bytes of UTF-8, one UTF-16 unit
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

const offline = (options: S3ClientOptions = {}): S3Client =>
  createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, ...options });
const failureOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (failure: unknown) => failure);
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
/** WebVTT of exactly `bytes` bytes of UTF-8. Its one two-byte character makes it one UTF-16 unit shorter. */
const vttOfBytes = (bytes: number): string => `WEBVTT\n\n${E_ACUTE}${"a".repeat(bytes - 10)}`;

// A GetObject body as the SDK gives it: it reads to bytes, and can be closed unread.
const bodyOf = (bytes: unknown) => ({ transformToByteArray: jest.fn(async () => bytes), destroy: jest.fn() });
const object = (bytes: Uint8Array, length: unknown = bytes.byteLength) => ({ ContentLength: length, Body: bodyOf(bytes) });
const read = (reply: unknown) => readCaptionFile(TEST_MEDIA_CONFIG, fakeS3({ GetObjectCommand: [reply] }).client, ASSET_ID, CAPTION_FILE);

describe("putCaptionFile", () => {
  it("puts the WebVTT at the caption key in the delivery bucket as text/vtt, and nothing else", async () => {
    const fake = fakeS3({ PutObjectCommand: [{}] });
    await expect(putCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE, CAPTION_VTT)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([
      { name: "PutObjectCommand", input: { Bucket: "test-delivery", Key: KEY, Body: CAPTION_VTT, ContentType: VTT_TYPE } },
    ]);
  });

  // The bucket's default SSE-KMS encrypts the file, and AWS_SETUP.md forbids a bucket policy that
  // requires the header, so the request carries none.
  it("sends the PUT to the delivery bucket's own host through the real client, with no encryption or checksum header", async () => {
    const capture = capturingHandler({ status: 200, headers: { etag: '"etag-1"' } });
    await putCaptionFile(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), ASSET_ID, CAPTION_FILE, CAPTION_VTT);
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "PUT", hostname: HOST, path: `/${KEY}`, body: CAPTION_VTT });
    expect(request.headers["content-type"]).toBe(VTT_TYPE);
    const names = Object.keys(request.headers);
    expect(names.filter((name) => name.toLowerCase().startsWith("x-amz-server-side-encryption"))).toEqual([]);
    expect(checksumNames(names)).toEqual([]);
  });

  it("takes exactly 1 MiB of UTF-8 and refuses one byte more, counting bytes, not UTF-16 units", async () => {
    const fake = fakeS3({ PutObjectCommand: [{}] });
    await putCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE, vttOfBytes(MIB));
    expect(fake.sent).toHaveLength(1);
    const over = vttOfBytes(MIB + 1);
    expect(over.length).toBe(MIB);
    const error = await failureOf(putCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE, over));
    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).message).toMatch(/^vtt /);
    expect(fake.sent).toHaveLength(1);
  });

  // The WebVTT signature, as browsers read it: WEBVTT alone, or then a space, a tab or a line break.
  it.each([
    ["WEBVTT alone", "WEBVTT"],
    ["WEBVTT and a line break", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n"],
    ["WEBVTT and a Windows line break", "WEBVTT\r\n\r\n"],
    ["WEBVTT, a space and a title", "WEBVTT Lecture 1\n\n"],
    ["WEBVTT, a tab and a title", "WEBVTT\tLecture 1\n\n"],
  ])("takes the WebVTT signature: %s", async (_label, vtt) => {
    const fake = fakeS3({ PutObjectCommand: [{}] });
    await putCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE, vtt);
    const input = { Bucket: "test-delivery", Key: KEY, Body: vtt, ContentType: VTT_TYPE };
    expect(fake.sent).toStrictEqual([{ name: "PutObjectCommand", input }]);
  });

  it.each<readonly [string, unknown, ErrorConstructor]>([
    ["empty text", "", RangeError],
    ["an SRT file", "1\n00:00:01,000 --> 00:00:04,000\nHello\n", TypeError],
    ["a header one letter short", "WEBVT\n\n", TypeError],
    ["a signature with more letters after it", "WEBVTTX\n\n", TypeError],
    ["a byte order mark before the header", `${BYTE_ORDER_MARK}WEBVTT\n\n`, TypeError],
    ["text that names WEBVTT only further on", "NOTE\nWEBVTT\n", TypeError],
    ["no text at all", 5, TypeError],
  ])("refuses %s, naming the field, before sending anything", async (_label, vtt, kind) => {
    const fake = fakeS3();
    const error = await failureOf(putCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE, loose<string>(vtt)));
    expect(error).toBeInstanceOf(kind);
    expect((error as Error).message).toMatch(/^vtt /);
    expect(fake.sent).toEqual([]);
  });
});

describe("readCaptionFile", () => {
  it("reads a caption file with one GetObject on the delivery bucket, for 1 MiB and one byte at most", async () => {
    const fake = fakeS3({ GetObjectCommand: [object(utf8(CAPTION_VTT))] });
    const result = await readCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE);
    expect(result).toStrictEqual({ kind: "text", text: CAPTION_VTT });
    expect(Object.isFrozen(result)).toBe(true);
    expect(fake.sent).toStrictEqual([
      { name: "GetObjectCommand", input: { Bucket: "test-delivery", Key: KEY, Range: "bytes=0-1048576" } },
    ]);
  });

  it("sends the ranged GET to the delivery bucket's own host through the real client, and reads the 206 reply", async () => {
    const size = utf8(CAPTION_VTT).byteLength;
    const headers = { "content-length": String(size), "content-range": `bytes 0-${size - 1}/${size}` };
    const capture = capturingHandler({ status: 206, headers, body: CAPTION_VTT });
    await expect(readCaptionFile(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), ASSET_ID, CAPTION_FILE))
      .resolves.toStrictEqual({ kind: "text", text: CAPTION_VTT });
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "GET", hostname: HOST, path: `/${KEY}` });
    expect(request.headers.range).toBe("bytes=0-1048576");
  });

  it("reads a file of exactly 1 MiB", async () => {
    const result = await read(object(new Uint8Array(MIB).fill(0x41)));
    expect(result.kind === "text" ? result.text.length : 0).toBe(MIB);
  });

  it("refuses a file over 1 MiB as too_large, closing its body without reading it", async () => {
    const reply = object(new Uint8Array(8), MIB + 1);
    const error = await failureOf(read(reply));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ name: "DeliveryTextError", reason: "too_large" });
    expect(reply.Body.destroy).toHaveBeenCalledTimes(1);
    expect(reply.Body.transformToByteArray).not.toHaveBeenCalled();
  });

  it("refuses bytes that are not UTF-8 as not_utf8", async () => {
    const error = await failureOf(read(object(Uint8Array.from([0x57, 0x80]))));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ reason: "not_utf8" });
  });

  it.each([
    ["no bytes", []],
    ["a byte order mark alone", [0xef, 0xbb, 0xbf]],
  ])("refuses a file with no text as empty: %s", async (_label, bytes) => {
    const error = await failureOf(read(object(Uint8Array.from(bytes))));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ reason: "empty" });
  });

  // S3 answers a ranged GET of a 0-byte object with 416 InvalidRange, not with an empty body.
  it("refuses an empty file as empty when S3 answers the ranged GET InvalidRange", async () => {
    const error = await failureOf(read(s3Exception("InvalidRange", 416)));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ name: "DeliveryTextError", reason: "empty" });
    const capture = capturingHandler(s3ErrorReply(416, "InvalidRange"));
    const wire = await failureOf(readCaptionFile(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), ASSET_ID, CAPTION_FILE));
    expect(wire).toMatchObject({ name: "DeliveryTextError", reason: "empty" });
    expect(capture.requests).toHaveLength(1);
  });

  it("gives missing when S3 answers NoSuchKey", async () => {
    await expect(read(s3Exception("NoSuchKey", 404))).resolves.toStrictEqual({ kind: "missing" });
    const capture = capturingHandler(s3ErrorReply(404, "NoSuchKey"));
    await expect(readCaptionFile(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), ASSET_ID, CAPTION_FILE))
      .resolves.toStrictEqual({ kind: "missing" });
  });

  it.each([
    ["AccessDenied", s3Exception("AccessDenied", 403)],
    ["a server error", s3Exception("InternalError", 500)],
  ])("lets %s through", async (_label, failure) => {
    await expect(read(failure)).rejects.toBe(failure);
  });

  it("refuses a reply with a body it can't read", async () => {
    await expect(read({ ContentLength: 8, Body: {} })).rejects.toThrow(S3ReplyError);
  });
});

describe("deleteCaptionFile", () => {
  it("deletes the file with one DeleteObject at its key in the delivery bucket", async () => {
    const fake = fakeS3({ DeleteObjectCommand: [{}] });
    await expect(deleteCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([{ name: "DeleteObjectCommand", input: { Bucket: "test-delivery", Key: KEY } }]);
  });

  // S3 answers 204 whether or not the key holds an object, so a second delete does no harm.
  it("sends the DELETE to the delivery bucket's own host through the real client, as often as it is asked", async () => {
    const capture = capturingHandler({ status: 204 }, { status: 204 });
    const client = offline({ requestHandler: capture.handler });
    await deleteCaptionFile(TEST_MEDIA_CONFIG, client, ASSET_ID, CAPTION_FILE);
    await deleteCaptionFile(TEST_MEDIA_CONFIG, client, ASSET_ID, CAPTION_FILE);
    expect(capture.requests.map(({ method, hostname, path }) => ({ method, hostname, path })))
      .toEqual([1, 2].map(() => ({ method: "DELETE", hostname: HOST, path: `/${KEY}` })));
  });

  it("lets S3's errors through", async () => {
    const failure = s3Exception("AccessDenied", 403);
    const fake = fakeS3({ DeleteObjectCommand: [failure] });
    await expect(deleteCaptionFile(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, CAPTION_FILE)).rejects.toBe(failure);
  });
});

describe("every caption file call", () => {
  type Call = (cfg: MediaConfig, s3: S3Sender, assetId: string, fileId: string) => Promise<unknown>;
  type Change = { readonly cfg?: unknown; readonly s3?: unknown; readonly assetId?: unknown; readonly fileId?: unknown };

  const CALLS: readonly (readonly [string, Call])[] = [
    ["putCaptionFile", (cfg, s3, assetId, fileId) => putCaptionFile(cfg, s3, assetId, fileId, CAPTION_VTT)],
    ["readCaptionFile", readCaptionFile],
    ["deleteCaptionFile", deleteCaptionFile],
  ];
  const BAD: readonly (readonly [string, Change, string])[] = [
    ["an asset id that isn't one", { assetId: "x" }, "assetId"],
    ["an asset id in capitals", { assetId: ASSET_ID.toUpperCase() }, "assetId"],
    ["a file id that climbs out", { fileId: "../x" }, "captionId"],
    ["a file id in capitals", { fileId: CAPTION_FILE.toUpperCase() }, "captionId"],
    ["no settings", { cfg: null }, "cfg"],
    ["a delivery bucket with a dot", { cfg: { ...TEST_MEDIA_CONFIG, deliveryBucket: "test.delivery" } }, "deliveryBucket"],
    ["a key prefix in capitals", { cfg: { ...TEST_MEDIA_CONFIG, keyPrefix: "Dev/" } }, "keyPrefix"],
    ["a client without send", { s3: {} }, "s3"],
  ];
  const CASES = CALLS.flatMap(([name, call]) => BAD.map(([label, change, field]) => [name, label, call, change, field] as const));

  it.each(CASES)("%s refuses %s before any request", async (_name, _label, call, change, field) => {
    const fake = fakeS3();
    const given = { cfg: TEST_MEDIA_CONFIG, s3: fake.client, assetId: ASSET_ID, fileId: CAPTION_FILE, ...change };
    const attempt = () => call(loose<MediaConfig>(given.cfg), loose<S3Sender>(given.s3), loose<string>(given.assetId), loose<string>(given.fileId));
    expect(await rejectsField(attempt, field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("never puts the key, the bucket, the ids, the text or S3's words in an error message", async () => {
    const refusal = await failureOf(readCaptionFile(TEST_MEDIA_CONFIG, fakeS3().client, ASSET_ID, "distinctive-id"));
    const tooLarge = await failureOf(read(object(new Uint8Array(1), MIB + 1)));
    const notVtt = await failureOf(putCaptionFile(TEST_MEDIA_CONFIG, fakeS3().client, ASSET_ID, CAPTION_FILE, "distinctive text"));
    const messages = [refusal, tooLarge, notVtt].map((error) => (error instanceof Error ? error.message : "no error"));
    expect(messages.filter((message) => message === "no error")).toEqual([]);
    for (const leak of ["distinctive", KEY, ASSET_ID, CAPTION_FILE, "test-delivery", S3_ERROR_MESSAGE]) {
      expect(messages.filter((message) => message.includes(leak))).toEqual([]);
    }
  });
});
