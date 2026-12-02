// Sample values for the shared rules in src/lib/media/rules.ts. rules.test.ts holds each rule to
// them, and module tests reuse them where a module applies a rule on its own terms. 111122223333
// is the account AWS uses in its documentation.

const ACCOUNT = "111122223333";

/** A key id in the UUID form that KMS key ARNs take. */
export const KMS_KEY_ID = "1234abcd-12ab-34cd-56ef-1234567890ab";

/** A multi-Region key in us-east-2: mrk- and 32 hex digits. */
export const MULTI_REGION_KMS_KEY_ARN = `arn:aws:kms:us-east-2:${ACCOUNT}:key/mrk-${"0123456789abcdef".repeat(2)}`;

export const GOOD_LABELS: readonly string[] = ["dev", "qa", "dev-2", "a1234567890bcdef"];
export const BAD_LABELS: readonly string[] = ["Dev", "d", "1dev", "dev_x", "a1234567890bcdefg", "dev ", ""];

export const GOOD_BUCKETS: readonly string[] = ["abc", "test-originals", "a--b", "0bucket9", "a".repeat(63)];
export const BAD_BUCKETS: readonly string[] = [
  "ab",
  "a".repeat(64),
  "Test-Originals",
  "test.originals",
  "test_originals",
  "-test",
  "test-",
  " test",
  "test\n",
];

export const GOOD_KEY_PREFIXES: readonly string[] = ["a/", "9/", "0dev/", "dev-test/", "dev--test/", `${"a".repeat(41)}/`];
export const BAD_KEY_PREFIXES: readonly string[] = [
  "dev-test",
  "/dev-test/",
  "dev-test//",
  "../",
  "./",
  "dev..test/",
  "dev.test/",
  "Dev-test/",
  "dev_test/",
  "-dev/",
  "dev/test/",
  "/",
  " dev-test/",
  "dev-test/ ",
  "dev-test/\n",
  "dév/",
  `${"a".repeat(42)}/`,
];

/** Key ARNs of the allowed shape, each with its Region; callers decide whether the Region fits. */
export const KMS_KEY_ARNS: readonly (readonly [arn: string, region: string])[] = [
  [`arn:aws:kms:us-east-2:${ACCOUNT}:key/${KMS_KEY_ID}`, "us-east-2"],
  [MULTI_REGION_KMS_KEY_ARN, "us-east-2"],
  [`arn:aws:kms:us-west-2:${ACCOUNT}:key/${KMS_KEY_ID}`, "us-west-2"],
  [`arn:aws:kms:eu-west-1:${ACCOUNT}:key/${KMS_KEY_ID}`, "eu-west-1"],
];

/** KMS ARNs of a shape the rule refuses, whatever their Region. */
export const BAD_KMS_KEY_ARNS: readonly (readonly [label: string, arn: string])[] = [
  ["a key id that is not a UUID", `arn:aws:kms:us-east-2:${ACCOUNT}:key/media`],
  ["a multi-Region key id one digit short", MULTI_REGION_KMS_KEY_ARN.slice(0, -1)],
  ["a key id in capitals", `arn:aws:kms:us-east-2:${ACCOUNT}:key/${KMS_KEY_ID.toUpperCase()}`],
  ["an account id one digit short", `arn:aws:kms:us-east-2:11112222333:key/${KMS_KEY_ID}`],
  ["a GovCloud ARN", `arn:aws-us-gov:kms:us-east-2:${ACCOUNT}:key/${KMS_KEY_ID}`],
  ["a trailing newline", `arn:aws:kms:us-east-2:${ACCOUNT}:key/${KMS_KEY_ID}\n`],
  ["a key alias", `arn:aws:kms:us-east-2:${ACCOUNT}:alias/media`],
];

export const GOOD_ROLE_ARNS: readonly string[] = [
  `arn:aws:iam::${ACCOUNT}:role/test-mediaconvert`,
  `arn:aws:iam::${ACCOUNT}:role/service-role/alma41-mediaconvert`,
  `arn:aws:iam::${ACCOUNT}:role/${"r".repeat(64)}`,
];
export const BAD_ROLE_ARNS: readonly string[] = [
  `arn:aws:iam::${ACCOUNT}:user/test`,
  "arn:aws:iam::11112222333:role/test",
  `arn:aws-us-gov:iam::${ACCOUNT}:role/test`,
  `arn:aws:iam::${ACCOUNT}:role/${"r".repeat(65)}`,
  `arn:aws:iam::${ACCOUNT}:role/test\n`,
];

/** Queue ARNs of the allowed shape, each with its Region. */
export const QUEUE_ARNS: readonly (readonly [arn: string, region: string])[] = [
  [`arn:aws:mediaconvert:us-east-2:${ACCOUNT}:queues/Default`, "us-east-2"],
  [`arn:aws:mediaconvert:us-east-2:${ACCOUNT}:queues/alma41-dev`, "us-east-2"],
  [`arn:aws:mediaconvert:us-west-2:${ACCOUNT}:queues/Default`, "us-west-2"],
  [`arn:aws:mediaconvert:eu-west-1:${ACCOUNT}:queues/Default`, "eu-west-1"],
];
export const BAD_QUEUE_ARNS: readonly string[] = [
  `arn:aws:mediaconvert:us-east-2:${ACCOUNT}:queues/`,
  `arn:aws:mediaconvert:us-east-2:${ACCOUNT}:presets/Default`,
  `arn:aws-us-gov:mediaconvert:us-east-2:${ACCOUNT}:queues/Default`,
  `arn:aws:mediaconvert:us-east-2:${ACCOUNT}:queues/Default\n`,
];
