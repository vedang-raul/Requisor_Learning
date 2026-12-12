import * as rules from "@/lib/media/rules";
import {
  BUCKET_RULE,
  CONTAINER_RULE,
  isBucketName,
  isKeyPrefix,
  isLabel,
  isMediaRegion,
  isRoleArn,
  KEY_PREFIX_FORM,
  KMS_KEY_RULE,
  kmsKeyRegion,
  LABEL_RULE,
  MAX_DURATION_SECONDS,
  MEDIA_REGIONS,
  MIB,
  PLAYBACK_TTL_SECONDS,
  queueRegion,
  REGION_RULE,
  ROLE_ARN_RULE,
  S3_CLIENT_RULE,
  S3_MIN_PART_BYTES,
  SETTINGS_RULE,
  TRANSLATE_REGION,
  TRANSLATE_REGION_RULE,
  UUID_RULE,
} from "@/lib/media/rules";
import {
  BAD_BUCKETS,
  BAD_KEY_PREFIXES,
  BAD_KMS_KEY_ARNS,
  BAD_LABELS,
  BAD_QUEUE_ARNS,
  BAD_ROLE_ARNS,
  GOOD_BUCKETS,
  GOOD_KEY_PREFIXES,
  GOOD_LABELS,
  GOOD_ROLE_ARNS,
  KMS_KEY_ARNS,
  QUEUE_ARNS,
} from "./fixtures/rule-samples";

// The rules more than one core module applies (plan step R). Each module imports them from
// rules.ts, and shared-rules.test.ts checks that no other core file restates one, so these
// tests are the one place each rule's edges are pinned.

const NOT_TEXT: readonly unknown[] = [5, undefined, null, ["dev"], { toString: () => "dev" }];

describe("the Regions", () => {
  it("are the four US commercial Regions, in a frozen list", () => {
    expect(MEDIA_REGIONS).toEqual(["us-east-1", "us-east-2", "us-west-1", "us-west-2"]);
    expect(Object.isFrozen(MEDIA_REGIONS)).toBe(true);
  });

  it.each(MEDIA_REGIONS)("accept %s", (region) => {
    expect(isMediaRegion(region)).toBe(true);
  });

  it.each(["eu-west-1", "us-gov-west-1", "US-EAST-2", " us-east-2", "us-east-2\n", "", "constructor", "__proto__", "toString"])(
    "refuse %j",
    (region) => {
      expect(isMediaRegion(region)).toBe(false);
    },
  );

  it.each(NOT_TEXT)("refuse %p, which is not text", (value) => {
    expect(isMediaRegion(value)).toBe(false);
  });

  it("say which Regions are allowed, in the order of the list", () => {
    expect(REGION_RULE).toBe("must be us-east-1, us-east-2, us-west-1 or us-west-2");
  });

  // Caption text goes to Amazon Translate in this one Region alone (FB-LANGS, design 3.5): the
  // settings read translation as off beside any other, and the client refuses any other.
  it("hold Amazon Translate's one Region, us-east-2, which is one of them", () => {
    expect(TRANSLATE_REGION).toBe("us-east-2");
    expect(MEDIA_REGIONS).toContain(TRANSLATE_REGION);
    expect(isMediaRegion(TRANSLATE_REGION)).toBe(true);
  });
});

describe.each<readonly [string, (value: unknown) => boolean, readonly string[], readonly string[]]>([
  ["the label rule", isLabel, GOOD_LABELS, BAD_LABELS],
  ["the bucket rule", isBucketName, GOOD_BUCKETS, BAD_BUCKETS],
  ["the key prefix rule", isKeyPrefix, GOOD_KEY_PREFIXES, BAD_KEY_PREFIXES],
  ["the role ARN rule", isRoleArn, GOOD_ROLE_ARNS, BAD_ROLE_ARNS],
])("%s", (_rule, accepts, good, bad) => {
  it.each(good)("accepts %j", (value) => {
    expect(accepts(value)).toBe(true);
  });

  it.each(bad)("refuses %j", (value) => {
    expect(accepts(value)).toBe(false);
  });

  it.each(NOT_TEXT)("refuses %p, which is not text", (value) => {
    expect(accepts(value)).toBe(false);
  });
});

describe("the key prefix rule", () => {
  it("covers only the non-empty form: the key builders take the empty prod prefix on their own", () => {
    expect(isKeyPrefix("")).toBe(false);
  });
});

describe.each<readonly [string, (value: unknown) => string | undefined, readonly (readonly [string, string])[], readonly string[]]>([
  ["kmsKeyRegion", kmsKeyRegion, KMS_KEY_ARNS, BAD_KMS_KEY_ARNS.map(([, arn]) => arn)],
  ["queueRegion", queueRegion, QUEUE_ARNS, BAD_QUEUE_ARNS],
])("%s", (_name, regionOf, good, bad) => {
  it.each(good)("gives the Region of %s, which callers then compare", (arn, region) => {
    expect(regionOf(arn)).toBe(region);
  });

  it.each(bad)("gives nothing for %j, whose shape is wrong", (arn) => {
    expect(regionOf(arn)).toBeUndefined();
  });

  it.each(NOT_TEXT)("gives nothing for %p, which is not text", (value) => {
    expect(regionOf(value)).toBeUndefined();
  });
});

describe("the bounds", () => {
  it("are S3's smallest part, the playback URL lifetimes and the longest lecture", () => {
    expect(MIB).toBe(1_048_576);
    expect(S3_MIN_PART_BYTES).toBe(5 * 1_048_576);
    expect(PLAYBACK_TTL_SECONDS).toEqual({ min: 60, max: 900 });
    expect(MAX_DURATION_SECONDS).toBe(14_400);
  });
});

describe("the rule texts", () => {
  it.each([
    [SETTINGS_RULE, "must be the media settings"],
    [LABEL_RULE, "must be 2 to 16 lowercase letters, digits or hyphens, starting with a letter"],
    [BUCKET_RULE, "must be 3 to 63 lowercase letters, digits or hyphens, with no dots, starting and ending with a letter or digit"],
    [KEY_PREFIX_FORM, "1 to 41 lowercase letters, digits or hyphens, starting with a letter or digit, then /"],
    [KMS_KEY_RULE, "must be a KMS key ARN in the settings' region, in the key/ form, not an alias"],
    [ROLE_ARN_RULE, "must be an IAM role ARN"],
    [CONTAINER_RULE, "must be webm, mp4, mov or mkv"],
    [S3_CLIENT_RULE, "must be an S3Client from createS3Client"],
    [UUID_RULE, "must be a lowercase UUID"],
    [TRANSLATE_REGION_RULE, "must be us-east-2"],
  ])("read %j", (text, expected) => {
    expect(text).toBe(expected);
  });
});

describe("the module", () => {
  // An exported RegExp or plain array could be changed by any importer, and every module would
  // then apply the changed rule.
  it("exports only functions, text, numbers and frozen objects", () => {
    const changeable = Object.entries(rules)
      .filter(([, value]) => !["function", "string", "number"].includes(typeof value) && !Object.isFrozen(value))
      .map(([name]) => name);
    expect(changeable).toEqual([]);
  });

  it("exports no RegExp, so no importer can recompile a pattern or move its lastIndex", () => {
    expect(Object.values(rules).filter((value) => value instanceof RegExp)).toEqual([]);
  });
});
