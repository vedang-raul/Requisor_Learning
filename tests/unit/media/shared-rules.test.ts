import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { S3Client } from "@aws-sdk/client-s3";
import * as ts from "typescript";
import { loadMediaConfig, MediaConfigError } from "@/lib/media/config";
import { createMediaConvertClient } from "@/lib/media/jobs";
import { keyPlaceholderUrl } from "@/lib/media/key-url";
import { assetPrefix, originalKey } from "@/lib/media/keys";
import { maxParts, uploadRules } from "@/lib/media/parts";
import { presignExpiry, presignGet } from "@/lib/media/playback";
import { buildLectureV1Job } from "@/lib/media/profiles/lecture-v1";
import * as rules from "@/lib/media/rules";
import {
  BUCKET_RULE,
  CONTAINER_RULE,
  KEY_PREFIX_FORM,
  KMS_KEY_RULE,
  LABEL_RULE,
  MAX_DURATION_SECONDS,
  MEDIA_REGIONS,
  PLAYBACK_TTL_SECONDS,
  REGION_RULE,
  ROLE_ARN_RULE,
  S3_CLIENT_RULE,
  S3_MIN_PART_BYTES,
  SETTINGS_RULE,
  TRANSLATE_REGION_RULE,
  UUID_RULE,
} from "@/lib/media/rules";
import { bucketOrigin, createS3Client } from "@/lib/media/s3-client";
import { matchesDeclared } from "@/lib/media/sniff";
import { createTranslateClient } from "@/lib/media/translate";
import type { Container, MediaConfig, MediaEnv } from "@/lib/media/types";
import { createUpload, signPartUrls } from "@/lib/media/uploads";
import { TEST_MEDIA_CONFIG, TEST_MEDIA_ENV } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { HLS_PREFIX } from "./fixtures/hls-playlists";
import { LECTURE_V1_INPUT } from "./fixtures/lecture-v1-expected";
import { fakeS3, isolateAwsEnvironment, TEST_CREDENTIALS } from "./fixtures/s3";
import { ASSET, RULES, UPLOAD } from "./fixtures/uploads";

// One home for each shared rule (plan step R). These replace the sampling tests that checked
// each module's copy of a rule against config.ts: no pattern or text may be copied, every module
// says a shared rule in the shared words, and every module agrees with the shared bounds. The
// scan skips numbers, so shared-bounds.test.ts shows where each module reads its bounds.

isolateAwsEnvironment();

const ROOT = resolve(__dirname, "..", "..", "..");
const CORE = join(ROOT, "src", "lib", "media");
const RULES_FILE = join(CORE, "rules.ts");
const REGION_NAMES: readonly string[] = MEDIA_REGIONS;
// Changed on purpose (FB-LANGS B2): TRANSLATE_REGION is the first string export of rules.ts that is a
// Region name. A Region name is checked as one below, where a type such as the MediaRegion union may
// name it; read as a rule text too, it would refuse types.ts's union and report a restated Region
// twice. No Region name was a rule text before it, so the scan stays exactly as strict as it was.
const RULE_TEXTS = Object.values(rules)
  .filter((value): value is string => typeof value === "string" && !REGION_NAMES.includes(value));

const parse = (fileName: string, text: string): ts.SourceFile =>
  ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);

function nodesOf(node: ts.Node): readonly ts.Node[] {
  return [node, ...node.getChildren().flatMap(nodesOf)];
}

// A pattern's body without its slashes, flags and anchors, so a copy inside a longer pattern counts too.
const bodyOf = (literal: string): string => literal.slice(1, literal.lastIndexOf("/")).replace(/^\^/, "").replace(/\$$/, "");

const RULE_PATTERNS = nodesOf(parse(RULES_FILE, readFileSync(RULES_FILE, "utf8")))
  .filter(ts.isRegularExpressionLiteral)
  .map((node) => bodyOf(node.text));

const isText = (node: ts.Node): node is ts.LiteralLikeNode =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
  || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);

// A Region named in a type, such as the MediaRegion union, is not a copy of the list.
const namesRegion = (node: ts.Node): boolean =>
  ts.isStringLiteral(node) && REGION_NAMES.includes(node.text) && !ts.isLiteralTypeNode(node.parent);

