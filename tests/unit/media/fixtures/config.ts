import type { MediaConfig, MediaEnv } from "@/lib/media/types";

// Made-up media settings shared by the media core's tests. 111122223333 is the account AWS
// uses in its documentation, and none of these names exist in our AWS accounts. Never add
// credentials or AWS_PROFILE here: tests must not be able to reach a real account.

const KMS_KEY_ARN = "arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab";
const ROLE_ARN = "arn:aws:iam::111122223333:role/test-mediaconvert";
const QUEUE_ARN = "arn:aws:mediaconvert:us-east-2:111122223333:queues/Default";

/** A complete, valid environment for the dev label, with the dev limits of plan decision 5. */
export const TEST_MEDIA_ENV: MediaEnv = Object.freeze({
  NODE_ENV: "test",
  MEDIA_ENV: "dev",
  AWS_REGION: "us-east-2",
  MEDIA_ORIGINALS_BUCKET: "test-originals",
  MEDIA_DELIVERY_BUCKET: "test-delivery",
  MEDIA_KMS_KEY_ARN: KMS_KEY_ARN,
  MEDIACONVERT_ROLE_ARN: ROLE_ARN,
  MEDIACONVERT_QUEUE_ARN: QUEUE_ARN,
  MEDIA_KEY_PREFIX: "dev-test/",
  MEDIA_PLAYBACK_URL_TTL_SECONDS: "600",
  MEDIA_MAX_UPLOAD_BYTES: "17179869184",
  MEDIA_MAX_DURATION_SECONDS: "1800",
  MEDIA_CAPTIONS: "upload",
});

/** What loadMediaConfig(TEST_MEDIA_ENV) returns. */
export const TEST_MEDIA_CONFIG: MediaConfig = Object.freeze({
  env: "dev",
  production: false,
  region: "us-east-2",
  originalsBucket: "test-originals",
  deliveryBucket: "test-delivery",
  kmsKeyArn: KMS_KEY_ARN,
  mediaConvertRoleArn: ROLE_ARN,
  mediaConvertQueueArn: QUEUE_ARN,
  keyPrefix: "dev-test/",
  playbackUrlTtlSeconds: 600,
  maxUploadBytes: 17179869184,
  maxDurationSeconds: 1800,
  captions: "upload",
  translateCaptions: false,
});
