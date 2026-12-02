import { S3Client } from "@aws-sdk/client-s3";
import * as parts from "@/lib/media/parts";
import { createS3Client, type S3ClientOptions, S3ReplyError, type S3Sender } from "@/lib/media/s3-client";
import type { Container, MediaConfig } from "@/lib/media/types";
import * as uploads from "@/lib/media/uploads";
import {
  abortUpload,
  createUpload,
  type PartsProblem,
  sniffContainer,
  UploadAbortError,
  type UploadRef,
} from "@/lib/media/uploads";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import { BAD_KMS_KEY_ARNS, KMS_KEY_ARNS, KMS_KEY_ID } from "./fixtures/rule-samples";
import {
  capturingHandler,
  checksumNames,
  fakeS3,
  isolateAwsEnvironment,
  noSuchUpload,
  refusesField,
  rejectsField,
  s3ErrorReply,
  s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";
import { ASSET, KEY, MIB, TARGET, UPLOAD } from "./fixtures/uploads";

// The S3 side of uploads.ts (plan task 1.8): create, abort and sniff. A recorder fake stands in
// for S3 and keeps every command; a real client with made-up credentials and a capturing handler
// shows the real requests. Nothing reaches the network. uploads-sign.test.ts covers signPartUrls,
// uploads-complete.test.ts listParts and completeUpload, uploads-delete.test.ts deleteOriginal,
// and parts.test.ts and part-plan.test.ts the part rules.

isolateAwsEnvironment();

const offline = (cfg: MediaConfig = TEST_MEDIA_CONFIG, options: S3ClientOptions = {}): S3Client =>
  createS3Client(cfg, { credentials: TEST_CREDENTIALS, ...options });

describe("the part-list API", () => {
  it("is exported from uploads.ts too, as the very functions of parts.ts", () => {
    expect(uploads.PART_SIZE).toBe(parts.PART_SIZE);
    expect(uploads.bareEtag).toBe(parts.bareEtag);
    expect(uploads.checkOpenParts).toBe(parts.checkOpenParts);
    expect(uploads.checkParts).toBe(parts.checkParts);
    expect(uploads.maxParts).toBe(parts.maxParts);
    expect(uploads.uploadRules).toBe(parts.uploadRules);
    expect(uploads.partPlan).toBe(parts.partPlan);
    expect(typeof parts.partPlan).toBe("function");
  });
});

const failureOf = (call: () => Promise<unknown>): Promise<unknown> =>
  call().then(() => undefined, (failure: unknown) => failure);

describe("createUpload", () => {
  const created = (reply: unknown = { UploadId: "reply-upload-id" }) => fakeS3({ CreateMultipartUploadCommand: [reply] });

  it("sends exactly this CreateMultipartUpload input and returns the key and upload id", async () => {
    const fake = created();
    const upload = await createUpload(TEST_MEDIA_CONFIG, fake.client, ASSET, "webm");
    expect(fake.sent).toStrictEqual([{
      name: "CreateMultipartUploadCommand",
      input: {
        Bucket: "test-originals",
        Key: KEY,
        ContentType: "video/webm",
        StorageClass: "INTELLIGENT_TIERING",
        ServerSideEncryption: "aws:kms",
        SSEKMSKeyId: TEST_MEDIA_CONFIG.kmsKeyArn,
        BucketKeyEnabled: true,
      },
    }]);
    expect(upload).toStrictEqual({ key: KEY, uploadId: "reply-upload-id" });
    expect(Object.isFrozen(upload)).toBe(true);
  });

  it.each([
    ["webm", "video/webm"],
    ["mp4", "video/mp4"],
    ["mov", "video/quicktime"],
    ["mkv", "video/x-matroska"],
  ] as const)("gives a %s original the content type %s", async (container, contentType) => {
    const fake = created();
    const upload = await createUpload(TEST_MEDIA_CONFIG, fake.client, ASSET, container);
    expect(upload.key).toBe(`dev-test/assets/${ASSET}/source.${container}`);
    expect(fake.sent[0].input).toMatchObject({ Key: upload.key, ContentType: contentType });
  });

  it("puts the SSE-KMS headers on the real request, and no checksum header", async () => {
    const body = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
      "<UploadId>wire-upload-id</UploadId></InitiateMultipartUploadResult>",
    ].join("");
    const capture = capturingHandler({ status: 200, headers: { "content-type": "application/xml" }, body });
    const upload = await createUpload(TEST_MEDIA_CONFIG, offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler }), ASSET, "mp4");
    expect(upload.uploadId).toBe("wire-upload-id");
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "POST", hostname: "test-originals.s3.us-east-2.amazonaws.com" });
    expect(request.headers).toMatchObject({
      "x-amz-server-side-encryption": "aws:kms",
      "x-amz-server-side-encryption-aws-kms-key-id": TEST_MEDIA_CONFIG.kmsKeyArn,
      "x-amz-server-side-encryption-bucket-key-enabled": "true",
      "x-amz-storage-class": "INTELLIGENT_TIERING",
      "content-type": "video/mp4",
    });
    expect(checksumNames(Object.keys(request.headers))).toEqual([]);
  });

  it.each([
    ["assetId", "a bad asset id", TEST_MEDIA_CONFIG, "not-a-uuid", "webm"],
    ["container", "an unknown container", TEST_MEDIA_CONFIG, ASSET, "avi"],
    ["cfg", "no settings", null, ASSET, "webm"],
    ["originalsBucket", "a bucket name with a dot", { ...TEST_MEDIA_CONFIG, originalsBucket: "test.originals" }, ASSET, "webm"],
    ["kmsKeyArn", "a key alias", { ...TEST_MEDIA_CONFIG, kmsKeyArn: "arn:aws:kms:us-east-2:111122223333:alias/media" }, ASSET, "webm"],
    ["kmsKeyArn", "a bare key id", { ...TEST_MEDIA_CONFIG, kmsKeyArn: "1234abcd-12ab-34cd-56ef-1234567890ab" }, ASSET, "webm"],
    ["keyPrefix", "a prefix without its slash", { ...TEST_MEDIA_CONFIG, keyPrefix: "dev-test" }, ASSET, "webm"],
  ])("names %s for %s and sends nothing", async (field, _label, cfg, assetId, container) => {
    const fake = created();
    const call = () => createUpload(loose<MediaConfig>(cfg), fake.client, assetId, loose<Container>(container));
    expect(await rejectsField(call, field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("refuses a client without a send method", async () => {
    expect(await rejectsField(() => createUpload(TEST_MEDIA_CONFIG, loose<S3Sender>({}), ASSET, "webm"), "s3")).toBe(true);
  });

  it.each([
    ["no UploadId", {}],
    ["an empty UploadId", { UploadId: "" }],
    ["an UploadId with a space", { UploadId: "has a space" }],
    ["an UploadId over 1024 characters", { UploadId: "x".repeat(1025) }],
    ["an UploadId that is not text", { UploadId: 7 }],
    ["no reply at all", undefined],
  ])("refuses a reply with %s", async (_label, reply) => {
    await expect(createUpload(TEST_MEDIA_CONFIG, created(reply ?? null).client, ASSET, "webm")).rejects.toThrow(S3ReplyError);
  });

  it("never puts a value in an error message", async () => {
    const replyError = await failureOf(() => createUpload(TEST_MEDIA_CONFIG, created({ UploadId: "distinctive id" }).client, ASSET, "webm"));
    expect(replyError).toBeInstanceOf(S3ReplyError);
    const cfg = { ...TEST_MEDIA_CONFIG, kmsKeyArn: "arn:aws:kms:us-east-2:111122223333:alias/distinctive" };
    const settingsError = await failureOf(() => createUpload(cfg, created().client, ASSET, "webm"));
    expect(settingsError).toBeInstanceOf(TypeError);
    expect((settingsError as Error).message).toMatch(/^kmsKeyArn /);
    for (const error of [replyError, settingsError]) {
      expect((error as Error).message).not.toContain("distinctive");
      expect((error as Error).message).not.toContain("111122223333");
    }
  });
});

// createUpload holds a hand-made settings object to the shared KMS key rule of rules.ts, the one
// config.ts applies to MEDIA_KMS_KEY_ARN; rules.test.ts holds the rule to these samples. A key of
// the allowed shape passes only in the settings' Region, and a refused key sends nothing.
describe("the shared KMS key rule", () => {
  const withKey = (arn: string, cfg: MediaConfig = TEST_MEDIA_CONFIG): MediaConfig => ({ ...cfg, kmsKeyArn: arn });
  const replying = () => fakeS3({ CreateMultipartUploadCommand: [{ UploadId: "reply-upload-id" }] });
  const ownRegion = KMS_KEY_ARNS.filter(([, region]) => region === TEST_MEDIA_CONFIG.region).map(([arn]) => arn);
  const otherRegions = KMS_KEY_ARNS.filter(([, region]) => region !== TEST_MEDIA_CONFIG.region)
    .map(([arn, region]): readonly [string, string] => [`a key in ${region}`, arn]);

  it("has samples in the settings' Region and outside it", () => {
    expect([ownRegion.length > 0, otherRegions.length > 0]).toEqual([true, true]);
  });

  it.each(ownRegion)("accepts %s", async (arn) => {
    const fake = replying();
    await createUpload(withKey(arn), fake.client, ASSET, "webm");
    expect(fake.sent[0]?.input).toMatchObject({ SSEKMSKeyId: arn });
  });

  it.each([...otherRegions, ...BAD_KMS_KEY_ARNS])("refuses %s, and sends nothing", async (_label, arn) => {
    const fake = replying();
    expect(await rejectsField(() => createUpload(withKey(arn), fake.client, ASSET, "webm"), "kmsKeyArn")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("follows the settings' Region: a us-west-2 key passes when the settings are in us-west-2", async () => {
    const west = `arn:aws:kms:us-west-2:111122223333:key/${KMS_KEY_ID}`;
    const fake = replying();
    await createUpload(withKey(west, { ...TEST_MEDIA_CONFIG, region: "us-west-2" }), fake.client, ASSET, "webm");
    expect(fake.sent[0]?.input).toMatchObject({ SSEKMSKeyId: west });
  });

  it.each([
    ["a kmsKeyArn of 5", { ...TEST_MEDIA_CONFIG, kmsKeyArn: 5 }],
    ["no kmsKeyArn", { ...TEST_MEDIA_CONFIG, kmsKeyArn: undefined }],
    ["a kmsKeyArn of null", { ...TEST_MEDIA_CONFIG, kmsKeyArn: null }],
    ["a key when the settings name no Region", { ...TEST_MEDIA_CONFIG, region: undefined }],
  ])("refuses %s, and sends nothing", async (_label, cfg) => {
    const fake = replying();
    expect(await rejectsField(() => createUpload(loose<MediaConfig>(cfg), fake.client, ASSET, "webm"), "kmsKeyArn")).toBe(true);
    expect(fake.sent).toEqual([]);
  });
});

describe("abortUpload", () => {
  it("sends AbortMultipartUpload for the upload", async () => {
    const fake = fakeS3({ AbortMultipartUploadCommand: [{}] });
    await expect(abortUpload(TEST_MEDIA_CONFIG, fake.client, UPLOAD)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([{ name: "AbortMultipartUploadCommand", input: TARGET }]);
  });

  it("lets an S3 error through", async () => {
    const failure = s3Exception("AccessDenied", 403);
    await expect(abortUpload(TEST_MEDIA_CONFIG, fakeS3({ AbortMultipartUploadCommand: [failure] }).client, UPLOAD)).rejects.toBe(failure);
  });

  // C9: S3 holds no such upload once it is aborted or completed, so a retried abort, or one that
  // follows the lifecycle rule's, has nothing left to do.
  it("resolves when S3 no longer holds the upload", async () => {
    const fake = fakeS3({ AbortMultipartUploadCommand: [noSuchUpload()] });
    await expect(abortUpload(TEST_MEDIA_CONFIG, fake.client, UPLOAD)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([{ name: "AbortMultipartUploadCommand", input: TARGET }]);
  });

  it("reads S3's own 404 NoSuchUpload reply as aborted", async () => {
    const capture = capturingHandler(s3ErrorReply(404, "NoSuchUpload"));
    await expect(abortUpload(TEST_MEDIA_CONFIG, offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler }), UPLOAD)).resolves.toBeUndefined();
    expect(capture.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([`DELETE /${KEY}`]);
  });

  it("checks the upload and the client before calling S3", async () => {
    const fake = fakeS3();
    const badId = loose<UploadRef>({ ...UPLOAD, uploadId: 5 });
    expect(await rejectsField(() => abortUpload(TEST_MEDIA_CONFIG, fake.client, badId), "upload.uploadId")).toBe(true);
    expect(await rejectsField(() => abortUpload(TEST_MEDIA_CONFIG, loose<S3Sender>(null), UPLOAD), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });
});

describe("UploadAbortError", () => {
  it("names the reason and keeps the abort's error as its cause", () => {
    const cause = s3Exception("SlowDown", 503);
    const error = new UploadAbortError("gap", cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "UploadAbortError", reason: "gap" });
    expect(error.cause).toBe(cause);
    expect(error.message).toContain("(gap)");
  });

  it("takes size_mismatch, the reason C7 adds", () => {
    const error = new UploadAbortError("size_mismatch", null);
    expect(error.reason).toBe("size_mismatch");
    expect(error.message).toContain("(size_mismatch)");
  });

  it.each(["other", "", "toString", 5, undefined])("refuses %p as the reason", (reason) => {
    expect(refusesField(() => new UploadAbortError(loose<PartsProblem>(reason), null), "reason")).toBe(true);
  });
});

describe("sniffContainer", () => {
  const EBML = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
  const FTYP = Uint8Array.from([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  // A GetObject reply as the SDK gives it: the length, and a body that reads to bytes.
  const object = (bytes: Uint8Array, length: unknown = bytes.length) =>
    ({ ContentLength: length, Body: { transformToByteArray: async () => bytes } });
  const sniffed = (reply: unknown) => sniffContainer(TEST_MEDIA_CONFIG, fakeS3({ GetObjectCommand: [reply] }).client, KEY);

  it("asks for the first 64 bytes only", async () => {
    const fake = fakeS3({ GetObjectCommand: [object(EBML)] });
    await sniffContainer(TEST_MEDIA_CONFIG, fake.client, KEY);
    expect(fake.sent).toStrictEqual([{ name: "GetObjectCommand", input: { Bucket: "test-originals", Key: KEY, Range: "bytes=0-63" } }]);
  });

  it.each([
    ["the EBML magic", EBML, "matroska"],
    ["an ftyp box", FTYP, "isobmff"],
    ["a full 64-byte range", Uint8Array.from({ length: 64 }, (_, index) => EBML[index] ?? 0), "matroska"],
    ["other bytes", Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), null],
    ["fewer than 8 bytes", EBML.slice(0, 4), null],
  ])("passes %s to detectContainer", async (_label, bytes, expected) => {
    await expect(sniffed(object(bytes))).resolves.toBe(expected);
  });

  it("sends the Range header on the real request and reads the 206 reply", async () => {
    const headers = { "content-length": String(FTYP.length), "content-range": `bytes 0-${FTYP.length - 1}/1000` };
    const capture = capturingHandler({ status: 206, headers, body: FTYP });
    await expect(sniffContainer(TEST_MEDIA_CONFIG, offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler }), KEY))
      .resolves.toBe("isobmff");
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "GET", hostname: "test-originals.s3.us-east-2.amazonaws.com", path: `/${KEY}` });
    expect(request.headers.range).toBe("bytes=0-63");
    expect(checksumNames(Object.keys(request.headers))).toEqual([]);
  });

  it("gives null for an empty original, which S3 answers with 416 InvalidRange", async () => {
    const body = '<?xml version="1.0" encoding="UTF-8"?><Error><Code>InvalidRange</Code><Message>The requested range is not satisfiable</Message></Error>';
    const capture = capturingHandler({ status: 416, headers: { "content-type": "application/xml" }, body });
    await expect(sniffContainer(TEST_MEDIA_CONFIG, offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler }), KEY))
      .resolves.toBeNull();
    expect(capture.requests).toHaveLength(1);
  });

  it("lets any other S3 error through", async () => {
    const failure = s3Exception("AccessDenied", 403);
    await expect(sniffContainer(TEST_MEDIA_CONFIG, fakeS3({ GetObjectCommand: [failure] }).client, KEY)).rejects.toBe(failure);
  });

  it("refuses a reply longer than the range, closing its body without reading it", async () => {
    const seen = { read: false, destroyed: false };
    const Body = {
      transformToByteArray: async () => {
        seen.read = true;
        return EBML;
      },
      destroy: () => {
        seen.destroyed = true;
      },
    };
    await expect(sniffed({ ContentLength: 16 * MIB, Body })).rejects.toThrow(S3ReplyError);
    expect(seen).toStrictEqual({ read: false, destroyed: true });
  });

  it.each([
    ["no length", { Body: { transformToByteArray: async () => EBML } }],
    ["a length in text", object(EBML, "8")],
    ["a length of 65", object(EBML, 65)],
    ["no body", { ContentLength: 8 }],
    ["a body that cannot be read", { ContentLength: 8, Body: {} }],
    ["more bytes than the range", { ContentLength: 8, Body: { transformToByteArray: async () => new Uint8Array(65) } }],
    ["a body that reads to text", { ContentLength: 8, Body: { transformToByteArray: async () => "text" } }],
    ["no reply at all", null],
  ])("refuses a reply with %s", async (_label, reply) => {
    await expect(sniffed(reply)).rejects.toThrow(S3ReplyError);
  });

  it.each([
    ["a key under another prefix", `prod/assets/${ASSET}/source.webm`],
    ["a render's segment", `dev-test/assets/${ASSET}/renders/${ASSET}/hls/a.ts`],
    ["a key that climbs out", `dev-test/assets/${ASSET}/../source.webm`],
    ["a key that is not text", 5],
  ])("refuses %s before calling S3", async (_label, key) => {
    const fake = fakeS3();
    expect(await rejectsField(() => sniffContainer(TEST_MEDIA_CONFIG, fake.client, loose<string>(key)), "key")).toBe(true);
    expect(fake.sent).toEqual([]);
  });
});
