import { loadMediaConfig, MediaConfigError, translateIgnored } from "@/lib/media/config";
import { MEDIA_REGIONS, TRANSLATE_REGION } from "@/lib/media/rules";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG, TEST_MEDIA_ENV } from "./fixtures/config";
import { thrownBy } from "./fixtures/errors";

const KEY_ID = "1234abcd-12ab-34cd-56ef-1234567890ab";
const kmsKeyArn = (region: string, id = KEY_ID) => `arn:aws:kms:${region}:111122223333:key/${id}`;
const queueArn = (region: string, name = "Default") => `arn:aws:mediaconvert:${region}:111122223333:queues/${name}`;
const REQUIRED = [
  "MEDIA_ENV", "AWS_REGION", "MEDIA_ORIGINALS_BUCKET", "MEDIA_DELIVERY_BUCKET", "MEDIA_KMS_KEY_ARN",
  "MEDIACONVERT_ROLE_ARN", "MEDIACONVERT_QUEUE_ARN", "MEDIA_KEY_PREFIX",
];
const PRODUCTION_BUILD = { MEDIA_ENV: "prod", NODE_ENV: "production", MEDIA_KEY_PREFIX: undefined };

const withEnv = (changes: MediaEnv): MediaEnv => ({ ...TEST_MEDIA_ENV, ...changes });
const without = (...names: readonly string[]): MediaEnv =>
  Object.fromEntries(Object.entries(TEST_MEDIA_ENV).filter(([name]) => !names.includes(name)));
const inRegion = (region: string): MediaEnv =>
  withEnv({ AWS_REGION: region, MEDIA_KMS_KEY_ARN: kmsKeyArn(region), MEDIACONVERT_QUEUE_ARN: queueArn(region) });

function refusal(env: MediaEnv): MediaConfigError {
  try {
    loadMediaConfig(env);
  } catch (error) {
    if (error instanceof MediaConfigError) return error;
    throw error;
  }
  throw new Error("expected these media settings to be refused");
}
const refused = (env: MediaEnv): readonly string[] => refusal(env).variables;

