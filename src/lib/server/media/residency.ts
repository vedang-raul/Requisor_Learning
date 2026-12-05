// The residency rule (ARCHITECTURE.md section 10, decision D18): which features may send lecture
// content, or what a tutor says while recording, to a service that may process it outside the USA.
// MEDIA_RESIDENCY is "us-only" by default, or "off" to loosen the rule once the clause behind it is
// known. The switches cover pipeline content only, so the rule is in force only while lecture video
// is on: MEDIA_PIPELINE on, and never in production for now, where the media settings refuse it
// until task L11. With lecture video off, lessons keep today's path and nothing here changes. It
// decides three things: whether the recorder's teleprompter starts with voice follow on, since the
// browser's speech recognition may send what the tutor says to the browser maker's servers; whether
// tutors may tidy a recording up with Auphonic; and whether the app posts videos to YouTube. For the
// last two, false means off: the routes report the feature off and refuse it. HeyGen,
// transcript-to-AI and the geo-block join it later. It never picks the AWS Region: the media
// settings already refuse any Region outside the US (config.ts). There is no per-university rule.
import type { MediaEnv } from "@/lib/media/types";

/** us-only keeps the outside services' features at their strict defaults; off loosens them. */
export type Residency = "us-only" | "off";

/**
 * The features the rule decides:
 * - teleprompter_speech: the recorder's teleprompter starting with voice follow on;
 * - auphonic_tidy_up: tidying a recording up with Auphonic, or with its demo (the video-edits routes);
 * - youtube_posting: posting a video to YouTube, and connecting a channel for it (videoDelivery).
 */
export type ResidencyFeature = "teleprompter_speech" | "auphonic_tidy_up" | "youtube_posting";

/**
 * The rule in force, or null while lecture video is off: when MEDIA_PIPELINE isn't exactly "on"
 * (read as settings.ts reads it, as the object's own property) or NODE_ENV is exactly
 * "production". Then an own MEDIA_RESIDENCY reads "off" only when it is exactly "off", and
 * "us-only" for anything else, unset, empty or mistyped, so a typo keeps the strict reading. A bad
 * value is never an error, so no media route answers 503 over it, and it is never logged. It reads
 * the switches itself rather than calling getMediaSettings, so bad AWS settings can't break a page
 * that asks.
 */
export function mediaResidency(env: MediaEnv = process.env): Residency | null {
  if (typeof env !== "object" || env === null) throw new TypeError("env must be an object of environment variables");
  if (!Object.hasOwn(env, "MEDIA_PIPELINE") || env.MEDIA_PIPELINE !== "on") return null;
  // getMediaSettings refuses lecture video in production until task L11 (settings.ts), and the rule
  // waits with it, so it never takes a feature away while every media route answers 503. NODE_ENV
  // is read and matched as settings.ts reads it. L11's commit deletes both checks.
  if (env.NODE_ENV === "production") return null;
  return Object.hasOwn(env, "MEDIA_RESIDENCY") && env.MEDIA_RESIDENCY === "off" ? "off" : "us-only";
}

/**
 * Whether the rule lets the feature use its outside service: always, unless the rule reads
 * us-only. For teleprompter_speech, true starts the teleprompter's voice follow on; false starts it
 * off, and the tutor can still turn it on (section 10: off by default, not removed). For
 * auphonic_tidy_up and youtube_posting, false means off: the routes report the feature off and
 * refuse it (section 10: Auphonic and YouTube posting off).
 */
export function residencyAllows(feature: ResidencyFeature, env: MediaEnv = process.env): boolean {
  // No default case: a feature added to ResidencyFeature without its own case here fails tsc.
  switch (feature) {
    case "teleprompter_speech":
    case "auphonic_tidy_up":
    case "youtube_posting":
      return mediaResidency(env) !== "us-only";
  }
}
