import { S3Client } from "@aws-sdk/client-s3";
import { presignExpiry, presignGet } from "@/lib/media/playback";
import { listRenditionPlaylists, listSegmentKeys } from "@/lib/media/playlists";
import { createS3Client } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { ASSET_ID, HLS_PREFIX, readPlaylist, RENDER_ID, RENDER_PREFIX, RENDITIONS } from "./fixtures/hls-playlists";
import { checksumNames, fakeS3, isolateAwsEnvironment, rejectsField, refusesField, TEST_CREDENTIALS } from "./fixtures/s3";

// Presigned GETs for playback (plan task 1.12). Presigning uses the real client and presigner
// with made-up credentials; signing happens locally, so nothing reaches the network.

isolateAwsEnvironment();

const offline = (cfg: MediaConfig = TEST_MEDIA_CONFIG): S3Client => createS3Client(cfg, { credentials: TEST_CREDENTIALS });

const SEGMENT = `${HLS_PREFIX}master_720p_00001.ts`;
const PRODUCTION: MediaConfig = { ...TEST_MEDIA_CONFIG, keyPrefix: "" };
const NOW = Date.UTC(2026, 10, 19, 12, 0, 0);

const failureOf = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("presignGet", () => {
  it("signs a GetObject URL on the delivery bucket's own host for exactly the key", async () => {
    const parsed = new URL(await presignGet(TEST_MEDIA_CONFIG, offline(), SEGMENT, 120));
    expect(parsed.origin).toBe("https://test-delivery.s3.us-east-2.amazonaws.com");
    expect(parsed.pathname).toBe(`/${SEGMENT}`);
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("120");
    expect(parsed.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(parsed.searchParams.get("X-Amz-Credential")).toMatch(/^TESTACCESSKEYID\/\d{8}\/us-east-2\/s3\/aws4_request$/);
    expect(parsed.searchParams.get("x-id")).toBe("GetObject");
  });

  it("carries no checksum parameter, and tells caches not to keep the object", async () => {
    const parsed = new URL(await presignGet(TEST_MEDIA_CONFIG, offline(), SEGMENT, 120));
    expect(checksumNames(parsed.searchParams.keys())).toEqual([]);
    expect(parsed.searchParams.get("response-cache-control")).toBe("private, no-store");
  });

  it("lasts as long as presignExpiry allows: the TTL, or less when the token ends sooner", async () => {
    const expires = async (tokenEndsAt: number): Promise<string | null> => {
      const url = await presignGet(TEST_MEDIA_CONFIG, offline(), SEGMENT, presignExpiry(NOW, tokenEndsAt, 600));
      return new URL(url).searchParams.get("X-Amz-Expires");
    };
    await expect(expires(NOW + 3_600_000)).resolves.toBe("600");
    await expect(expires(NOW + 125_900)).resolves.toBe("125");
    await expect(expires(NOW + 1_000)).resolves.toBe("1");
  });

  it("takes any expiry from 1 second to the settings' TTL", async () => {
    for (const seconds of [1, 599, 600]) {
      const url = await presignGet(TEST_MEDIA_CONFIG, offline(), SEGMENT, seconds);
      expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe(String(seconds));
    }
  });

  it.each([
    ["0", 0], ["a negative number", -1], ["more than the TTL", 601], ["a fraction", 1.5], ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY], ["a number in text", "60"], ["nothing", undefined],
  ])("refuses an expiry of %s", async (_label, seconds) => {
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, offline(), SEGMENT, loose<number>(seconds)), "expiresInSeconds")).toBe(true);
  });

  it("signs lecture-v1's HLS files and poster frames by the names MediaConvert gives them", async () => {
    const names = ["hls/master.m3u8", "hls/master_1080p.m3u8", "hls/master_360p_00012.ts", "posters/poster.0000000.jpg", "posters/poster.0000004.jpg"];
    for (const name of names) {
      const url = await presignGet(TEST_MEDIA_CONFIG, offline(), `${RENDER_PREFIX}${name}`, 60);
      expect(new URL(url).pathname).toBe(`/${RENDER_PREFIX}${name}`);
    }
  });

  it("signs a segment under production's empty prefix", async () => {
    const key = `assets/${ASSET_ID}/renders/${RENDER_ID}/hls/master_720p_00001.ts`;
    expect(new URL(await presignGet(PRODUCTION, offline(PRODUCTION), key, 60)).pathname).toBe(`/${key}`);
  });

  it("signs every key the playlist readers find, so the play route can sign each one", async () => {
    const playlists = listRenditionPlaylists(readPlaylist("master.m3u8"), RENDER_PREFIX).map((link) => link.key);
    const segments = RENDITIONS.flatMap((name) => listSegmentKeys(readPlaylist(name), RENDER_PREFIX));
    const keys = [...playlists, ...segments];
    expect(segments.length).toBeGreaterThan(RENDITIONS.length);
    const urls = await Promise.all(keys.map((key) => presignGet(TEST_MEDIA_CONFIG, offline(), key, 60)));
    expect(urls.map((url) => new URL(url).pathname)).toEqual(keys.map((key) => `/${key}`));
  });

  it.each([
    ["a key under another prefix", `prod/assets/${ASSET_ID}/renders/${RENDER_ID}/hls/a.ts`],
    ["a key without the prefix", `assets/${ASSET_ID}/renders/${RENDER_ID}/hls/a.ts`],
    ["a key outside assets/", `dev-test/uploads/${ASSET_ID}/a.ts`],
    ["the asset's folder alone", `dev-test/assets/${ASSET_ID}/`],
    ["the assets folder alone", "dev-test/assets/"],
    ["an asset id that is not a UUID", `dev-test/assets/not-a-uuid/renders/${RENDER_ID}/hls/a.ts`],
    ["an asset id in capitals", `dev-test/assets/${ASSET_ID.toUpperCase()}/renders/${RENDER_ID}/hls/a.ts`],
    ["a key that climbs out", `${HLS_PREFIX}../../../../secret.ts`],
    ["a key with two dots in a name", `${HLS_PREFIX}a..ts`],
    ["an empty segment", `${HLS_PREFIX}/a.ts`],
    ["a dot segment", `${HLS_PREFIX}./a.ts`],
    ["a leading slash", `/${SEGMENT}`],
    ["a space", `${HLS_PREFIX}a b.ts`],
    ["a query", `${SEGMENT}?versionId=1`],
    ["a percent sign", `${HLS_PREFIX}%2e%2e/a.ts`],
    ["a backslash", `${HLS_PREFIX}a\\b.ts`],
    ["a key over 1,024 characters", `${HLS_PREFIX}${"a".repeat(1024)}`],
    ["a key that is not text", 42],
    // The edges of the file-name rule. The wider rule before it refused these too.
    ["the hls/ folder alone", HLS_PREFIX],
    ["the posters/ folder alone", `${RENDER_PREFIX}posters/`],
    ["a trailing slash", `${SEGMENT}/`],
    ["a name that starts with a dot", `${HLS_PREFIX}.a.ts`],
    ["a name that starts with a hyphen", `${HLS_PREFIX}-a.ts`],
  ])("refuses %s", async (_label, key) => {
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, offline(), loose<string>(key), 60), "key")).toBe(true);
  });

  // Players get only a render's HLS files and posters (ARCHITECTURE.md 8.4). The M4A extract is
  // not encrypted, and the app serves captions itself.
  it.each([
    ["the render's audio extract", `${RENDER_PREFIX}audio/audio.m4a`],
    ["a caption", `dev-test/assets/${ASSET_ID}/captions/${RENDER_ID}.vtt`],
    ["the original's key", `dev-test/assets/${ASSET_ID}/source.webm`],
    ["a key directly in the asset's folder", `dev-test/assets/${ASSET_ID}/a.ts`],
    ["a key directly in the render's folder", `${RENDER_PREFIX}a.ts`],
    ["a key in another folder of the render", `${RENDER_PREFIX}thumbnails/a.jpg`],
    ["a key in HLS/ in capitals", `${RENDER_PREFIX}HLS/a.ts`],
    ["a key nested under hls/", `${HLS_PREFIX}a/b.ts`],
    ["a key nested under posters/", `${RENDER_PREFIX}posters/a/b.jpg`],
    ["a render id that is not a UUID", `dev-test/assets/${ASSET_ID}/renders/not-a-uuid/hls/a.ts`],
    ["a render id in capitals", `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID.toUpperCase()}/hls/a.ts`],
    ["no render id", `dev-test/assets/${ASSET_ID}/renders/hls/a.ts`],
  ])("refuses %s, which is not a file a player gets", async (_label, key) => {
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, offline(), key, 60), "key")).toBe(true);
  });

  it("refuses a caption and the audio extract under production's empty prefix too", async () => {
    const keys = [`assets/${ASSET_ID}/captions/${RENDER_ID}.vtt`, `assets/${ASSET_ID}/renders/${RENDER_ID}/audio/audio.m4a`];
    for (const key of keys) {
      expect(await rejectsField(() => presignGet(PRODUCTION, offline(PRODUCTION), key, 60), "key")).toBe(true);
    }
  });

  it("refuses a key with the dev prefix under production's empty prefix", async () => {
    expect(await rejectsField(() => presignGet(PRODUCTION, offline(PRODUCTION), SEGMENT, 60), "key")).toBe(true);
  });

  it("refuses a client that is not an S3Client, such as a recorder, and sends it nothing", async () => {
    const fake = fakeS3();
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, loose<S3Client>(fake.client), SEGMENT, 60), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("refuses a client whose URLs ask for checksums, or point at another Region", async () => {
    const plain = new S3Client({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, plain, SEGMENT, 60), "s3")).toBe(true);
    const elsewhere = offline({ ...TEST_MEDIA_CONFIG, region: "us-west-2" });
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, elsewhere, SEGMENT, 60), "s3")).toBe(true);
  });

  it.each([
    ["cfg", "no settings", null],
    ["deliveryBucket", "a bucket name with a dot", { ...TEST_MEDIA_CONFIG, deliveryBucket: "test.delivery" }],
    ["deliveryBucket", "no bucket", { ...TEST_MEDIA_CONFIG, deliveryBucket: undefined }],
    ["playbackUrlTtlSeconds", "a TTL over 900 seconds", { ...TEST_MEDIA_CONFIG, playbackUrlTtlSeconds: 901 }],
    ["playbackUrlTtlSeconds", "a TTL under 60 seconds", { ...TEST_MEDIA_CONFIG, playbackUrlTtlSeconds: 59 }],
    ["playbackUrlTtlSeconds", "a TTL in text", { ...TEST_MEDIA_CONFIG, playbackUrlTtlSeconds: "600" }],
    ["keyPrefix", "a key prefix the settings refuse", { ...TEST_MEDIA_CONFIG, keyPrefix: "Dev-Test/" }],
    ["region", "a Region outside the US", { ...TEST_MEDIA_CONFIG, region: "eu-west-1" }],
  ])("names %s for %s", async (field, _label, cfg) => {
    const key = field === "keyPrefix" ? `Dev-Test/assets/${ASSET_ID}/renders/${RENDER_ID}/hls/a.ts` : SEGMENT;
    expect(await rejectsField(() => presignGet(loose<MediaConfig>(cfg), offline(), key, 60), field)).toBe(true);
  });

  it("never puts the key, bucket or credentials in an error message", async () => {
    const errors = await Promise.all([
      failureOf(() => presignGet(TEST_MEDIA_CONFIG, offline(), "distinctive/assets/x.ts", 60)),
      failureOf(() => presignGet({ ...TEST_MEDIA_CONFIG, deliveryBucket: "distinctive.bucket" }, offline(), SEGMENT, 60)),
      failureOf(() => presignGet(TEST_MEDIA_CONFIG, offline(), SEGMENT, 9_999)),
    ]);
    for (const error of errors) {
      expect(error).toBeInstanceOf(TypeError);
      for (const value of ["distinctive", ASSET_ID, "test-delivery", "9999", TEST_CREDENTIALS.accessKeyId]) {
        expect((error as Error).message).not.toContain(value);
      }
    }
  });
});

