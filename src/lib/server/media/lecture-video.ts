// The server's signal that lecture video is on, for the tutor pages (plan task 3.2b1, decision 11). No
// client code reads the media settings, and since task S2 every status read answers 503 in production,
// so the tutor pages learn it from the server, as the routes do: the tutor layout reads it on each
// request and hands it down. A refusal (production until task L11, or bad settings) hides lecture video
// instead of breaking the tutor pages.
import { MediaConfigError } from "@/lib/media/config";
import type { MediaEnv } from "@/lib/media/types";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";
import { getMediaSettings, type MediaSettings } from "./settings";

function settingsOrNull(env: MediaEnv): MediaSettings | null {
  try {
    return getMediaSettings(env);
  } catch (error) {
    // A refusal is lecture video off, as csp-hosts.ts treats it. The routes already log it, so this
    // logs nothing. Anything else is a fault.
    if (error instanceof MediaConfigError) return null;
    throw error;
  }
}

/**
 * The two caps when lecture video is on, frozen and alone, so nothing else of the settings (such as a
 * secret) can reach a page; null when it is off or refused.
 */
export function lectureVideoLimits(env: MediaEnv = process.env): LectureVideoLimits | null {
  const settings = settingsOrNull(env);
  if (settings === null) return null;
  const { maxUploadBytes, maxDurationSeconds } = settings.media;
  return Object.freeze({ maxUploadBytes, maxDurationSeconds });
}
