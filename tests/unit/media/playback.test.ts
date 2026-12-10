import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import * as ts from "typescript";
import { presignAudioGet, presignExpiry, presignGet } from "@/lib/media/playback";
import { listRenditionPlaylists, listSegmentKeys } from "@/lib/media/playlists";
import { lectureV1Outputs } from "@/lib/media/profiles/lecture-v1";
import { createS3Client } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { ASSET_ID, HLS_PREFIX, readPlaylist, RENDER_ID, RENDER_PREFIX, RENDITIONS } from "./fixtures/hls-playlists";
import { SRC } from "./fixtures/module-graph";
import { checksumNames, fakeS3, isolateAwsEnvironment, rejectsField, refusesField, TEST_CREDENTIALS } from "./fixtures/s3";

// Presigned GETs for playback (plan task 1.12), and for the editor's audio route alone, a render's
// M4A extract (presignAudioGet, plan task PTb). Presigning uses the real client and presigner with
// made-up credentials; signing happens locally, so nothing reaches the network.

isolateAwsEnvironment();

const offline = (cfg: MediaConfig = TEST_MEDIA_CONFIG): S3Client => createS3Client(cfg, { credentials: TEST_CREDENTIALS });

const SEGMENT = `${HLS_PREFIX}master_720p_00001.ts`;
const AUDIO_KEY = `${RENDER_PREFIX}audio/audio.m4a`;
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

// SEC-3's one exception: the editor's audio route signs a render's M4A extract, and nothing else.
describe("presignAudioGet", () => {
  it("PB1 presignAudioGet signs a GetObject URL on the delivery bucket's own host for exactly the audio key", async () => {
    const parsed = new URL(await presignAudioGet(TEST_MEDIA_CONFIG, offline(), AUDIO_KEY, 120));
    expect([parsed.origin, parsed.pathname]).toEqual(["https://test-delivery.s3.us-east-2.amazonaws.com", `/${AUDIO_KEY}`]);
    const named = ["X-Amz-Expires", "X-Amz-SignedHeaders", "x-id", "response-cache-control", "response-content-type"];
    expect(named.map((name) => parsed.searchParams.get(name))).toEqual(["120", "host", "GetObject", "private, no-store", "audio/mp4"]);
    expect(checksumNames(parsed.searchParams.keys())).toEqual([]);
  });

  it("PB2 takes lecture-v1's own audio key under the dev prefix and under production's empty prefix", async () => {
    const dev = lectureV1Outputs(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID).audioKey;
    const production = lectureV1Outputs(PRODUCTION, ASSET_ID, RENDER_ID).audioKey;
    expect([dev, production]).toEqual([AUDIO_KEY, `assets/${ASSET_ID}/renders/${RENDER_ID}/audio/audio.m4a`]);
    expect(new URL(await presignAudioGet(TEST_MEDIA_CONFIG, offline(), dev, 60)).pathname).toBe(`/${dev}`);
    expect(new URL(await presignAudioGet(PRODUCTION, offline(PRODUCTION), production, 60)).pathname).toBe(`/${production}`);
  });

  it.each<readonly [string, unknown]>([
    ["a segment", SEGMENT],
    ["a poster", `${RENDER_PREFIX}posters/a.jpg`],
    ["another extension", `${RENDER_PREFIX}audio/audio.mp4`],
    ["another name", `${RENDER_PREFIX}audio/other.m4a`],
    ["a longer name", `${RENDER_PREFIX}audio/audio.m4a.bak`],
    ["AUDIO/ in capitals", `${RENDER_PREFIX}AUDIO/audio.m4a`],
    ["the name in capitals", `${RENDER_PREFIX}audio/AUDIO.M4A`],
    ["a nested name", `${RENDER_PREFIX}audio/x/audio.m4a`],
    ["an empty segment", `${RENDER_PREFIX}audio//audio.m4a`],
    ["a dot segment", `${RENDER_PREFIX}audio/../audio/audio.m4a`],
    ["a query", `${AUDIO_KEY}?x=1`],
    ["a trailing slash", `${AUDIO_KEY}/`],
    ["a render id that is not a UUID", `dev-test/assets/${ASSET_ID}/renders/not-a-uuid/audio/audio.m4a`],
    ["a render id in capitals", `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID.toUpperCase()}/audio/audio.m4a`],
    ["no render id", `dev-test/assets/${ASSET_ID}/renders/audio/audio.m4a`],
    ["the original's key", `dev-test/assets/${ASSET_ID}/source.webm`],
    ["a caption", `dev-test/assets/${ASSET_ID}/captions/${RENDER_ID}.vtt`],
    // As long as the settings' prefix, so only the prefix check can refuse it: the rest lines up.
    ["a key under another prefix as long as the settings' own", `abc-test/assets/${ASSET_ID}/renders/${RENDER_ID}/audio/audio.m4a`],
    ["a key over 1,024 characters", "x".repeat(1_025)],
    ["null", null],
    ["a number", 7],
  ])("PB3 refuses anything but a render's audio/audio.m4a: %s", async (_label, key) => {
    expect(await rejectsField(() => presignAudioGet(TEST_MEDIA_CONFIG, offline(), loose<string>(key), 60), "key")).toBe(true);
  });

  it("PB3 refuses anything but a render's audio/audio.m4a: the dev-prefixed key under production's empty prefix", async () => {
    expect(await rejectsField(() => presignAudioGet(PRODUCTION, offline(PRODUCTION), AUDIO_KEY, 60), "key")).toBe(true);
  });

  it("PB5 never puts the key, bucket or credentials in an error message", async () => {
    const errors = await Promise.all([
      failureOf(() => presignAudioGet(TEST_MEDIA_CONFIG, offline(), "distinctive/assets/x.m4a", 60)),
      failureOf(() => presignAudioGet({ ...TEST_MEDIA_CONFIG, deliveryBucket: "distinctive.bucket" }, offline(), AUDIO_KEY, 60)),
      failureOf(() => presignAudioGet(TEST_MEDIA_CONFIG, offline(), AUDIO_KEY, 9_999)),
    ]);
    for (const error of errors) {
      expect(error).toBeInstanceOf(TypeError);
      for (const value of ["distinctive", ASSET_ID, RENDER_ID, "test-delivery", "9999", TEST_CREDENTIALS.accessKeyId]) {
        expect((error as Error).message).not.toContain(value);
      }
    }
  });
});