describe("presignExpiry", () => {
  it.each([
    ["the TTL when the token has longer left", NOW, NOW + 3_600_000, 600, 600],
    ["the TTL when the token ends exactly then", NOW, NOW + 600_000, 600, 600],
    ["the whole seconds left when the token ends sooner", NOW, NOW + 125_900, 600, 125],
    ["1 when one second is left", NOW, NOW + 1_000, 600, 1],
    ["1 when just under two seconds are left", NOW, NOW + 1_999, 900, 1],
    ["a short TTL", 0, 3_600_000, 60, 60],
  ])("returns %s", (_label, now, endsAt, ttl, expected) => {
    expect(presignExpiry(now, endsAt, ttl)).toBe(expected);
  });

  it("reads only its arguments, never the clock", () => {
    expect(presignExpiry(0, 90_000, 600)).toBe(90);
    expect(presignExpiry(1_000, 91_000, 600)).toBe(90);
  });

  it.each([
    ["under a second is left", NOW, NOW + 999],
    ["the token ends now", NOW, NOW],
    ["the token has ended", NOW, NOW - 60_000],
  ])("refuses with a RangeError when %s", (_label, now, endsAt) => {
    const error = thrownBy(() => presignExpiry(now, endsAt, 600));
    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).message).toMatch(/^tokenExpiresAtMs /);
    expect((error as Error).message).not.toContain(String(endsAt));
  });

  it.each([
    ["nowMs", "NaN", [Number.NaN, NOW, 600]],
    ["nowMs", "a negative time", [-1, NOW, 600]],
    ["nowMs", "a fraction", [0.5, NOW, 600]],
    ["nowMs", "a time in text", [String(NOW), NOW, 600]],
    ["tokenExpiresAtMs", "Infinity", [NOW, Number.POSITIVE_INFINITY, 600]],
    ["tokenExpiresAtMs", "nothing", [NOW, undefined, 600]],
    ["ttlSeconds", "0", [NOW, NOW + 60_000, 0]],
    ["ttlSeconds", "over 900", [NOW, NOW + 60_000, 901]],
    ["ttlSeconds", "a fraction", [NOW, NOW + 60_000, 1.5]],
  ])("names %s for %s", (field, _label, args) => {
    const [now, endsAt, ttl] = args.map((arg) => loose<number>(arg));
    expect(refusesField(() => presignExpiry(now, endsAt, ttl), field)).toBe(true);
  });
});
