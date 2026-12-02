import type { S3Client } from "@aws-sdk/client-s3";
import { deleteRenderObjects, RenderDeleteError } from "@/lib/media/deletion";
import { createS3Client, type S3ClientOptions, S3ReplyError, type S3Sender } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import { ASSET_ID, OTHER_RENDER_ID, RENDER_ID, RENDER_PREFIX } from "./fixtures/hls-playlists";
import {
  capturingHandler,
  fakeS3,
  isolateAwsEnvironment,
  rejectsField,
  refusesField,
  S3_ERROR_MESSAGE,
  s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";

// deleteRenderObjects (plan task 2.5, K4b, C16): deletes everything one render wrote to the
// delivery bucket, as a rejection such as duration_over_cap must. A recorder fake stands in for
// S3; a real client with made-up credentials and a capturing handler shows the real requests.
// Nothing reaches the network.

isolateAwsEnvironment();

const offline = (options: S3ClientOptions = {}): S3Client =>
  createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, ...options });
const failureOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (failure: unknown) => failure);

const segments = (count: number, from = 0): readonly string[] =>
  Array.from({ length: count }, (_, index) => `${RENDER_PREFIX}hls/master_720p_${String(from + index).padStart(5, "0")}.ts`);
// One ListObjectsV2 page as the SDK gives it, truncated when it names the next token.
const page = (keys: readonly unknown[], next?: unknown) => ({
  Contents: keys.map((Key) => ({ Key, Size: 100 })),
  IsTruncated: next !== undefined,
  ...(next === undefined ? {} : { NextContinuationToken: next }),
});
const listInput = (token?: string) =>
  ({ Bucket: "test-delivery", Prefix: RENDER_PREFIX, MaxKeys: 1000, ...(token === undefined ? {} : { ContinuationToken: token }) });
const deleteInput = (keys: readonly string[]) =>
  ({ Bucket: "test-delivery", Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } });
const run = (replies: Readonly<Record<string, readonly unknown[]>>) => {
  const fake = fakeS3(replies);
  return { fake, outcome: deleteRenderObjects(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, RENDER_ID) };
};
const namesSent = (fake: ReturnType<typeof fakeS3>): readonly string[] => fake.sent.map(({ name }) => name);
const deletesSent = (fake: ReturnType<typeof fakeS3>) => fake.sent.filter(({ name }) => name === "DeleteObjectsCommand");

const listXml = (keys: readonly string[], next?: string): string =>
  '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
  + `<Name>test-delivery</Name><Prefix>${RENDER_PREFIX}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys>`
  + `<IsTruncated>${next !== undefined}</IsTruncated>${next === undefined ? "" : `<NextContinuationToken>${next}</NextContinuationToken>`}`
  + `${keys.map((key) => `<Contents><Key>${key}</Key><Size>100</Size></Contents>`).join("")}</ListBucketResult>`;
const deleteXml = (failedKeys: readonly string[] = []): string =>
  '<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
  + `${failedKeys.map((key) => `<Error><Key>${key}</Key><Code>AccessDenied</Code><Message>${S3_ERROR_MESSAGE}</Message></Error>`).join("")}`
  + "</DeleteResult>";
const xml = (body: string) => ({ status: 200, headers: { "content-type": "application/xml" }, body });

