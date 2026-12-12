import {
  BUCKET_RULE,
  isBucketName,
  isKeyPrefix,
  isLabel,
  isMediaRegion,
  isRoleArn,
  KEY_PREFIX_FORM,
  kmsKeyRegion,
  LABEL_RULE,
  MAX_DURATION_SECONDS,
  MEDIA_REGIONS,
  MIB,
  PLAYBACK_TTL_SECONDS,
  queueRegion,
  ROLE_ARN_RULE,
  S3_MIN_PART_BYTES,
  TRANSLATE_REGION,
} from "./rules";
import type { CaptionsMode, MediaConfig, MediaEnv, MediaRegion } from "./types";

/** One setting that failed a rule: its name and the rule, never its value. */
export type MediaConfigProblem = { readonly variable: string; readonly reason: string };

/** Thrown by loadMediaConfig. It names every variable at fault and never repeats a value. */
export class MediaConfigError extends Error {
  readonly problems: readonly MediaConfigProblem[];
  readonly variables: readonly string[];

  constructor(problems: readonly MediaConfigProblem[]) {
    super(`Media settings are invalid: ${problems.map(({ variable, reason }) => `${variable} ${reason}`).join("; ")}.`);
    this.name = "MediaConfigError";
    this.problems = Object.freeze(problems.map((problem) => Object.freeze({ ...problem })));
    this.variables = Object.freeze([...new Set(problems.map((problem) => problem.variable))]);
  }
}

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problems: readonly MediaConfigProblem[] };
type Read = (name: string) => string | undefined;
type Range = { readonly min: number; readonly max: number; readonly fallback: number };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (variable: string, reason: string): Parsed<never> => ({ ok: false, problems: [{ variable, reason }] });
const valueOf = <T>(parsed: Parsed<T>): T | undefined => (parsed.ok ? parsed.value : undefined);

const REQUIRED = "is required";
const PRODUCTION_LABEL = "prod";
const WHOLE_NUMBER = /^\d+$/;

// A record rather than an array, so the compiler insists that every captions mode is listed.
const CAPTIONS: Readonly<Record<CaptionsMode, true>> = { off: true, upload: true, auto: true };

// The shared bounds of rules.ts, each with this setting's default.
const TTL_SECONDS: Range = { ...PLAYBACK_TTL_SECONDS, fallback: 600 };
// S3's smallest multipart part is 5 MiB, so a lower upload cap could not hold one part.
const UPLOAD_BYTES: Range = { min: S3_MIN_PART_BYTES, max: 16 * 1024 * MIB, fallback: 16 * 1024 * MIB };
const DURATION_SECONDS: Range = { min: 1, max: MAX_DURATION_SECONDS, fallback: MAX_DURATION_SECONDS };

const isCaptionsMode = (value: string): value is CaptionsMode => Object.hasOwn(CAPTIONS, value);

// An ARN's Region must be a US Region, and AWS_REGION itself when that is valid; when it is
// not, AWS_REGION is reported on its own.
const inRegion = (regionOf: (arn: string) => string | undefined, region: MediaRegion | undefined) => (arn: string): boolean => {
  const arnRegion = regionOf(arn);
  return isMediaRegion(arnRegion) && (region === undefined || arnRegion === region);
};

// Own properties only, and an empty value counts as unset, as it does in an .env file.
function readerFor(env: MediaEnv): Read {
  return (name) => {
    const value: unknown = Object.hasOwn(env, name) ? env[name] : undefined;
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string") throw new MediaConfigError([{ variable: name, reason: "must be text" }]);
    return value;
  };
}

function parseRequired(read: Read, name: string, accept: (value: string) => boolean, reason: string): Parsed<string> {
  const value = read(name);
  if (value === undefined) return fail(name, REQUIRED);
  return accept(value) ? ok(value) : fail(name, reason);
}

