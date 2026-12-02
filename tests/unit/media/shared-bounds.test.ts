import { loadMediaConfig } from "@/lib/media/config";
import { checkParts, maxParts, PART_SIZE, partsCanTotal, readUploadRules } from "@/lib/media/parts";
import { presignExpiry, presignGet } from "@/lib/media/playback";
import { buildLectureV1Job, isOverDurationCap } from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS, PLAYBACK_TTL_SECONDS, S3_MIN_PART_BYTES } from "@/lib/media/rules";
import { createS3Client } from "@/lib/media/s3-client";
import type { MediaEnv } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG, TEST_MEDIA_ENV } from "./fixtures/config";
import { thrownBy } from "./fixtures/errors";
import { HLS_PREFIX } from "./fixtures/hls-playlists";
import { LECTURE_V1_INPUT } from "./fixtures/lecture-v1-expected";
import { isolateAwsEnvironment, TEST_CREDENTIALS } from "./fixtures/s3";

// Where each module reads the shared bounds (plan step R). shared-rules.test.ts shows that every
// module agrees with them at today's values, which a module holding a copy of the same number
// would pass too. Here rules.ts has every shared bound moved by one. Jest keys a mock by the file
// it resolves to, so the core's relative ./rules imports get this one as well: each place that
// reads a bound from rules.ts moves with it, and a copy stays behind and fails. MIB is a unit,
// not a bound, so it stays.
jest.mock("@/lib/media/rules", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/rules")>("@/lib/media/rules");
  return {
    ...actual,
    PLAYBACK_TTL_SECONDS: Object.freeze({ min: actual.PLAYBACK_TTL_SECONDS.min + 1, max: actual.PLAYBACK_TTL_SECONDS.max - 1 }),
    MAX_DURATION_SECONDS: actual.MAX_DURATION_SECONDS - 1,
    S3_MIN_PART_BYTES: actual.S3_MIN_PART_BYTES + 1,
  };
});

isolateAwsEnvironment();

const actual = jest.requireActual<typeof import("@/lib/media/rules")>("@/lib/media/rules");
const { min, max } = PLAYBACK_TTL_SECONDS;
const SEGMENT = `${HLS_PREFIX}master_720p_00001.ts`;
const takes = (call: () => unknown): boolean => thrownBy(call) === undefined;
const configTakes = (change: MediaEnv): boolean => takes(() => loadMediaConfig({ ...TEST_MEDIA_ENV, ...change }));

it("runs against the moved bounds, not today's", () => {
  expect([min, max, MAX_DURATION_SECONDS, S3_MIN_PART_BYTES]).toEqual([
    actual.PLAYBACK_TTL_SECONDS.min + 1,
    actual.PLAYBACK_TTL_SECONDS.max - 1,
    actual.MAX_DURATION_SECONDS - 1,
    actual.S3_MIN_PART_BYTES + 1,
  ]);
});

describe("each module reads its bounds from rules.ts", () => {
  it("config: the playback URL lifetimes, the longest lecture and its default, and the smallest upload cap", () => {
    const ttls = [min - 1, min, max, max + 1].map((seconds) => configTakes({ MEDIA_PLAYBACK_URL_TTL_SECONDS: String(seconds) }));
    expect(ttls).toEqual([false, true, true, false]);
    const durations = [MAX_DURATION_SECONDS, MAX_DURATION_SECONDS + 1]
      .map((seconds) => configTakes({ MEDIA_MAX_DURATION_SECONDS: String(seconds) }));
    expect(durations).toEqual([true, false]);
    const unset = loadMediaConfig({ ...TEST_MEDIA_ENV, MEDIA_MAX_DURATION_SECONDS: undefined });
    expect(unset.maxDurationSeconds).toBe(MAX_DURATION_SECONDS);
    const caps = [S3_MIN_PART_BYTES - 1, S3_MIN_PART_BYTES].map((bytes) => configTakes({ MEDIA_MAX_UPLOAD_BYTES: String(bytes) }));
    expect(caps).toEqual([false, true]);
  });

  it("playback: the playback URL lifetimes, for the settings and for each URL", async () => {
    const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS });
    const signs = (ttl: number): Promise<boolean> =>
      presignGet({ ...TEST_MEDIA_CONFIG, playbackUrlTtlSeconds: ttl }, s3, SEGMENT, 1).then(() => true, () => false);
    expect(await Promise.all([min - 1, min, max, max + 1].map(signs))).toEqual([false, true, true, false]);
    expect([max, max + 1].map((ttl) => takes(() => presignExpiry(0, 3_600_000, ttl)))).toEqual([true, false]);
  });

  it("lecture-v1: the longest lecture, for the settings and for the over-cap check", () => {
    const builds = (seconds: number): boolean =>
      takes(() => buildLectureV1Job({ ...TEST_MEDIA_CONFIG, maxDurationSeconds: seconds }, LECTURE_V1_INPUT));
    expect([MAX_DURATION_SECONDS, MAX_DURATION_SECONDS + 1].map(builds)).toEqual([true, false]);
    const checks = (cap: number): boolean => takes(() => isOverDurationCap(null, cap));
    expect([MAX_DURATION_SECONDS, MAX_DURATION_SECONDS + 1].map(checks)).toEqual([true, false]);
  });

  it("parts: S3's smallest part, in each of the four places it applies", () => {
    const rules = { partSize: PART_SIZE.file, maxParts: 2, maxBytes: 2 * PART_SIZE.file };
    const smallest = [S3_MIN_PART_BYTES - 1, S3_MIN_PART_BYTES];
    const firstPartOf = (size: number) => [{ partNumber: 1, etag: "a", size }, { partNumber: 2, etag: "b", size: 1 }];
    expect(smallest.map((size) => takes(() => maxParts(S3_MIN_PART_BYTES, size)))).toEqual([false, true]);
    expect(smallest.map((size) => takes(() => readUploadRules({ ...rules, partSize: size })))).toEqual([false, true]);
    expect(smallest.map((size) => checkParts(firstPartOf(size), rules).ok)).toEqual([false, true]);
    expect(smallest.map((bytes) => partsCanTotal(bytes, 2, rules))).toEqual([false, true]);
  });
});