describe("deleteRenderObjects", () => {
  it("lists the render's folder, then deletes every object in it with one quiet DeleteObjects", async () => {
    const keys = [`${RENDER_PREFIX}hls/master.m3u8`, ...segments(1), `${RENDER_PREFIX}audio/audio.m4a`, `${RENDER_PREFIX}posters/poster.0000001.jpg`];
    const { fake, outcome } = run({ ListObjectsV2Command: [page(keys)], DeleteObjectsCommand: [{}] });
    const result = await outcome;
    expect(result).toStrictEqual({ deleted: 4 });
    expect(Object.isFrozen(result)).toBe(true);
    expect(fake.sent).toStrictEqual([
      { name: "ListObjectsV2Command", input: listInput() },
      { name: "DeleteObjectsCommand", input: deleteInput(keys) },
    ]);
  });

  it("follows the continuation token, and deletes nothing until every page is listed", async () => {
    const pages = [page(segments(2), "t1"), page(segments(2, 2), "t2"), page(segments(1, 4))];
    const { fake, outcome } = run({ ListObjectsV2Command: pages, DeleteObjectsCommand: [{}] });
    await expect(outcome).resolves.toStrictEqual({ deleted: 5 });
    expect(namesSent(fake)).toEqual(["ListObjectsV2Command", "ListObjectsV2Command", "ListObjectsV2Command", "DeleteObjectsCommand"]);
    expect(fake.sent.slice(0, 3).map(({ input }) => input)).toStrictEqual([listInput(), listInput("t1"), listInput("t2")]);
    expect(fake.sent[3].input).toStrictEqual(deleteInput(segments(5)));
  });

  it("deletes in batches of at most 1,000 keys, the most one DeleteObjects takes", async () => {
    const pages = [page(segments(1000), "t1"), page(segments(1000, 1000), "t2"), page(segments(1, 2000))];
    const { fake, outcome } = run({ ListObjectsV2Command: pages, DeleteObjectsCommand: [{}, {}, {}] });
    await expect(outcome).resolves.toStrictEqual({ deleted: 2001 });
    expect(deletesSent(fake).map(({ input }) => input))
      .toStrictEqual([deleteInput(segments(1000)), deleteInput(segments(1000, 1000)), deleteInput(segments(1, 2000))]);
  });

  it("sends no DeleteObjects when the render wrote nothing", async () => {
    const { fake, outcome } = run({ ListObjectsV2Command: [{ KeyCount: 0, IsTruncated: false }] });
    await expect(outcome).resolves.toStrictEqual({ deleted: 0 });
    expect(namesSent(fake)).toEqual(["ListObjectsV2Command"]);
  });

  it.each([
    ["the token it was just given", ["t1", "t1"]],
    ["a token from an earlier page", ["t1", "t2", "t1"]],
  ])("stops at a page that names %s again, before any delete", async (_label, tokens) => {
    const { fake, outcome } = run({ ListObjectsV2Command: tokens.map((token) => page(segments(1), token)) });
    await expect(outcome).rejects.toThrow(S3ReplyError);
    expect(namesSent(fake)).toEqual(tokens.map(() => "ListObjectsV2Command"));
  });

  it.each([
    ["no continuation token", { ...page(segments(1)), IsTruncated: true }],
    ["an empty continuation token", page(segments(1), "")],
    ["a continuation token that is not text", page(segments(1), 7)],
    ["IsTruncated in text", { ...page(segments(1)), IsTruncated: "true" }],
  ])("refuses a truncated page with %s, before any delete", async (_label, reply) => {
    const { fake, outcome } = run({ ListObjectsV2Command: [reply] });
    await expect(outcome).rejects.toThrow(S3ReplyError);
    expect(deletesSent(fake)).toEqual([]);
  });

  // A 4-hour lecture writes about 7,200 segments, 8 pages; twice that is the limit.
  it("stops after 16 pages, before any delete, and finishes on the 16th", async () => {
    const truncated = Array.from({ length: 16 }, (_, index) => page(segments(1, index), `t${index + 1}`));
    const endless = run({ ListObjectsV2Command: truncated });
    await expect(endless.outcome).rejects.toThrow(S3ReplyError);
    expect(namesSent(endless.fake)).toEqual(truncated.map(() => "ListObjectsV2Command"));
    const finishing = run({ ListObjectsV2Command: [...truncated.slice(0, 15), page(segments(1, 15))], DeleteObjectsCommand: [{}] });
    await expect(finishing.outcome).resolves.toStrictEqual({ deleted: 16 });
  });

  it.each([
    ["another render's segment", `dev-test/assets/${ASSET_ID}/renders/${OTHER_RENDER_ID}/hls/master_720p_00000.ts`],
    ["the asset's original", `dev-test/assets/${ASSET_ID}/source.webm`],
    ["a key that only starts like the render's id", `${RENDER_PREFIX.slice(0, -1)}0/hls/master.m3u8`],
    ["a key that climbs out", `${RENDER_PREFIX}hls/../../../source.webm`],
    ["an entry with no key", undefined],
    ["a key that is not text", 5],
  ])("refuses a listing with %s, even on a later page, before any delete", async (_label, key) => {
    const { fake, outcome } = run({ ListObjectsV2Command: [page(segments(2), "t1"), page([key])] });
    await expect(outcome).rejects.toThrow(S3ReplyError);
    expect(deletesSent(fake)).toEqual([]);
  });

  it.each([
    ["no reply at all", null],
    ["Contents that are not a list", { Contents: "none", IsTruncated: false }],
    ["an entry that is not an object", { Contents: [null], IsTruncated: false }],
  ])("refuses a listing with %s", async (_label, reply) => {
    await expect(run({ ListObjectsV2Command: [reply] }).outcome).rejects.toThrow(S3ReplyError);
  });

  // In quiet mode S3 names only the keys it could not delete, with HTTP 200.
  it("throws RenderDeleteError with counts only when DeleteObjects names keys it left, after trying every batch", async () => {
    const keys = segments(1002);
    const left = { Errors: [{ Key: keys[0], Code: "AccessDenied", Message: S3_ERROR_MESSAGE }] };
    const { fake, outcome } = run({ ListObjectsV2Command: [page(keys)], DeleteObjectsCommand: [left, {}] });
    const error = await failureOf(outcome);
    expect(error).toBeInstanceOf(RenderDeleteError);
    expect(error).toMatchObject({ name: "RenderDeleteError", deleted: 1001, failed: 1 });
    expect(deletesSent(fake)).toHaveLength(2);
    const message = (error as Error).message;
    for (const leak of [keys[0], ASSET_ID, RENDER_ID, "test-delivery", "AccessDenied", S3_ERROR_MESSAGE]) expect(message).not.toContain(leak);
  });

  it.each([
    ["no reply at all", null],
    ["an error list that is not a list", { Errors: "some" }],
    ["more errors than keys", { Errors: [{}, {}] }],
  ])("refuses a DeleteObjects reply with %s", async (_label, reply) => {
    const { outcome } = run({ ListObjectsV2Command: [page(segments(1))], DeleteObjectsCommand: [reply] });
    await expect(outcome).rejects.toThrow(S3ReplyError);
  });

  it.each([
    ["ListObjectsV2", { ListObjectsV2Command: [s3Exception("AccessDenied", 403)] }],
    ["DeleteObjects", { ListObjectsV2Command: [page(segments(1))], DeleteObjectsCommand: [s3Exception("SlowDown", 503)] }],
  ])("lets an S3 error from %s through", async (_label, replies) => {
    const failure = Object.values(replies).flat().find((reply) => reply instanceof Error);
    await expect(run(replies).outcome).rejects.toBe(failure);
  });

  it("lists and deletes through the real client: list-type 2 with the token, then a quiet DeleteObjects with its checksum", async () => {
    const keys = segments(3);
    const capture = capturingHandler(xml(listXml(keys.slice(0, 2), "t1")), xml(listXml(keys.slice(2))), xml(deleteXml()));
    const s3 = offline({ requestHandler: capture.handler });
    await expect(deleteRenderObjects(TEST_MEDIA_CONFIG, s3, ASSET_ID, RENDER_ID)).resolves.toStrictEqual({ deleted: 3 });
    const [first, second, remove] = capture.requests;
    expect(capture.requests).toHaveLength(3);
    expect(first).toMatchObject({ method: "GET", hostname: "test-delivery.s3.us-east-2.amazonaws.com", path: "/" });
    expect(first.query).toMatchObject({ "list-type": "2", prefix: RENDER_PREFIX, "max-keys": "1000" });
    expect(second.query).toMatchObject({ "list-type": "2", "continuation-token": "t1" });
    expect(remove).toMatchObject({ method: "POST", hostname: "test-delivery.s3.us-east-2.amazonaws.com", path: "/" });
    expect(Object.keys(remove.query)).toContain("delete");
    expect(remove.headers["x-amz-checksum-crc32"]).toMatch(/^[A-Za-z0-9+/]{6}==$/);
    expect(remove.body).toContain("<Quiet>true</Quiet>");
    expect(keys.every((key) => remove.body?.includes(`<Key>${key}</Key>`))).toBe(true);
  });

  it("reads the keys DeleteObjects left from its Error elements, through the real client", async () => {
    const keys = segments(2);
    const capture = capturingHandler(xml(listXml(keys)), xml(deleteXml([keys[1]])));
    const error = await failureOf(deleteRenderObjects(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), ASSET_ID, RENDER_ID));
    expect(error).toBeInstanceOf(RenderDeleteError);
    expect(error).toMatchObject({ deleted: 1, failed: 1 });
  });

  it("checks the settings, the client and the ids before calling S3", async () => {
    const fake = fakeS3();
    const call = (cfg: unknown, s3: unknown, assetId: unknown, renderId: unknown) => () =>
      deleteRenderObjects(loose<MediaConfig>(cfg), loose<S3Sender>(s3), loose<string>(assetId), loose<string>(renderId));
    const refusals = [
      ["cfg", call(null, fake.client, ASSET_ID, RENDER_ID)],
      ["deliveryBucket", call({ ...TEST_MEDIA_CONFIG, deliveryBucket: "test.delivery" }, fake.client, ASSET_ID, RENDER_ID)],
      ["keyPrefix", call({ ...TEST_MEDIA_CONFIG, keyPrefix: "Dev/" }, fake.client, ASSET_ID, RENDER_ID)],
      ["s3", call(TEST_MEDIA_CONFIG, {}, ASSET_ID, RENDER_ID)],
      ["assetId", call(TEST_MEDIA_CONFIG, fake.client, "x", RENDER_ID)],
      ["renderId", call(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, `${RENDER_ID}/..`)],
    ] as const;
    for (const [field, refused] of refusals) expect(await rejectsField(refused, field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });
});

describe("RenderDeleteError", () => {
  it("carries the counts, and a message with nothing else", () => {
    const error = new RenderDeleteError(1001, 2);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "RenderDeleteError", deleted: 1001, failed: 2 });
    expect(error.message).toBe("DeleteObjects did not delete 2 of the render's objects (1001 deleted)");
  });

  it.each([
    ["failed", () => new RenderDeleteError(0, 0)],
    ["failed", () => new RenderDeleteError(0, 1.5)],
    ["deleted", () => new RenderDeleteError(-1, 1)],
    ["deleted", () => new RenderDeleteError(loose<number>("1"), 1)],
  ])("refuses a bad count, naming %s", (field, make) => {
    expect(refusesField(make, field)).toBe(true);
  });
});