function parseLabel(read: Read): Parsed<string> {
  const label = read("MEDIA_ENV");
  if (label === undefined) return fail("MEDIA_ENV", REQUIRED);
  if (!isLabel(label)) return fail("MEDIA_ENV", LABEL_RULE);
  // A laptop must never be pointed at production by accident (plan decision 13).
  if (label === PRODUCTION_LABEL && read("NODE_ENV") !== "production") {
    return fail("MEDIA_ENV", "may be prod only in a production build (NODE_ENV=production)");
  }
  return ok(label);
}

function parseRegion(read: Read): Parsed<MediaRegion> {
  const region = read("AWS_REGION");
  if (region === undefined) return fail("AWS_REGION", REQUIRED);
  return isMediaRegion(region) ? ok(region) : fail("AWS_REGION", `must be a US commercial Region: ${MEDIA_REGIONS.join(", ")}`);
}

// One bucket for both would let playback URLs reach the uploaded originals.
function parseDeliveryBucket(read: Read, originals: string | undefined): Parsed<string> {
  const delivery = parseRequired(read, "MEDIA_DELIVERY_BUCKET", isBucketName, BUCKET_RULE);
  return delivery.ok && delivery.value === originals
    ? fail("MEDIA_DELIVERY_BUCKET", "must differ from MEDIA_ORIGINALS_BUCKET")
    : delivery;
}

function parsePrefix(read: Read): Parsed<string> {
  const prefix = read("MEDIA_KEY_PREFIX");
  // Keyed on what MEDIA_ENV says, valid or not, so a refused prod label is not also told it needs a prefix.
  if (read("MEDIA_ENV") === PRODUCTION_LABEL) {
    return prefix === undefined ? ok("") : fail("MEDIA_KEY_PREFIX", "must not be set when MEDIA_ENV is prod");
  }
  if (prefix === undefined) return fail("MEDIA_KEY_PREFIX", "is required unless MEDIA_ENV is prod");
  return isKeyPrefix(prefix) ? ok(prefix) : fail("MEDIA_KEY_PREFIX", `must be ${KEY_PREFIX_FORM}`);
}

function parseWholeNumber(read: Read, name: string, range: Range): Parsed<number> {
  const raw = read(name);
  if (raw === undefined) return ok(range.fallback);
  // Plain digits only: Number() alone would also take " 600", "6e2" and "0x258".
  const value = WHOLE_NUMBER.test(raw) ? Number(raw) : Number.NaN;
  return value >= range.min && value <= range.max
    ? ok(value)
    : fail(name, `must be a whole number from ${range.min} to ${range.max}`);
}

function parseCaptions(read: Read): Parsed<CaptionsMode> {
  const mode = read("MEDIA_CAPTIONS");
  if (mode === undefined) return ok("off");
  return isCaptionsMode(mode) ? ok(mode) : fail("MEDIA_CAPTIONS", "must be off, upload or auto");
}

// Amazon Translate works on automatic captions, and in its one Region alone (rules.ts).
const translatesWith = (captions: CaptionsMode | undefined, region: MediaRegion | undefined): boolean =>
  captions === "auto" && region === TRANSLATE_REGION;

// Machine-translated captions (FB-LANGS): off unless exactly "on". Beside captions that aren't auto, or
// in another allowed Region, "on" reads as off rather than a refusal: a refusal would answer 503 on every
// media route and turn lecture video off for learners, while off sends nothing anywhere. settings.ts says
// so once (translateIgnored). Any other value is a typo, refused as an unknown MEDIA_CAPTIONS value is.
function parseTranslate(read: Read, captions: CaptionsMode | undefined, region: MediaRegion | undefined): Parsed<boolean> {
  const value = read("MEDIA_CAPTION_TRANSLATE");
  if (value === undefined || value === "off") return ok(false);
  return value === "on" ? ok(translatesWith(captions, region)) : fail("MEDIA_CAPTION_TRANSLATE", "must be off or on");
}

