import type { S3Client } from "@aws-sdk/client-s3";
import { DeliveryTextError, readDeliveryText } from "@/lib/media/delivery";
import { listRenditionPlaylists } from "@/lib/media/playlists";
import { MIB } from "@/lib/media/rules";
import { createS3Client, type S3ClientOptions, S3ReplyError, type S3Sender } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { ASSET_ID, HLS_PREFIX, OTHER_RENDER_ID, readPlaylist, RENDER_PREFIX } from "./fixtures/hls-playlists";
import {
  capturingHandler,
  fakeS3,
  isolateAwsEnvironment,
  rejectsField,
  refusesField,
  S3_ERROR_MESSAGE,
  s3ErrorReply,
  s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";

// readDeliveryText (plan task 2.6, CF-8): how ingest reads a render's playlists from the delivery
// bucket. A recorder fake stands in for S3; a real client with made-up credentials and a capturing
// handler shows the real request. Nothing reaches the network.

isolateAwsEnvironment();

const MASTER_KEY = `${HLS_PREFIX}master.m3u8`;
const offline = (options: S3ClientOptions = {}): S3Client =>
  createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, ...options });
const failureOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (failure: unknown) => failure);
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

// A GetObject body as the SDK gives it: it reads to bytes, and can be closed unread.
const bodyOf = (bytes: unknown) => ({ transformToByteArray: jest.fn(async () => bytes), destroy: jest.fn() });
const object = (bytes: Uint8Array, length: unknown = bytes.byteLength) => ({ ContentLength: length, Body: bodyOf(bytes) });
const read = (reply: unknown, key: string = MASTER_KEY) =>
  readDeliveryText(TEST_MEDIA_CONFIG, fakeS3({ GetObjectCommand: [reply] }).client, key);

