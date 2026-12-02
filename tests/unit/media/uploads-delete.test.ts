import type { S3Client } from "@aws-sdk/client-s3";
import { createS3Client, type S3ClientOptions, type S3Sender } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { deleteOriginal } from "@/lib/media/uploads";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import { capturingHandler, checksumNames, fakeS3, isolateAwsEnvironment, rejectsField, s3Exception, TEST_CREDENTIALS } from "./fixtures/s3";
import { ASSET, KEY } from "./fixtures/uploads";

// deleteOriginal (plan task 2.5, C8): the one call that removes an original. A recorder fake
// stands in for S3; a real client with made-up credentials and a capturing handler shows the
// real request. Nothing reaches the network.

isolateAwsEnvironment();

const offline = (cfg: MediaConfig = TEST_MEDIA_CONFIG, options: S3ClientOptions = {}): S3Client =>
  createS3Client(cfg, { credentials: TEST_CREDENTIALS, ...options });
const failureOf = (call: () => Promise<unknown>): Promise<unknown> =>
  call().then(() => undefined, (failure: unknown) => failure);

// A rejection after the object exists deletes its original (K4b); a part-check rejection aborts
// instead. The bucket is versioned, so a plain delete leaves a delete marker, and the lifecycle
// rule expires the noncurrent version after 30 days (D15): a VersionId would remove that version
// at once, so none is sent.
describe("deleteOriginal", () => {
  it("sends one DeleteObject for the original, with no VersionId", async () => {
    const fake = fakeS3({ DeleteObjectCommand: [{}] });
    await expect(deleteOriginal(TEST_MEDIA_CONFIG, fake.client, KEY)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([{ name: "DeleteObjectCommand", input: { Bucket: "test-originals", Key: KEY } }]);
  });

  it("sends DELETE on the original's key with no versionId and no checksum header, through the real client", async () => {
    const capture = capturingHandler({ status: 204 });
    await deleteOriginal(TEST_MEDIA_CONFIG, offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler }), KEY);
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "DELETE", hostname: "test-originals.s3.us-east-2.amazonaws.com", path: `/${KEY}` });
    expect(Object.keys(request.query).map((name) => name.toLowerCase())).not.toContain("versionid");
    expect(checksumNames(Object.keys(request.headers))).toEqual([]);
  });

  it.each([
    ["a key under another prefix", `prod/assets/${ASSET}/source.webm`],
    ["a render's segment", `dev-test/assets/${ASSET}/renders/${ASSET}/hls/a.ts`],
    ["a key that climbs out", `dev-test/assets/${ASSET}/../source.webm`],
    ["the asset's folder", `dev-test/assets/${ASSET}/`],
    ["a key that is not text", 5],
  ])("refuses %s, and sends nothing", async (_label, key) => {
    const fake = fakeS3();
    expect(await rejectsField(() => deleteOriginal(TEST_MEDIA_CONFIG, fake.client, loose<string>(key)), "key")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("checks the settings and the client before calling S3", async () => {
    const fake = fakeS3();
    const dotted = { ...TEST_MEDIA_CONFIG, originalsBucket: "test.originals" };
    expect(await rejectsField(() => deleteOriginal(loose<MediaConfig>(null), fake.client, KEY), "cfg")).toBe(true);
    expect(await rejectsField(() => deleteOriginal(dotted, fake.client, KEY), "originalsBucket")).toBe(true);
    expect(await rejectsField(() => deleteOriginal(TEST_MEDIA_CONFIG, loose<S3Sender>({}), KEY), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("lets an S3 error through", async () => {
    const failure = s3Exception("AccessDenied", 403);
    await expect(deleteOriginal(TEST_MEDIA_CONFIG, fakeS3({ DeleteObjectCommand: [failure] }).client, KEY)).rejects.toBe(failure);
  });

  it("never puts the key in an error message", async () => {
    const error = await failureOf(() => deleteOriginal(TEST_MEDIA_CONFIG, fakeS3().client, "distinctive/key"));
    expect((error as Error).message).toMatch(/^key /);
    expect((error as Error).message).not.toContain("distinctive");
  });
});
