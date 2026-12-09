import type { CreateJobCommandInput, OutputGroup } from "@aws-sdk/client-mediaconvert";
import { loadMediaConfig } from "@/lib/media/config";
import { keyPlaceholderUrl } from "@/lib/media/key-url";
import {
  buildLectureV1Job,
  LECTURE_V1_LOWEST_RENDITION_PLAYLIST,
  LECTURE_V1_MASTER_PLAYLIST,
  LECTURE_V1_RENDITION_PLAYLISTS,
  type LectureV1Input,
} from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG, TEST_MEDIA_ENV } from "../fixtures/config";
import { loose, looksLikeKeyMaterial, thrownBy } from "../fixtures/errors";
import {
  ASSET_ID,
  CONTENT_KEY_HEX,
  LECTURE_V1_EXPECTED,
  LECTURE_V1_INPUT,
  RENDER_ID,
  SOURCE_KEY,
} from "../fixtures/lecture-v1-expected";
import {
  BAD_KMS_KEY_ARNS,
  BAD_LABELS,
  BAD_QUEUE_ARNS,
  BAD_ROLE_ARNS,
  GOOD_LABELS,
  GOOD_ROLE_ARNS,
  KMS_KEY_ARNS,
  KMS_KEY_ID,
  QUEUE_ARNS,
} from "../fixtures/rule-samples";
import { refusesField } from "../fixtures/s3";

// The lecture-v1 job settings (plan task 1.9, AWS_SETUP.md A.26). The expected object is
// written out by hand rather than kept as a snapshot, so a change to any name or number fails
// here until someone checks it against A.26 and edits the fixture on purpose.

const OTHER_ASSET = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const RENDER_PATH = `s3://test-delivery/dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}/`;
const KMS_DESTINATION = {
  S3Settings: { Encryption: { EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS", KmsKeyArn: TEST_MEDIA_CONFIG.kmsKeyArn } },
};

type InputChange = Partial<Record<keyof LectureV1Input, unknown>>;

const build = (change: InputChange = {}, cfg: MediaConfig = TEST_MEDIA_CONFIG): CreateJobCommandInput =>
  buildLectureV1Job(cfg, loose<LectureV1Input>({ ...LECTURE_V1_INPUT, ...change }));

const withSettings = (change: Readonly<Record<string, unknown>>): MediaConfig =>
  loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, ...change });

const groupsOf = (job: CreateJobCommandInput): readonly OutputGroup[] => job.Settings?.OutputGroups ?? [];

// The settings block of a group, whichever kind it is: lecture-v1 has one HLS and two file groups.
const settingsOf = (group: OutputGroup | undefined) =>
  group?.OutputGroupSettings?.HlsGroupSettings ?? group?.OutputGroupSettings?.FileGroupSettings;

const frozenThroughout = (value: unknown): boolean =>
  typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozenThroughout));

describe("buildLectureV1Job", () => {
  it("matches A.26 field for field, filled in for the test settings", () => {
    expect(build()).toStrictEqual(LECTURE_V1_EXPECTED);
  });

  it("returns a new, deeply frozen object on every call and leaves its arguments as they were", () => {
    const cfg = structuredClone(TEST_MEDIA_CONFIG);
    const input = structuredClone(LECTURE_V1_INPUT);
    const first = buildLectureV1Job(cfg, input);
    const second = buildLectureV1Job(cfg, input);
    expect(first).not.toBe(second);
    expect(first).toStrictEqual(second);
    expect(frozenThroughout(first)).toBe(true);
    expect(cfg).toStrictEqual(TEST_MEDIA_CONFIG);
    expect(input).toStrictEqual(LECTURE_V1_INPUT);
  });

  it.each(["webm", "mp4", "mov", "mkv"])("reads a .%s original from the originals bucket", (container) => {
    const sourceKey = `dev-test/assets/${ASSET_ID}/source.${container}`;
    expect(build({ sourceKey }).Settings?.Inputs?.[0]?.FileInput).toBe(`s3://test-originals/${sourceKey}`);
  });

  it("writes a prod job from the bucket roots, because prod has no key prefix", () => {
    const prod = loadMediaConfig({ ...TEST_MEDIA_ENV, NODE_ENV: "production", MEDIA_ENV: "prod", MEDIA_KEY_PREFIX: undefined });
    const job = build({ sourceKey: `assets/${ASSET_ID}/source.mp4` }, prod);
    const render = `s3://test-delivery/assets/${ASSET_ID}/renders/${RENDER_ID}/`;
    expect(job.Settings?.Inputs?.[0]?.FileInput).toBe(`s3://test-originals/assets/${ASSET_ID}/source.mp4`);
    expect(groupsOf(job).map((group) => settingsOf(group)?.Destination))
      .toEqual([`${render}hls/master`, `${render}audio/audio`, `${render}posters/poster`]);
    expect(job.UserMetadata).toStrictEqual({ app: "alma41", env: "prod", assetId: ASSET_ID, renderId: RENDER_ID });
  });

  it("follows the settings' Region: us-west-2 settings with us-west-2 ARNs build", () => {
    const queue = "arn:aws:mediaconvert:us-west-2:111122223333:queues/Default";
    const kmsKeyArn = `arn:aws:kms:us-west-2:111122223333:key/${KMS_KEY_ID}`;
    const job = build({}, withSettings({ region: "us-west-2", kmsKeyArn, mediaConvertQueueArn: queue }));
    expect(job.Queue).toBe(queue);
    expect(groupsOf(job).map((group) => settingsOf(group)?.DestinationSettings?.S3Settings?.Encryption?.KmsKeyArn))
      .toEqual([kmsKeyArn, kmsKeyArn, kmsKeyArn]);
  });
});

