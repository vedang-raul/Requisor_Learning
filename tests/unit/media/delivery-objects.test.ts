import type { S3Client } from "@aws-sdk/client-s3";
import { deliveryObjectExists, pickPosterKey } from "@/lib/media/delivery";
import { lectureV1Outputs } from "@/lib/media/profiles/lecture-v1";
import { createS3Client, type S3ClientOptions, S3ReplyError, type S3Sender } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import { ASSET_ID, HLS_PREFIX, OTHER_RENDER_ID, RENDER_ID, RENDER_PREFIX } from "./fixtures/hls-playlists";
import { capturingHandler, fakeS3, isolateAwsEnvironment, rejectsField, s3Exception, TEST_CREDENTIALS } from "./fixtures/s3";

// pickPosterKey and deliveryObjectExists (plan task 2.6, C15): the stored poster, which skips the
// often-black first frame, and the soft check of the audio extract, which presignGet cannot sign.
// A recorder fake stands in for S3; a real client with made-up credentials and a capturing handler
// shows the real request. Nothing reaches the network.

isolateAwsEnvironment();

const POSTERS = `${RENDER_PREFIX}posters/`;
const OTHER_POSTERS = `dev-test/assets/${ASSET_ID}/renders/${OTHER_RENDER_ID}/posters/`;
const { posterPrefix: POSTER_PREFIX, audioKey: AUDIO_KEY } = lectureV1Outputs(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID);
const offline = (options: S3ClientOptions = {}): S3Client =>
  createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, ...options });

// MediaConvert names frame captures <destination>.<7-digit counter>.jpg.
const frame = (index: number): string => `${POSTER_PREFIX}${String(index).padStart(7, "0")}.jpg`;
const listing = (...keys: readonly unknown[]) => ({ Contents: keys.map((Key) => ({ Key, Size: 1000 })), IsTruncated: false });
const pick = (reply: unknown, prefix: string = POSTER_PREFIX) =>
  pickPosterKey(TEST_MEDIA_CONFIG, fakeS3({ ListObjectsV2Command: [reply] }).client, prefix);

const listXml = (keys: readonly string[]): string =>
  '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
  + `<Name>test-delivery</Name><Prefix>${POSTER_PREFIX}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>10</MaxKeys>`
  + `<IsTruncated>false</IsTruncated>${keys.map((key) => `<Contents><Key>${key}</Key><Size>1000</Size></Contents>`).join("")}`
  + "</ListBucketResult>";