// presignAudioGet signs the unencrypted M4A with no gate of its own, so only the editor's audio route,
// behind its gates, may call it: in src, only playback.ts and that route name it, as a name or a
// string. Comments are not in the syntax tree, so a doc that mentions it (clients.ts) doesn't count.
const AUDIO_SIGNER = "presignAudioGet";
const AUDIO_SIGNER_FILES = ["app/api/media/assets/[assetId]/editor/audio/route.ts", "lib/media/playback.ts"];
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

function sourceFiles(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });
}

// Whether a file's syntax tree names the signer; a file whose text never holds the name isn't parsed.
function namesAudioSigner(name: string, text: string): boolean {
  if (!text.includes(AUDIO_SIGNER)) return false;
  let found = false;
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === AUDIO_SIGNER) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
  return found;
}

describe("presignAudioGet's callers", () => {
  it("PB6 only playback.ts and the editor's audio route name presignAudioGet in src", () => {
    const naming = sourceFiles(SRC).filter((file) => namesAudioSigner(file, readFileSync(file, "utf8")));
    expect(naming.map((file) => relative(SRC, file).split("\\").join("/")).sort()).toEqual(AUDIO_SIGNER_FILES);
  });

  it.each([
    ["an import by name", 'import { presignAudioGet } from "@/lib/media/playback";', true],
    ["a renamed import", 'import { presignAudioGet as sign } from "@/lib/media/playback";', true],
    ["a call through a namespace", 'import * as playback from "@/lib/media/playback";\nplayback.presignAudioGet(cfg, s3, key, 60);', true],
    ["a call by a string", 'import * as playback from "@/lib/media/playback";\nplayback["presignAudioGet"](cfg, s3, key, 60);', true],
    ["the name in a comment alone", "// The editor's audio route calls presignAudioGet.\nexport const signer = 1;", false],
  ])("PB6 the check itself: %s", (_label, text, names) => {
    expect(namesAudioSigner("planted.ts", text)).toBe(names);
  });
});

type Signer = (cfg: MediaConfig, s3: S3Client, key: string, expiresInSeconds: number) => Promise<string>;

describe.each<readonly [string, Signer, string]>([
  ["presignGet", presignGet, SEGMENT],
  ["presignAudioGet", presignAudioGet, AUDIO_KEY],
])("PB4 %s: the same settings, client and expiry checks as presignGet", (_name, sign, key) => {
  it.each([
    ["0", 0], ["a negative number", -1], ["more than the TTL", 601], ["a fraction", 1.5], ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY], ["a number in text", "60"], ["nothing", undefined],
  ])("refuses an expiry of %s", async (_label, seconds) => {
    expect(await rejectsField(() => sign(TEST_MEDIA_CONFIG, offline(), key, loose<number>(seconds)), "expiresInSeconds")).toBe(true);
  });

  it("refuses a client that is not an S3Client, such as a recorder, and sends it nothing", async () => {
    const fake = fakeS3();
    expect(await rejectsField(() => sign(TEST_MEDIA_CONFIG, loose<S3Client>(fake.client), key, 60), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("refuses a client whose URLs ask for checksums, or point at another Region", async () => {
    const plain = new S3Client({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    expect(await rejectsField(() => sign(TEST_MEDIA_CONFIG, plain, key, 60), "s3")).toBe(true);
    const elsewhere = offline({ ...TEST_MEDIA_CONFIG, region: "us-west-2" });
    expect(await rejectsField(() => sign(TEST_MEDIA_CONFIG, elsewhere, key, 60), "s3")).toBe(true);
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
    // The key under the refused prefix, so the prefix is what the key's check meets first.
    const signed = field === "keyPrefix" ? `Dev-Test/${key.slice("dev-test/".length)}` : key;
    expect(await rejectsField(() => sign(loose<MediaConfig>(cfg), offline(), signed, 60), field)).toBe(true);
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
