import type { MediaRegion } from "./types";

// The rules, bounds and rule texts that more than one core module applies, in one place.
// config.ts holds the environment to them, and every module that takes a settings object holds
// a hand-made one to the same rules, so a rule changes here or nowhere: shared-rules.test.ts
// checks that no other core file restates a pattern or a text, and shared-bounds.test.ts that
// each module reads its bounds from here. Pure: no environment, no SDK. The patterns stay
// private behind predicates, because an exported RegExp could be recompiled by any importer.

// A record, so the compiler insists that every Region in the union is listed.
const REGIONS: Readonly<Record<MediaRegion, true>> = Object.freeze({
  "us-east-1": true,
  "us-east-2": true,
  "us-west-1": true,
  "us-west-2": true,
});

const LABEL = /^[a-z][a-z0-9-]{1,15}$/;
// No dots: virtual-hosted HTTPS breaks on them, and without dots no name can look like an IP address.
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const KEY_PREFIX = /^[a-z0-9][a-z0-9-]{0,40}\/$/;
// Partition "aws" only: GovCloud and China sit in other partitions, outside the allowed Regions.
// The key/ form only: an alias can be moved to another key.
const KMS_KEY_ARN = /^arn:aws:kms:([a-z0-9-]+):\d{12}:key\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;
const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]{1,64}$/;
const QUEUE_ARN = /^arn:aws:mediaconvert:([a-z0-9-]+):\d{12}:queues\/[\w-]{1,128}$/;

/** The US commercial Regions the media settings allow. */
export const MEDIA_REGIONS: readonly MediaRegion[] = Object.freeze(Object.keys(REGIONS) as MediaRegion[]);

/**
 * Amazon Translate's one Region: caption text is translated there alone, the video's own US Region.
 * The settings read translation as off beside any other, and the Translate client refuses any other.
 */
export const TRANSLATE_REGION: MediaRegion = "us-east-2";

/** One mebibyte, in bytes. */
export const MIB = 1024 * 1024;

/** S3's smallest multipart part, which binds every part but the last. */
export const S3_MIN_PART_BYTES = 5 * MIB;

/** Playback URL lifetimes, in seconds. The longest stays under the delivery bucket's 15-minute signature-age cap. */
export const PLAYBACK_TTL_SECONDS: { readonly min: number; readonly max: number } = Object.freeze({ min: 60, max: 900 });

/**
 * The highest lecture cap, in seconds (4 hours). A job clips its input a margin past its own cap,
 * so an output over the cap shows an upload over it (K6a b).
 */
export const MAX_DURATION_SECONDS = 14_400;

// Each text follows the name of the field it is about, as in "region must be ...", and never
// holds the value.

export const SETTINGS_RULE = "must be the media settings";
export const REGION_RULE = `must be ${MEDIA_REGIONS.slice(0, -1).join(", ")} or ${MEDIA_REGIONS[MEDIA_REGIONS.length - 1]}`;
export const TRANSLATE_REGION_RULE = `must be ${TRANSLATE_REGION}`;
export const LABEL_RULE = "must be 2 to 16 lowercase letters, digits or hyphens, starting with a letter";
export const BUCKET_RULE =
  "must be 3 to 63 lowercase letters, digits or hyphens, with no dots, starting and ending with a letter or digit";
/** The shape of a key prefix that is not empty, for texts that also say what else is allowed. */
export const KEY_PREFIX_FORM = "1 to 41 lowercase letters, digits or hyphens, starting with a letter or digit, then /";
export const KMS_KEY_RULE = "must be a KMS key ARN in the settings' region, in the key/ form, not an alias";
export const ROLE_ARN_RULE = "must be an IAM role ARN";
export const CONTAINER_RULE = "must be webm, mp4, mov or mkv";
export const S3_CLIENT_RULE = "must be an S3Client from createS3Client";
/** What isUuid in keys.ts accepts, said once for every module that refuses an id. */
export const UUID_RULE = "must be a lowercase UUID";

const isText = (value: unknown): value is string => typeof value === "string";

/** True for one of MEDIA_REGIONS. */
export function isMediaRegion(value: unknown): value is MediaRegion {
  return isText(value) && Object.hasOwn(REGIONS, value);
}

/** True for an environment label such as dev or qa: 2 to 16 lowercase letters, digits or hyphens, starting with a letter. */
export function isLabel(value: unknown): value is string {
  return isText(value) && LABEL.test(value);
}

/** True for a bucket name the media settings accept: 3 to 63 lowercase letters, digits or hyphens, no dots. */
export function isBucketName(value: unknown): value is string {
  return isText(value) && BUCKET.test(value);
}

/** True for a key prefix that is not empty, such as dev-name/. Prod's empty prefix is the callers' own case. */
export function isKeyPrefix(value: unknown): value is string {
  return isText(value) && KEY_PREFIX.test(value);
}

/** True for an IAM role ARN in the aws partition, with or without a path. */
export function isRoleArn(value: unknown): value is string {
  return isText(value) && ROLE_ARN.test(value);
}

/** The Region of a KMS key ARN in the key/ form, or undefined for anything else. Callers compare the Region. */
export function kmsKeyRegion(value: unknown): string | undefined {
  return isText(value) ? KMS_KEY_ARN.exec(value)?.[1] : undefined;
}

/** The Region of a MediaConvert queue ARN, or undefined for anything else. Callers compare the Region. */
export function queueRegion(value: unknown): string | undefined {
  return isText(value) ? QUEUE_ARN.exec(value)?.[1] : undefined;
}
