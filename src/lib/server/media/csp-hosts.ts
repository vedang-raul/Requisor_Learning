// The media hosts of the page's Content-Security-Policy (plan task 2.10). The browser sends
// upload parts straight to the originals bucket, and the player gets video segments from the
// delivery bucket: hls.js fetches them (connect-src), and native HLS in Safari loads them into
// the video element (media-src). Playlists and keys come from the app itself ('self').
// src/middleware.ts runs on the Edge runtime, so this module loads only the core's config.ts
// and rules.ts: no Node built-in and no AWS SDK (csp-hosts.test.ts walks the imports).
import { loadMediaConfig, MediaConfigError } from "@/lib/media/config";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";

/** The exact origins to add: connect-src gets both buckets', media-src the delivery bucket's. */
export type MediaCspHosts = { readonly connect: readonly string[]; readonly media: readonly string[] };

const NONE: MediaCspHosts = Object.freeze({ connect: Object.freeze([]), media: Object.freeze([]) });

// s3-client.ts's bucketOrigin, which this module can't import, since s3-client.ts loads the AWS
// SDK. csp-hosts.test.ts holds the two to the same origin in every Region the settings allow.
const originOf = (cfg: MediaConfig, bucket: string): string => `https://${bucket}.s3.${cfg.region}.amazonaws.com`;

function configOrNull(env: MediaEnv): MediaConfig | null {
  try {
    return loadMediaConfig(env);
  } catch (error) {
    // Refused settings add no hosts; the media routes report them. Anything else is a fault.
    if (error instanceof MediaConfigError) return null;
    throw error;
  }
}

/**
 * The media origins for the policy, or none. They are on only when MEDIA_PIPELINE is exactly
 * "on", as settings.ts reads it, and the core's rules pass, so each origin is built from a bucket
 * name and a US Region that passed them and no other text from env reaches the header.
 */
export function mediaCspHosts(env: MediaEnv = process.env): MediaCspHosts {
  if (typeof env !== "object" || env === null) throw new TypeError("env must be an object of environment variables");
  if (!Object.hasOwn(env, "MEDIA_PIPELINE") || env.MEDIA_PIPELINE !== "on") return NONE;
  const cfg = configOrNull(env);
  if (cfg === null) return NONE;
  const delivery = originOf(cfg, cfg.deliveryBucket);
  return Object.freeze({ connect: Object.freeze([originOf(cfg, cfg.originalsBucket), delivery]), media: Object.freeze([delivery]) });
}