// With AWS_PROFILE set, the SDK skips the access key in the environment, so one of the two is a mistake.
function credentialProblems(read: Read): readonly MediaConfigProblem[] {
  const accessKeySet = read("AWS_ACCESS_KEY_ID") !== undefined || read("AWS_SECRET_ACCESS_KEY") !== undefined;
  return read("AWS_PROFILE") !== undefined && accessKeySet
    ? [{ variable: "AWS_PROFILE", reason: "must not be set together with AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY" }]
    : [];
}

// The mapped type makes the compiler check that every setting has a parser of the right type.
type Fields = { readonly [K in keyof MediaConfig]: Parsed<MediaConfig[K]> };

function combine(fields: Fields): Parsed<MediaConfig> {
  const parsed: readonly Parsed<unknown>[] = Object.values(fields);
  const problems = parsed.flatMap((field) => (field.ok ? [] : field.problems));
  if (problems.length > 0) return { ok: false, problems };
  // No problems means every field is ok, so each one carries its value.
  const values = Object.entries(fields).map(([key, field]) => [key, (field as { readonly value: unknown }).value]);
  return ok(Object.fromEntries(values) as MediaConfig);
}

/**
 * Validates the media settings in `env` and returns them, frozen. It reads only the record
 * it is given, never process.env. Throws MediaConfigError naming every bad variable.
 */
export function loadMediaConfig(env: MediaEnv): MediaConfig {
  if (typeof env !== "object" || env === null) throw new TypeError("loadMediaConfig needs an object of environment variables");
  const read = readerFor(env);
  const label = parseLabel(read);
  const region = parseRegion(read);
  const originalsBucket = parseRequired(read, "MEDIA_ORIGINALS_BUCKET", isBucketName, BUCKET_RULE);
  const captions = parseCaptions(read);
  const config = combine({
    env: label,
    production: ok(valueOf(label) === PRODUCTION_LABEL),
    region,
    originalsBucket,
    deliveryBucket: parseDeliveryBucket(read, valueOf(originalsBucket)),
    kmsKeyArn: parseRequired(read, "MEDIA_KMS_KEY_ARN", inRegion(kmsKeyRegion, valueOf(region)),
      "must be a KMS key ARN in AWS_REGION, in the key/ form, not an alias"),
    mediaConvertRoleArn: parseRequired(read, "MEDIACONVERT_ROLE_ARN", isRoleArn, ROLE_ARN_RULE),
    mediaConvertQueueArn: parseRequired(read, "MEDIACONVERT_QUEUE_ARN", inRegion(queueRegion, valueOf(region)),
      "must be a MediaConvert queue ARN in AWS_REGION"),
    keyPrefix: parsePrefix(read),
    playbackUrlTtlSeconds: parseWholeNumber(read, "MEDIA_PLAYBACK_URL_TTL_SECONDS", TTL_SECONDS),
    maxUploadBytes: parseWholeNumber(read, "MEDIA_MAX_UPLOAD_BYTES", UPLOAD_BYTES),
    maxDurationSeconds: parseWholeNumber(read, "MEDIA_MAX_DURATION_SECONDS", DURATION_SECONDS),
    captions,
    translateCaptions: parseTranslate(read, valueOf(captions), valueOf(region)),
  });
  const problems = [...(config.ok ? [] : config.problems), ...credentialProblems(read)];
  if (!config.ok || problems.length > 0) throw new MediaConfigError(problems);
  return Object.freeze(config.value);
}

/**
 * True when MEDIA_CAPTION_TRANSLATE is exactly "on" but reads as off, because MEDIA_CAPTIONS isn't
 * auto or AWS_REGION isn't Amazon Translate's Region. Pure: it reads only the record's own variables,
 * as loadMediaConfig reads them, and logs nothing; settings.ts logs the one warning. Throws a
 * MediaConfigError for a value that isn't text, as loadMediaConfig does.
 */
export function translateIgnored(env: MediaEnv): boolean {
  if (typeof env !== "object" || env === null) throw new TypeError("translateIgnored needs an object of environment variables");
  const read = readerFor(env);
  return read("MEDIA_CAPTION_TRANSLATE") === "on" && !translatesWith(valueOf(parseCaptions(read)), valueOf(parseRegion(read)));
}