describe("pickPosterKey", () => {
  it("lists the frame captures with one ListObjectsV2 on the delivery bucket, and of five picks poster.0000001.jpg", async () => {
    const fake = fakeS3({ ListObjectsV2Command: [listing(...[0, 1, 2, 3, 4].map(frame))] });
    await expect(pickPosterKey(TEST_MEDIA_CONFIG, fake.client, POSTER_PREFIX)).resolves.toBe(`${POSTERS}poster.0000001.jpg`);
    expect(fake.sent).toStrictEqual([
      { name: "ListObjectsV2Command", input: { Bucket: "test-delivery", Prefix: POSTER_PREFIX, MaxKeys: 10 } },
    ]);
  });

  it("picks the only frame of a video too short for a second one", async () => {
    await expect(pick(listing(frame(0)))).resolves.toBe(`${POSTERS}poster.0000000.jpg`);
  });

  it.each([
    ["no Contents, as S3 answers for an empty folder", { IsTruncated: false, KeyCount: 0 }],
    ["an empty list", listing()],
  ])("gives null for a listing with %s", async (_label, reply) => {
    await expect(pick(reply)).resolves.toBeNull();
  });

  it("sorts the frames itself, so a listing out of order still gives the second frame", async () => {
    await expect(pick(listing(frame(3), frame(1), frame(0), frame(2)))).resolves.toBe(frame(1));
  });

  it("ignores nested keys, other renders' frames, other files and entries with no key", async () => {
    const reply = listing(
      `${POSTER_PREFIX}0000000/a.jpg`,
      `${OTHER_POSTERS}poster.0000000.jpg`,
      `${POSTERS}poster0000000.jpg`,
      `${POSTER_PREFIX}0000001.png`,
      `${POSTER_PREFIX}.0000001.jpg`,
      `${HLS_PREFIX}master.m3u8`,
      undefined,
      7,
      frame(4),
      frame(2),
    );
    await expect(pick(reply)).resolves.toBe(frame(4));
  });

  it("takes the posters folder itself as a prefix, and then any JPEG directly in it", async () => {
    const fake = fakeS3({ ListObjectsV2Command: [listing(`${POSTERS}b.jpg`, `${POSTERS}a.jpg`, `${POSTERS}c/d.jpg`)] });
    await expect(pickPosterKey(TEST_MEDIA_CONFIG, fake.client, POSTERS)).resolves.toBe(`${POSTERS}b.jpg`);
    expect(fake.sent[0].input).toMatchObject({ Prefix: POSTERS });
  });

  it("lists through the real client with list-type 2, the prefix and at most 10 keys", async () => {
    const capture = capturingHandler({ status: 200, headers: { "content-type": "application/xml" }, body: listXml([frame(0), frame(1)]) });
    await expect(pickPosterKey(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), POSTER_PREFIX))
      .resolves.toBe(frame(1));
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "GET", hostname: "test-delivery.s3.us-east-2.amazonaws.com", path: "/" });
    expect(request.query).toMatchObject({ "list-type": "2", prefix: POSTER_PREFIX, "max-keys": "10" });
  });

  it.each([
    ["the render's hls/ folder", HLS_PREFIX],
    ["another render's frames under a climbing path", `${POSTERS}../../${OTHER_RENDER_ID}/posters/poster.`],
    ["a nested folder", `${POSTERS}old/poster.`],
    ["a prefix with dots in a row", `${POSTERS}poster..`],
    ["the render's folder", RENDER_PREFIX],
    ["frames under another prefix", `prod/assets/${ASSET_ID}/renders/${RENDER_ID}/posters/poster.`],
    ["a prefix that is not text", null],
  ])("refuses %s as the prefix before calling S3", async (_label, prefix) => {
    const fake = fakeS3();
    expect(await rejectsField(() => pickPosterKey(TEST_MEDIA_CONFIG, fake.client, loose<string>(prefix)), "posterPrefix")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("checks the settings and the client before calling S3", async () => {
    const fake = fakeS3();
    const dotted = { ...TEST_MEDIA_CONFIG, deliveryBucket: "test.delivery" };
    expect(await rejectsField(() => pickPosterKey(loose<MediaConfig>(null), fake.client, POSTER_PREFIX), "cfg")).toBe(true);
    expect(await rejectsField(() => pickPosterKey(dotted, fake.client, POSTER_PREFIX), "deliveryBucket")).toBe(true);
    expect(await rejectsField(() => pickPosterKey(TEST_MEDIA_CONFIG, loose<S3Sender>(null), POSTER_PREFIX), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it.each([
    ["no reply at all", null],
    ["Contents that are not a list", { Contents: { Key: frame(0) } }],
  ])("refuses a reply with %s", async (_label, reply) => {
    await expect(pick(reply)).rejects.toThrow(S3ReplyError);
  });

  it("lets an S3 error through", async () => {
    const failure = s3Exception("AccessDenied", 403);
    await expect(pick(failure)).rejects.toBe(failure);
  });
});

describe("deliveryObjectExists", () => {
  const exists = (reply: unknown, key: string = AUDIO_KEY) =>
    deliveryObjectExists(TEST_MEDIA_CONFIG, fakeS3({ HeadObjectCommand: [reply] }).client, key);

  it("is true when one HeadObject on the delivery bucket finds the object", async () => {
    const fake = fakeS3({ HeadObjectCommand: [{ ContentLength: 1000 }] });
    await expect(deliveryObjectExists(TEST_MEDIA_CONFIG, fake.client, AUDIO_KEY)).resolves.toBe(true);
    expect(fake.sent).toStrictEqual([{ name: "HeadObjectCommand", input: { Bucket: "test-delivery", Key: AUDIO_KEY } }]);
  });

  it.each(["NotFound", "NoSuchKey"])("is false when S3 answers %s", async (name) => {
    await expect(exists(s3Exception(name, 404))).resolves.toBe(false);
  });

  it("is false for HeadObject's bodiless 404 through the real client", async () => {
    const capture = capturingHandler({ status: 404 });
    await expect(deliveryObjectExists(TEST_MEDIA_CONFIG, offline({ requestHandler: capture.handler }), AUDIO_KEY)).resolves.toBe(false);
    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0]).toMatchObject({ method: "HEAD", hostname: "test-delivery.s3.us-east-2.amazonaws.com", path: `/${AUDIO_KEY}` });
  });

  it.each([
    ["AccessDenied", s3Exception("AccessDenied", 403)],
    ["a server error", s3Exception("InternalError", 500)],
  ])("lets %s through", async (_label, failure) => {
    await expect(exists(failure)).rejects.toBe(failure);
  });

  it.each([
    ["the audio extract", AUDIO_KEY],
    ["the master playlist", `${HLS_PREFIX}master.m3u8`],
    ["a segment", `${HLS_PREFIX}master_720p_00001.ts`],
    ["a frame capture", frame(1)],
  ])("takes %s", async (_label, key) => {
    await expect(exists({}, key)).resolves.toBe(true);
  });

  it.each([
    ["the asset's original", `dev-test/assets/${ASSET_ID}/source.webm`],
    ["the audio folder itself", `${RENDER_PREFIX}audio/`],
    ["a file in a folder of audio/", `${RENDER_PREFIX}audio/old/audio.m4a`],
    ["a file in another folder of the render", `${RENDER_PREFIX}captions/a.vtt`],
    ["a name with dots in a row", `${RENDER_PREFIX}audio/audio..m4a`],
    ["a key that climbs out", `${RENDER_PREFIX}audio/../audio/audio.m4a`],
    ["a file under another prefix", `prod/assets/${ASSET_ID}/renders/${RENDER_ID}/audio/audio.m4a`],
    ["a render id that is not a UUID", `dev-test/assets/${ASSET_ID}/renders/latest/audio/audio.m4a`],
    ["a key over 1,024 characters", `${RENDER_PREFIX}audio/${"a".repeat(1100)}`],
    ["a key that is not text", undefined],
  ])("refuses %s before calling S3", async (_label, key) => {
    const fake = fakeS3();
    expect(await rejectsField(() => deliveryObjectExists(TEST_MEDIA_CONFIG, fake.client, loose<string>(key)), "key")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("checks the settings and the client before calling S3", async () => {
    const fake = fakeS3();
    const dotted = { ...TEST_MEDIA_CONFIG, deliveryBucket: "test.delivery" };
    expect(await rejectsField(() => deliveryObjectExists(loose<MediaConfig>("cfg"), fake.client, AUDIO_KEY), "cfg")).toBe(true);
    expect(await rejectsField(() => deliveryObjectExists(dotted, fake.client, AUDIO_KEY), "deliveryBucket")).toBe(true);
    expect(await rejectsField(() => deliveryObjectExists(TEST_MEDIA_CONFIG, loose<S3Sender>({ send: 1 }), AUDIO_KEY), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });
});