describe("loadMediaConfig", () => {
  it("parses a full valid environment to the expected settings, frozen", () => {
    const config = loadMediaConfig(TEST_MEDIA_ENV);
    expect(config).toEqual(TEST_MEDIA_CONFIG);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("reads only the record it is given, never process.env", () => {
    const entries = Object.entries(TEST_MEDIA_ENV).filter(([name]) => name !== "NODE_ENV");
    const saved = entries.map(([name]) => [name, process.env[name]] as const);
    try {
      for (const [name, value] of entries) if (value !== undefined) process.env[name] = value;
      expect(refused({})).toEqual(REQUIRED);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("refuses an argument that is not an object of variables", () => {
    expect(() => loadMediaConfig(null as unknown as MediaEnv)).toThrow(TypeError);
    expect(() => loadMediaConfig("MEDIA_ENV=dev" as unknown as MediaEnv)).toThrow(TypeError);
  });
});

describe("required settings", () => {
  it.each(REQUIRED)("names %s when it is missing", (name) => {
    const error = refusal(without(name));
    expect(error.variables).toEqual([name]);
    expect(error.message).toContain(`${name} is required`);
  });

  it.each(REQUIRED)("treats an empty %s as missing", (name) => {
    expect(refused(withEnv({ [name]: "" }))).toEqual([name]);
  });
});

describe("MEDIA_ENV, a label (decision 13)", () => {
  it.each(["dev", "main", "staging-2", "ab", "a".repeat(16)])("accepts %s as non-production", (label) => {
    expect(loadMediaConfig(withEnv({ MEDIA_ENV: label }))).toMatchObject({ env: label, production: false });
  });

  it.each(["Dev", "x", "x_y", "a".repeat(17), "2dev", "-dev", "dev ", "dév"])("refuses %j", (label) => {
    expect(refused(withEnv({ MEDIA_ENV: label }))).toEqual(["MEDIA_ENV"]);
  });

  it("accepts prod in a production build, as production with no key prefix", () => {
    expect(loadMediaConfig(withEnv(PRODUCTION_BUILD))).toMatchObject({ env: "prod", production: true, keyPrefix: "" });
  });

  it.each(["development", "test", undefined])("refuses prod when NODE_ENV is %s", (nodeEnv) => {
    expect(refused(withEnv({ ...PRODUCTION_BUILD, NODE_ENV: nodeEnv }))).toEqual(["MEDIA_ENV"]);
  });

  it("keeps every other label non-production, even in a production build", () => {
    expect(loadMediaConfig(withEnv({ NODE_ENV: "production", MEDIA_ENV: "main" })))
      .toMatchObject({ env: "main", production: false, keyPrefix: "dev-test/" });
  });
});

describe("MEDIA_KEY_PREFIX", () => {
  it("is required for main", () => {
    expect(refused(withEnv({ MEDIA_ENV: "main", MEDIA_KEY_PREFIX: undefined }))).toEqual(["MEDIA_KEY_PREFIX"]);
  });

  it("is refused for prod", () => {
    expect(refused(withEnv({ ...PRODUCTION_BUILD, MEDIA_KEY_PREFIX: "dev-test/" }))).toEqual(["MEDIA_KEY_PREFIX"]);
  });

  it.each(["a/", "dev-test/", "0dev/", `${"a".repeat(41)}/`])("accepts %s", (prefix) => {
    expect(loadMediaConfig(withEnv({ MEDIA_KEY_PREFIX: prefix })).keyPrefix).toBe(prefix);
  });

  it.each(["dev-test", "/dev-test/", "Dev-test/", "dev_test/", "-dev/", "dev/test/", "/", `${"a".repeat(42)}/`])(
    "refuses the shape %j",
    (prefix) => {
      expect(refused(withEnv({ MEDIA_KEY_PREFIX: prefix }))).toEqual(["MEDIA_KEY_PREFIX"]);
    },
  );
});

describe("AWS_REGION, US commercial Regions only (decision 15)", () => {
  it.each(["us-east-1", "us-east-2", "us-west-1", "us-west-2"])("accepts %s", (region) => {
    expect(loadMediaConfig(inRegion(region)).region).toBe(region);
  });

  it.each(["eu-west-1", "us-gov-west-1", "ca-central-1", "US-EAST-2", "us-east-2 ", "us-east-3"])("refuses %j", (region) => {
    expect(refused(withEnv({ AWS_REGION: region }))).toEqual(["AWS_REGION"]);
  });

  it("also refuses a key and a queue outside the US when AWS_REGION is wrong too", () => {
    expect(refused(inRegion("eu-west-1"))).toEqual(["AWS_REGION", "MEDIA_KMS_KEY_ARN", "MEDIACONVERT_QUEUE_ARN"]);
  });
});

describe("bucket names", () => {
  it.each(["MEDIA_ORIGINALS_BUCKET", "MEDIA_DELIVERY_BUCKET"])("%s refuses a dot and an uppercase letter", (name) => {
    expect(refused(withEnv({ [name]: "test.media" }))).toEqual([name]);
    expect(refused(withEnv({ [name]: "Test-media" }))).toEqual([name]);
  });

  it.each(["ab", "a".repeat(64), "-test", "test-", "test_media", "192.168.5.4", "test media", "tést"])("refuses %j", (bucket) => {
    expect(refused(withEnv({ MEDIA_ORIGINALS_BUCKET: bucket }))).toEqual(["MEDIA_ORIGINALS_BUCKET"]);
  });

  it.each(["abc", "a".repeat(63), "0-test-9", "test--media"])("accepts %s", (bucket) => {
    expect(loadMediaConfig(withEnv({ MEDIA_ORIGINALS_BUCKET: bucket })).originalsBucket).toBe(bucket);
  });

  it("refuses one bucket for both originals and delivery", () => {
    expect(refused(withEnv({ MEDIA_DELIVERY_BUCKET: TEST_MEDIA_ENV.MEDIA_ORIGINALS_BUCKET }))).toEqual(["MEDIA_DELIVERY_BUCKET"]);
  });
});

describe("MEDIA_KMS_KEY_ARN", () => {
  it("accepts a multi-Region key", () => {
    const arn = kmsKeyArn("us-east-2", "mrk-1234abcd12ab34cd56ef1234567890ab");
    expect(loadMediaConfig(withEnv({ MEDIA_KMS_KEY_ARN: arn })).kmsKeyArn).toBe(arn);
  });

  it.each([
    ["an alias", "arn:aws:kms:us-east-2:111122223333:alias/test-media"],
    ["a key in another Region", kmsKeyArn("us-west-2")],
    ["a key outside the US", kmsKeyArn("eu-west-1")],
    ["a bare key id", KEY_ID],
    ["an 11-digit account", `arn:aws:kms:us-east-2:11112222333:key/${KEY_ID}`],
    ["another partition", `arn:aws-us-gov:kms:us-east-2:111122223333:key/${KEY_ID}`],
    ["another service", `arn:aws:s3:us-east-2:111122223333:key/${KEY_ID}`],
    ["an uppercase key id", kmsKeyArn("us-east-2", KEY_ID.toUpperCase())],
    ["an empty key id", kmsKeyArn("us-east-2", "")],
  ])("refuses %s", (_label, arn) => {
    expect(refused(withEnv({ MEDIA_KMS_KEY_ARN: arn }))).toEqual(["MEDIA_KMS_KEY_ARN"]);
  });
});

describe("MEDIACONVERT_ROLE_ARN", () => {
  it.each([
    "arn:aws:iam::111122223333:role/test-mediaconvert",
    "arn:aws:iam::111122223333:role/service-role/test-mediaconvert",
    "arn:aws:iam::111122223333:role/a/b/Test_Media+Convert=,.@-1",
  ])("accepts %s", (arn) => {
    expect(loadMediaConfig(withEnv({ MEDIACONVERT_ROLE_ARN: arn })).mediaConvertRoleArn).toBe(arn);
  });

  it.each([
    ["a user", "arn:aws:iam::111122223333:user/test-mediaconvert"],
    ["an 11-digit account", "arn:aws:iam::11112222333:role/test-mediaconvert"],
    ["a Region, which IAM ARNs never carry", "arn:aws:iam:us-east-2:111122223333:role/test-mediaconvert"],
    ["another partition", "arn:aws-us-gov:iam::111122223333:role/test-mediaconvert"],
    ["an empty name", "arn:aws:iam::111122223333:role/"],
    ["a name over 64 characters", `arn:aws:iam::111122223333:role/${"a".repeat(65)}`],
    ["a bare role name", "test-mediaconvert"],
  ])("refuses %s", (_label, arn) => {
    expect(refused(withEnv({ MEDIACONVERT_ROLE_ARN: arn }))).toEqual(["MEDIACONVERT_ROLE_ARN"]);
  });
});

describe("MEDIACONVERT_QUEUE_ARN", () => {
  it("accepts a named queue in AWS_REGION", () => {
    const arn = queueArn("us-east-2", "test_queue-2");
    expect(loadMediaConfig(withEnv({ MEDIACONVERT_QUEUE_ARN: arn })).mediaConvertQueueArn).toBe(arn);
  });

  it.each([
    ["a queue in another Region", queueArn("us-west-2")],
    ["a preset", "arn:aws:mediaconvert:us-east-2:111122223333:presets/Default"],
    ["an empty name", queueArn("us-east-2", "")],
    ["a nested name", queueArn("us-east-2", "a/b")],
    ["a bare queue name", "Default"],
  ])("refuses %s", (_label, arn) => {
    expect(refused(withEnv({ MEDIACONVERT_QUEUE_ARN: arn }))).toEqual(["MEDIACONVERT_QUEUE_ARN"]);
  });
});

describe("whole-number limits", () => {
  it("default to a 600-second TTL, a 16 GiB upload cap and a 14,400-second duration cap", () => {
    const defaults = without("MEDIA_PLAYBACK_URL_TTL_SECONDS", "MEDIA_MAX_UPLOAD_BYTES", "MEDIA_MAX_DURATION_SECONDS");
    expect(loadMediaConfig(defaults))
      .toMatchObject({ playbackUrlTtlSeconds: 600, maxUploadBytes: 16 * 1024 ** 3, maxDurationSeconds: 14_400 });
  });

  it.each<[string, string, keyof MediaConfig, number]>([
    ["MEDIA_PLAYBACK_URL_TTL_SECONDS", "60", "playbackUrlTtlSeconds", 60],
    ["MEDIA_PLAYBACK_URL_TTL_SECONDS", "900", "playbackUrlTtlSeconds", 900],
    ["MEDIA_MAX_UPLOAD_BYTES", "5242880", "maxUploadBytes", 5 * 1024 ** 2],
    ["MEDIA_MAX_UPLOAD_BYTES", "17179869184", "maxUploadBytes", 16 * 1024 ** 3],
    ["MEDIA_MAX_DURATION_SECONDS", "1", "maxDurationSeconds", 1],
    ["MEDIA_MAX_DURATION_SECONDS", "14400", "maxDurationSeconds", 14_400],
  ])("accept %s=%s, the edge of the range", (name, raw, field, value) => {
    expect(loadMediaConfig(withEnv({ [name]: raw }))[field]).toBe(value);
  });

  it.each([
    ["MEDIA_PLAYBACK_URL_TTL_SECONDS", "0"],
    ["MEDIA_PLAYBACK_URL_TTL_SECONDS", "59"],
    ["MEDIA_PLAYBACK_URL_TTL_SECONDS", "901"],
    ["MEDIA_PLAYBACK_URL_TTL_SECONDS", "abc"],
    ["MEDIA_MAX_UPLOAD_BYTES", "5242879"],
    ["MEDIA_MAX_UPLOAD_BYTES", "17179869185"],
    ["MEDIA_MAX_DURATION_SECONDS", "0"],
    ["MEDIA_MAX_DURATION_SECONDS", "14401"],
    ["MEDIA_MAX_DURATION_SECONDS", "99999999999999999999999"],
  ])("refuse %s=%s", (name, raw) => {
    expect(refused(withEnv({ [name]: raw }))).toEqual([name]);
  });

  // Number() reads each of these, and most land inside the range: only the plain-digits rule refuses them.
  it.each(["1e3", "+5", " 600", "600 ", "600.0", "6e2", "0x258", "0b1", "1_000"])("refuse %j, which is not plain digits", (raw) => {
    expect(refused(withEnv({ MEDIA_MAX_DURATION_SECONDS: raw }))).toEqual(["MEDIA_MAX_DURATION_SECONDS"]);
  });
});

describe("MEDIA_CAPTIONS", () => {
  it("defaults to off", () => {
    expect(loadMediaConfig(without("MEDIA_CAPTIONS")).captions).toBe("off");
  });

  it.each(["off", "upload", "auto"])("accepts %s", (mode) => {
    expect(loadMediaConfig(withEnv({ MEDIA_CAPTIONS: mode })).captions).toBe(mode);
  });

  it.each(["on", "OFF", "Upload", "none"])("refuses %j", (mode) => {
    expect(refused(withEnv({ MEDIA_CAPTIONS: mode }))).toEqual(["MEDIA_CAPTIONS"]);
  });
});

// Machine-translated captions (FB-LANGS B4, design 3.5): off unless exactly "on", and "on" counts only
// beside automatic captions in Amazon Translate's one Region. Beside another captions mode or another
// allowed Region it reads as off with no refusal, since a refusal would answer 503 on every media route
// and take lecture video away from learners; translateIgnored lets settings.ts say so once. Any other
// value is a typo, refused by name as an unknown MEDIA_CAPTIONS value is.
describe("MEDIA_CAPTION_TRANSLATE (FB-LANGS)", () => {
  const TRANSLATE = "MEDIA_CAPTION_TRANSLATE";
  const autoWith = (value: string | undefined): MediaEnv => withEnv({ MEDIA_CAPTIONS: "auto", [TRANSLATE]: value });

  it("is off when unset, empty or off, and then is not ignored either", () => {
    for (const env of [withEnv({ MEDIA_CAPTIONS: "auto" }), autoWith(""), autoWith("off"), autoWith(undefined)]) {
      expect(loadMediaConfig(env).translateCaptions).toBe(false);
      expect(translateIgnored(env)).toBe(false);
    }
    expect(TEST_MEDIA_CONFIG.translateCaptions).toBe(false);
  });

  it(`is on for on beside MEDIA_CAPTIONS auto and AWS_REGION ${TRANSLATE_REGION}`, () => {
    expect(TEST_MEDIA_ENV.AWS_REGION).toBe(TRANSLATE_REGION);
    expect(loadMediaConfig(autoWith("on"))).toMatchObject({ captions: "auto", region: TRANSLATE_REGION, translateCaptions: true });
    expect(translateIgnored(autoWith("on"))).toBe(false);
  });

  // The reason is fixed text, so it can't repeat the value; the sentinel test below checks the message too.
  it.each(["On", "ON", "true", "1", " on", "on ", "yes", "auto"])("refuses %j, naming MEDIA_CAPTION_TRANSLATE alone", (value) => {
    expect(refusal(autoWith(value)).problems).toEqual([{ variable: TRANSLATE, reason: "must be off or on" }]);
  });

  it.each([["upload", "upload"], ["off", "off"], ["unset", undefined]])("reads on as off beside MEDIA_CAPTIONS %s, refusing nothing", (_label, mode) => {
    const env = withEnv({ MEDIA_CAPTIONS: mode, [TRANSLATE]: "on" });
    expect(loadMediaConfig(env)).toMatchObject({ captions: mode ?? "off", translateCaptions: false });
    expect(translateIgnored(env)).toBe(true);
  });

  it("reads on as off in another allowed Region, which stays valid itself", () => {
    const env: MediaEnv = { ...inRegion("us-west-2"), MEDIA_CAPTIONS: "auto", [TRANSLATE]: "on" };
    expect(loadMediaConfig(env)).toMatchObject({ region: "us-west-2", captions: "auto", translateCaptions: false });
    expect(translateIgnored(env)).toBe(true);
  });

  it("is on exactly beside auto in Translate's Region, and ignored exactly when on is not, for every Region, mode and value", () => {
    const disagreeing = MEDIA_REGIONS.flatMap((region) => [undefined, "off", "upload", "auto"].flatMap((mode) =>
      [undefined, "off", "on"].flatMap((value) => {
        const env: MediaEnv = { ...inRegion(region), MEDIA_CAPTIONS: mode, [TRANSLATE]: value };
        const on = value === "on" && mode === "auto" && region === TRANSLATE_REGION;
        const agrees = loadMediaConfig(env).translateCaptions === on && translateIgnored(env) === (value === "on" && !on);
        return agrees ? [] : [`${region} ${String(mode)} ${String(value)}`];
      })));
    expect(disagreeing).toEqual([]);
  });

  it("translateIgnored is false for any value but exactly on", () => {
    expect(["On", "true", " on", "on ", "off", ""].filter((value) => translateIgnored(withEnv({ [TRANSLATE]: value })))).toEqual([]);
  });

  it("translateIgnored reads only the record's own variables, never process.env", () => {
    const inherited = Object.create({ [TRANSLATE]: "on" }, Object.getOwnPropertyDescriptors(TEST_MEDIA_ENV)) as MediaEnv;
    expect(translateIgnored(inherited)).toBe(false);
    const saved = process.env[TRANSLATE];
    try {
      process.env[TRANSLATE] = "on";
      expect(translateIgnored(TEST_MEDIA_ENV)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env[TRANSLATE];
      else process.env[TRANSLATE] = saved;
    }
  });

  it("translateIgnored refuses a value that is not text with loadMediaConfig's own MediaConfigError, naming it", () => {
    const error = thrownBy(() => translateIgnored({ ...TEST_MEDIA_ENV, [TRANSLATE]: 1 as unknown as string }));
    expect(error).toBeInstanceOf(MediaConfigError);
    expect((error as MediaConfigError).variables).toEqual([TRANSLATE]);
  });

  // The message is pinned: calling an export that doesn't exist yet throws a TypeError too.
  it("translateIgnored refuses an argument that is not an object of variables", () => {
    const rule = "translateIgnored needs an object of environment variables";
    expect(() => translateIgnored(null as unknown as MediaEnv)).toThrow(new TypeError(rule));
    expect(() => translateIgnored("MEDIA_CAPTION_TRANSLATE=on" as unknown as MediaEnv)).toThrow(new TypeError(rule));
  });
});

describe("AWS credentials", () => {
  it.each(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"])("refuses AWS_PROFILE together with %s", (keyName) => {
    expect(refused(withEnv({ AWS_PROFILE: "test-profile", [keyName]: "test-key-value" }))).toEqual(["AWS_PROFILE"]);
  });

  it("accepts a profile alone, or an access key alone", () => {
    expect(() => loadMediaConfig(withEnv({ AWS_PROFILE: "test-profile" }))).not.toThrow();
    expect(() => loadMediaConfig(withEnv({ AWS_ACCESS_KEY_ID: "test-key-id", AWS_SECRET_ACCESS_KEY: "test-key-value" })))
      .not.toThrow();
  });
});

describe("MediaConfigError", () => {
  it("is an Error named MediaConfigError that pairs each variable with a reason", () => {
    const error = refusal(withEnv({ MEDIA_ENV: "Dev", MEDIA_CAPTIONS: "on" }));
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("MediaConfigError");
    expect(error.variables).toEqual(["MEDIA_ENV", "MEDIA_CAPTIONS"]);
    expect(error.problems).toEqual([
      { variable: "MEDIA_ENV", reason: expect.any(String) },
      { variable: "MEDIA_CAPTIONS", reason: expect.any(String) },
    ]);
    expect(error.message).toMatch(/^Media settings are invalid: MEDIA_ENV .+; MEDIA_CAPTIONS .+\.$/);
    expect(Object.isFrozen(error.problems) && Object.isFrozen(error.variables)).toBe(true);
  });

  it("never repeats a value, even a distinctive one placed in every setting", () => {
    const SENTINEL = "zq7sentinel";
    const error = refusal({
      NODE_ENV: "test",
      MEDIA_ENV: `${SENTINEL}_x`,
      AWS_REGION: `us-${SENTINEL}`,
      MEDIA_ORIGINALS_BUCKET: `${SENTINEL}.media`,
      MEDIA_DELIVERY_BUCKET: `Bad-${SENTINEL}`,
      MEDIA_KMS_KEY_ARN: `arn:aws:kms:us-east-2:111122223333:alias/${SENTINEL}`,
      MEDIACONVERT_ROLE_ARN: `arn:aws:iam::111122223333:user/${SENTINEL}`,
      MEDIACONVERT_QUEUE_ARN: `arn:aws:mediaconvert:us-east-2:111122223333:queue/${SENTINEL}`,
      MEDIA_KEY_PREFIX: SENTINEL,
      MEDIA_PLAYBACK_URL_TTL_SECONDS: `6${SENTINEL}`,
      MEDIA_MAX_UPLOAD_BYTES: `${SENTINEL}0`,
      MEDIA_MAX_DURATION_SECONDS: `1 ${SENTINEL}`,
      MEDIA_CAPTIONS: SENTINEL,
      // Widened on purpose (FB-LANGS B4): the new setting's refusal must not repeat its value either.
      MEDIA_CAPTION_TRANSLATE: SENTINEL,
      AWS_PROFILE: SENTINEL,
      AWS_ACCESS_KEY_ID: SENTINEL,
      AWS_SECRET_ACCESS_KEY: SENTINEL,
    });
    expect([...error.variables].sort()).toEqual([
      ...REQUIRED, "MEDIA_PLAYBACK_URL_TTL_SECONDS", "MEDIA_MAX_UPLOAD_BYTES", "MEDIA_MAX_DURATION_SECONDS",
      "MEDIA_CAPTIONS", "MEDIA_CAPTION_TRANSLATE", "AWS_PROFILE",
    ].sort());
    for (const text of [error.message, String(error), error.stack ?? "", JSON.stringify(error), JSON.stringify(error.problems)]) {
      expect(text).not.toContain(SENTINEL);
    }
  });

  it("refuses a value that is not text, naming it", () => {
    expect(refused({ ...TEST_MEDIA_ENV, MEDIA_MAX_UPLOAD_BYTES: 600 as unknown as string })).toEqual(["MEDIA_MAX_UPLOAD_BYTES"]);
  });
});