describe("the security fields of the job", () => {
  it("encrypts the HLS group with AES-128 under the given key and the render's placeholder key URL", () => {
    expect(settingsOf(groupsOf(build())[0])).toMatchObject({
      Encryption: {
        Type: "STATIC_KEY",
        EncryptionMethod: "AES128",
        StaticKeyProvider: { StaticKeyValue: CONTENT_KEY_HEX, Url: `https://keys.alma41.invalid/${RENDER_ID}` },
      },
    });
    const other = "ffeeddccbbaa99887766554433221100";
    const encryption = groupsOf(build({ contentKeyHex: other }))[0]?.OutputGroupSettings?.HlsGroupSettings?.Encryption;
    expect(encryption?.StaticKeyProvider?.StaticKeyValue).toBe(other);
  });

  // The rewriter allows exactly one key line (plan 1.11). Left to MediaConvert's default, the IV
  // mode is not pinned, and an IV written per segment would need a key line per segment.
  it("keeps the IV out of the playlists, and leaves it to follow the segment number", () => {
    const encryption = groupsOf(build())[0]?.OutputGroupSettings?.HlsGroupSettings?.Encryption;
    expect(encryption?.InitializationVectorInManifest).toBe("EXCLUDE");
    expect(encryption).not.toHaveProperty("ConstantInitializationVector");
  });

  it("has exactly A.26's three groups, and SSE-KMS with the settings' key on every one", () => {
    const groups = groupsOf(build());
    expect(groups.map((group) => [group.Name, group.OutputGroupSettings?.Type])).toEqual([
      ["HLS", "HLS_GROUP_SETTINGS"],
      ["Audio extract", "FILE_GROUP_SETTINGS"],
      ["Posters", "FILE_GROUP_SETTINGS"],
    ]);
    for (const group of groups) expect(settingsOf(group)?.DestinationSettings).toStrictEqual(KMS_DESTINATION);
  });

  it("writes every group under this render's hls/, audio/ or posters/ prefix in the delivery bucket", () => {
    expect(groupsOf(build()).map((group) => settingsOf(group)?.Destination))
      .toEqual([`${RENDER_PATH}hls/master`, `${RENDER_PATH}audio/audio`, `${RENDER_PATH}posters/poster`]);
  });

  it("reads one input, by s3:// URI, and names no other http or https location than the key placeholder", () => {
    const job = build();
    expect(job.Settings?.Inputs?.map((input) => input.FileInput)).toEqual([`s3://test-originals/${SOURCE_KEY}`]);
    const text = JSON.stringify(job);
    expect(text).not.toMatch(/http:\/\//i);
    expect(text.match(/https:\/\//gi)).toEqual(["https://"]);
    expect(text).toContain(`"https://keys.alma41.invalid/${RENDER_ID}"`);
  });

  // K6a (b): one second past the cap, so an upload over the cap gives an output over it.
  it("ends the input clip one second past maxDurationSeconds, with no start", () => {
    expect(build().Settings?.Inputs?.[0]?.InputClippings).toStrictEqual([{ EndTimecode: "00:30:01:00" }]);
    expect(build({ maxDurationSeconds: 600 }).Settings?.Inputs?.[0]?.InputClippings).toStrictEqual([{ EndTimecode: "00:10:01:00" }]);
  });

  it("uses the render id as the ClientRequestToken, and puts only ids in UserMetadata", () => {
    const job = build();
    expect(job.ClientRequestToken).toBe(RENDER_ID);
    expect(job.UserMetadata).toStrictEqual({ app: "alma41", env: "dev", assetId: ASSET_ID, renderId: RENDER_ID });
  });

  it("takes Role and Queue from the settings and sets no tags, acceleration or other job option", () => {
    const job = build();
    expect([job.Role, job.Queue]).toEqual([TEST_MEDIA_CONFIG.mediaConvertRoleArn, TEST_MEDIA_CONFIG.mediaConvertQueueArn]);
    expect(Object.keys(job).sort()).toEqual(["ClientRequestToken", "Queue", "Role", "Settings", "UserMetadata"]);
    expect(Object.keys(job.Settings ?? {}).sort()).toEqual(["Inputs", "OutputGroups", "TimecodeConfig"]);
  });
});

describe("the clip end timecode, HH:MM:SS:00, one second past the cap", () => {
  const fourHourCap = withSettings({ maxDurationSeconds: 14_400 });
  it.each([
    [1, "00:00:02:00"],
    [59, "00:01:00:00"],
    [60, "00:01:01:00"],
    [3599, "01:00:00:00"],
    [3600, "01:00:01:00"],
    [3661, "01:01:02:00"],
    [14_399, "04:00:00:00"],
    [14_400, "04:00:01:00"],
  ])("clips a cap of %i seconds at %s", (seconds, timecode) => {
    const inputs = build({ maxDurationSeconds: seconds }, fourHourCap).Settings?.Inputs;
    expect(inputs?.[0]?.InputClippings).toStrictEqual([{ EndTimecode: timecode }]);
  });
});

describe("refusals: a TypeError that names the field", () => {
  it.each([
    ["31 characters", CONTENT_KEY_HEX.slice(1)],
    ["33 characters", `${CONTENT_KEY_HEX}0`],
    ["a letter past f", `${CONTENT_KEY_HEX.slice(1)}g`],
    ["capitals, which contentKeyHex() never writes", CONTENT_KEY_HEX.toUpperCase()],
    ["a trailing newline", `${CONTENT_KEY_HEX}\n`],
    ["base64 instead of hex", "ABEiM0RVZneImaq7zN3u/w=="],
    ["the key bytes instead of text", new Uint8Array(16)],
    ["nothing", undefined],
  ])("refuses a content key of %s", (_label, contentKeyHex) => {
    expect(refusesField(() => build({ contentKeyHex }), "contentKeyHex")).toBe(true);
  });

  it.each([
    ["another asset's original", `dev-test/assets/${OTHER_ASSET}/source.webm`],
    ["another developer's prefix", `dev-other/assets/${ASSET_ID}/source.webm`],
    ["no prefix, when the settings have one", `assets/${ASSET_ID}/source.webm`],
    ["a render's output", `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}/hls/master.m3u8`],
    ["a path that climbs into another asset", `dev-test/assets/${ASSET_ID}/../${OTHER_ASSET}/source.webm`],
    ["a container that uploads never take", `dev-test/assets/${ASSET_ID}/source.avi`],
    ["an s3:// URI instead of a key", `s3://test-originals/${SOURCE_KEY}`],
    ["a leading slash", `/${SOURCE_KEY}`],
    ["a number", 5],
  ])("refuses a sourceKey that is %s", (_label, sourceKey) => {
    expect(refusesField(() => build({ sourceKey }), "sourceKey")).toBe(true);
  });

  it.each([
    ["0", 0],
    ["-1", -1],
    ["1.5", 1.5],
    ["one second over the settings' cap", TEST_MEDIA_CONFIG.maxDurationSeconds + 1],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["text", "1800"],
    ["nothing", undefined],
  ])("refuses a maxDurationSeconds of %s", (_label, maxDurationSeconds) => {
    expect(refusesField(() => build({ maxDurationSeconds }), "maxDurationSeconds")).toBe(true);
  });

  it.each([
    ["assetId", { assetId: ASSET_ID.toUpperCase() }],
    ["assetId", { assetId: "../assets" }],
    ["renderId", { renderId: `{${RENDER_ID}}` }],
    ["renderId", { renderId: undefined }],
  ])("refuses a bad %s", (field, change) => {
    expect(refusesField(() => build(change), field)).toBe(true);
  });

  it.each([null, "input", 5])("refuses an input of %j", (input) => {
    expect(refusesField(() => buildLectureV1Job(TEST_MEDIA_CONFIG, loose<LectureV1Input>(input)), "input")).toBe(true);
  });

  it.each([null, "cfg"])("refuses settings of %j", (cfg) => {
    expect(refusesField(() => buildLectureV1Job(loose<MediaConfig>(cfg), LECTURE_V1_INPUT), "cfg")).toBe(true);
  });

  it.each([
    ["env", { env: "Dev" }],
    ["env", { env: 5 }],
    ["region", { region: "eu-west-1" }],
    ["region", { region: undefined }],
    ["originalsBucket", { originalsBucket: "test.originals" }],
    ["deliveryBucket", { deliveryBucket: undefined }],
    ["deliveryBucket", { deliveryBucket: "test-originals" }],
    ["kmsKeyArn", { kmsKeyArn: "arn:aws:kms:us-east-2:111122223333:alias/media" }],
    ["kmsKeyArn", { kmsKeyArn: `arn:aws:kms:us-west-2:111122223333:key/${KMS_KEY_ID}` }],
    ["mediaConvertRoleArn", { mediaConvertRoleArn: "arn:aws:iam::111122223333:user/test" }],
    ["mediaConvertQueueArn", { mediaConvertQueueArn: "arn:aws:mediaconvert:us-west-2:111122223333:queues/Default" }],
    ["mediaConvertQueueArn", { mediaConvertQueueArn: "arn:aws:mediaconvert:us-east-2:111122223333:presets/Default" }],
    ["cfg.maxDurationSeconds", { maxDurationSeconds: 14_401 }],
    ["cfg.maxDurationSeconds", { maxDurationSeconds: "1800" }],
    ["keyPrefix", { keyPrefix: "Dev-Test/" }],
  ])("refuses settings with a bad %s", (field, change) => {
    expect(refusesField(() => build({}, withSettings(change)), field)).toBe(true);
  });

  it("never puts the refused value, an account id or key material in the message", () => {
    const cases: readonly (readonly [string, () => unknown, string])[] = [
      ["contentKeyHex", () => build({ contentKeyHex: "0123456789abcdef0123456789abcdeX" }), "0123456789abcdef"],
      ["sourceKey", () => build({ sourceKey: `dev-test/assets/${OTHER_ASSET}/source.webm` }), OTHER_ASSET],
      ["assetId", () => build({ assetId: "distinctive-asset" }), "distinctive"],
      ["maxDurationSeconds", () => build({ maxDurationSeconds: 98_765 }), "98765"],
      ["originalsBucket", () => build({}, withSettings({ originalsBucket: "Distinctive_Bucket" })), "Distinctive"],
      ["kmsKeyArn", () => build({}, withSettings({ kmsKeyArn: "arn:aws:kms:us-east-2:111122223333:alias/distinctive" })), "distinctive"],
      ["mediaConvertRoleArn", () => build({}, withSettings({ mediaConvertRoleArn: "arn:aws:iam::111122223333:user/distinctive" })), "distinctive"],
    ];
    for (const [field, call, value] of cases) {
      expect(refusesField(call, field)).toBe(true);
      const message = (thrownBy(call) as Error).message;
      expect(message).not.toContain(value);
      expect(message).not.toContain("111122223333");
      expect(looksLikeKeyMaterial(message)).toBe(false);
    }
  });
});

// The builder holds a hand-made settings object to the shared rules of rules.ts, the ones
// config.ts applies, and shared-rules.test.ts holds both to the same words and bounds. These
// check how the builder applies each rule: a value of the allowed shape builds when it fits the
// settings' Region, and anything else is refused under its own field.
describe("the shared settings rules, as the builder applies them", () => {
  const outcome = (change: Readonly<Record<string, unknown>>, field: string): string => {
    const call = (): unknown => build({ maxDurationSeconds: 1 }, withSettings(change));
    if (thrownBy(call) === undefined) return "builds";
    return refusesField(call, field) ? `refuses ${field}` : "refuses another field";
  };
  // A value of the allowed shape builds only in the settings' Region.
  const inRegion = (region: string, field: string): string =>
    region === TEST_MEDIA_CONFIG.region ? "builds" : `refuses ${field}`;

  it.each(GOOD_LABELS)("builds for the env label %j", (env) => {
    expect(outcome({ env }, "env")).toBe("builds");
  });

  it.each(BAD_LABELS)("refuses the env label %j", (env) => {
    expect(outcome({ env }, "env")).toBe("refuses env");
  });

  it.each(GOOD_ROLE_ARNS)("builds with the role %s", (mediaConvertRoleArn) => {
    expect(outcome({ mediaConvertRoleArn }, "mediaConvertRoleArn")).toBe("builds");
  });

  it.each(BAD_ROLE_ARNS)("refuses the role %j", (mediaConvertRoleArn) => {
    expect(outcome({ mediaConvertRoleArn }, "mediaConvertRoleArn")).toBe("refuses mediaConvertRoleArn");
  });

  it.each(KMS_KEY_ARNS)("takes the key %s only in its own Region, %s", (kmsKeyArn, region) => {
    expect(outcome({ kmsKeyArn }, "kmsKeyArn")).toBe(inRegion(region, "kmsKeyArn"));
  });

  it.each(BAD_KMS_KEY_ARNS)("refuses %s as the key", (_label, kmsKeyArn) => {
    expect(outcome({ kmsKeyArn }, "kmsKeyArn")).toBe("refuses kmsKeyArn");
  });

  it.each(QUEUE_ARNS)("takes the queue %s only in its own Region, %s", (mediaConvertQueueArn, region) => {
    expect(outcome({ mediaConvertQueueArn }, "mediaConvertQueueArn")).toBe(inRegion(region, "mediaConvertQueueArn"));
  });

  it.each(BAD_QUEUE_ARNS)("refuses the queue %j", (mediaConvertQueueArn) => {
    expect(outcome({ mediaConvertQueueArn }, "mediaConvertQueueArn")).toBe("refuses mediaConvertQueueArn");
  });

  it("takes a lecture cap from 1 second to the shared longest lecture", () => {
    const caps = [0, 1, MAX_DURATION_SECONDS, MAX_DURATION_SECONDS + 1]
      .map((maxDurationSeconds) => outcome({ maxDurationSeconds }, "cfg.maxDurationSeconds"));
    expect(caps).toEqual(["refuses cfg.maxDurationSeconds", "builds", "builds", "refuses cfg.maxDurationSeconds"]);
  });
});

// The smoke run saves the playlists by these names, so they must be the names MediaConvert
// gives them: the HLS destination's last part, then each rendition's name modifier.
describe("the playlist names", () => {
  const hls = () => groupsOf(build())[0];

  it("names the master after the HLS destination's last part: master.m3u8", () => {
    expect(LECTURE_V1_MASTER_PLAYLIST).toBe("master.m3u8");
    const destination = hls()?.OutputGroupSettings?.HlsGroupSettings?.Destination;
    expect(`${destination}.m3u8`).toBe(`${RENDER_PATH}hls/${LECTURE_V1_MASTER_PLAYLIST}`);
  });

  it("names each rendition's playlist after the master and the rung's name modifier, in ladder order", () => {
    expect(LECTURE_V1_RENDITION_PLAYLISTS).toStrictEqual(["master_1080p.m3u8", "master_720p.m3u8", "master_360p.m3u8"]);
    const modifiers = (hls()?.Outputs ?? []).map((output) => output.NameModifier);
    expect(LECTURE_V1_RENDITION_PLAYLISTS).toStrictEqual(modifiers.map((modifier) => `master${modifier}.m3u8`));
    expect(Object.isFrozen(LECTURE_V1_RENDITION_PLAYLISTS)).toBe(true);
  });

  // E2b: the editor plays this one rendition of a video's full-length copy.
  it("names the lowest rendition's playlist, master_360p.m3u8: the rung with the fewest lines, wherever it sits in the ladder", () => {
    expect(LECTURE_V1_LOWEST_RENDITION_PLAYLIST).toBe("master_360p.m3u8");
    // Sorted on a copy by height, so the answer doesn't lean on the ladder's order.
    const [lowest] = [...(hls()?.Outputs ?? [])].sort(
      (a, b) => (a.VideoDescription?.Height ?? 0) - (b.VideoDescription?.Height ?? 0),
    );
    expect(LECTURE_V1_LOWEST_RENDITION_PLAYLIST).toBe(`master${lowest?.NameModifier}.m3u8`);
    expect(LECTURE_V1_RENDITION_PLAYLISTS).toContain(LECTURE_V1_LOWEST_RENDITION_PLAYLIST);
  });
});

// The URL itself is tested in key-url.test.ts; the playlist rewriter refuses any other key URL.
describe("the HLS key URL", () => {
  it("is the render's keyPlaceholderUrl", () => {
    const encryption = groupsOf(build())[0]?.OutputGroupSettings?.HlsGroupSettings?.Encryption;
    expect(encryption?.StaticKeyProvider?.Url).toBe(keyPlaceholderUrl(RENDER_ID));
  });
});
