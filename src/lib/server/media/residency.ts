// The residency rule (ARCHITECTURE.md section 10, decision D18): which features may send lecture
// content, or what a tutor says while recording, to a service that may process it outside the USA.
// MEDIA_RESIDENCY is "us-only" by default, or "off" to loosen the rule once the clause behind it is
// known. The switches cover pipeline content only, so the rule is in force only while
// MEDIA_PIPELINE is on; with the pipeline off, lessons keep today's path and nothing here changes.
// Today it decides one thing: whether the recorder's teleprompter starts with voice follow on,
// since the browser's speech recognition may send what the tutor says to the browser maker's
// servers. Auphonic tidy-up and YouTube posting join it with task 3.3; HeyGen, transcript-to-AI
// and the geo-block join it when they are built. It never picks the AWS Region: the media settings
// already refuse any Region outside the US (config.ts). There is no per-university rule.
import type { MediaEnv } from "@/lib/media/types";

/** us-only keeps the outside services' features at their strict defaults; off loosens them. */
export type Residency = "us-only" | "off";

/** The features the rule decides. */
export type ResidencyFeature = "teleprompter_speech";

/**
 * The rule in force, or null while MEDIA_PIPELINE isn't exactly "on", read as settings.ts reads
 * it: as the object's own property. Then an own MEDIA_RESIDENCY reads "off" only when it is
 * exactly "off", and "us-only" for anything else, unset, empty or mistyped, so a typo keeps the
 * strict reading. A bad value is never an error, so no media route answers 503 over it, and it is
 * never logged. It reads the switch itself rather than calling getMediaSettings, so bad AWS
 * settings can't break a page that asks.
 */
export function mediaResidency(env: MediaEnv = process.env): Residency | null {
  if (typeof env !== "object" || env === null) throw new TypeError("env must be an object of environment variables");
  if (!Object.hasOwn(env, "MEDIA_PIPELINE") || env.MEDIA_PIPELINE !== "on") return null;
  return Object.hasOwn(env, "MEDIA_RESIDENCY") && env.MEDIA_RESIDENCY === "off" ? "off" : "us-only";
}

/**
 * Whether the rule lets the feature use its outside service from the start. For
 * teleprompter_speech, true starts the teleprompter's voice follow on; false starts it off, and the
 * tutor can still turn it on (section 10: off by default, not removed).
 */
export function residencyAllows(feature: ResidencyFeature, env: MediaEnv = process.env): boolean {
  // No default case: a feature added to ResidencyFeature without its own case here fails tsc.
  switch (feature) {
    case "teleprompter_speech":
      return mediaResidency(env) !== "us-only";
  }
}