/** Each shared pattern, text or Region name that a source restates. */
function restatements(source: ts.SourceFile): readonly string[] {
  return nodesOf(source).flatMap((node) => {
    if (ts.isRegularExpressionLiteral(node)) {
      return RULE_PATTERNS.some((body) => node.text.includes(body)) ? [`the pattern ${node.text}`] : [];
    }
    if (!isText(node)) return [];
    const texts = RULE_TEXTS.filter((text) => node.text.includes(text)).map((text) => `the text "${text}"`);
    return namesRegion(node) ? [...texts, `the Region ${node.text}`] : texts;
  });
}

describe("the shared rules", () => {
  it("are found by the scan when a file restates a pattern, a text or a Region", () => {
    const sample = parse(join(CORE, "sample.ts"), [
      "const KMS = /^arn:aws:kms:([a-z0-9-]+):\\d{12}:key\\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;",
      "const PATH = /^s3:\\/\\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\\/x$/;",
      `const A = "env ${LABEL_RULE}";`,
      `const B = \`\${field} ${BUCKET_RULE}\`;`,
      'const C = { "us-east-2": true };',
      'type R = "us-east-1";',
    ].join("\n"));
    expect(restatements(sample)).toEqual([
      "the pattern /^arn:aws:kms:([a-z0-9-]+):\\d{12}:key\\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/",
      "the pattern /^s3:\\/\\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\\/x$/",
      `the text "${LABEL_RULE}"`,
      `the text "${BUCKET_RULE}"`,
      "the Region us-east-2",
    ]);
  });

  it("live only in rules.ts: no other core file restates a pattern, a text or a Region name", () => {
    const others = readdirSync(CORE, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => join(CORE, name))
      .filter((file) => file !== RULES_FILE);
    expect(others.length).toBeGreaterThan(0);
    const restated = others.flatMap((file) =>
      restatements(parse(file, readFileSync(file, "utf8"))).map((what) => `${relative(ROOT, file)}: ${what}`));
    expect(restated).toEqual([]);
  });
});

const ALIAS = "arn:aws:kms:us-east-2:111122223333:alias/media";
const SEGMENT = `${HLS_PREFIX}master_720p_00001.ts`;
const withSettings = (change: Readonly<Record<string, unknown>>): MediaConfig => loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, ...change });
const lecture = (cfg: MediaConfig) => buildLectureV1Job(cfg, LECTURE_V1_INPUT);
const offline = (): S3Client => createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS });
const notAClient = (): S3Client => loose<S3Client>(fakeS3().client);
const ttlRule = (field: string, min: number): string =>
  `${field} must be a whole number of seconds from ${min} to ${PLAYBACK_TTL_SECONDS.max}`;

const failureOf = (call: () => Promise<unknown>): Promise<unknown> => call().then(() => undefined, (failure: unknown) => failure);
const messageOf = (error: unknown): string => (error instanceof TypeError ? error.message : "no TypeError");

function reasonFor(change: MediaEnv, variable: string): string | undefined {
  const error = thrownBy(() => loadMediaConfig({ ...TEST_MEDIA_ENV, ...change }));
  return error instanceof MediaConfigError ? error.problems.find((problem) => problem.variable === variable)?.reason : undefined;
}

