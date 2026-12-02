import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { checkedClientOptions, checkedRegion, type ClientOptions } from "./client-options";
import { BUCKET_RULE, isBucketName } from "./rules";
import type { MediaConfig } from "./types";

// The media core's one S3 client (plan decision 8). Every call, presigned or sent, goes
// through a client made here, so no call picks up a setting that breaks browser uploads.

/** The one method the core calls on S3. An S3Client fits, and so does a test's recorder. */
export type S3Sender = Pick<S3Client, "send">;

/** Test-only options: made-up credentials, and a stand-in HTTP handler that records requests. */
export type S3ClientOptions = ClientOptions<S3ClientConfig["requestHandler"]>;

/** An S3 reply the core cannot use, such as a part list with no next marker. Never holds values. */
export class S3ReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "S3ReplyError";
  }
}

/**
 * One S3 client in cfg.region. Give it to every core function that calls S3; options are for
 * tests only.
 */
export function createS3Client(cfg: Pick<MediaConfig, "region">, options: S3ClientOptions = {}): S3Client {
  // The Region, and only the options that were set: credentials copied, the handler as given.
  const checked = checkedClientOptions(cfg, options);
  return new S3Client({
    // C11: a stalled call fails instead of holding a route open. Only connecting and an idle
    // socket are capped, not the whole request, because S3 keeps a long CompleteMultipartUpload
    // alive by sending whitespace. A test's own handler, in checked, replaces these limits.
    // maxAttempts is pinned so that no AWS_MAX_ATTEMPTS or ~/.aws/config entry can raise it.
    requestHandler: { connectionTimeout: 3_000, socketTimeout: 30_000 },
    maxAttempts: 3,
    ...checked,
    // SDK 3.729.0 and later add CRC32 checksums by default. A presigned UploadPart URL then
    // carries a checksum of an empty body, and browser multipart uploads fail. Operations
    // that require a checksum, such as DeleteObjects, still get one.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    // Only https://<bucket>.s3.<region>.amazonaws.com, the host the CSP lists. These are set
    // here so that no AWS_* variable or ~/.aws/config entry can move a URL to another host.
    forcePathStyle: false,
    useAccelerateEndpoint: false,
    useDualstackEndpoint: false,
    useFipsEndpoint: false,
    ignoreConfiguredEndpointUrls: true,
  });
}

/** `https://<bucket>.s3.<region>.amazonaws.com`, the one origin a URL for this bucket may have. */
export function bucketOrigin(cfg: Pick<MediaConfig, "region">, bucket: string): string {
  const region = checkedRegion(cfg);
  if (!isBucketName(bucket)) throw new TypeError(`bucket ${BUCKET_RULE}`);
  return `https://${bucket}.s3.${region}.amazonaws.com`;
}

const asksForChecksum = (name: string): boolean => {
  const lower = name.toLowerCase();
  return lower.startsWith("x-amz-checksum") || lower === "x-amz-sdk-checksum-algorithm";
};

/**
 * Returns a presigned URL unchanged when it has the bucket's own origin and asks for no
 * checksum, and throws otherwise. It catches a client that createS3Client did not make: a
 * browser could not use its URLs, or the CSP would block them.
 */
export function checkPresignedUrl(cfg: Pick<MediaConfig, "region">, bucket: string, url: string): string {
  const origin = bucketOrigin(cfg, bucket);
  if (typeof url !== "string" || !URL.canParse(url)) throw new TypeError("url must be an absolute URL");
  const parsed = new URL(url);
  const ownOrigin = parsed.origin === origin && parsed.username === "" && parsed.password === "";
  if (!ownOrigin || [...parsed.searchParams.keys()].some(asksForChecksum)) {
    throw new TypeError("s3 must be a client from createS3Client: a presigned URL had another host or asked for a checksum");
  }
  return url;
}