describe("readDeliveryText", () => {
  it("reads a playlist with one GetObject on the delivery bucket, for 1 MiB and one byte at most", async () => {
    const text = readPlaylist("master.m3u8");
    const fake = fakeS3({ GetObjectCommand: [object(utf8(text))] });
    const result = await readDeliveryText(TEST_MEDIA_CONFIG, fake.client, MASTER_KEY);
    expect(result).toStrictEqual({ kind: "text", text });
    expect(Object.isFrozen(result)).toBe(true);
    expect(fake.sent).toStrictEqual([
      { name: "GetObjectCommand", input: { Bucket: "test-delivery", Key: MASTER_KEY, Range: "bytes=0-1048576" } },
    ]);
  });

  it("takes every playlist key the master names, as listRenditionPlaylists gives them", async () => {
    const keys = listRenditionPlaylists(readPlaylist("master.m3u8"), RENDER_PREFIX).map(({ key }) => key);
    expect(keys).toHaveLength(3);
    const texts = await Promise.all(keys.map((key) => read(object(utf8("#EXTM3U\n")), key)));
    expect(texts).toStrictEqual(keys.map(() => ({ kind: "text", text: "#EXTM3U\n" })));
  });

  it("sends the ranged GET to the delivery bucket's own host through the real client, and reads the 206 reply", async () => {
    const key = `${HLS_PREFIX}master_720p.m3u8`;
    const text = readPlaylist("master_720p.m3u8");
    const size = Buffer.byteLength(text);
    const headers = { "content-length": String(size), "content-range": `bytes 0-${size - 1}/${size}` };
    const capture = capturingHandler({ status: 206, headers, body: text });
    await expect(readDeliveryText(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), key))
      .resolves.toStrictEqual({ kind: "text", text });
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "GET", hostname: "test-delivery.s3.us-east-2.amazonaws.com", path: `/${key}` });
    expect(request.headers.range).toBe("bytes=0-1048576");
  });

  it("reads an object of exactly 1 MiB", async () => {
    const result = await read(object(new Uint8Array(MIB).fill(0x41)));
    expect(result.kind === "text" ? result.text.length : 0).toBe(MIB);
  });

  // A playlist past 1 MiB is not one lecture-v1 writes. The stream is closed so it frees its socket.
  it("refuses an object over 1 MiB as too_large, closing its body without reading it", async () => {
    const reply = object(new Uint8Array(8), MIB + 1);
    const error = await failureOf(read(reply));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ name: "DeliveryTextError", reason: "too_large" });
    expect(reply.Body.destroy).toHaveBeenCalledTimes(1);
    expect(reply.Body.transformToByteArray).not.toHaveBeenCalled();
  });

  it.each([
    ["a stray continuation byte", [0x23, 0x80]],
    ["an overlong slash", [0xc0, 0xaf]],
    ["an encoded surrogate", [0xed, 0xa0, 0x80]],
    ["a sequence cut short", [0x23, 0xe2, 0x82]],
  ])("refuses bytes that are not UTF-8 as not_utf8: %s", async (_label, bytes) => {
    const error = await failureOf(read(object(Uint8Array.from(bytes))));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ reason: "not_utf8" });
  });

  it.each([
    ["no bytes", []],
    ["a byte order mark alone", [0xef, 0xbb, 0xbf]],
  ])("refuses empty text as empty: %s", async (_label, bytes) => {
    const error = await failureOf(read(object(Uint8Array.from(bytes))));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ reason: "empty" });
  });

  it("gives missing when S3 answers NoSuchKey, as it does for a playlist the job never wrote", async () => {
    await expect(read(s3Exception("NoSuchKey", 404))).resolves.toStrictEqual({ kind: "missing" });
    const capture = capturingHandler(s3ErrorReply(404, "NoSuchKey"));
    await expect(readDeliveryText(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), MASTER_KEY))
      .resolves.toStrictEqual({ kind: "missing" });
  });

  // S3 answers a ranged GET of a 0-byte object with 416 InvalidRange, not with an empty body.
  it("refuses an empty object as empty when S3 answers the ranged GET InvalidRange", async () => {
    const error = await failureOf(read(s3Exception("InvalidRange", 416)));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ name: "DeliveryTextError", reason: "empty" });
    const capture = capturingHandler(s3ErrorReply(416, "InvalidRange"));
    const wire = await failureOf(readDeliveryText(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), MASTER_KEY));
    expect(wire).toMatchObject({ name: "DeliveryTextError", reason: "empty" });
    expect(capture.requests).toHaveLength(1);
  });

  it.each([
    ["AccessDenied", s3Exception("AccessDenied", 403)],
    ["a server error", s3Exception("InternalError", 500)],
  ])("lets %s through", async (_label, failure) => {
    await expect(read(failure)).rejects.toBe(failure);
  });

  it("closes the body of a reply with no length, and refuses it", async () => {
    const reply = { Body: bodyOf(utf8("#EXTM3U\n")) };
    await expect(read(reply)).rejects.toThrow(S3ReplyError);
    expect(reply.Body.destroy).toHaveBeenCalledTimes(1);
    expect(reply.Body.transformToByteArray).not.toHaveBeenCalled();
  });

  it.each([
    ["no reply at all", null],
    ["no body", { ContentLength: 8 }],
    ["a body that cannot be read", { ContentLength: 8, Body: {} }],
    ["no length, and a body with no way to close it", { Body: { transformToByteArray: async () => utf8("#EXTM3U\n") } }],
    ["a length in text", object(utf8("#EXTM3U\n"), "8")],
    ["a negative length", object(utf8("#EXTM3U\n"), -1)],
    ["a body that reads to text", { ContentLength: 8, Body: bodyOf("#EXTM3U\n") }],
    ["fewer bytes than its length", object(utf8("#EXTM3U\n"), 9)],
    ["more bytes than its length", object(utf8("#EXTM3U\n"), 7)],
  ])("refuses a reply with %s", async (_label, reply) => {
    await expect(read(reply)).rejects.toThrow(S3ReplyError);
  });

  it.each([
    ["a frame capture", `${RENDER_PREFIX}posters/poster.0000001.jpg`],
    ["the audio extract", `${RENDER_PREFIX}audio/audio.m4a`],
    ["a segment", `${HLS_PREFIX}master_720p_00001.ts`],
    ["a playlist in a folder of hls/", `${HLS_PREFIX}old/master.m3u8`],
    ["a name with dots in a row", `${HLS_PREFIX}master..m3u8`],
    ["a key that climbs out", `${RENDER_PREFIX}hls/../hls/master.m3u8`],
    ["a playlist under another prefix", `prod/assets/${ASSET_ID}/renders/${OTHER_RENDER_ID}/hls/master.m3u8`],
    ["a render id that is not a UUID", `dev-test/assets/${ASSET_ID}/renders/latest/hls/master.m3u8`],
    ["the asset's original", `dev-test/assets/${ASSET_ID}/source.webm`],
    ["a key over 1,024 characters", `${HLS_PREFIX}${"a".repeat(1024)}.m3u8`],
    ["a key that is not text", 5],
  ])("refuses %s before calling S3", async (_label, key) => {
    const fake = fakeS3();
    expect(await rejectsField(() => readDeliveryText(TEST_MEDIA_CONFIG, fake.client, loose<string>(key)), "key")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("checks the settings and the client before calling S3", async () => {
    const fake = fakeS3();
    const dotted = { ...TEST_MEDIA_CONFIG, deliveryBucket: "test.delivery" };
    const prefixed = { ...TEST_MEDIA_CONFIG, keyPrefix: "Dev/" };
    expect(await rejectsField(() => readDeliveryText(loose<MediaConfig>(null), fake.client, MASTER_KEY), "cfg")).toBe(true);
    expect(await rejectsField(() => readDeliveryText(dotted, fake.client, MASTER_KEY), "deliveryBucket")).toBe(true);
    expect(await rejectsField(() => readDeliveryText(prefixed, fake.client, MASTER_KEY), "keyPrefix")).toBe(true);
    expect(await rejectsField(() => readDeliveryText(TEST_MEDIA_CONFIG, loose<S3Sender>({}), MASTER_KEY), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("never puts the key, the bucket or S3's text in an error message", async () => {
    const refusal = await failureOf(readDeliveryText(TEST_MEDIA_CONFIG, fakeS3().client, "distinctive/key.m3u8"));
    const tooLarge = await failureOf(read(object(new Uint8Array(1), MIB + 1)));
    const malformed = await failureOf(read({ ContentLength: 8, Body: {} }));
    const messages = [refusal, tooLarge, malformed].map((error) => (error instanceof Error ? error.message : "no error"));
    expect(messages.every((message) => message !== "no error")).toBe(true);
    for (const leak of ["distinctive", MASTER_KEY, ASSET_ID, "test-delivery", S3_ERROR_MESSAGE]) {
      expect(messages.filter((message) => message.includes(leak))).toEqual([]);
    }
  });
});

describe("DeliveryTextError", () => {
  it.each([
    ["too_large", "the delivery object is over 1 MiB"],
    ["not_utf8", "the delivery object is not UTF-8 text"],
    ["empty", "the delivery object is empty"],
  ] as const)("keeps the reason %s as a code, with a fixed message", (reason, message) => {
    const error = new DeliveryTextError(reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "DeliveryTextError", reason, message });
  });

  it("refuses a reason it does not know, naming the field", () => {
    expect(refusesField(() => new DeliveryTextError(loose<"empty">("missing")), "reason")).toBe(true);
    expect(thrownBy(() => new DeliveryTextError(loose<"empty">("toString")))).toBeInstanceOf(TypeError);
  });
});