describe("every module says a shared rule in the shared words", () => {
  it.each<readonly [string, MediaEnv, string]>([
    ["MEDIA_ENV", { MEDIA_ENV: "Dev" }, LABEL_RULE],
    ["MEDIA_ORIGINALS_BUCKET", { MEDIA_ORIGINALS_BUCKET: "test.originals" }, BUCKET_RULE],
    ["MEDIA_DELIVERY_BUCKET", { MEDIA_DELIVERY_BUCKET: "test.delivery" }, BUCKET_RULE],
    ["MEDIA_KEY_PREFIX", { MEDIA_KEY_PREFIX: "Dev/" }, `must be ${KEY_PREFIX_FORM}`],
    ["MEDIACONVERT_ROLE_ARN", { MEDIACONVERT_ROLE_ARN: "arn:aws:iam::111122223333:user/test" }, ROLE_ARN_RULE],
    ["AWS_REGION", { AWS_REGION: "eu-west-1" }, `must be a US commercial Region: ${MEDIA_REGIONS.join(", ")}`],
  ])("loadMediaConfig, for %s", (variable, change, reason) => {
    expect(reasonFor(change, variable)).toBe(reason);
  });

  it.each<readonly [string, () => unknown, string]>([
    ["bucketOrigin", () => bucketOrigin(TEST_MEDIA_CONFIG, "test.originals"), `bucket ${BUCKET_RULE}`],
    ["createS3Client", () => createS3Client(loose<MediaConfig>(null)), `cfg ${SETTINGS_RULE}`],
    ["createS3Client", () => createS3Client(withSettings({ region: "eu-west-1" })), `region ${REGION_RULE}`],
    ["createMediaConvertClient", () => createMediaConvertClient(loose<MediaConfig>(null)), `cfg ${SETTINGS_RULE}`],
    ["createMediaConvertClient", () => createMediaConvertClient(withSettings({ region: "eu-west-1" })), `region ${REGION_RULE}`],
    // FB-LANGS B5: the Translate client takes one Region alone, and says so in rules.ts's words.
    ["createTranslateClient", () => createTranslateClient(loose<MediaConfig>(null)), `cfg ${SETTINGS_RULE}`],
    ["createTranslateClient", () => createTranslateClient(withSettings({ region: "us-west-2" })), `region ${TRANSLATE_REGION_RULE}`],
    ["assetPrefix", () => assetPrefix({ keyPrefix: "Dev/" }, ASSET), `keyPrefix must be empty, or ${KEY_PREFIX_FORM}`],
    ["assetPrefix", () => assetPrefix(TEST_MEDIA_CONFIG, "x"), `assetId ${UUID_RULE}`],
    ["keyPlaceholderUrl", () => keyPlaceholderUrl("x"), `renderId ${UUID_RULE}`],
    ["originalKey", () => originalKey(TEST_MEDIA_CONFIG, ASSET, loose<Container>("avi")), `container ${CONTAINER_RULE}`],
    ["matchesDeclared", () => matchesDeclared(loose<Container>("avi"), null), `container ${CONTAINER_RULE}`],
    ["uploadRules", () => uploadRules(loose<MediaConfig>(null), "file"), `cfg ${SETTINGS_RULE}`],
    ["presignExpiry", () => presignExpiry(0, 3_600_000, PLAYBACK_TTL_SECONDS.max + 1), ttlRule("ttlSeconds", 1)],
    ["buildLectureV1Job", () => lecture(loose<MediaConfig>(null)), `cfg ${SETTINGS_RULE}`],
    ["buildLectureV1Job", () => lecture(withSettings({ env: "Dev" })), `env ${LABEL_RULE}`],
    ["buildLectureV1Job", () => lecture(withSettings({ region: "eu-west-1" })), `region ${REGION_RULE}`],
    ["buildLectureV1Job", () => lecture(withSettings({ originalsBucket: "test.originals" })), `originalsBucket ${BUCKET_RULE}`],
    ["buildLectureV1Job", () => lecture(withSettings({ deliveryBucket: "test-originals" })),
      `deliveryBucket ${BUCKET_RULE}, and not be the originals bucket`],
    ["buildLectureV1Job", () => lecture(withSettings({ kmsKeyArn: ALIAS })), `kmsKeyArn ${KMS_KEY_RULE}`],
    ["buildLectureV1Job", () => lecture(withSettings({ mediaConvertRoleArn: "arn:aws:iam::111122223333:user/test" })),
      `mediaConvertRoleArn ${ROLE_ARN_RULE}`],
    ["buildLectureV1Job", () => lecture(withSettings({ maxDurationSeconds: MAX_DURATION_SECONDS + 1 })),
      `cfg.maxDurationSeconds must be a whole number from 1 to ${MAX_DURATION_SECONDS}`],
    ["buildLectureV1Job", () => buildLectureV1Job(TEST_MEDIA_CONFIG, { ...LECTURE_V1_INPUT, assetId: "x" }), `assetId ${UUID_RULE}`],
    ["buildLectureV1Job", () => buildLectureV1Job(TEST_MEDIA_CONFIG, { ...LECTURE_V1_INPUT, renderId: "x" }), `renderId ${UUID_RULE}`],
  ])("%s", (_where, call, message) => {
    expect(messageOf(thrownBy(call))).toBe(message);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["createUpload", () => createUpload(loose<MediaConfig>(null), fakeS3().client, ASSET, "webm"), `cfg ${SETTINGS_RULE}`],
    ["createUpload", () => createUpload(withSettings({ originalsBucket: "test.originals" }), fakeS3().client, ASSET, "webm"),
      `originalsBucket ${BUCKET_RULE}`],
    ["createUpload", () => createUpload(withSettings({ kmsKeyArn: ALIAS }), fakeS3().client, ASSET, "webm"), `kmsKeyArn ${KMS_KEY_RULE}`],
    ["signPartUrls", () => signPartUrls(TEST_MEDIA_CONFIG, notAClient(), UPLOAD, [{ partNumber: 1, size: 1 }], RULES), `s3 ${S3_CLIENT_RULE}`],
    ["presignGet", () => presignGet(loose<MediaConfig>(null), offline(), SEGMENT, 60), `cfg ${SETTINGS_RULE}`],
    ["presignGet", () => presignGet(withSettings({ deliveryBucket: "test.delivery" }), offline(), SEGMENT, 60),
      `deliveryBucket ${BUCKET_RULE}`],
    ["presignGet", () => presignGet(withSettings({ playbackUrlTtlSeconds: PLAYBACK_TTL_SECONDS.max + 1 }), offline(), SEGMENT, 60),
      ttlRule("playbackUrlTtlSeconds", PLAYBACK_TTL_SECONDS.min)],
    ["presignGet", () => presignGet(TEST_MEDIA_CONFIG, notAClient(), SEGMENT, 60), `s3 ${S3_CLIENT_RULE}`],
  ])("%s", async (_where, call, message) => {
    expect(messageOf(await failureOf(call))).toBe(message);
  });
});

