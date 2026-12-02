// The one definition of the lesson video mask (plan task 2.11). A lesson whose lecture video lives in
// the media pipeline must not leak its old YouTube id, and only a ready video of the course's own
// university may be offered for playback. getCourses splices in the SQL below; the export routes
// reuse the join, the live flag and maskedYoutubeId, so every course read applies the same rule.
import type { Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

export type LessonMedia = NonNullable<Lesson["media"]>;

/** Needs the lesson aliased `l`. The slug check matters because a lesson id can be re-used by another course. */
export const LESSON_MEDIA_JOIN = "LEFT JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug";
/** Only the live pointer counts: a pending upload must not change what learners see. */
export const HAS_LIVE_VIDEO = "(lm.asset_id IS NOT NULL) AS has_live_video";
/** Needs LESSON_MEDIA_JOIN before it. */
export const LIVE_ASSET_JOIN = "LEFT JOIN media_assets ma ON ma.id = lm.asset_id";
/** Needs the course aliased `c`. IS NOT DISTINCT FROM, so a platform course (NULL university) matches its own assets. */
export const LIVE_VIDEO_READY =
  "(ma.status = 'ready' AND ma.deleted_at IS NULL AND ma.university_id IS NOT DISTINCT FROM c.university_id) AS live_video_ready";

/** Lessons of every format other than these carry a video; a missing format means "video". */
function isVideoLesson(format: unknown): boolean {
  if (format !== null && format !== undefined && typeof format !== "string") {
    throw new TypeError("format must be text or empty");
  }
  return format !== "reading" && format !== "code-tutorial";
}

/** The youtubeId a course read shows: the placeholder for a video lesson with a live pipeline video. */
export function maskedYoutubeId(format: string | null | undefined, youtubeId: string, hasLiveVideo: unknown): string {
  const video = isVideoLesson(format);
  if (typeof youtubeId !== "string") throw new TypeError("youtubeId must be text");
  // Only a real true counts, so a row that lacks the column reads as "no live video".
  return video && hasLiveVideo === true ? PLACEHOLDER_VIDEO : youtubeId;
}

/** The media a course read shows: only for a video lesson whose live video is ready. It never carries ids. */
export function lessonMediaOf(format: string | null | undefined, liveVideoReady: unknown): LessonMedia | undefined {
  const video = isVideoLesson(format);
  return video && liveVideoReady === true ? Object.freeze({ status: "ready", hasCaptions: false }) : undefined;
}