// Agreement at today's values: each check takes the shared bound and the value just past it. A
// module holding its own copy of the same number passes these too, so shared-bounds.test.ts
// moves the bounds to show that each module reads them from rules.ts.
describe("every module's bounds agree with the shared bounds at today's values", () => {
  const configTakes = (change: MediaEnv): boolean => thrownBy(() => loadMediaConfig({ ...TEST_MEDIA_ENV, ...change })) === undefined;
  const { min, max } = PLAYBACK_TTL_SECONDS;

  it("loadMediaConfig: the playback URL lifetimes, the longest lecture and the smallest upload cap", () => {
    const ttls = [min - 1, min, max, max + 1].map((seconds) => configTakes({ MEDIA_PLAYBACK_URL_TTL_SECONDS: String(seconds) }));
    expect(ttls).toEqual([false, true, true, false]);
    const durations = [MAX_DURATION_SECONDS, MAX_DURATION_SECONDS + 1]
      .map((seconds) => configTakes({ MEDIA_MAX_DURATION_SECONDS: String(seconds) }));
    expect(durations).toEqual([true, false]);
    const caps = [S3_MIN_PART_BYTES - 1, S3_MIN_PART_BYTES].map((bytes) => configTakes({ MEDIA_MAX_UPLOAD_BYTES: String(bytes) }));
    expect(caps).toEqual([false, true]);
  });

  it("presignGet and presignExpiry: the playback URL lifetimes", async () => {
    const signs = (ttl: number): Promise<boolean> =>
      presignGet(withSettings({ playbackUrlTtlSeconds: ttl }), offline(), SEGMENT, 1).then(() => true, () => false);
    expect(await Promise.all([min - 1, min, max, max + 1].map(signs))).toEqual([false, true, true, false]);
    expect(presignExpiry(0, 3_600_000, max)).toBe(max);
    expect(thrownBy(() => presignExpiry(0, 3_600_000, max + 1))).toBeInstanceOf(TypeError);
  });

  it("buildLectureV1Job: the longest lecture", () => {
    expect(thrownBy(() => lecture(withSettings({ maxDurationSeconds: MAX_DURATION_SECONDS })))).toBeUndefined();
    expect(thrownBy(() => lecture(withSettings({ maxDurationSeconds: MAX_DURATION_SECONDS + 1 })))).toBeInstanceOf(TypeError);
  });

  it("maxParts: S3's smallest part", () => {
    expect(maxParts(S3_MIN_PART_BYTES, S3_MIN_PART_BYTES)).toBe(1);
    expect(thrownBy(() => maxParts(S3_MIN_PART_BYTES, S3_MIN_PART_BYTES - 1))).toBeInstanceOf(TypeError);
  });
});
